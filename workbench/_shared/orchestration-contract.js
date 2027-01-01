/**
 * Single Source of Truth for Chief of Staff orchestration domain contracts:
 * - CapabilityLease: binary reversible vs irreversible autonomy boundary + optional writePaths & budget
 * - RunProgress: canonical lifecycle state for worker dispatches and chain steps
 * - DecisionItem: structured escalation payload when transitioning to waiting_owner
 */

export const CAPABILITY_LEASE_SCOPES = Object.freeze([
  'read_only',
  'worktree_edit',
  'git_commit',
  'git_push',
  'external_write',
  'service_restart',
])

export const CAPABILITY_LEASE_SCOPE_SET = new Set(CAPABILITY_LEASE_SCOPES)

export const REVERSIBLE_LEASE_SCOPES = Object.freeze(new Set([
  'read_only',
  'worktree_edit',
]))

export const IRREVERSIBLE_LEASE_SCOPES = Object.freeze(new Set([
  'git_commit',
  'git_push',
  'external_write',
  'service_restart',
]))

export const RUN_PROGRESS_STATES = Object.freeze([
  'queued',
  'running',
  'verifying',
  'waiting_owner',
  'done',
  'failed',
  'cancelled',
])

export const RUN_PROGRESS_STATE_SET = new Set(RUN_PROGRESS_STATES)

export const DECISION_ITEM_KINDS = Object.freeze([
  'irreversible_action',
  'verification_failed',
  'write_path_conflict',
  'budget_exceeded',
  'owner_input',
])

export const DECISION_ITEM_KIND_SET = new Set(DECISION_ITEM_KINDS)

const IRREVERSIBLE_ACTION_OPS = new Set([
  'pr_merge',
  'pr_approve',
  'pr_comment',
])

function cleanText(raw, maxLen = 200) {
  if (typeof raw !== 'string') return ''
  const s = raw.replace(/\s+/g, ' ').trim()
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

export function normalizeWritePathPattern(raw) {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!cleaned || cleaned.includes('\0') || cleaned.includes('\n') || cleaned.includes('\r')) return ''
  if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return ''
  if (cleaned.split('/').some(seg => seg === '..')) return ''
  return cleaned
}

export function normalizeWritePathsList(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const p = normalizeWritePathPattern(item)
    if (!p || seen.has(p)) continue
    seen.add(p)
    out.push(p)
    if (out.length >= 64) break
  }
  return out
}

function globBasePrefix(pattern) {
  const idx = pattern.search(/[*?[\]]/)
  if (idx < 0) return pattern
  const prefix = pattern.slice(0, idx).replace(/\/+$/, '')
  return prefix
}

function globToRegExp(pattern) {
  let regex = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          regex += '(?:.*/)?'
          i += 2
        } else {
          regex += '.*'
          i += 1
        }
      } else {
        regex += '[^/]*'
      }
    } else if (ch === '?') {
      regex += '[^/]'
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  regex += '$'
  return new RegExp(regex)
}

export function pathMatchesWritePaths(relPath, writePaths) {
  const cleanFile = normalizeWritePathPattern(relPath)
  if (!cleanFile) return false
  const patterns = normalizeWritePathsList(writePaths)
  if (patterns.length === 0) return true
  for (const pat of patterns) {
    if (pat === '.' || pat === '*' || pat === '**') return true
    if (/[*?]/.test(pat)) {
      if (globToRegExp(pat).test(cleanFile)) return true
      continue
    }
    if (cleanFile === pat || cleanFile.startsWith(`${pat}/`)) return true
  }
  return false
}

export function writePathPatternsOverlap(a, b) {
  const pa = normalizeWritePathPattern(a)
  const pb = normalizeWritePathPattern(b)
  if (!pa || !pb) return false
  if (pa === pb) return true
  if (pa === '.' || pb === '.' || pa === '**' || pb === '**' || pa === '*' || pb === '*') return true
  const baseA = globBasePrefix(pa)
  const baseB = globBasePrefix(pb)
  if (!baseA || !baseB) return true
  return baseA === baseB || baseA.startsWith(`${baseB}/`) || baseB.startsWith(`${baseA}/`)
}

export function detectWritePathsConflict(pathsA, pathsB) {
  const listA = normalizeWritePathsList(pathsA)
  const listB = normalizeWritePathsList(pathsB)
  if (listA.length === 0 || listB.length === 0) {
    return { conflict: false, overlapping: [] }
  }
  const overlapping = []
  const seen = new Set()
  for (const a of listA) {
    for (const b of listB) {
      if (!writePathPatternsOverlap(a, b)) continue
      const key = `${a}<>${b}`
      if (seen.has(key)) continue
      seen.add(key)
      overlapping.push({ left: a, right: b })
      if (overlapping.length >= 16) break
    }
    if (overlapping.length >= 16) break
  }
  return {
    conflict: overlapping.length > 0,
    overlapping,
  }
}

export function normalizeLeaseBudget(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  if (Number.isInteger(raw.maxHops) && raw.maxHops >= 1) out.maxHops = Math.min(raw.maxHops, 64)
  if (Number.isInteger(raw.maxToolCalls) && raw.maxToolCalls >= 1) out.maxToolCalls = Math.min(raw.maxToolCalls, 2000)
  if (Number.isInteger(raw.maxDurationMs) && raw.maxDurationMs >= 1000) out.maxDurationMs = Math.min(raw.maxDurationMs, 24 * 60 * 60 * 1000)
  if (Number.isInteger(raw.maxTokens) && raw.maxTokens >= 1000) out.maxTokens = Math.min(raw.maxTokens, 50_000_000)
  return Object.keys(out).length > 0 ? out : null
}

export function evaluateLeaseBudget(budget, usage = {}) {
  const norm = normalizeLeaseBudget(budget)
  if (!norm) return { ok: true, exceededField: null, limit: null, actual: null }
  if (norm.maxHops !== undefined && Number.isFinite(usage.hops) && usage.hops >= norm.maxHops) {
    return { ok: false, exceededField: 'maxHops', limit: norm.maxHops, actual: usage.hops }
  }
  if (norm.maxToolCalls !== undefined && Number.isFinite(usage.toolCalls) && usage.toolCalls > norm.maxToolCalls) {
    return { ok: false, exceededField: 'maxToolCalls', limit: norm.maxToolCalls, actual: usage.toolCalls }
  }
  if (norm.maxDurationMs !== undefined && Number.isFinite(usage.durationMs) && usage.durationMs > norm.maxDurationMs) {
    return { ok: false, exceededField: 'maxDurationMs', limit: norm.maxDurationMs, actual: usage.durationMs }
  }
  if (norm.maxTokens !== undefined && Number.isFinite(usage.tokens) && usage.tokens > norm.maxTokens) {
    return { ok: false, exceededField: 'maxTokens', limit: norm.maxTokens, actual: usage.tokens }
  }
  return { ok: true, exceededField: null, limit: null, actual: null }
}

export function grantTierToCapabilityScopes(grantTier, {
  allowServiceRestart = false,
  allowExternalWrite = false,
  allowIrreversibleDelete = false,
} = {}) {
  const tier = typeof grantTier === 'string' ? grantTier.trim().toLowerCase() : 'edit_verify'
  const scopes = ['read_only']
  if (tier === 'edit_verify' || tier === 'worktree_edit' || tier === 'edit_commit' || tier === 'edit_commit_push') {
    scopes.push('worktree_edit')
  }
  if (tier === 'edit_commit' || tier === 'edit_commit_push') {
    scopes.push('git_commit')
  }
  if (tier === 'edit_commit_push') {
    scopes.push('git_push')
  }
  if (allowExternalWrite || allowIrreversibleDelete) {
    scopes.push('external_write')
  }
  if (allowServiceRestart) {
    scopes.push('service_restart')
  }
  return [...new Set(scopes)]
}

export function primaryScopeOf(scopes) {
  const ordered = ['service_restart', 'external_write', 'git_push', 'git_commit', 'worktree_edit', 'read_only']
  const set = new Set(Array.isArray(scopes) ? scopes : [])
  for (const s of ordered) {
    if (set.has(s)) return s
  }
  return 'read_only'
}

export function normalizeCapabilityLease(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return normalizeCapabilityLease({ scope: 'read_only' })
  }
  let scopes = []
  if (Array.isArray(raw.scopes) && raw.scopes.length > 0) {
    for (const item of raw.scopes) {
      const s = typeof item === 'string' ? item.trim().toLowerCase() : ''
      if (CAPABILITY_LEASE_SCOPE_SET.has(s) && !scopes.includes(s)) scopes.push(s)
    }
  } else if (typeof raw.scope === 'string' && CAPABILITY_LEASE_SCOPE_SET.has(raw.scope.trim().toLowerCase())) {
    const s = raw.scope.trim().toLowerCase()
    scopes = s === 'read_only' ? ['read_only'] : ['read_only', s]
  } else if (raw.grantTier) {
    scopes = grantTierToCapabilityScopes(raw.grantTier, {
      allowServiceRestart: raw.allowServiceRestart === true,
      allowExternalWrite: raw.allowExternalWrite === true,
      allowIrreversibleDelete: raw.allowIrreversibleDelete === true,
    })
  } else {
    scopes = ['read_only']
  }

  if (raw.allowServiceRestart === true && !scopes.includes('service_restart')) {
    scopes.push('service_restart')
  }
  if (raw.allowExternalWrite === true && !scopes.includes('external_write')) {
    scopes.push('external_write')
  }

  const scope = primaryScopeOf(scopes)
  const irreversibleScopes = scopes.filter(s => IRREVERSIBLE_LEASE_SCOPES.has(s))
  const reversible = irreversibleScopes.length === 0
  const writePaths = Array.isArray(raw.writePaths) ? normalizeWritePathsList(raw.writePaths) : undefined
  const budget = normalizeLeaseBudget(raw.budget)
  const expiresAt = Number.isInteger(raw.expiresAt) && raw.expiresAt > 0 ? raw.expiresAt : null
  const issuedBy = cleanText(raw.issuedBy, 64) || null
  const reason = cleanText(raw.reason ?? raw.grantReason, 320) || null

  return {
    scope,
    scopes,
    reversible,
    irreversibleScopes,
    requiresOwnerConfirmation: !reversible,
    ...(writePaths !== undefined ? { writePaths } : {}),
    ...(typeof raw.allowTestEdits === 'boolean' ? { allowTestEdits: raw.allowTestEdits } : {}),
    ...(budget ? { budget } : {}),
    ...(issuedBy ? { issuedBy } : {}),
    ...(reason ? { reason } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  }
}

export function isLeaseReversible(lease) {
  const norm = lease && typeof lease.reversible === 'boolean' ? lease : normalizeCapabilityLease(lease)
  return norm.reversible === true
}

/**
 * Binary irreversible autonomy boundary evaluator:
 * - Reversible scopes (read_only / worktree_edit / edit_verify): directly permitted in owner turns
 *   without requiring a decisionModelSelection gate or Action Card wall.
 * - Irreversible scopes (git_commit, git_push, external_write, service_restart, pr_merge):
 *   require explicit owner confirmation (Action Card / ownerInitiated / high-confidence decision judge).
 */
export function evaluateCapabilityLeaseBoundary(leaseInput, {
  ownerTurn = false,
  ownerInitiated = false,
  actionOp = null,
  comboGrantPolicy = 'allow_with_judge',
  hasDecisionModel = false,
  backgroundMode = null,
} = {}) {
  const lease = normalizeCapabilityLease(leaseInput)
  const opIsIrreversible = typeof actionOp === 'string' && IRREVERSIBLE_ACTION_OPS.has(actionOp.trim())
  const irreversible = !lease.reversible || opIsIrreversible

  if (backgroundMode === 'auto-relay' || backgroundMode === 'loop') {
    if (irreversible) {
      return {
        decision: 'deny',
        reversible: false,
        requiresOwnerConfirmation: true,
        code: 'irreversible_action_owner_only',
        lease,
      }
    }
  }

  if (!irreversible) {
    if (ownerInitiated || ownerTurn) {
      return {
        decision: 'allow',
        reversible: true,
        requiresOwnerConfirmation: false,
        code: 'reversible_lease_allowed',
        lease,
      }
    }
    return {
      decision: 'require_owner_confirmation',
      reversible: true,
      requiresOwnerConfirmation: true,
      code: 'reversible_requires_owner_turn',
      lease,
    }
  }

  if (ownerInitiated) {
    return {
      decision: 'allow',
      reversible: false,
      requiresOwnerConfirmation: false,
      code: 'owner_confirmed_irreversible',
      lease,
    }
  }

  if (comboGrantPolicy === 'action_card_only') {
    return {
      decision: 'require_action_card',
      reversible: false,
      requiresOwnerConfirmation: true,
      code: 'irreversible_requires_action_card',
      lease,
    }
  }

  if (hasDecisionModel) {
    return {
      decision: 'require_judge',
      reversible: false,
      requiresOwnerConfirmation: true,
      code: 'irreversible_requires_owner_confirmation',
      lease,
    }
  }

  return {
    decision: 'require_action_card',
    reversible: false,
    requiresOwnerConfirmation: true,
    code: 'irreversible_requires_action_card',
    lease,
  }
}

export function normalizeRunProgress(raw, fallback = 'queued') {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (RUN_PROGRESS_STATE_SET.has(s)) return s
  return RUN_PROGRESS_STATE_SET.has(fallback) ? fallback : 'queued'
}

export function mapDispatchToRunProgress({
  stageCategory = null,
  stageId = null,
  workerOutcome = null,
  chainVerdict = null,
  anomaly = null,
  verifying = false,
} = {}) {
  if (stageCategory === 'cancelled' || chainVerdict === 'stop_cancelled') return 'cancelled'
  if (verifying) return 'verifying'
  if (
    stageId === 'stg_waiting'
    || workerOutcome === 'needs_attention'
    || chainVerdict === 'complete_awaiting_review'
    || chainVerdict === 'stop_vetoed'
    || chainVerdict === 'stop_expired'
    || chainVerdict === 'stop_failed'
    || Boolean(anomaly)
  ) {
    return 'waiting_owner'
  }
  if (stageCategory === 'completed' || chainVerdict === 'complete_done' || chainVerdict === 'advance_intermediate') {
    return 'done'
  }
  if (workerOutcome === 'running') return 'running'
  if (workerOutcome === 'failed') return 'failed'
  return 'queued'
}

export function createDecisionItem({
  kind = 'owner_input',
  title = '',
  reason = '',
  scope = null,
  action = null,
  taskId = null,
  chainId = null,
  details = null,
} = {}) {
  const safeKind = DECISION_ITEM_KIND_SET.has(kind) ? kind : 'owner_input'
  const safeScope = typeof scope === 'string' && CAPABILITY_LEASE_SCOPE_SET.has(scope) ? scope : null
  return {
    kind: safeKind,
    title: cleanText(title, 160) || safeKind,
    reason: cleanText(reason, 320),
    ...(safeScope ? { scope: safeScope } : {}),
    ...(action && typeof action === 'object' ? { action } : {}),
    ...(typeof taskId === 'string' && taskId.trim() ? { taskId: taskId.trim().slice(0, 128) } : {}),
    ...(typeof chainId === 'string' && chainId.trim() ? { chainId: chainId.trim().slice(0, 80) } : {}),
    ...(details && typeof details === 'object' ? { details } : {}),
    createdAt: Date.now(),
  }
}
