import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  DEFAULT_SETTINGS,
  MAX_DRAFT_CHARS,
  MAX_REFINE_CHARS,
  buildOptimizationMessages,
  extractStreamPreview,
  findMode,
  listModes,
  normalizeSettings,
  parseOptimizeOutput,
} from './engine.js'

export const name = 'prompt-optimizer'
export const inject = ['webServer', 'connection', 'llm']
export const OP_PATH = '/prompt-optimizer/op'
export const PROMPT_OPTIMIZER_PURPOSE = 'prompt-optimizer'

const MAX_BODY_BYTES = 128 * 1024
const MAX_CONTEXT_TURNS = 4
const MAX_TURN_CHARS = 480
const MAX_CONTEXT_TOTAL_CHARS = 1800
const LLM_TIMEOUT_MS = 60_000
const PREVIEW_THROTTLE_MS = 60

export function isAcpProvider(provider) {
  return typeof provider === 'string' && provider.trim().toLowerCase().startsWith('acp-')
}

function isNonCompletionProviderInfo(info) {
  if (!info || typeof info !== 'object') return false
  if (info.capabilities?.completion === false) return true
  if (info.executionEngine === true || info.kind === 'acp') return true
  return false
}

function getProviderRegistry(llm) {
  const list = typeof llm?.listProviders === 'function' ? llm.listProviders() : []
  const byId = new Map()
  if (Array.isArray(list)) {
    for (const item of list) {
      const id = typeof item?.id === 'string' ? item.id.trim() : ''
      if (id) byId.set(id, item)
    }
  }
  return byId
}

function isCompletionProvider(llm, provider) {
  if (typeof provider !== 'string') return false
  const id = provider.trim()
  if (!id || isAcpProvider(id)) return false
  const byId = getProviderRegistry(llm)
  if (byId.size > 0 && !byId.has(id)) return false
  if (isNonCompletionProviderInfo(byId.get(id))) return false
  return true
}

function getDshHomeDir() {
  const custom = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return custom ? resolve(custom) : join(homedir(), '.dsh')
}

function getFallbackConfigPath() {
  return join(getDshHomeDir(), 'prompt-optimizer.json')
}

async function readFallbackSettings() {
  try {
    const raw = await readFile(getFallbackConfigPath(), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

async function writeFallbackSettings(settings) {
  const target = getFallbackConfigPath()
  const dir = dirname(target)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.prompt-optimizer.tmp.${process.pid}.${randomBytes(3).toString('hex')}`)
  try {
    await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
    await chmod(tmp, 0o600).catch(() => {})
    await rename(tmp, target)
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

async function readJsonBody(req) {
  let bytes = 0
  const chunks = []
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > MAX_BODY_BYTES) throw new Error('Request body is too large')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  const body = raw ? JSON.parse(raw) : {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Expected a JSON object body')
  }
  return body
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n').trim()
}

function truncateText(text, max) {
  const cleaned = String(text ?? '').replace(/\s+\n/g, '\n').trim()
  if (cleaned.length <= max) return cleaned
  return `${cleaned.slice(0, max - 1).trimEnd()}…`
}

function collectTurnsFromMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return []
  const picked = []
  for (let i = messages.length - 1; i >= 0 && picked.length < MAX_CONTEXT_TURNS; i -= 1) {
    const msg = messages[i]
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue
    const text = extractTextFromContent(msg.content)
    if (!text) continue
    picked.push({ role: msg.role, text: truncateText(text, MAX_TURN_CHARS) })
  }
  const ordered = picked.toReversed()
  const bounded = []
  let total = 0
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const item = ordered[i]
    if (total + item.text.length > MAX_CONTEXT_TOTAL_CHARS && bounded.length > 0) break
    total += item.text.length
    bounded.push(item)
  }
  return bounded.toReversed()
}

export function collectTurnsFromEvents(events) {
  if (!Array.isArray(events) || events.length === 0) return []
  const messages = []
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const payload = event.data && typeof event.data === 'object' ? event.data : event
    if (event.type === 'user/message' || event.type === 'user') {
      const text = extractTextFromContent(payload.content ?? payload.message?.content ?? payload.text)
      if (text) messages.push({ role: 'user', content: text })
    } else if (event.type === 'assistant/message' || event.type === 'assistant') {
      const text = extractTextFromContent(payload.content ?? payload.message?.content ?? payload.text)
      if (text) messages.push({ role: 'assistant', content: text })
    }
  }
  return collectTurnsFromMessages(messages)
}

export function routeFromEvents(events) {
  if (!Array.isArray(events)) return null
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    const payload = ev.data && typeof ev.data === 'object' ? ev.data : ev
    const cfg = payload?.config ?? payload?.modelConfig ?? payload?.request?.config ?? payload?.header?.config
    if (cfg && typeof cfg.provider === 'string' && cfg.provider && typeof cfg.model === 'string' && cfg.model) {
      return {
        provider: cfg.provider,
        model: cfg.model,
        ...(typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
      }
    }
    if (typeof payload?.provider === 'string' && payload.provider && typeof payload?.model === 'string' && payload.model) {
      return {
        provider: payload.provider,
        model: payload.model,
        ...(typeof payload.reasoningEffort === 'string' && payload.reasoningEffort ? { reasoningEffort: payload.reasoningEffort } : {}),
      }
    }
  }
  return null
}

function extractModelConfig(raw) {
  if (!raw || typeof raw !== 'object') return null
  const cfg = raw.next ?? raw.lastUsed ?? raw
  if (!cfg || typeof cfg !== 'object') return null
  if (typeof cfg.provider !== 'string' || !cfg.provider || typeof cfg.model !== 'string' || !cfg.model) return null
  return {
    provider: cfg.provider,
    model: cfg.model,
    ...(typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
  }
}

function readWorkspaceMainDir(wsReg, ws) {
  if (!ws || typeof ws !== 'object') return ''
  if (ws.defaultEnvironmentId && typeof wsReg?.environments?.mainDirectory === 'function') {
    try {
      const dir = wsReg.environments.mainDirectory(ws.defaultEnvironmentId)
      if (typeof dir === 'string' && dir) return dir
    } catch {}
  }
  return ''
}

function resolveWorkspaceCwd(ctx, sessionId, liveSession = null, parentHint = '') {
  const wsReg = typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : null
  if (!wsReg || !sessionId) return ''
  const findFor = sid => {
    if (typeof wsReg.resolveBySession === 'function') {
      try {
        const hit = wsReg.resolveBySession(sid)
        if (hit) return hit
      } catch {}
    }
    const items = typeof wsReg.list === 'function' ? wsReg.list() : []
    if (!Array.isArray(items)) return null
    return items.find(ws => Array.isArray(ws?.sessionIds) && ws.sessionIds.includes(sid)) ?? null
  }
  const direct = findFor(sessionId)
  if (direct) return readWorkspaceMainDir(wsReg, direct)
  const sessionsSvc = ctx.get('sessions')
  const visited = new Set([sessionId])
  let nextParent = typeof liveSession?.header?.parentSession === 'string' && liveSession.header.parentSession
    ? liveSession.header.parentSession
    : parentHint
  for (let depth = 0; depth < 8 && nextParent; depth += 1) {
    if (visited.has(nextParent)) break
    visited.add(nextParent)
    const parentWs = findFor(nextParent)
    if (parentWs) return readWorkspaceMainDir(wsReg, parentWs)
    const parentSess = typeof sessionsSvc?.get === 'function' ? sessionsSvc.get(nextParent) : null
    nextParent = typeof parentSess?.header?.parentSession === 'string' ? parentSess.header.parentSession : ''
  }
  return ''
}

function selectFastReasoning(controls, model) {
  const efforts = model?.reasoning?.efforts
  if (!Array.isArray(efforts) || efforts.length === 0) {
    const { reasoningEffort: _drop, ...rest } = controls
    return rest
  }
  const preferred = efforts.find(e => e?.id === 'low' || e?.id === 'minimal') ?? efforts[0]
  if (!preferred?.id) return controls
  return { ...controls, reasoningEffort: preferred.id }
}

function hasPersistedFields(obj) {
  if (!obj || typeof obj !== 'object') return false
  return Object.keys(obj).some(key => key in DEFAULT_SETTINGS)
}

async function runSingleLlmStep(llm, request, signal, onPreview) {
  const assembled = new Map()
  const textParts = new Map()
  let finish = null
  let lastEmittedPreview = ''
  let pendingPreview = ''
  let lastEmitAt = 0

  const computePreview = () => {
    const combined = [...textParts.entries()]
      .toSorted((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .join('\n\n')
    return extractStreamPreview(combined)
  }

  const flushPreview = force => {
    const preview = computePreview()
    if (!preview || preview === lastEmittedPreview) return
    pendingPreview = preview
    const now = Date.now()
    if (force || now - lastEmitAt >= PREVIEW_THROTTLE_MS) {
      lastEmittedPreview = preview
      pendingPreview = ''
      lastEmitAt = now
      onPreview(preview)
    }
  }

  for await (const chunk of llm.stream({ ...request, signal })) {
    signal?.throwIfAborted()
    if (chunk.type === 'text-delta') {
      const piece = typeof chunk.text === 'string' ? chunk.text : (typeof chunk.delta === 'string' ? chunk.delta : '')
      if (piece) {
        const idx = typeof chunk.index === 'number' ? chunk.index : 0
        textParts.set(idx, (textParts.get(idx) ?? '') + piece)
        flushPreview(false)
      }
    } else if (chunk.type === 'block-end' && chunk.block && typeof chunk.block === 'object') {
      const idx = typeof chunk.index === 'number' ? chunk.index : assembled.size
      assembled.set(idx, chunk.block)
      if (chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
        textParts.set(idx, chunk.block.text)
        flushPreview(true)
      }
    } else if (chunk.type === 'finish') {
      finish = chunk.reason
    } else if (chunk.type === 'error') {
      throw new Error(chunk.error?.message ?? 'Model stream failed')
    }
  }

  signal?.throwIfAborted()
  if (pendingPreview && pendingPreview !== lastEmittedPreview) {
    lastEmittedPreview = pendingPreview
    onPreview(pendingPreview)
  } else {
    flushPreview(true)
  }

  const allIndexes = new Set([...assembled.keys(), ...textParts.keys()])
  const textOutput = [...allIndexes]
    .toSorted((a, b) => a - b)
    .map(idx => {
      const block = assembled.get(idx)
      if (block?.type === 'text' && typeof block.text === 'string') return block.text
      return textParts.get(idx) ?? ''
    })
    .filter(Boolean)
    .join('\n\n')

  if (finish && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
    throw new Error(finish.failure?.message ?? `Generation did not complete (${finish.kind})`)
  }

  return { textOutput, finish }
}

export class PromptOptimizerService {
  constructor(ctx, initialConfig) {
    this.ctx = ctx
    this.initialConfig = initialConfig && typeof initialConfig === 'object' ? initialConfig : {}
    this.settings = normalizeSettings(this.initialConfig)
    this.hydrated = false
    this.hydratePromise = null
    this.saveQueue = Promise.resolve()
  }

  async ensureHydrated() {
    if (this.hydrated) return this.settings
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        if (!hasPersistedFields(this.initialConfig)) {
          const fallback = await readFallbackSettings()
          if (fallback) {
            this.settings = normalizeSettings(fallback)
          }
        }
        this.hydrated = true
        return this.settings
      })()
    }
    return this.hydratePromise
  }

  async readSessionMeta(sessionId) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!sid) return { live: null, cwd: '', headerConfig: null, readEvents: null }
    const getService = typeof this.ctx?.get === 'function' ? key => this.ctx.get(key) : () => undefined
    const agents = getService('agents')
    const agent = typeof agents?.get === 'function' ? agents.get(sid) ?? null : null
    const sessions = getService('sessions')
    const live = agent?.session ?? (typeof sessions?.get === 'function' ? sessions.get(sid) ?? null : null)
    if (live) {
      let reqHeader = null
      try { reqHeader = live.requestHeader?.() ?? null } catch {}
      let projValues = null
      const projections = getService('sessionProjections')
      if (typeof projections?.getProjections === 'function') {
        try {
          const data = typeof live.readonlyView === 'function' ? live.readonlyView() : live
          projValues = projections.getProjections(data, new Set(['workingDirectory', 'modelSelection']))?.values ?? null
        } catch {}
      }
      let cwd = ''
      if (typeof projValues?.workingDirectory === 'string' && projValues.workingDirectory) {
        cwd = projValues.workingDirectory
      } else if (typeof live.header?.cwd === 'string' && live.header.cwd) {
        cwd = live.header.cwd
      } else if (typeof reqHeader?.cwd === 'string' && reqHeader.cwd) {
        cwd = reqHeader.cwd
      } else if (typeof live.cwd === 'string' && live.cwd) {
        cwd = live.cwd
      }
      if (!cwd) {
        cwd = resolveWorkspaceCwd(this.ctx, sid, live, live.header?.parentSession)
      }
      if (!cwd) {
        const wd = getService('workingDirectory')
        if (typeof wd?.get === 'function') {
          try {
            const fallbackDir = wd.get(live)
            if (typeof fallbackDir === 'string' && fallbackDir) cwd = fallbackDir
          } catch {}
        }
      }
      const headerConfig = extractModelConfig(reqHeader?.config)
        ?? extractModelConfig(projValues?.modelSelection)
        ?? extractModelConfig(live.header?.config)
      return { live, cwd, headerConfig, readEvents: null }
    }

    const query = getService('sessionQuery')
    if (typeof query?.read === 'function') {
      let cwd = ''
      let headerConfig = null
      let parentSession = ''
      if (typeof query.list === 'function') {
        try {
          const list = await query.list()
          const entry = Array.isArray(list) ? list.find(item => item?.id === sid || item?.sessionId === sid) : null
          if (typeof entry?.cwd === 'string' && entry.cwd) cwd = entry.cwd
          if (typeof entry?.parentSession === 'string' && entry.parentSession) parentSession = entry.parentSession
          headerConfig = extractModelConfig(entry?.config ?? entry?.modelSelection)
        } catch {}
      }
      if (!cwd) cwd = resolveWorkspaceCwd(this.ctx, sid, null, parentSession)
      return {
        live: null,
        cwd,
        headerConfig,
        readEvents: () => query.read(sid),
      }
    }

    return {
      live: null,
      cwd: resolveWorkspaceCwd(this.ctx, sid),
      headerConfig: null,
      readEvents: null,
    }
  }

  async resolveRoute(sessionId, signal, cachedMeta = null, cachedSnap = null) {
    await this.ensureHydrated()
    const llm = this.ctx.llm
    const providers = getProviderRegistry(llm)
    const getService = typeof this.ctx?.get === 'function' ? key => this.ctx.get(key) : () => undefined

    const tryResolve = async (candidate, { fastReasoning = false } = {}) => {
      signal?.throwIfAborted()
      if (!candidate || !candidate.provider || !candidate.model) return null
      if (!isCompletionProvider(llm, candidate.provider)) return null
      if (fastReasoning && typeof llm.prepareCall === 'function') {
        try {
          const prepared = await llm.prepareCall(
            { provider: candidate.provider, model: candidate.model },
            signal,
            selectFastReasoning,
          )
          if (prepared?.config && isCompletionProvider(llm, prepared.config.provider)) return prepared.config
        } catch {}
      }
      if (typeof llm.resolveCallConfig !== 'function') {
        if (fastReasoning) {
          const { reasoningEffort: _drop, ...rest } = candidate
          return rest
        }
        return candidate
      }
      const nextCandidate = fastReasoning
        ? { provider: candidate.provider, model: candidate.model }
        : candidate
      try {
        const resolved = await llm.resolveCallConfig(nextCandidate, signal)
        if (resolved && isCompletionProvider(llm, resolved.provider)) return resolved
      } catch {
        if (nextCandidate.reasoningEffort) {
          try {
            const resolved = await llm.resolveCallConfig({ provider: candidate.provider, model: candidate.model }, signal)
            if (resolved && isCompletionProvider(llm, resolved.provider)) return resolved
          } catch {}
        }
        return null
      }
      return null
    }

    let sawAcpOrigin = false

    // 1. Explicit user optimizer model setting (highest priority, backwards compatible)
    if (this.settings.provider && this.settings.model) {
      if (isAcpProvider(this.settings.provider)) {
        sawAcpOrigin = true
      } else {
        if (providers.size > 0 && !providers.has(this.settings.provider)) {
          throw new Error('The configured optimizer model provider is unavailable. Choose another model in settings.')
        }
        const explicit = await tryResolve(
          {
            provider: this.settings.provider,
            model: this.settings.model,
            ...(this.settings.reasoningEffort ? { reasoningEffort: this.settings.reasoningEffort } : {}),
          },
          { fastReasoning: !this.settings.reasoningEffort },
        )
        if (!explicit) {
          throw new Error('The configured optimizer model could not be resolved. Check your model settings.')
        }
        return explicit
      }
    }

    // 2. Host packages/llm/auxiliary-model lightweight fast model (preferred default)
    const aux = getService('auxiliaryModel')
    try {
      const auxModel = typeof aux?.config?.model?.get === 'function' ? aux.config.model.get() : undefined
      const auxEffort = typeof aux?.config?.reasoningEffort?.get === 'function' ? aux.config.reasoningEffort.get() : undefined
      if (auxModel && typeof auxModel === 'object' && auxModel.provider && auxModel.model) {
        const fromAux = await tryResolve(
          {
            provider: auxModel.provider,
            model: auxModel.model,
            ...(typeof auxEffort === 'string' && auxEffort ? { reasoningEffort: auxEffort } : {}),
          },
          { fastReasoning: !auxEffort },
        )
        if (fromAux) return fromAux
      }
    } catch {}

    const configEditor = getService('configEditor')
    if (typeof configEditor?.entries === 'function') {
      try {
        const auxEntry = configEditor.entries().find(entry =>
          entry?.options?.name === '@deepseek-ai/dsh-auxiliary-model' && !entry?.options?.disabled)
        const auxModel = auxEntry?.fiber?.effectiveConfig?.model
        const auxEffort = typeof auxEntry?.fiber?.effectiveConfig?.reasoningEffort === 'string'
          ? auxEntry.fiber.effectiveConfig.reasoningEffort
          : ''
        if (auxModel && typeof auxModel === 'object' && auxModel.provider && auxModel.model) {
          const fromAuxEntry = await tryResolve(
            {
              provider: auxModel.provider,
              model: auxModel.model,
              ...(auxEffort ? { reasoningEffort: auxEffort } : {}),
            },
            { fastReasoning: !auxEffort },
          )
          if (fromAuxEntry) return fromAuxEntry
        }
      } catch {}
    }

    let catalog = null
    const modelController = getService('modelController')
    if (typeof modelController?.catalog === 'function') {
      try {
        catalog = await modelController.catalog()
      } catch {}
    }
    if (catalog?.auxiliaryAutomatic && typeof catalog.auxiliaryAutomatic === 'object') {
      const fromAuto = await tryResolve(catalog.auxiliaryAutomatic, { fastReasoning: true })
      if (fromAuto) return fromAuto
    }
    if (typeof aux?.previewAutomatic === 'function' && Array.isArray(catalog?.groups)) {
      try {
        const listings = new Map(catalog.groups.map(group => [group.id, group.models ?? []]))
        const preview = aux.previewAutomatic(listings)
        if (preview && typeof preview === 'object') {
          const fromPreview = await tryResolve(preview, { fastReasoning: true })
          if (fromPreview) return fromPreview
        }
      } catch {}
    }
    if (Array.isArray(aux?.config?.candidates) && typeof llm?.isModelInCatalog === 'function') {
      for (const candidate of aux.config.candidates) {
        if (!candidate?.provider || !candidate?.model || !isCompletionProvider(llm, candidate.provider)) continue
        try {
          if (await llm.isModelInCatalog(candidate.provider, candidate.model)) {
            const fromCandidate = await tryResolve(candidate, { fastReasoning: true })
            if (fromCandidate) return fromCandidate
          }
        } catch {}
      }
    }

    // 3. Active session model fallback (with lowest/fast reasoning effort)
    const sessionMeta = cachedMeta ?? await this.readSessionMeta(sessionId)
    if (sessionMeta.headerConfig) {
      if (isAcpProvider(sessionMeta.headerConfig.provider)) sawAcpOrigin = true
      const fromLive = await tryResolve(sessionMeta.headerConfig, { fastReasoning: true })
      if (fromLive) return fromLive
    }

    if (cachedSnap || sessionMeta.readEvents) {
      try {
        const snap = cachedSnap ?? await sessionMeta.readEvents()
        const evRoute = routeFromEvents(snap?.events)
        if (isAcpProvider(evRoute?.provider)) sawAcpOrigin = true
        const fromEvents = await tryResolve(evRoute, { fastReasoning: true })
        if (fromEvents) return fromEvents
      } catch {}
    }

    // 4. Generic host defaults & completion catalog fallback
    if (catalog?.default && typeof catalog.default === 'object') {
      const fromCatalogDefault = await tryResolve(catalog.default, { fastReasoning: true })
      if (fromCatalogDefault) return fromCatalogDefault
    }

    const defaultModel = getService('agentDefaultModel')
    if (typeof defaultModel?.currentSelection === 'function') {
      try {
        const sel = await defaultModel.currentSelection()
        const fromDefault = await tryResolve(sel, { fastReasoning: true })
        if (fromDefault) return fromDefault
      } catch {}
    }

    for (const group of catalog?.groups ?? []) {
      if (!isCompletionProvider(llm, group?.id)) continue
      for (const item of group?.models ?? []) {
        const picked = await tryResolve({ provider: group.id, model: item.id }, { fastReasoning: true })
        if (picked) return picked
      }
    }

    if (typeof llm?.listModels === 'function') {
      for (const providerId of providers.keys()) {
        if (!isCompletionProvider(llm, providerId)) continue
        try {
          const models = await llm.listModels(providerId, signal)
          for (const item of Array.isArray(models) ? models : []) {
            const picked = await tryResolve({ provider: providerId, model: item?.id }, { fastReasoning: true })
            if (picked) return picked
          }
        } catch {}
      }
    }

    if (sawAcpOrigin) {
      throw new Error('No native completion model is available for Prompt Optimizer while using an ACP session. Configure a native provider or choose a model in Prompt Optimizer settings.')
    }
    throw new Error('No available model found. Configure a provider or choose a model in Prompt Optimizer settings.')
  }

  async extractContext(sessionId, includeContext, cachedMeta = null, cachedSnap = null) {
    const sessionMeta = cachedMeta ?? await this.readSessionMeta(sessionId)
    const cwd = sessionMeta.cwd || ''
    const workspaceName = cwd ? basename(cwd) : ''
    if (!includeContext || !sessionId) return { turns: [], workspaceName, cwd }
    if (sessionMeta.live) {
      let messages = []
      try { messages = sessionMeta.live.deriveMessages?.() ?? [] } catch {}
      return { turns: collectTurnsFromMessages(messages), workspaceName, cwd }
    }
    if (cachedSnap || sessionMeta.readEvents) {
      try {
        const snap = cachedSnap ?? await sessionMeta.readEvents()
        return { turns: collectTurnsFromEvents(snap?.events), workspaceName, cwd }
      } catch {}
    }
    return { turns: [], workspaceName, cwd }
  }

  async getState(op) {
    await this.ensureHydrated()
    const includeCatalog = Boolean(op?.includeCatalog)
    let groups = []
    let failures = []
    if (includeCatalog) {
      const modelController = typeof this.ctx?.get === 'function' ? this.ctx.get('modelController') : null
      if (typeof modelController?.catalog === 'function') {
        try {
          const cat = await modelController.catalog()
          groups = Array.isArray(cat?.groups)
            ? cat.groups.filter(group => isCompletionProvider(this.ctx.llm, group?.id))
            : []
          failures = Array.isArray(cat?.failures) ? cat.failures : []
        } catch {}
      }
    }
    return {
      settings: this.settings,
      modes: listModes(this.settings),
      groups,
      failures,
      canSave: true,
    }
  }

  async saveSettings(op, signal) {
    await this.ensureHydrated()
    const next = normalizeSettings(op?.settings ?? op)
    if (Boolean(next.provider) !== Boolean(next.model)) {
      throw new Error('Select both a provider and a model, or clear both to use the default lightweight model.')
    }
    if (next.provider && next.model) {
      if (isAcpProvider(next.provider)) {
        throw new Error('ACP routes are conversation execution engines and cannot be selected as an optimizer model.')
      }
      const modelController = typeof this.ctx?.get === 'function' ? this.ctx.get('modelController') : null
      if (typeof modelController?.catalog === 'function') {
        const { groups } = await modelController.catalog()
        const selected = groups?.find(g => g.id === next.provider)?.models?.find(m => m.id === next.model)
        if (!selected) {
          throw new Error('The selected model is unavailable. Refresh the model list.')
        }
        if (next.reasoningEffort && !selected.reasoning?.efforts?.some(e => e.id === next.reasoningEffort)) {
          throw new Error('Unsupported reasoning effort for this model.')
        }
      }
    }
    signal?.throwIfAborted()
    const run = this.saveQueue.then(async () => {
      const entry = this.ctx.fiber?.entry
      const editor = typeof this.ctx?.get === 'function' ? this.ctx.get('configEditor') : null
      let persistedInProfile = false
      if (entry !== undefined && typeof editor?.edit === 'function') {
        try {
          await editor.edit(entry, current => ({ ...current, ...next }))
          persistedInProfile = true
        } catch {}
      }
      if (!persistedInProfile) {
        await writeFallbackSettings(next)
      }
      this.settings = next
      return {
        settings: this.settings,
        modes: listModes(this.settings),
        persistedInProfile,
      }
    })
    this.saveQueue = run.catch(() => {})
    return run
  }

  async optimize(op, signal, emit = () => {}) {
    await this.ensureHydrated()
    const draft = typeof op?.draft === 'string' ? op.draft : ''
    if (!draft.trim()) throw new Error('Enter a prompt draft before optimizing.')
    if (draft.length > MAX_DRAFT_CHARS) {
      throw new Error(`Draft is too long (maximum ${MAX_DRAFT_CHARS} characters).`)
    }
    const refineInstruction = typeof op?.refineInstruction === 'string' ? op.refineInstruction.trim() : ''
    if (refineInstruction.length > MAX_REFINE_CHARS) {
      throw new Error(`Refinement instruction is too long (maximum ${MAX_REFINE_CHARS} characters).`)
    }
    const previousResult = typeof op?.previousResult === 'string' ? op.previousResult.slice(0, MAX_DRAFT_CHARS) : ''
    const sessionId = typeof op?.sessionId === 'string' ? op.sessionId : ''
    const selectionOnly = Boolean(op?.selectionOnly)
    const includeContext = typeof op?.includeContext === 'boolean' ? op.includeContext : this.settings.includeContext
    const mode = findMode(this.settings, op?.modeId)

    const llmSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(LLM_TIMEOUT_MS)])
      : AbortSignal.timeout(LLM_TIMEOUT_MS)

    const sessionMeta = await this.readSessionMeta(sessionId)
    const needColdSnap = !sessionMeta.live && Boolean(sessionMeta.readEvents)
      && (includeContext || (!this.settings.provider && !sessionMeta.headerConfig))
    const coldSnap = needColdSnap ? await sessionMeta.readEvents().catch(() => null) : null

    const [route, contextData] = await Promise.all([
      this.resolveRoute(sessionId, llmSignal, sessionMeta, coldSnap),
      this.extractContext(sessionId, includeContext, sessionMeta, coldSnap),
    ])

    llmSignal.throwIfAborted()

    const contextUsed = contextData.turns.length > 0
    const routeMeta = {
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
    }

    emit({
      type: 'meta',
      modeId: mode.id,
      route: routeMeta,
      contextUsed,
    })

    const built = buildOptimizationMessages({
      mode,
      draft,
      selectionOnly,
      contextTurns: contextData.turns,
      workspaceName: contextData.workspaceName,
      cwd: contextData.cwd,
      previousResult,
      refineInstruction,
    })

    const stepRes = await runSingleLlmStep(
      this.ctx.llm,
      {
        ...route,
        system: built.system,
        messages: built.messages,
        maxTokens: 2048,
        purpose: PROMPT_OPTIMIZER_PURPOSE,
      },
      llmSignal,
      preview => emit({ type: 'preview', text: preview }),
    )

    const parsed = parseOptimizeOutput(stepRes.textOutput, draft)
    if (!parsed.optimizedPrompt) {
      throw new Error('The model returned an empty prompt. Try again or check your model settings.')
    }

    return {
      ...parsed,
      modeId: mode.id,
      route: routeMeta,
      contextUsed,
    }
  }
}

export function apply(ctx, config) {
  const service = new PromptOptimizerService(ctx, config)
  const lifetime = new AbortController()
  const active = new Set()

  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled(active)
  }, 'prompt-optimizer: lifecycle')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OP_PATH,
    handler: async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        res.writeHead(peer === undefined ? 401 : 403)
        res.end()
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      const controller = new AbortController()
      const abort = () => { if (!res.writableEnded) controller.abort() }
      res.on('close', abort)
      const send = payload => {
        if (!res.destroyed && !res.writableEnded) {
          res.write(`${JSON.stringify(payload)}\n`)
        }
      }

      try {
        const body = await readJsonBody(req)
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-accel-buffering': 'no',
        })
        let value
        if (body.action === 'save_settings') {
          value = await service.saveSettings(body, controller.signal)
        } else {
          const signal = AbortSignal.any([controller.signal, lifetime.signal])
          const task = body.action === 'get_state'
            ? service.getState(body)
            : body.action === 'optimize'
              ? service.optimize(body, signal, send)
              : Promise.reject(new Error(`Unsupported action: ${String(body.action ?? '')}`))
          active.add(task)
          task.finally(() => active.delete(task)).catch(() => {})
          value = await task
        }
        send({ type: 'done', value })
      } catch (error) {
        if (error?.name === 'AbortError') return
        if (!res.headersSent) {
          res.writeHead(400, {
            'content-type': 'application/x-ndjson; charset=utf-8',
            'cache-control': 'no-store',
          })
        }
        send({ type: 'error', message: error?.message ?? String(error) })
      } finally {
        res.off('close', abort)
        if (!res.writableEnded) res.end()
      }
    },
  }), 'prompt-optimizer: owner HTTP operations')
}
