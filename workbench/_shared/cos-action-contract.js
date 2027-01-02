/**
 * Single Source of Truth for Chief of Staff action-card operations,
 * shared parameter validators, tool surface declarations, and `cos_propose` schema.
 *
 * Consumed by:
 * - Server parsers & action-card executors (`workbench/chief-of-staff/lib/server/{parsers,action-cards,tools,views}.js`)
 * - Client chat/tool views (`workbench/chief-of-staff/src/{client.chat,client}.js`, verified by `dsh-contract.mjs`)
 * - Contract gate (`workbench/_test-utils/dsh-contract.mjs`)
 */

export const COS_ACTION_OPS = Object.freeze([
  'dispatch',
  'mark_done',
  'set_stage',
  'steer',
  'shift',
  'run_routine',
  'open_artifact',
  'upsert_schedule',
  'toggle_schedule',
  'upsert_loop',
  'toggle_loop',
  'delete_loop',
  'pr_comment',
  'pr_approve',
  'pr_merge',
  'pr_fix_ci',
  'start_chain',
  'stop_chain',
  'resume_chain',
])

export const COS_ACTION_OP_SET = new Set(COS_ACTION_OPS)

export const PR_ACTION_OPS = new Set(['pr_comment', 'pr_approve', 'pr_merge', 'pr_fix_ci'])
export const PR_WRITE_ACTION_OPS = new Set(['pr_comment', 'pr_approve', 'pr_merge'])
export const HIGH_RISK_PR_OPS = new Set(['pr_approve', 'pr_merge'])
export const CHAIN_ACTION_OPS = new Set(['start_chain', 'stop_chain', 'resume_chain'])

export const COS_PR_SHA_40_RE = /^[0-9a-f]{40}$/i
export const COS_PR_ACCOUNT_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?$/
export const COS_PR_MERGE_METHODS = new Set(['squash', 'merge', 'rebase'])

export const COS_DISPATCH_GRANT_TIERS = Object.freeze([
  'read_only',
  'edit_verify',
  'edit_commit',
  'edit_commit_push',
])

export const COS_CHAIN_WORKSPACE_STRATEGIES = Object.freeze([
  'shared_worktree',
  'per_wave_worktree',
  'local_direct',
])

export const COS_CHAIN_ID_RE = /^chn_[A-Za-z0-9_-]{4,64}$/
export const COS_CHAIN_MAX_TASKS = 12
export const COS_CHAIN_MIN_TTL_MINUTES = 15
export const COS_CHAIN_MAX_TTL_MINUTES = 1440
export const COS_MAX_ACTION_CARD_ITEMS = 8
export const COS_MAX_DECISION_OPTIONS = 6
export const COS_MAX_DECISION_TRADEOFFS = 6
export const COS_DECISION_EDITABLE_FIELDS = Object.freeze([
  'title',
  'brief',
  'message',
  'workerTier',
])

export const COS_MANAGE_DOMAINS = Object.freeze([
  'subscribe',
  'adopt_session',
  'pr_watch',
  'propose_desk',
])

export const COS_CANONICAL_TOOL_NAMES = Object.freeze([
  'cos_overview',
  'cos_dispatch',
  'cos_steer',
  'cos_shift',
  'cos_wiki',
  'cos_worker_inspect',
  'cos_artifact',
  'cos_desk_send',
  'cos_chain',
  'cos_propose',
  'cos_manage',
])

export const COS_LEGACY_TOOL_NAMES = Object.freeze([
  'cos_subscribe',
  'cos_adopt_session',
  'cos_pr_watch',
  'cos_propose_desk',
])

export const COS_ALL_TOOL_NAMES = Object.freeze([
  ...COS_CANONICAL_TOOL_NAMES,
  ...COS_LEGACY_TOOL_NAMES,
])

export const COS_SEAT_HIDDEN_TOOLS = Object.freeze([
  'spawn_agent',
])

export function isValidCosActionOp(op) {
  return typeof op === 'string' && COS_ACTION_OP_SET.has(op)
}

function defaultCleanOptStr(raw, maxLen = 200) {
  if (typeof raw !== 'string') return undefined
  const s = raw.trim()
  if (!s) return undefined
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

export function validateChainActionFields(op, item, cleanOptStr = defaultCleanOptStr) {
  if (op === 'start_chain') {
    if (!Array.isArray(item.taskIds) || item.taskIds.length < 1 || item.taskIds.length > COS_CHAIN_MAX_TASKS) {
      return { ok: false, error: `start_chain requires taskIds array with 1..${COS_CHAIN_MAX_TASKS} task IDs or identifiers` }
    }
    const taskIds = []
    for (const rawId of item.taskIds) {
      const clean = cleanOptStr(rawId, 128)
      if (!clean) return { ok: false, error: 'start_chain taskIds must contain non-empty strings' }
      if (!taskIds.includes(clean)) taskIds.push(clean)
    }
    const maxGrantTier = item.maxGrantTier !== undefined ? cleanOptStr(item.maxGrantTier, 32) : 'edit_verify'
    if (!COS_DISPATCH_GRANT_TIERS.includes(maxGrantTier)) {
      return { ok: false, error: `start_chain maxGrantTier must be one of ${COS_DISPATCH_GRANT_TIERS.join(', ')}` }
    }
    const workspaceStrategy = item.workspaceStrategy !== undefined ? cleanOptStr(item.workspaceStrategy, 32) : undefined
    if (workspaceStrategy !== undefined && !COS_CHAIN_WORKSPACE_STRATEGIES.includes(workspaceStrategy)) {
      return { ok: false, error: `start_chain workspaceStrategy must be one of ${COS_CHAIN_WORKSPACE_STRATEGIES.join(', ')}` }
    }
    let ttlMinutes
    if (item.ttlMinutes !== undefined && item.ttlMinutes !== null) {
      const n = Number(item.ttlMinutes)
      if (!Number.isInteger(n) || n < COS_CHAIN_MIN_TTL_MINUTES || n > COS_CHAIN_MAX_TTL_MINUTES) {
        return {
          ok: false,
          error: `start_chain ttlMinutes must be an integer between ${COS_CHAIN_MIN_TTL_MINUTES} and ${COS_CHAIN_MAX_TTL_MINUTES}`,
        }
      }
      ttlMinutes = n
    }
    const grantReason = cleanOptStr(item.grantReason, 320)
    let stepOverrides
    if (item.stepOverrides !== undefined) {
      if (!item.stepOverrides || typeof item.stepOverrides !== 'object' || Array.isArray(item.stepOverrides)) {
        return { ok: false, error: 'start_chain stepOverrides must be a plain object keyed by taskId' }
      }
      stepOverrides = item.stepOverrides
    }
    return {
      ok: true,
      fields: {
        taskIds,
        maxGrantTier,
        ...(workspaceStrategy ? { workspaceStrategy } : {}),
        ...(ttlMinutes !== undefined ? { ttlMinutes } : {}),
        ...(grantReason ? { grantReason } : {}),
        ...(stepOverrides ? { stepOverrides } : {}),
        ...(item.allowTerminalPushOrRestart === true ? { allowTerminalPushOrRestart: true } : {}),
      },
    }
  }
  if (op === 'stop_chain') {
    const chainId = cleanOptStr(item.chainId, 80)
    if (!chainId || !COS_CHAIN_ID_RE.test(chainId)) {
      return { ok: false, error: 'stop_chain requires a valid chainId' }
    }
    const stopReason = cleanOptStr(item.reason, 180)
    return {
      ok: true,
      fields: {
        chainId,
        ...(stopReason ? { reason: stopReason } : {}),
      },
    }
  }
  if (op === 'resume_chain') {
    const chainId = cleanOptStr(item.chainId, 80)
    if (!chainId || !COS_CHAIN_ID_RE.test(chainId)) {
      return { ok: false, error: 'resume_chain requires a valid chainId' }
    }
    const fromTaskId = cleanOptStr(item.fromTaskId, 128)
    let ttlMinutes
    if (item.ttlMinutes !== undefined && item.ttlMinutes !== null) {
      const n = Number(item.ttlMinutes)
      if (!Number.isInteger(n) || n < COS_CHAIN_MIN_TTL_MINUTES || n > COS_CHAIN_MAX_TTL_MINUTES) {
        return {
          ok: false,
          error: `resume_chain ttlMinutes must be an integer between ${COS_CHAIN_MIN_TTL_MINUTES} and ${COS_CHAIN_MAX_TTL_MINUTES}`,
        }
      }
      ttlMinutes = n
    }
    return {
      ok: true,
      fields: {
        chainId,
        ...(fromTaskId ? { fromTaskId } : {}),
        ...(ttlMinutes !== undefined ? { ttlMinutes } : {}),
      },
    }
  }
  return { ok: false, error: `unsupported chain op "${op}"` }
}

function buildCosActionItemSchema() {
  return {
    type: 'object',
    properties: {
      id: { type: 'string' },
      op: { type: 'string', enum: [...COS_ACTION_OPS] },
      label: { type: 'string' },
      reason: { type: 'string' },
      group: { type: 'string' },
      recommended: { type: 'boolean' },
      taskId: { type: 'string' },
      identifier: { type: 'string' },
      title: { type: 'string' },
      brief: { type: 'string' },
      project: { type: 'string' },
      writePaths: { type: 'array', items: { type: 'string' } },
      grantTier: { type: 'string', enum: [...COS_DISPATCH_GRANT_TIERS] },
      allowedBranch: { type: 'string' },
      useWorktree: { type: 'boolean' },
      engine: { type: 'string' },
      sessionId: { type: 'string' },
      message: { type: 'string' },
      behavior: { type: 'string' },
      stage: { type: 'string' },
      chainId: { type: 'string' },
      taskIds: { type: 'array', items: { type: 'string' }, maxItems: COS_CHAIN_MAX_TASKS },
      maxGrantTier: { type: 'string', enum: [...COS_DISPATCH_GRANT_TIERS] },
      workspaceStrategy: { type: 'string', enum: [...COS_CHAIN_WORKSPACE_STRATEGIES] },
      ttlMinutes: { type: 'integer', minimum: COS_CHAIN_MIN_TTL_MINUTES, maximum: COS_CHAIN_MAX_TTL_MINUTES },
      fromTaskId: { type: 'string' },
      repo: { type: 'string' },
      number: { type: 'integer', minimum: 1 },
      expectedHeadSha: { type: 'string' },
      mergeMethod: { type: 'string', enum: [...COS_PR_MERGE_METHODS] },
      body: { type: 'string' },
    },
    required: ['id', 'op'],
    additionalProperties: true,
  }
}

export function buildCosProposeParametersSchema() {
  return {
    type: 'object',
    properties: {
      title: { type: 'string', maxLength: 120 },
      brief: { type: 'string', maxLength: 600 },
      deskId: { type: 'string', maxLength: 64 },
      tradeoffs: {
        type: 'array',
        maxItems: COS_MAX_DECISION_TRADEOFFS,
        items: { type: 'string', maxLength: 240 },
      },
      detailsRef: {
        type: 'object',
        properties: {
          artifactId: { type: 'string', maxLength: 160 },
          taskId: { type: 'string', maxLength: 80 },
          identifier: { type: 'string', maxLength: 40 },
          sessionId: { type: 'string', maxLength: 120 },
          url: { type: 'string', maxLength: 320 },
        },
        additionalProperties: false,
      },
      sourceKey: { type: 'string', maxLength: 160 },
      options: {
        type: 'array',
        minItems: 1,
        maxItems: COS_MAX_DECISION_OPTIONS,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', maxLength: 48 },
            label: { type: 'string', maxLength: 160 },
            summary: { type: 'string', maxLength: 320 },
            consequence: { type: 'string', maxLength: 320 },
            recommended: { type: 'boolean' },
            actions: {
              type: 'array',
              maxItems: COS_MAX_ACTION_CARD_ITEMS,
              items: buildCosActionItemSchema(),
            },
            editableFields: {
              type: 'array',
              maxItems: COS_DECISION_EDITABLE_FIELDS.length,
              items: { type: 'string', enum: [...COS_DECISION_EDITABLE_FIELDS] },
            },
            wakeDeskAfterExecute: { type: 'boolean' },
          },
          required: ['id', 'label'],
          additionalProperties: false,
        },
      },
      actions: {
        type: 'array',
        minItems: 1,
        maxItems: COS_MAX_ACTION_CARD_ITEMS,
        items: buildCosActionItemSchema(),
      },
    },
    required: ['title', 'brief'],
    additionalProperties: false,
  }
}
