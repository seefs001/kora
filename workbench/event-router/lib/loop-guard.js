import { randomBytes } from 'node:crypto'
import { cleanStr, entityKeyOf, withEnvelopeUpdates } from './envelope.js'

export const MAX_HOP = 2
export const ROUTER_MODES = Object.freeze(['normal', 'quiet', 'freeze'])
export const MODE_RANK = Object.freeze({ normal: 0, quiet: 1, freeze: 2 })

export const DEFAULT_DEDUPE_TTL_MS = 60_000
export const TERMINAL_DEDUPE_TTL_MS = 600_000
export const DEDUPE_MAX_ENTRIES = 500
export const ENTITY_COOLDOWN_WINDOW_MS = 300_000
export const ENTITY_COOLDOWN_MAX_WEBHOOKS = 2
export const CAUSAL_CORRELATION_TTL_MS = 3 * 60 * 1000
export const CORRELATION_TTL_MS = 24 * 60 * 60 * 1000
export const CORRELATION_MAX_ENTRIES = 500
export const DISPATCH_GRANT_TTL_MS = 30_000
export const DISPATCH_GRANT_MAX_ENTRIES = 256
export const DISPATCH_GRANT_PRUNE_INTERVAL_MS = 15_000
export const DISPATCH_GRANT_MAX_PER_TURN = 5
const DISPATCH_GRANT_TOKEN_RE = /^[0-9a-f]{64}$/u

export const TERMINAL_EVENT_TYPES = new Set([
  'board.task.completed',
  'board.session.needs_attention',
  'paseo.run.finished',
  'paseo.run.failed',
  'paseo.run.attention',
  'grok.act.approval_required',
])

export const GROK_SUPPRESSED_INTERMEDIATE_TYPES = new Set([
  'grok.act.executed',
  'session.turn.start',
  'session.turn.ready',
  'board.session.state_changed',
  'board.session.ready',
  'artifacts.submitted',
])

export function isValidRouterMode(mode) {
  return mode === 'normal' || mode === 'quiet' || mode === 'freeze'
}

function setLru(map, key, value, max) {
  if (!key) return
  map.delete(key)
  map.set(key, value)
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function collectEntityKeys({ entityKey = null, taskId = null, sessionId = null, artifactId = null, entityRef = null } = {}) {
  const out = new Set()
  const add = key => {
    const cleaned = cleanStr(key)
    if (cleaned && cleaned !== 'global') out.add(cleaned)
  }
  add(entityKey)
  if (cleanStr(taskId)) add(`task:${cleanStr(taskId)}`)
  if (cleanStr(sessionId)) add(`session:${cleanStr(sessionId)}`)
  if (cleanStr(artifactId)) add(`artifact:${cleanStr(artifactId)}`)
  if (entityRef && typeof entityRef === 'object') {
    if (cleanStr(entityRef.sessionId)) add(`session:${cleanStr(entityRef.sessionId)}`)
    add(entityKeyOf(entityRef))
    if (cleanStr(entityRef.taskId)) add(`task:${cleanStr(entityRef.taskId)}`)
    if (cleanStr(entityRef.artifactId)) add(`artifact:${cleanStr(entityRef.artifactId)}`)
    const kind = cleanStr(entityRef.kind).toLowerCase()
    if (cleanStr(entityRef.id)) {
      if (!kind || kind === 'task') add(`task:${cleanStr(entityRef.id)}`)
      else add(`${kind}:${cleanStr(entityRef.id)}`)
    }
    if (cleanStr(entityRef.identifier) && (!kind || kind === 'task')) {
      add(`task:${cleanStr(entityRef.identifier)}`)
    }
  }
  return [...out]
}

const HUMAN_ORIGINS = new Set(['owner', 'human', 'user', 'local'])
const EXTERNAL_SOURCES = new Set(['grok-bot', 'paseo-hub', 'webhook', 'external'])

function isIndependentHumanTurnStart(envelope) {
  if (envelope?.type !== 'session.turn.start') return false
  if (cleanStr(envelope.correlationId) || cleanStr(envelope.causationId)) return false
  if (envelope.entityRef?.isDispatched === true) return false
  const source = cleanStr(envelope.source).toLowerCase()
  if (EXTERNAL_SOURCES.has(source)) return false
  const explicitOrigin = cleanStr(envelope.payload?.origin).toLowerCase()
  if (explicitOrigin && !HUMAN_ORIGINS.has(explicitOrigin)) return false
  return true
}

export function createLoopGuard(options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now()
  const dedupeTtlMs = typeof options.dedupeTtlMs === 'number' && options.dedupeTtlMs > 0
    ? options.dedupeTtlMs
    : DEFAULT_DEDUPE_TTL_MS
  const terminalDedupeTtlMs = typeof options.terminalDedupeTtlMs === 'number' && options.terminalDedupeTtlMs > 0
    ? options.terminalDedupeTtlMs
    : TERMINAL_DEDUPE_TTL_MS
  const cooldownWindowMs = typeof options.cooldownWindowMs === 'number' && options.cooldownWindowMs > 0
    ? options.cooldownWindowMs
    : ENTITY_COOLDOWN_WINDOW_MS
  const cooldownMax = typeof options.cooldownMax === 'number' && options.cooldownMax > 0
    ? options.cooldownMax
    : ENTITY_COOLDOWN_MAX_WEBHOOKS
  const causalCorrelationTtlMs = typeof options.causalCorrelationTtlMs === 'number' && options.causalCorrelationTtlMs > 0
    ? options.causalCorrelationTtlMs
    : CAUSAL_CORRELATION_TTL_MS
  const correlationTtlMs = typeof options.correlationTtlMs === 'number' && options.correlationTtlMs > 0
    ? options.correlationTtlMs
    : CORRELATION_TTL_MS
  const getPolicy = typeof options.getPolicy === 'function' ? options.getPolicy : null
  const resolveMaxHop = () => {
    const raw = getPolicy?.()?.maxHop
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 5 ? raw : MAX_HOP
  }
  const resolveDedupeTtlMs = () => {
    const raw = getPolicy?.()?.dedupeWindowSec
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 5 && raw <= 3600
      ? Math.round(raw * 1000)
      : dedupeTtlMs
  }

  let modeState = {
    mode: isValidRouterMode(options.initialMode) ? options.initialMode : 'normal',
    updatedAt: cleanStr(options.modeUpdatedAt) || new Date(nowFn()).toISOString(),
    updatedBy: cleanStr(options.modeUpdatedBy) || 'system',
    reason: cleanStr(options.modeReason) || '',
  }

  const dedupeCache = new Map()
  const entityWebhookTimes = new Map()
  const correlationsById = new Map()
  const correlationsByEntity = new Map()
  const terminalCorrelationsById = new Map()
  const terminalCorrelationsByEntity = new Map()
  const dispatchGrants = new Map()
  let disposed = false

  const pruneDispatchGrants = (now = nowFn()) => {
    for (const [token, entry] of dispatchGrants) {
      if (entry.expiresAt <= now) dispatchGrants.delete(token)
    }
  }

  const grantPruneTimer = setInterval(() => {
    if (disposed) return
    pruneDispatchGrants()
  }, DISPATCH_GRANT_PRUNE_INTERVAL_MS)
  grantPruneTimer.unref?.()

  const mintDispatchGrant = (spec = {}) => {
    if (disposed || modeState.mode !== 'normal') return null
    if (!spec || typeof spec !== 'object') return null
    const deskId = cleanStr(spec.deskId)
    const ruleId = cleanStr(spec.ruleId)
    const allowedProjects = Array.isArray(spec.allowedProjects)
      ? [...new Set(spec.allowedProjects.map(v => cleanStr(v)).filter(v => v && v !== '*'))]
      : []
    if (!deskId || !ruleId || allowedProjects.length === 0) return null
    const rawMax = spec.maxDispatchesPerTurn
    const maxDispatchesPerTurn = typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax >= 1 && rawMax <= DISPATCH_GRANT_MAX_PER_TURN
      ? rawMax
      : 1
    const requireWorktree = spec.requireWorktree !== false
    const source = cleanStr(spec.source) || 'paseo-hub'
    const eventId = cleanStr(spec.eventId) || null
    const rawTtl = spec.ttlMs
    const ttlMs = typeof rawTtl === 'number' && Number.isFinite(rawTtl) && rawTtl > 0
      ? Math.min(Math.trunc(rawTtl), DISPATCH_GRANT_TTL_MS)
      : DISPATCH_GRANT_TTL_MS
    const now = nowFn()
    pruneDispatchGrants(now)
    const token = randomBytes(32).toString('hex')
    const grant = Object.freeze({
      deskId,
      allowedProjects: Object.freeze(allowedProjects),
      maxDispatchesPerTurn,
      requireWorktree,
      source,
      eventId,
      ruleId,
      issuedAt: now,
      expiresAt: now + ttlMs,
    })
    setLru(dispatchGrants, token, grant, DISPATCH_GRANT_MAX_ENTRIES)
    return { token, grant }
  }

  const consumeDispatchGrant = (token, opts = {}) => {
    if (disposed) return null
    if (typeof token !== 'string' || !DISPATCH_GRANT_TOKEN_RE.test(token)) return null
    const expectedDeskId = cleanStr(opts?.deskId)
    if (!expectedDeskId) return null
    const entry = dispatchGrants.get(token)
    if (!entry) return null
    const now = nowFn()
    if (entry.expiresAt <= now) {
      dispatchGrants.delete(token)
      return null
    }
    if (modeState.mode !== 'normal') {
      dispatchGrants.delete(token)
      return null
    }
    if (entry.deskId !== expectedDeskId) {
      return null
    }
    if (!Array.isArray(entry.allowedProjects) || entry.allowedProjects.length === 0) {
      dispatchGrants.delete(token)
      return null
    }
    dispatchGrants.delete(token)
    return {
      deskId: entry.deskId,
      allowedProjects: [...entry.allowedProjects],
      maxDispatchesPerTurn: entry.maxDispatchesPerTurn,
      requireWorktree: entry.requireWorktree,
      source: entry.source,
      eventId: entry.eventId,
      ruleId: entry.ruleId,
      issuedAt: entry.issuedAt,
      expiresAt: entry.expiresAt,
    }
  }

  const revokeDispatchGrant = token => {
    if (typeof token !== 'string' || !token) return false
    return dispatchGrants.delete(token)
  }

  const dispose = () => {
    disposed = true
    clearInterval(grantPruneTimer)
    dispatchGrants.clear()
  }

  let lastDedupePruneAt = 0

  const pruneDedupe = now => {
    for (const [key, entry] of dedupeCache) {
      if (entry.expiresAt <= now) dedupeCache.delete(key)
    }
    lastDedupePruneAt = now
  }

  const pruneCorrelations = now => {
    for (const [key, entry] of correlationsById) {
      if (entry.expiresAt <= now) correlationsById.delete(key)
    }
    for (const [key, entry] of correlationsByEntity) {
      if (entry.expiresAt <= now) correlationsByEntity.delete(key)
    }
    for (const [key, entry] of terminalCorrelationsById) {
      if (entry.expiresAt <= now) terminalCorrelationsById.delete(key)
    }
    for (const [key, entry] of terminalCorrelationsByEntity) {
      if (entry.expiresAt <= now) terminalCorrelationsByEntity.delete(key)
    }
  }

  const getModeState = () => ({ ...modeState })

  const hydrateModeState = next => {
    if (!next || typeof next !== 'object') return
    if (isValidRouterMode(next.mode)) {
      modeState = {
        mode: next.mode,
        updatedAt: cleanStr(next.modeUpdatedAt || next.updatedAt) || modeState.updatedAt,
        updatedBy: cleanStr(next.modeUpdatedBy || next.updatedBy) || modeState.updatedBy,
        reason: cleanStr(next.modeReason ?? next.reason ?? ''),
      }
    }
  }

  const setMode = (nextMode, { actor = 'owner', reason = '' } = {}) => {
    if (!isValidRouterMode(nextMode)) {
      return { ok: false, code: 'invalid_mode', message: `Unsupported router mode "${String(nextMode)}"` }
    }
    const prevMode = modeState.mode
    const isOwner = actor === 'owner'
    if (prevMode === 'freeze' && nextMode !== 'freeze' && !isOwner) {
      return {
        ok: false,
        code: 'freeze_unlock_owner_only',
        level: 'L3',
        message: 'Unlocking freeze mode requires local owner confirmation',
      }
    }
    if (!isOwner && MODE_RANK[nextMode] < MODE_RANK[prevMode]) {
      return {
        ok: false,
        code: 'mode_loosen_owner_only',
        level: 'L3',
        message: `Non-owner actor "${actor}" can only tighten router mode (${prevMode} -> ${nextMode} denied)`,
      }
    }
    const changed = prevMode !== nextMode || (reason && reason !== modeState.reason)
    modeState = {
      mode: nextMode,
      updatedAt: new Date(nowFn()).toISOString(),
      updatedBy: cleanStr(actor) || 'owner',
      reason: cleanStr(reason),
    }
    return { ok: true, changed, prevMode, mode: nextMode, state: { ...modeState } }
  }

  const registerCorrelation = ({
    correlationId,
    causationId = null,
    hop = 0,
    origin = 'grok-bot',
    taskId = null,
    sessionId = null,
    artifactId = null,
    entityKey = null,
    entityRef = null,
  } = {}) => {
    const now = nowFn()
    if (
      correlationsById.size >= CORRELATION_MAX_ENTRIES
      || correlationsByEntity.size >= CORRELATION_MAX_ENTRIES
      || terminalCorrelationsById.size >= CORRELATION_MAX_ENTRIES
      || terminalCorrelationsByEntity.size >= CORRELATION_MAX_ENTRIES
    ) {
      pruneCorrelations(now)
    }
    const corrId = cleanStr(correlationId)
    const normalizedHop = typeof hop === 'number' && Number.isInteger(hop) && hop >= 0 ? hop : 0
    const normalizedOrigin = cleanStr(origin) || 'grok-bot'
    const normalizedCausationId = cleanStr(causationId) || null
    const keys = collectEntityKeys({ entityKey, taskId, sessionId, artifactId, entityRef })
    const causalRecord = {
      correlationId: corrId || null,
      causationId: normalizedCausationId,
      hop: normalizedHop,
      origin: normalizedOrigin,
      entityKeys: keys,
      expiresAt: now + causalCorrelationTtlMs,
    }
    const terminalRecord = {
      correlationId: corrId || null,
      causationId: normalizedCausationId,
      origin: normalizedOrigin,
      entityKeys: keys,
      expiresAt: now + correlationTtlMs,
    }
    if (corrId) {
      setLru(correlationsById, corrId, causalRecord, CORRELATION_MAX_ENTRIES)
      setLru(terminalCorrelationsById, corrId, terminalRecord, CORRELATION_MAX_ENTRIES)
    }
    for (const k of keys) {
      setLru(correlationsByEntity, k, causalRecord, CORRELATION_MAX_ENTRIES)
      setLru(terminalCorrelationsByEntity, k, terminalRecord, CORRELATION_MAX_ENTRIES)
    }
    return causalRecord
  }

  const lookupInMaps = (byId, byEntity, { correlationId = null, entityRef = null } = {}) => {
    const now = nowFn()
    const corrId = cleanStr(correlationId)
    if (corrId) {
      const hit = byId.get(corrId)
      if (hit && hit.expiresAt > now) return hit
      if (hit) byId.delete(corrId)
    }
    if (entityRef && typeof entityRef === 'object') {
      const candidates = collectEntityKeys({ entityRef })
      for (const key of candidates) {
        const hit = byEntity.get(key)
        if (hit && hit.expiresAt > now) return hit
        if (hit) byEntity.delete(key)
      }
    }
    return null
  }

  const lookupCorrelation = ({ correlationId = null, entityRef = null, scope = 'causal' } = {}) => {
    if (scope === 'terminal') {
      return lookupInMaps(terminalCorrelationsById, terminalCorrelationsByEntity, { correlationId, entityRef })
    }
    return lookupInMaps(correlationsById, correlationsByEntity, { correlationId, entityRef })
  }

  const lookupTerminalCorrelation = ({ correlationId = null, entityRef = null } = {}) => (
    lookupInMaps(terminalCorrelationsById, terminalCorrelationsByEntity, { correlationId, entityRef })
  )

  const clearEntityCorrelation = target => {
    const keys = typeof target === 'string'
      ? collectEntityKeys({ entityKey: target })
      : collectEntityKeys(target && ('entityRef' in target || 'taskId' in target || 'sessionId' in target || 'artifactId' in target || 'entityKey' in target)
          ? { ...target, entityRef: target.entityRef ?? target }
          : { entityRef: target })
    if (keys.length === 0) return 0
    let cleared = 0
    for (const map of [correlationsByEntity, terminalCorrelationsByEntity]) {
      for (const key of keys) {
        const existing = map.get(key)
        if (!existing) continue
        map.delete(key)
        cleared += 1
        if (Array.isArray(existing.entityKeys)) {
          for (const siblingKey of existing.entityKeys) {
            if (siblingKey !== key && map.get(siblingKey) === existing) {
              map.delete(siblingKey)
              cleared += 1
            }
          }
        }
      }
    }
    return cleared
  }

  const resolveIncomingHop = ({ hop, correlationId = null, entityRef = null } = {}) => {
    const explicit = typeof hop === 'number' && Number.isInteger(hop) && hop >= 0 ? hop : 0
    const inherited = lookupCorrelation({ correlationId, entityRef })
    return Math.max(explicit, inherited?.hop ?? 0)
  }

  const checkDedupe = (dedupeKey, isTerminal = false) => {
    const key = cleanStr(dedupeKey)
    if (!key) return false
    const now = nowFn()
    const prev = dedupeCache.get(key)
    if (prev && prev.expiresAt > now) return true
    if (dedupeCache.size >= DEDUPE_MAX_ENTRIES && now - lastDedupePruneAt >= 1000) pruneDedupe(now)
    const ttl = isTerminal ? Math.max(terminalDedupeTtlMs, resolveDedupeTtlMs()) : resolveDedupeTtlMs()
    setLru(dedupeCache, key, { expiresAt: now + ttl }, DEDUPE_MAX_ENTRIES)
    return false
  }

  const checkEntityWebhookCooldown = entityKey => {
    const key = cleanStr(entityKey) || 'global'
    const now = nowFn()
    const prev = entityWebhookTimes.get(key) ?? []
    const active = prev.filter(ts => now - ts < cooldownWindowMs)
    if (active.length >= cooldownMax) {
      entityWebhookTimes.set(key, active)
      return { allowed: false, count: active.length, limit: cooldownMax }
    }
    active.push(now)
    setLru(entityWebhookTimes, key, active, DEDUPE_MAX_ENTRIES)
    return { allowed: true, count: active.length, limit: cooldownMax }
  }

  const evaluate = (envelope, evaluatedAttention, options = {}) => {
    const deferWebhookCooldown = options?.deferWebhookCooldown === true
    if (isIndependentHumanTurnStart(envelope)) {
      clearEntityCorrelation(envelope.entityRef)
    }
    const causalTracked = lookupCorrelation({
      correlationId: envelope.correlationId,
      entityRef: envelope.entityRef,
    })
    const isTerminal = TERMINAL_EVENT_TYPES.has(envelope.type)
    const terminalTracked = isTerminal
      ? lookupTerminalCorrelation({
          correlationId: envelope.correlationId,
          entityRef: envelope.entityRef,
        })
      : null
    const effectiveHop = Math.max(envelope.hop ?? 0, causalTracked?.hop ?? 0)
    const effectiveCorrelationId = envelope.correlationId || causalTracked?.correlationId || terminalTracked?.correlationId || null
    const effectiveCausationId = envelope.causationId || causalTracked?.causationId || terminalTracked?.causationId || null
    const origin = cleanStr(envelope.payload?.origin) || causalTracked?.origin || (envelope.source === 'grok-bot' ? 'grok-bot' : null)
    const enriched = withEnvelopeUpdates(envelope, {
      hop: effectiveHop,
      correlationId: effectiveCorrelationId,
      causationId: effectiveCausationId,
      attention: evaluatedAttention,
    })

    const isHealthOrMode = enriched.type === 'router.mode.changed' || enriched.type === 'router.webhook.health'

    if (!isHealthOrMode && checkDedupe(enriched.dedupeKey, isTerminal)) {
      return {
        envelope: withEnvelopeUpdates(enriched, { attention: 'silent' }),
        attention: 'silent',
        suppressed: true,
        reason: 'deduplicated',
        deliverBark: false,
        deliverWebhook: false,
        allowAutoExec: false,
        hopLimitReached: false,
      }
    }

    if (origin === 'grok-bot' && GROK_SUPPRESSED_INTERMEDIATE_TYPES.has(enriched.type)) {
      return {
        envelope: withEnvelopeUpdates(enriched, { attention: 'silent' }),
        attention: 'silent',
        suppressed: true,
        reason: 'grok_intermediate_suppressed',
        deliverBark: false,
        deliverWebhook: false,
        allowAutoExec: false,
        hopLimitReached: false,
      }
    }

    if (evaluatedAttention === 'silent') {
      return {
        envelope: withEnvelopeUpdates(enriched, { attention: 'silent' }),
        attention: 'silent',
        suppressed: true,
        reason: 'rule_silent',
        deliverBark: false,
        deliverWebhook: false,
        allowAutoExec: false,
        hopLimitReached: false,
      }
    }

    if (effectiveHop >= resolveMaxHop() && !isHealthOrMode) {
      const degraded = withEnvelopeUpdates(enriched, { attention: 'wake_owner' })
      return {
        envelope: degraded,
        attention: 'wake_owner',
        suppressed: false,
        reason: 'hop_limit_exceeded',
        deliverBark: true,
        deliverWebhook: false,
        allowAutoExec: false,
        hopLimitReached: true,
      }
    }

    const mode = modeState.mode
    if (mode === 'freeze') {
      const keepWake = evaluatedAttention === 'wake_owner'
      const finalAttention = keepWake ? 'wake_owner' : (evaluatedAttention === 'auto_exec' ? 'silent' : evaluatedAttention)
      return {
        envelope: withEnvelopeUpdates(enriched, { attention: finalAttention }),
        attention: finalAttention,
        suppressed: finalAttention === 'silent' && evaluatedAttention !== 'silent',
        reason: 'mode_freeze',
        deliverBark: keepWake,
        deliverWebhook: false,
        allowAutoExec: false,
        hopLimitReached: false,
      }
    }

    if (mode === 'quiet') {
      const isWake = evaluatedAttention === 'wake_owner'
      const allowExec = evaluatedAttention === 'auto_exec'
      let deliverWebhook = isWake
      let webhookCooldownDeferred = false
      const finalAttention = evaluatedAttention
      let reason = isWake ? 'mode_quiet_wake' : 'mode_quiet_suppressed'
      if (deliverWebhook && !isHealthOrMode) {
        if (deferWebhookCooldown) {
          webhookCooldownDeferred = true
        } else {
          const cd = checkEntityWebhookCooldown(entityKeyOf(enriched.entityRef))
          if (!cd.allowed) {
            deliverWebhook = false
            reason = 'entity_cooldown_exceeded'
          }
        }
      }
      return {
        envelope: withEnvelopeUpdates(enriched, { attention: finalAttention }),
        attention: finalAttention,
        suppressed: !isWake && !allowExec && evaluatedAttention !== 'silent',
        reason,
        deliverBark: isWake,
        deliverWebhook,
        webhookCooldownDeferred,
        allowAutoExec: allowExec,
        hopLimitReached: false,
      }
    }

    const wantBark = evaluatedAttention === 'wake_owner'
    const isGrokTerminalCallback = isTerminal && (origin === 'grok-bot' || Boolean(causalTracked) || Boolean(terminalTracked))
    let deliverWebhook = wantBark || (evaluatedAttention === 'digest' && isGrokTerminalCallback)
    let webhookCooldownDeferred = false
    let finalAttention = evaluatedAttention
    let reason = 'ok'

    if (deliverWebhook && !isHealthOrMode) {
      if (deferWebhookCooldown) {
        webhookCooldownDeferred = true
      } else {
        const cd = checkEntityWebhookCooldown(entityKeyOf(enriched.entityRef))
        if (!cd.allowed) {
          deliverWebhook = false
          reason = 'entity_cooldown_exceeded'
          if (!wantBark) finalAttention = 'digest'
        }
      }
    }

    return {
      envelope: withEnvelopeUpdates(enriched, { attention: finalAttention }),
      attention: finalAttention,
      suppressed: finalAttention === 'silent',
      reason,
      deliverBark: wantBark,
      deliverWebhook,
      webhookCooldownDeferred,
      allowAutoExec: evaluatedAttention === 'auto_exec',
      hopLimitReached: false,
    }
  }

  return {
    getModeState,
    hydrateModeState,
    setMode,
    registerCorrelation,
    lookupCorrelation,
    lookupTerminalCorrelation,
    clearEntityCorrelation,
    resolveIncomingHop,
    checkDedupe,
    checkEntityWebhookCooldown,
    evaluate,
    mintDispatchGrant,
    consumeDispatchGrant,
    revokeDispatchGrant,
    pruneDispatchGrants,
    dispose,
    stats() {
      return {
        mode: modeState.mode,
        dedupeEntries: dedupeCache.size,
        correlationEntries: correlationsById.size,
        terminalCorrelationEntries: terminalCorrelationsById.size,
        cooldownEntities: entityWebhookTimes.size,
        pendingDispatchGrants: dispatchGrants.size,
      }
    },
  }
}
