export const CONTEXT_PATH = '/pi-tools/context'

const MAX_MODEL_WINDOWS = 128
const MAX_TOP_ITEMS = 8
const IMAGE_BLOCK_TOKENS = 1200
const CJK_RE = /[\u3000-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/gu
const liveModelWindows = new Map()
const liveRequestSnapshots = new Map()
const MAX_LIVE_SNAPSHOTS = 32
const TIER_ORDER = ['immutable-global', 'workspace-static', 'session-header', 'volatile-tail']
const PREFIX_USER_KINDS = new Set(['workspace-static-context', 'agent-instructions', 'skill-catalog', 'runtime-context'])

function modelKey(provider, model) {
  const p = typeof provider === 'string' ? provider.trim() : ''
  const m = typeof model === 'string' ? model.trim() : ''
  return p && m ? `${p}/${m}` : (m || p)
}

export function observePiAiRequest(request) {
  const model = request?.model
  if (model && typeof model === 'object') {
    const ctxWin = typeof model.contextWindow === 'number' && Number.isFinite(model.contextWindow) && model.contextWindow > 0
      ? model.contextWindow
      : null
    if (ctxWin) {
      const keys = [modelKey(model.provider, model.id), modelKey('', model.id)].filter(Boolean)
      for (const key of keys) {
        if (liveModelWindows.size >= MAX_MODEL_WINDOWS && !liveModelWindows.has(key)) {
          const oldest = liveModelWindows.keys().next().value
          if (oldest !== undefined) liveModelWindows.delete(oldest)
        }
        liveModelWindows.set(key, ctxWin)
      }
    }
  }
  const sessionId = typeof request?.options?.sessionId === 'string' ? request.options.sessionId : ''
  if (sessionId && request?.context) {
    if (liveRequestSnapshots.size >= MAX_LIVE_SNAPSHOTS && !liveRequestSnapshots.has(sessionId)) {
      const oldest = liveRequestSnapshots.keys().next().value
      if (oldest !== undefined) liveRequestSnapshots.delete(oldest)
    }
    const sysText = typeof request.context.systemPrompt === 'string' ? request.context.systemPrompt : ''
    const tools = Array.isArray(request.context.tools)
      ? request.context.tools.map(t => ({ name: t?.name ?? 'unknown', chars: JSON.stringify(t ?? {}).length }))
      : []
    liveRequestSnapshots.set(sessionId, {
      capturedAt: Date.now(),
      provider: model?.provider ?? '',
      model: model?.id ?? '',
      contextWindow: typeof model?.contextWindow === 'number' ? model.contextWindow : null,
      systemPromptChars: sysText.length,
      systemPromptText: sysText,
      tools,
    })
  }
  return request
}

export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  const cjk = (text.match(CJK_RE) ?? []).length
  const rest = text.length - cjk
  return Math.max(1, Math.ceil(cjk / 1.5 + rest / 4))
}

function contentToText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (typeof block.text === 'string') parts.push(block.text)
    else if (typeof block.thinking === 'string') parts.push(block.thinking)
    else if (typeof block.reasoning === 'string') parts.push(block.reasoning)
    else if (block.type === 'tool-call') parts.push(String(block.name ?? '') + String(block.arguments ?? ''))
  }
  return parts.join('\n')
}

function estimateContentTokens(content) {
  if (typeof content === 'string') return estimateTokens(content)
  if (!Array.isArray(content)) return 0
  let total = 0
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'image') total += IMAGE_BLOCK_TOKENS
    else if (typeof block.text === 'string') parts.push(block.text)
    else if (typeof block.thinking === 'string') parts.push(block.thinking)
    else if (typeof block.reasoning === 'string') parts.push(block.reasoning)
    else if (block.type === 'tool-call') parts.push(String(block.name ?? '') + String(block.arguments ?? ''))
  }
  if (parts.length > 0) total += estimateTokens(parts.join('\n'))
  return total
}

function splitSystemSections(systemText) {
  if (!systemText) return []
  const sections = []
  const patterns = [
    { label: 'system_instructions', re: /<system_instructions>[\s\S]*?<\/system_instructions>/gu },
    { label: 'available_skills', re: /<available_skills>[\s\S]*?<\/available_skills>/gu },
    { label: 'dsh-fs', re: /<dsh-fs>[\s\S]*?<\/dsh-fs>/gu },
    { label: 'skill_content', re: /<skill_content[\s\S]*?<\/skill_content>/gu },
    { label: 'workspace_agents', re: /Instructions from:[^\n]*[\s\S]*?(?=\nInstructions from:|\n<\/system-reminder>|$)/gu },
  ]
  let accounted = 0
  for (const item of patterns) {
    const matches = systemText.match(item.re)
    if (!matches || matches.length === 0) continue
    const tokens = matches.reduce((sum, m) => sum + estimateTokens(m), 0)
    accounted += tokens
    sections.push({ label: item.label, tokens, count: matches.length })
  }
  const total = estimateTokens(systemText)
  const remainder = Math.max(0, total - accounted)
  if (remainder > 0) sections.push({ label: 'other', tokens: remainder, count: 1 })
  return sections.toSorted((a, b) => b.tokens - a.tokens)
}

function snippetOf(text, max = 72) {
  const flat = String(text ?? '').replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function lookupContextWindow(provider, model, snapshotWindow) {
  if (typeof snapshotWindow === 'number' && snapshotWindow > 0) return snapshotWindow
  const exact = liveModelWindows.get(modelKey(provider, model))
  if (exact) return exact
  const byModel = liveModelWindows.get(modelKey('', model))
  if (byModel) return byModel
  const lower = String(model ?? '').toLowerCase()
  if (/gemini|claude|gpt-5|gpt-6|o3|o4|grok-4/u.test(lower)) return 200_000
  if (/deepseek/u.test(lower)) return 128_000
  return null
}

function isCompactionEvent(event) {
  const type = String(event?.type ?? '')
  return type.includes('compaction') || type === 'context/compacted' || type === 'session/compacted'
}

function normalizeManifestEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  const tier = TIER_ORDER.includes(raw.tier) ? raw.tier : 'volatile-tail'
  return {
    id: typeof raw.id === 'string' ? raw.id : 'unknown',
    owner: typeof raw.owner === 'string' ? raw.owner : 'unknown',
    tier,
    bytes: Number.isFinite(raw.bytes) ? raw.bytes : 0,
    estimatedTokens: Number.isFinite(raw.estimatedTokens) ? raw.estimatedTokens : 0,
    contentHash: typeof raw.contentHash === 'string' ? raw.contentHash : '',
    placement: typeof raw.placement === 'string' ? raw.placement : 'history',
    cacheStatus: raw.cacheStatus === 'cached' || raw.cacheStatus === 'busted' ? raw.cacheStatus : 'uncached',
    ...(typeof raw.bustReason === 'string' ? { bustReason: raw.bustReason } : {}),
  }
}

function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries)) return null
  const entries = raw.entries.map(normalizeManifestEntry).filter(Boolean)
  return {
    turn: Number.isFinite(raw.turn) ? raw.turn : 0,
    step: Number.isFinite(raw.step) ? raw.step : 0,
    staticPrefixHash: typeof raw.staticPrefixHash === 'string' ? raw.staticPrefixHash : '',
    fullPrefixHash: typeof raw.fullPrefixHash === 'string' ? raw.fullPrefixHash : '',
    workspaceHash: typeof raw.workspaceHash === 'string' ? raw.workspaceHash : '',
    entries,
    violations: Array.isArray(raw.violations) ? raw.violations : [],
  }
}

function groupManifestByTier(manifest) {
  if (!manifest) return []
  const byTier = new Map(TIER_ORDER.map(tier => [tier, []]))
  for (const entry of manifest.entries) {
    byTier.get(entry.tier)?.push(entry)
  }
  return TIER_ORDER.map(tier => {
    const entries = byTier.get(tier) ?? []
    const bytes = entries.reduce((sum, e) => sum + e.bytes, 0)
    const estimatedTokens = entries.reduce((sum, e) => sum + e.estimatedTokens, 0)
    const cachedCount = entries.filter(e => e.cacheStatus === 'cached').length
    const bustedCount = entries.filter(e => e.cacheStatus === 'busted').length
    return {
      tier,
      bytes,
      estimatedTokens,
      entryCount: entries.length,
      cachedCount,
      bustedCount,
      entries,
    }
  })
}

export function diffManifestSteps(previous, current) {
  if (!previous || !current) return null
  const staticPrefixChanged = previous.staticPrefixHash !== current.staticPrefixHash
  const fullPrefixChanged = previous.fullPrefixHash !== current.fullPrefixHash
  const changes = []
  const minLen = Math.min(previous.entries.length, current.entries.length)
  let firstDivergenceIndex = null
  let preservedPrefixTokens = 0

  for (let i = 0; i < minLen; i++) {
    const prev = previous.entries[i]
    const curr = current.entries[i]
    const polluted = curr.bustReason === 'cache-pollution'
    if (!polluted && prev.id === curr.id && prev.tier === curr.tier && prev.contentHash === curr.contentHash) {
      if (firstDivergenceIndex === null) preservedPrefixTokens += curr.estimatedTokens
      continue
    }
    if (firstDivergenceIndex === null) firstDivergenceIndex = i
    const change = polluted
      ? 'polluted'
      : (prev.id !== curr.id || prev.tier !== curr.tier ? 'reordered' : 'modified')
    changes.push({
      index: i,
      id: curr.id,
      owner: curr.owner,
      tier: curr.tier,
      change,
      previousHash: prev.contentHash,
      currentHash: curr.contentHash,
      previousTokens: prev.estimatedTokens,
      currentTokens: curr.estimatedTokens,
      ...(curr.bustReason ? { bustReason: curr.bustReason } : {}),
    })
  }
  for (let i = minLen; i < current.entries.length; i++) {
    const curr = current.entries[i]
    const polluted = curr.bustReason === 'cache-pollution'
    if (polluted && firstDivergenceIndex === null) firstDivergenceIndex = i
    changes.push({
      index: i,
      id: curr.id,
      owner: curr.owner,
      tier: curr.tier,
      change: polluted ? 'polluted' : 'added',
      currentHash: curr.contentHash,
      currentTokens: curr.estimatedTokens,
      ...(curr.bustReason ? { bustReason: curr.bustReason } : {}),
    })
  }
  for (let i = minLen; i < previous.entries.length; i++) {
    const prev = previous.entries[i]
    if (firstDivergenceIndex === null) firstDivergenceIndex = i
    changes.push({
      index: i,
      id: prev.id,
      owner: prev.owner,
      tier: prev.tier,
      change: 'removed',
      previousHash: prev.contentHash,
      previousTokens: prev.estimatedTokens,
    })
  }

  const invalidatedTokens = firstDivergenceIndex === null
    ? 0
    : current.entries.slice(firstDivergenceIndex).reduce((sum, e) => sum + e.estimatedTokens, 0)
  const firstDivergence = firstDivergenceIndex === null
    ? null
    : (changes.find(c => c.index === firstDivergenceIndex) ?? null)
  const summary = firstDivergence === null
    ? `Prefix intact (${preservedPrefixTokens} tok preserved; ${Math.max(0, current.entries.length - previous.entries.length)} tail block(s) appended).`
    : `Cache diverged at #${firstDivergence.index} ${firstDivergence.id} [${firstDivergence.tier}]: ${firstDivergence.change}${firstDivergence.bustReason ? ` (${firstDivergence.bustReason})` : ''}; ${preservedPrefixTokens} tok preserved, ${invalidatedTokens} tok invalidated.`

  return {
    fromStep: { turn: previous.turn, step: previous.step },
    toStep: { turn: current.turn, step: current.step },
    staticPrefixChanged,
    fullPrefixChanged,
    firstDivergenceIndex,
    firstDivergence,
    preservedPrefixTokens,
    invalidatedTokens,
    changes,
    summary,
  }
}

export function buildContextReport(sessionId, events = []) {
  const live = liveRequestSnapshots.get(sessionId) ?? null
  let sliceStart = 0
  let compactionCount = 0
  for (let i = 0; i < events.length; i++) {
    if (isCompactionEvent(events[i])) {
      compactionCount++
      sliceStart = i
    }
  }

  let provider = live?.provider ?? ''
  let model = live?.model ?? ''
  let latestSystemText = ''
  let latestTools = []
  let lastUsage = null
  let turns = 0
  let toolCallCount = 0
  const manifests = []

  const callNameById = new Map()
  const callArgsById = new Map()
  let userTokens = 0
  let hostPrefixTokens = 0
  let assistantTextTokens = 0
  let reasoningTokens = 0
  let toolCallTokens = 0
  let toolResultTokens = 0
  const resultByTool = new Map()
  const heavyResults = []

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]
    if (!ev || typeof ev !== 'object') continue
    const data = ev.data
    if (ev.type === 'request/manifest' && data) {
      const parsed = normalizeManifest(data)
      if (parsed) manifests.push(parsed)
    } else if (ev.type === 'request/context' && data) {
      if (typeof data.provider === 'string') provider = data.provider
      if (typeof data.model === 'string') model = data.model
    } else if (ev.type === 'request/header' && data?.header) {
      const cfg = data.header.config
      if (typeof cfg?.provider === 'string') provider = cfg.provider
      if (typeof cfg?.model === 'string') model = cfg.model
      if (Array.isArray(data.header.tools)) {
        latestTools = data.header.tools.map(tool => ({
          name: typeof tool?.name === 'string' ? tool.name : 'unknown',
          tokens: estimateTokens(JSON.stringify(tool ?? {})),
        }))
      }
    } else if (ev.type === 'system/message' && data?.message) {
      latestSystemText = contentToText(data.message.content)
    } else if (ev.type === 'tool/call' && data) {
      if (typeof data.callId === 'string') {
        callNameById.set(data.callId, typeof data.name === 'string' ? data.name : 'tool')
        callArgsById.set(data.callId, typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? ''))
      }
    }

    if (i < sliceStart) continue

    if (ev.type === 'turn/start') {
      turns++
    } else if (ev.type === 'user/message' && data) {
      const tokens = estimateContentTokens(data.content)
      const kind = data.source?.kind
      if (typeof kind === 'string' && PREFIX_USER_KINDS.has(kind)) {
        hostPrefixTokens += tokens
      } else {
        userTokens += tokens
      }
    } else if (ev.type === 'assistant/message' && data) {
      if (data.usage && typeof data.usage === 'object') lastUsage = data.usage
      const blocks = Array.isArray(data.message?.content) ? data.message.content : []
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'thinking' || block.type === 'reasoning') {
          reasoningTokens += estimateTokens(block.thinking ?? block.reasoning ?? block.text ?? '')
        } else if (block.type === 'tool-call') {
          toolCallTokens += estimateTokens(String(block.name ?? '') + String(block.arguments ?? ''))
        } else if (block.type === 'image') {
          assistantTextTokens += IMAGE_BLOCK_TOKENS
        } else if (typeof block.text === 'string') {
          assistantTextTokens += estimateTokens(block.text)
        }
      }
    } else if (ev.type === 'tool/call' && data) {
      toolCallCount++
    } else if (ev.type === 'tool/result' && data?.message) {
      const callId = data.message.toolCallId ?? data.message.source?.callId ?? ''
      const toolName = callNameById.get(callId) ?? 'tool'
      const text = contentToText(data.message.content)
      const tokens = estimateContentTokens(data.message.content)
      toolResultTokens += tokens
      const prev = resultByTool.get(toolName) ?? { name: toolName, calls: 0, tokens: 0 }
      prev.calls += 1
      prev.tokens += tokens
      resultByTool.set(toolName, prev)
      if (tokens >= 60) {
        heavyResults.push({
          seq: ev.seq ?? i,
          tool: toolName,
          tokens,
          preview: snippetOf(callArgsById.get(callId) || text),
        })
      }
    }
  }

  const latestManifest = manifests.length > 0 ? manifests[manifests.length - 1] : null
  const previousManifest = manifests.length > 1 ? manifests[manifests.length - 2] : null
  const manifestTiers = groupManifestByTier(latestManifest)
  const manifestDiff = diffManifestSteps(previousManifest, latestManifest)

  const effectiveSystemText = live?.systemPromptText && live.systemPromptText.length >= latestSystemText.length
    ? live.systemPromptText
    : latestSystemText
  const systemTokens = latestManifest
    ? latestManifest.entries.filter(e => e.placement === 'system').reduce((sum, e) => sum + e.estimatedTokens, 0)
    : estimateTokens(effectiveSystemText)
  const toolsList = Array.isArray(live?.tools)
    ? live.tools.map(t => ({ name: t.name, tokens: Math.max(1, Math.ceil(t.chars / 4)) }))
    : latestTools
  const toolsTokens = latestManifest
    ? (latestManifest.entries.filter(e => e.placement === 'tools').reduce((sum, e) => sum + e.estimatedTokens, 0) || toolsList.reduce((sum, item) => sum + item.tokens, 0))
    : toolsList.reduce((sum, item) => sum + item.tokens, 0)
  const prefixContextTokens = latestManifest
    ? latestManifest.entries.filter(e => e.placement === 'user-prefix').reduce((sum, e) => sum + e.estimatedTokens, 0)
    : hostPrefixTokens

  const estimatedTotal = systemTokens + toolsTokens + prefixContextTokens + userTokens + assistantTextTokens + reasoningTokens + toolCallTokens + toolResultTokens
  const reportedInput = lastUsage
    ? (Number.isFinite(lastUsage.inputTokens) ? lastUsage.inputTokens : 0)
      + (Number.isFinite(lastUsage.cacheReadTokens) ? lastUsage.cacheReadTokens : 0)
      + (Number.isFinite(lastUsage.cacheWriteTokens) ? lastUsage.cacheWriteTokens : 0)
    : null
  const usedTokens = reportedInput && reportedInput > 0 ? reportedInput : estimatedTotal
  const contextWindow = lookupContextWindow(provider, model, live?.contextWindow ?? null)
  const freeTokens = contextWindow ? Math.max(0, contextWindow - usedTokens) : null
  const usedPercent = contextWindow ? Math.min(100, Math.round((usedTokens / contextWindow) * 1000) / 10) : null
  const cacheHitRatio = reportedInput && reportedInput > 0 && Number.isFinite(lastUsage?.cacheReadTokens)
    ? Math.round((lastUsage.cacheReadTokens / reportedInput) * 1000) / 10
    : null

  const categories = [
    { key: 'system', tokens: systemTokens },
    { key: 'tools', tokens: toolsTokens },
    ...(prefixContextTokens > 0 ? [{ key: 'hostContext', tokens: prefixContextTokens }] : []),
    { key: 'user', tokens: userTokens },
    { key: 'assistant', tokens: assistantTextTokens },
    { key: 'reasoning', tokens: reasoningTokens },
    { key: 'toolCalls', tokens: toolCallTokens },
    { key: 'toolResults', tokens: toolResultTokens },
  ].map(item => ({
    ...item,
    percent: estimatedTotal > 0 ? Math.round((item.tokens / estimatedTotal) * 1000) / 10 : 0,
  }))

  const topTools = toolsList.toSorted((a, b) => b.tokens - a.tokens).slice(0, MAX_TOP_ITEMS)
  const topToolResults = heavyResults.toSorted((a, b) => b.tokens - a.tokens).slice(0, MAX_TOP_ITEMS)
  const resultsByTool = [...resultByTool.values()].toSorted((a, b) => b.tokens - a.tokens).slice(0, MAX_TOP_ITEMS)
  const systemSections = latestManifest
    ? latestManifest.entries
      .filter(e => e.tier !== 'volatile-tail' && e.placement !== 'tools')
      .map(e => ({
        label: e.owner,
        id: e.id,
        tier: e.tier,
        bytes: e.bytes,
        tokens: e.estimatedTokens,
        cacheStatus: e.cacheStatus,
        ...(e.bustReason ? { bustReason: e.bustReason } : {}),
        count: 1,
      }))
      .toSorted((a, b) => b.tokens - a.tokens)
    : splitSystemSections(effectiveSystemText)

  const report = {
    sessionId,
    provider,
    model,
    contextWindow,
    usedTokens,
    estimatedTotal,
    reportedInput,
    usedPercent,
    freeTokens,
    cacheHitRatio,
    turns,
    toolCallCount,
    toolSchemaCount: toolsList.length,
    compactionCount,
    liveSnapshot: Boolean(live),
    manifestSource: latestManifest ? 'authoritative' : 'legacy',
    manifest: latestManifest,
    manifestTiers,
    manifestDiff,
    usage: lastUsage ? {
      inputTokens: Number.isFinite(lastUsage.inputTokens) ? lastUsage.inputTokens : 0,
      outputTokens: Number.isFinite(lastUsage.outputTokens) ? lastUsage.outputTokens : 0,
      cacheReadTokens: Number.isFinite(lastUsage.cacheReadTokens) ? lastUsage.cacheReadTokens : 0,
      cacheWriteTokens: Number.isFinite(lastUsage.cacheWriteTokens) ? lastUsage.cacheWriteTokens : 0,
    } : null,
    categories,
    systemSections,
    topTools,
    resultsByTool,
    topToolResults,
  }
  return { ...report, markdown: formatContextMarkdown(report) }
}

function formatContextMarkdown(report) {
  const lines = [
    `# Context Report (${report.model || 'unknown model'})`,
    '',
    `- Used: ${report.usedTokens.toLocaleString()} tokens${report.contextWindow ? ` / ${report.contextWindow.toLocaleString()} (${report.usedPercent}%)` : ''}${report.reportedInput ? ' (reported)' : ' (estimated)'}`,
    `- Turns: ${report.turns} | Tool calls: ${report.toolCallCount} | Tool schemas: ${report.toolSchemaCount}`,
  ]
  if (report.cacheHitRatio !== null) lines.push(`- Prompt cache hit: ${report.cacheHitRatio}%`)
  lines.push('', '## Breakdown (estimated)')
  for (const cat of report.categories) {
    if (cat.tokens === 0) continue
    lines.push(`- ${cat.key}: ${cat.tokens.toLocaleString()} tokens (${cat.percent}%)`)
  }
  if (Array.isArray(report.manifestTiers) && report.manifestTiers.length > 0) {
    lines.push('', '## Injection Manifest (by Tier)')
    for (const tier of report.manifestTiers) {
      if (tier.entryCount === 0) continue
      lines.push(`### ${tier.tier} (${tier.bytes.toLocaleString()} B · ${tier.estimatedTokens.toLocaleString()} tok)`)
      for (const entry of tier.entries) {
        const status = entry.bustReason ? `${entry.cacheStatus}:${entry.bustReason}` : entry.cacheStatus
        lines.push(`- ${entry.id} [${entry.owner}]: ${entry.bytes.toLocaleString()} B · ${entry.estimatedTokens.toLocaleString()} tok · ${status}`)
      }
    }
  }
  if (report.manifestDiff) {
    lines.push('', `## Step Prefix Diff (T${report.manifestDiff.fromStep.turn}S${report.manifestDiff.fromStep.step} -> T${report.manifestDiff.toStep.turn}S${report.manifestDiff.toStep.step})`)
    lines.push(`- ${report.manifestDiff.summary}`)
    for (const change of report.manifestDiff.changes.slice(0, MAX_TOP_ITEMS)) {
      lines.push(`- #${change.index} ${change.id} [${change.tier}]: ${change.change}${change.bustReason ? ` (${change.bustReason})` : ''}`)
    }
  }
  if (report.resultsByTool.length > 0) {
    lines.push('', '## Tool Results by Tool')
    for (const item of report.resultsByTool) {
      lines.push(`- ${item.name}: ${item.tokens.toLocaleString()} tokens (${item.calls} calls)`)
    }
  }
  if (report.topTools.length > 0) {
    lines.push('', '## Largest Tool Schemas')
    for (const item of report.topTools) {
      lines.push(`- ${item.name}: ${item.tokens.toLocaleString()} tokens`)
    }
  }
  return lines.join('\n')
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

const CONTEXT_ROUTE_OWNER = Symbol.for('dsh-plugins.pi-tools.context-route-owner')

function getContextRouteState() {
  const existing = globalThis[CONTEXT_ROUTE_OWNER]
  if (existing && typeof existing === 'object' && Array.isArray(existing.stack)) {
    return existing
  }
  const state = { active: null, stack: [] }
  globalThis[CONTEXT_ROUTE_OWNER] = state
  return state
}

function promoteContextRouteOwner(state) {
  if (state.active && !state.active.disposed) return
  state.active = null
  while (state.stack.length > 0) {
    const next = state.stack[0]
    if (!next || next.disposed) {
      state.stack.shift()
      continue
    }
    state.active = next
    next.activate()
    return
  }
}

export function registerContextRoute(ctx) {
  const state = getContextRouteState()
  const entry = {
    token: Symbol('pi-tools-context-route'),
    disposed: false,
    release: null,
    activate() {
      if (this.disposed || this.release) return
      const disposers = []
      const cancelInject = ctx.inject(['webServer', 'sessionQuery'], scope => {
        if (this.disposed || state.active !== this) return
        const unregister = scope.webServer.register({
          kind: 'exact',
          path: CONTEXT_PATH,
          handler: async (req, res, peer) => {
            if (peer?.principal?.kind !== 'owner') {
              res.writeHead(peer === undefined ? 401 : 403)
              res.end()
              return
            }
            if (req.method !== 'GET') return sendJson(res, 405, { message: 'GET only' })
            try {
              const sessionId = new URL(req.url, 'http://local').searchParams.get('sessionId')
              if (typeof sessionId !== 'string' || !sessionId) {
                return sendJson(res, 400, { message: 'sessionId is required' })
              }
              const sessionData = await scope.sessionQuery.readSession(sessionId)
              const events = Array.isArray(sessionData?.events) ? sessionData.events : []
              return sendJson(res, 200, buildContextReport(sessionId, events))
            } catch (error) {
              if (!res.headersSent) {
                sendJson(res, 500, { message: error instanceof Error ? error.message : String(error) })
              }
            }
          },
        })
        if (typeof unregister === 'function') disposers.push(unregister)
        scope.effect(() => () => {
          const idx = disposers.indexOf(unregister)
          if (idx !== -1) disposers.splice(idx, 1)
          try { unregister?.() } catch {}
        }, `pi-tools: ${CONTEXT_PATH}`)
      })
      if (typeof cancelInject === 'function') disposers.push(cancelInject)
      this.release = () => {
        const list = disposers.splice(0)
        for (const fn of list) {
          try {
            if (typeof fn === 'function') fn()
            else if (fn && typeof fn.dispose === 'function') fn.dispose()
          } catch {}
        }
      }
    },
    deactivate() {
      const fn = this.release
      this.release = null
      if (typeof fn === 'function') {
        try { fn() } catch {}
      }
    },
  }

  state.stack.push(entry)
  promoteContextRouteOwner(state)

  ctx.effect(() => () => {
    entry.disposed = true
    const idx = state.stack.indexOf(entry)
    if (idx !== -1) state.stack.splice(idx, 1)
    if (state.active === entry) {
      entry.deactivate()
      state.active = null
      promoteContextRouteOwner(state)
    } else {
      entry.deactivate()
    }
  }, 'pi-tools: context route owner')
}
