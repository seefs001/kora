import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path'

export const name = 'message-actions'
export const inject = ['storageDomain', 'sessionQuery', 'llm', 'webServer', 'connection', 'tools', 'modelController']
export const OP_PATH = '/message-actions/op'
export const MESSAGE_ACTIONS_PURPOSE = 'message-actions'
const MAX_RESULTS = 200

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

function sanitizeRoute(raw) {
  if (!raw || typeof raw !== 'object') return null
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!provider || !model) return null
  const reasoningEffort = typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort.trim() : ''
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

export const WAIT_WHAT_PROMPT = [
  'Restate the original reply in plain human language, like one colleague talking to another. Cut the jargon and make the logic easy to follow on the first read.',
  '',
  'Lead with the main point, then fill in the missing premise and show how the pieces connect. Keep real symbol, file, and command names from the source, and explain unfamiliar terms plainly.',
  'Use short, direct sentences. Skip framing labels, metaphors, em dashes, "not X, but Y" phrasing, and chatbot wrappers. Work only from the supplied text and say plainly if context is missing.',
  "Respond in the original reply's language. Output only the explanation.",
  '',
  'Previous user message (context only):',
  '{{user}}',
  '',
  'Original reply to explain:',
  '{{message}}',
].join('\n')

function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${label}: expected 1–${max} characters`)
  return value
}

const validator = parse => ({
  parse,
  safeParse(value) {
    try { return { success: true, data: parse(value) } } catch (error) { return { success: false, error } }
  },
})
const resultSchema = validator(value => {
  for (const key of ['key', 'sessionId', 'messageId', 'provider', 'model', 'text', 'prompt', 'routeKey']) text(value?.[key], key, 2_000_000)
  if (!Number.isFinite(value.createdAt)) throw new Error('Invalid result timestamp')
  return value
})
export const DOMAIN_SPEC = {
  name: 'message_actions', version: 1, layout: 'per-record',
  tables: { results: { valueSchema: resultSchema } },
}

const blocksText = content => (content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n\n')
const SURFACE_TYPES = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result'])
const isReplaceSurfaceOp = event => event?.surfaceOp !== undefined && event.surfaceOp !== 'append'
const isUserOriginMessage = event => event?.type === 'user/message' && event.data?.source?.kind === 'user'

function buildAssistantSource(event, user, config = {}) {
  if (event.data.interrupted) throw new Error('The reply was interrupted; select a completed reply')
  const message = event.data.message
  const messageText = blocksText(message.content)
  if (!messageText.trim()) throw new Error('This reply has no text to process')
  const { provider, model } = message.source
  const sameRoute = provider === config.provider && model === config.model
  return {
    message: messageText,
    user,
    route: { provider, model, ...(sameRoute && config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}) },
  }
}

export function sourceOf(events, messageId) {
  const list = Array.isArray(events) ? events : []
  const configAtEvent = new WeakMap()
  const surface = []
  const revisionsById = new Map()
  let activeConfig = {}

  for (const event of list) {
    if (!event || typeof event !== 'object') continue
    if (event.type === 'request/header') {
      activeConfig = event.data?.header?.config ?? {}
      continue
    }
    if (event.type === 'assistant/message') {
      configAtEvent.set(event, activeConfig)
    }
    if (!SURFACE_TYPES.has(event.type)) continue

    if (isReplaceSurfaceOp(event)) {
      const startSeq = event.surfaceOp?.startSeq
      const endSeq = event.surfaceOp?.endSeq
      let replaced = false
      if (typeof startSeq === 'number' && typeof endSeq === 'number') {
        const startIdx = surface.findIndex(item => item.seq === startSeq)
        const endIdx = surface.findIndex(item => item.seq === endSeq)
        if (startIdx >= 0 && endIdx >= startIdx) {
          surface.splice(startIdx, endIdx - startIdx + 1, event)
          replaced = true
        }
      }
      if (isUserOriginMessage(event)) {
        const msgId = typeof event.data?.id === 'string' && event.data.id ? event.data.id : ''
        if (msgId) {
          revisionsById.set(msgId, blocksText(event.data.content))
          if (!replaced) {
            const idx = surface.findIndex(item => isUserOriginMessage(item) && item.data?.id === msgId)
            if (idx >= 0) {
              surface[idx] = event
              replaced = true
            }
          }
        }
      }
      if (!replaced) surface.push(event)
      continue
    }

    surface.push(event)
  }

  let user = ''
  for (const event of surface) {
    if (isUserOriginMessage(event)) {
      const msgId = typeof event.data?.id === 'string' && event.data.id ? event.data.id : ''
      user = (msgId && revisionsById.has(msgId)) ? revisionsById.get(msgId) : blocksText(event.data.content)
      continue
    }
    if (event.type !== 'assistant/message' || event.data?.message?.id !== messageId) continue
    return buildAssistantSource(event, user, configAtEvent.get(event) ?? {})
  }

  user = ''
  for (const event of list) {
    if (!event || typeof event !== 'object') continue
    if (isUserOriginMessage(event)) {
      const msgId = typeof event.data?.id === 'string' && event.data.id ? event.data.id : ''
      user = (msgId && revisionsById.has(msgId)) ? revisionsById.get(msgId) : blocksText(event.data.content)
      continue
    }
    if (event.type !== 'assistant/message' || event.data?.message?.id !== messageId) continue
    return buildAssistantSource(event, user, configAtEvent.get(event) ?? {})
  }

  throw new Error('The selected reply no longer exists in this session')
}

function sourcePreview(message) {
  return message.trim().replace(/\s+/g, ' ').replace(/^(.{100}).+$/u, '$1…')
}

export function renderPrompt(source) {
  return WAIT_WHAT_PROMPT.replace(/\{\{(message|user)\}\}/g, (_, key) => source[key])
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const settingsOf = config => ({
  provider: config?.provider?.trim() || '',
  model: config?.model?.trim() || '',
  reasoningEffort: config?.reasoningEffort?.trim() || '',
})
const keyOf = (sessionId, messageId, source) => hash([1, sessionId, messageId, source.message, source.user, source.route, WAIT_WHAT_PROMPT])
const roWriteQueues = new Map()

function getDshHomeDir() {
  const custom = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return custom ? resolvePath(custom) : join(homedir(), '.dsh')
}

function safeSegment(raw, fallback = 'unknown') {
  const cleaned = String(raw ?? '').trim().replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 120)
  return cleaned || fallback
}

function isWithinDir(root, target) {
  if (typeof root !== 'string' || typeof target !== 'string' || root.includes('\0') || target.includes('\0')) return false
  const rel = relative(resolvePath(root), resolvePath(target))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

async function writeRoAtomic(targetPath, content) {
  const abs = resolvePath(targetPath)
  const dir = dirname(abs)
  await mkdir(dir, { recursive: true })
  const digest = createHash('sha256').update(content).digest('hex')
  try {
    const prev = await readFile(abs, 'utf8')
    if (createHash('sha256').update(prev).digest('hex') === digest) return
  } catch {}
  const tmp = join(dir, `.${basename(abs)}.tmp.${process.pid}.${randomBytes(3).toString('hex')}`)
  try {
    await writeFile(tmp, content, { encoding: 'utf8', mode: 0o444 })
    if (process.platform === 'win32') await chmod(abs, 0o644).catch(() => {})
    await rename(tmp, abs)
    await chmod(abs, 0o444).catch(() => {})
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

function enqueueExport(key, task) {
  const prev = roWriteQueues.get(key) ?? Promise.resolve()
  const run = prev.then(task, task)
  const settled = run.catch(() => {})
  roWriteQueues.set(key, settled)
  settled.finally(() => {
    if (roWriteQueues.get(key) === settled) roWriteQueues.delete(key)
  })
  return run
}

function formatExplanationMarkdown(result) {
  const createdIso = Number.isFinite(result.createdAt) ? new Date(result.createdAt).toISOString() : ''
  const lines = [
    '---',
    `sessionId: ${JSON.stringify(result.sessionId)}`,
    `messageId: ${JSON.stringify(result.messageId)}`,
    `cacheKey: ${JSON.stringify(result.key)}`,
    `provider: ${JSON.stringify(result.provider)}`,
    `model: ${JSON.stringify(result.model)}`,
    ...(typeof result.reasoningEffort === 'string' && result.reasoningEffort !== ''
      ? [`reasoningEffort: ${JSON.stringify(result.reasoningEffort)}`]
      : []),
    `createdAt: ${JSON.stringify(createdIso)}`,
    '---',
    '',
    String(result.text ?? '').trimEnd(),
    '',
  ]
  return lines.join('\n')
}

async function exportExplanationView(result) {
  if (!result || typeof result !== 'object') return undefined
  const runRoot = join(getDshHomeDir(), 'run')
  const safeSid = safeSegment(result.sessionId)
  const safeMid = safeSegment(result.messageId)
  const hash8 = safeSegment(String(result.key ?? '').slice(0, 8), '00000000')
  const targetPath = join(runRoot, safeSid, 'view', 'explanations', `${safeMid}-${hash8}.md`)
  if (!isWithinDir(runRoot, targetPath)) return undefined
  const markdown = formatExplanationMarkdown(result)
  return await enqueueExport(targetPath, async () => {
    await writeRoAtomic(targetPath, markdown)
    return targetPath
  }).catch(() => undefined)
}

export class MessageActions {
  constructor(ctx, domain, config, createdAtByKey = new Map(), metaLoaded = false) {
    this.settings = settingsOf(config)
    this.ctx = ctx
    this.domain = domain
    this.pending = new Set()
    this.tail = Promise.resolve()
    this.createdAtByKey = createdAtByKey
    this.metaLoaded = metaLoaded
  }

  mutate(fn) {
    const result = this.tail.then(fn)
    this.tail = result.catch(() => {})
    return result
  }

  async getSettings() {
    const { groups, failures } = await this.ctx.modelController.catalog()
    const completionGroups = Array.isArray(groups)
      ? groups.filter(group => isCompletionProvider(this.ctx.llm, group?.id))
      : []
    return { settings: this.settings, groups: completionGroups, failures }
  }

  async saveSettings(op, signal) {
    if (typeof op.provider !== 'string' || typeof op.model !== 'string') throw new Error('provider and model are required; use empty strings to follow the original reply')
    const settings = settingsOf(op)
    const { provider, model, reasoningEffort } = settings
    if (Boolean(provider) !== Boolean(model)) throw new Error('Select both a provider and a model')
    if (!provider && reasoningEffort) throw new Error('Original replies use their own reasoning effort')
    if (provider) {
      if (isAcpProvider(provider)) throw new Error('ACP routes are conversation execution engines and cannot be selected for Wait, what?')
      const { groups } = await this.ctx.modelController.catalog()
      const selected = groups.find(g => g.id === provider)?.models.find(m => m.id === model)
      if (!selected) throw new Error('The selected model is unavailable; refresh the model list')
      if (reasoningEffort && !selected.reasoning?.efforts.some(e => e.id === reasoningEffort)) throw new Error('Unsupported reasoning effort for this model')
    }
    const entry = this.ctx.fiber.entry
    const editor = this.ctx.get('configEditor')
    if (entry === undefined || editor === undefined) throw new Error('Configuration cannot be saved in this profile')
    signal?.throwIfAborted()
    await editor.edit(entry, current => ({ ...current, ...settings }))
    return { settings }
  }

  async tryResolveCompletionRoute(candidate, signal) {
    signal?.throwIfAborted()
    const clean = sanitizeRoute(candidate)
    if (!clean || !isCompletionProvider(this.ctx.llm, clean.provider)) return null
    if (typeof this.ctx.llm?.resolveCallConfig !== 'function') return clean
    try {
      const resolved = await this.ctx.llm.resolveCallConfig(clean, signal)
      const checked = sanitizeRoute(resolved)
      if (checked && isCompletionProvider(this.ctx.llm, checked.provider)) return checked
    } catch {
      if (clean.reasoningEffort) {
        try {
          const resolved = await this.ctx.llm.resolveCallConfig({ provider: clean.provider, model: clean.model }, signal)
          const checked = sanitizeRoute(resolved)
          if (checked && isCompletionProvider(this.ctx.llm, checked.provider)) return checked
        } catch {}
      }
    }
    return null
  }

  async resolveAuxiliaryCompletionRoute(signal) {
    const getService = typeof this.ctx?.get === 'function' ? key => this.ctx.get(key) : () => undefined
    const aux = getService('auxiliaryModel')

    // 1. Live AuxiliaryModel explicit selection (when not 'automatic')
    try {
      const auxModel = typeof aux?.config?.model?.get === 'function' ? aux.config.model.get() : undefined
      const auxEffort = typeof aux?.config?.reasoningEffort?.get === 'function' ? aux.config.reasoningEffort.get() : undefined
      if (auxModel && typeof auxModel === 'object' && auxModel.provider && auxModel.model) {
        const picked = await this.tryResolveCompletionRoute({
          provider: auxModel.provider,
          model: auxModel.model,
          ...(typeof auxEffort === 'string' && auxEffort ? { reasoningEffort: auxEffort } : {}),
        }, signal)
        if (picked) return picked
      }
    } catch {}

    // 2. Host @deepseek-ai/dsh-auxiliary-model entry via configEditor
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
          const picked = await this.tryResolveCompletionRoute({
            provider: auxModel.provider,
            model: auxModel.model,
            ...(auxEffort ? { reasoningEffort: auxEffort } : {}),
          }, signal)
          if (picked) return picked
        }
      } catch {}
    }

    // 3. Model catalog (auxiliaryAutomatic / previewAutomatic / default / native groups)
    let catalog = null
    if (typeof this.ctx.modelController?.catalog === 'function') {
      try {
        catalog = await this.ctx.modelController.catalog()
      } catch {}
    }
    if (catalog?.auxiliaryAutomatic && typeof catalog.auxiliaryAutomatic === 'object') {
      const picked = await this.tryResolveCompletionRoute(catalog.auxiliaryAutomatic, signal)
      if (picked) return picked
    }
    if (typeof aux?.previewAutomatic === 'function' && Array.isArray(catalog?.groups)) {
      try {
        const listings = new Map(catalog.groups.map(group => [group.id, group.models ?? []]))
        const preview = aux.previewAutomatic(listings)
        if (preview && typeof preview === 'object') {
          const picked = await this.tryResolveCompletionRoute(preview, signal)
          if (picked) return picked
        }
      } catch {}
    }
    if (Array.isArray(aux?.config?.candidates) && typeof this.ctx.llm?.isModelInCatalog === 'function') {
      for (const candidate of aux.config.candidates) {
        if (!candidate?.provider || !candidate?.model || !isCompletionProvider(this.ctx.llm, candidate.provider)) continue
        try {
          if (await this.ctx.llm.isModelInCatalog(candidate.provider, candidate.model)) {
            const picked = await this.tryResolveCompletionRoute(candidate, signal)
            if (picked) return picked
          }
        } catch {}
      }
    }
    if (catalog?.default && typeof catalog.default === 'object') {
      const picked = await this.tryResolveCompletionRoute(catalog.default, signal)
      if (picked) return picked
    }

    // 4. Default agent model if native completion
    const defaultModel = getService('agentDefaultModel')
    if (typeof defaultModel?.currentSelection === 'function') {
      try {
        const picked = await this.tryResolveCompletionRoute(await defaultModel.currentSelection(), signal)
        if (picked) return picked
      } catch {}
    }

    // 5. First resolvable native model in catalog groups
    for (const group of catalog?.groups ?? []) {
      if (!isCompletionProvider(this.ctx.llm, group?.id)) continue
      for (const item of group?.models ?? []) {
        const picked = await this.tryResolveCompletionRoute({ provider: group.id, model: item?.id }, signal)
        if (picked) return picked
      }
    }

    // 6. Direct llm provider/model enumeration
    if (typeof this.ctx.llm?.listModels === 'function') {
      for (const providerId of getProviderRegistry(this.ctx.llm).keys()) {
        if (!isCompletionProvider(this.ctx.llm, providerId)) continue
        try {
          const models = await this.ctx.llm.listModels(providerId, signal)
          for (const item of Array.isArray(models) ? models : []) {
            const picked = await this.tryResolveCompletionRoute({ provider: providerId, model: item?.id }, signal)
            if (picked) return picked
          }
        } catch {}
      }
    }

    return null
  }

  async source(sessionId, messageId, signal) {
    text(sessionId, 'sessionId', 200)
    text(messageId, 'messageId', 200)
    signal?.throwIfAborted()
    const source = sourceOf((await this.ctx.sessionQuery.readSession(sessionId)).events, messageId)
    const { provider, model, reasoningEffort } = this.settings
    const registered = getProviderRegistry(this.ctx.llm)
    if (provider) {
      if (!registered.has(provider)) throw new Error('The configured Wait, what? provider is unavailable; choose another model in settings')
      if (isCompletionProvider(this.ctx.llm, provider)) {
        source.route = await this.ctx.llm.resolveCallConfig({ provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }, signal)
        return source
      }
      const fallback = await this.resolveAuxiliaryCompletionRoute(signal)
      if (!fallback) throw new Error('No native completion model is available for Wait, what? while using an ACP route. Configure a native provider or choose a model in settings.')
      source.route = fallback
      return source
    }

    const fromAcp = isAcpProvider(source.route?.provider) || !isCompletionProvider(this.ctx.llm, source.route?.provider)
    if (!fromAcp) {
      const resolved = await this.tryResolveCompletionRoute(source.route, signal)
      if (resolved) {
        source.route = resolved
        return source
      }
    }

    const fallback = await this.resolveAuxiliaryCompletionRoute(signal)
    if (fallback) {
      source.route = fallback
      return source
    }
    if (fromAcp) {
      throw new Error('No native completion model is available for Wait, what? while using an ACP session. Configure a native provider or choose a model in settings.')
    }
    source.route = await this.ctx.llm.resolveCallConfig(source.route, signal)
    return source
  }

  async run(op, sessionId, signal, onText = () => {}) {
    signal?.throwIfAborted()
    switch (op?.action) {
      case 'get_settings': return this.getSettings()
      case 'save_settings': return this.saveSettings(op, signal)
      case 'inspect': {
        const source = await this.source(sessionId, op.messageId, signal)
        const cached = this.domain.table('results').get(keyOf(sessionId, op.messageId, source)) ?? null
        const cachePath = cached ? await exportExplanationView(cached) : undefined
        return { source, sourcePreview: sourcePreview(source.message), result: cached, cached: Boolean(cached), ...(cachePath ? { cachePath } : {}) }
      }
      case 'generate': {
        const prompt = WAIT_WHAT_PROMPT
        const source = await this.source(sessionId, op.messageId, signal)
        const routeKey = hash(source.route)
        const key = keyOf(sessionId, op.messageId, source)
        const table = this.domain.table('results')
        const cached = table.get(key)
        if (cached && !op.force) {
          const cachePath = await exportExplanationView(cached)
          return { sourcePreview: sourcePreview(source.message), result: cached, cached: true, ...(cachePath ? { cachePath } : {}) }
        }
        if (this.pending.has(key)) throw new Error('This explanation is already generating; try again when they finish')
        this.pending.add(key)
        try {
          const blocks = new Map()
          let finish
          for await (const chunk of this.ctx.llm.stream({
            ...source.route,
            messages: [{ role: 'user', content: [{ type: 'text', text: renderPrompt(source) }] }],
            purpose: MESSAGE_ACTIONS_PURPOSE, signal,
          })) {
            signal?.throwIfAborted()
            if (chunk.type === 'text-delta') {
              blocks.set(chunk.index, (blocks.get(chunk.index) ?? '') + chunk.text)
              onText(chunk.text)
            } else if (chunk.type === 'block-end' && chunk.block.type === 'text') blocks.set(chunk.index, chunk.block.text)
            else if (chunk.type === 'finish') finish = chunk.reason
          }
          signal?.throwIfAborted()
          if (finish?.kind !== 'stop') throw new Error(finish?.failure?.message ?? `Generation did not complete (${finish?.kind ?? 'missing finish'})`)
          const output = [...blocks.entries()].toSorted((a, b) => a[0] - b[0]).map(([, v]) => v).join('\n\n')
          if (!output.trim()) throw new Error('The model returned no text')
          const result = { key, routeKey, sessionId, messageId: op.messageId, prompt, ...source.route, text: output, createdAt: Date.now() }
          await this.mutate(async () => {
            signal?.throwIfAborted()
            await table.put(key, result)
            this.createdAtByKey.set(key, result.createdAt)
            if (table.size > MAX_RESULTS || this.createdAtByKey.size > MAX_RESULTS) {
              if (!this.metaLoaded) {
                this.metaLoaded = true
                for (const [id, rec] of table.entries()) {
                  this.createdAtByKey.set(id, rec.createdAt)
                }
              }
              if (this.createdAtByKey.size > MAX_RESULTS) {
                const stale = [...this.createdAtByKey.entries()]
                  .filter(([id]) => id !== key)
                  .toSorted((a, b) => a[1] - b[1])
                  .slice(0, Math.max(0, this.createdAtByKey.size - MAX_RESULTS))
                  .map(([id]) => id)
                if (stale.length > 0) {
                  await table.deleteMany(stale)
                  for (const id of stale) this.createdAtByKey.delete(id)
                }
              }
            }
          })
          const cachePath = await exportExplanationView(result)
          return { sourcePreview: sourcePreview(source.message), result, cached: false, ...(cachePath ? { cachePath } : {}) }
        } finally { this.pending.delete(key) }
      }
      default: throw new Error('Unknown message action')
    }
  }
}

async function readBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.byteLength
    if (bytes > 256 * 1024) throw new Error('Request body is too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function openDomain(ctx, onRecordLoaded) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.storageDomain.open(DOMAIN_SPEC, {
        maxCachedRecords: Math.max(256, MAX_RESULTS + 32),
        ...(typeof onRecordLoaded === 'function' ? { onRecordLoaded } : {}),
      })
    } catch (error) {
      if (error?.code !== 'already-open' || attempt >= 20) throw error
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
}

export function apply(ctx, config) {
  const lifetime = new AbortController()
  const createdAtByKey = new Map()
  let metaLoaded = false
  const ready = openDomain(ctx, (tableName, key, value) => {
    if (tableName !== 'results') return
    metaLoaded = true
    createdAtByKey.set(key, value?.createdAt ?? 0)
  }).then(domain => new MessageActions(ctx, domain, config, createdAtByKey, metaLoaded))
  ready.catch(error => ctx.logger.warn(`message-actions storage: ${error.message}`))
  const tasks = new Set()
  const run = (op, sessionId, signal, onText) => {
    // external: cordis configEditor.edit reconciles this plugin; awaiting save in disposal deadlocks
    if (op?.action === 'save_settings') return ready.then(service => service.run(op, sessionId, signal, onText))
    const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
    const task = ready.then(service => service.run(op, sessionId, combined, onText))
    tasks.add(task)
    task.finally(() => tasks.delete(task)).catch(() => {})
    return task
  }
  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled(tasks)
    await ready.then(service => service.domain.close()).catch(() => {})
  }, 'message-actions: storage and requests')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: OP_PATH,
    handler: async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        res.writeHead(peer === undefined ? 401 : 403)
        res.end()
        return
      }
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); res.end(); return }
      const controller = new AbortController()
      const abort = () => { if (!res.writableEnded) controller.abort() }
      res.on('close', abort)
      const send = value => { if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(value)}\n`) }
      try {
        const body = await readBody(req)
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
        const value = await run(body, body.sessionId, controller.signal, delta => send({ type: 'delta', text: delta }))
        send({ type: 'done', value })
      } catch (error) {
        if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/x-ndjson; charset=utf-8' })
        send({ type: 'error', message: error.message })
      } finally {
        res.off('close', abort)
        res.end()
      }
    },
  }), 'message-actions: owner HTTP operations')

  ctx.effect(() => ctx.tools.register({
    name: 'message_actions',
    host: 'independent',
    description: 'Generate a cached Wait, what? explanation of one completed reply without replacing it. Fixed explanation prompt, no custom templates. Actions: get_settings; save_settings {provider,model,reasoningEffort?} (empty provider/model follows each original reply); inspect {messageId}; generate {messageId,force?}. Uses the dedicated configured model or the original reply model. Saves settings through the profile config editor; results persist on the Host. The UI does not add tool calls to the conversation; Agent calls use normal tool history.',
    parameters: { type: 'object', properties: {
      action: { type: 'string', enum: ['get_settings', 'save_settings', 'inspect', 'generate'] },
      provider: { type: 'string' }, model: { type: 'string' }, reasoningEffort: { type: 'string' }, messageId: { type: 'string' }, force: { type: 'boolean' },
    }, required: ['action'], additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    timeoutMs: 300_000,
    execute: (args, exec) => run(args, exec.agent?.id, exec.signal),
  }), 'message-actions: agent operations')
}
