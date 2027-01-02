/**
 * Pure projection layer for cross-turn quiet-activity folding and Fail-Open
 * escape hatches (E1–E10).
 *
 * Keeps the transcript calm by collapsing closed, low-signal background turns
 * (e.g. `NO_REPLY` confirmations, silent tool checks) and adjacent idle ambient
 * context notices into stable single-line `QuietActivityGroup` entries while
 * failing open on any error, attention notice, human participation, approval,
 * action card, substantive reply, receipt anomaly, search reveal, or verbose
 * view mode.
 */
import type {
  AssistantBlock,
  ContextMessageNode,
  ConversationLocation,
  ConversationTimelineSnapshot,
  RenderEntry,
  ToolCallBlock,
  TurnLocation,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatConversationViewNode, ChatNode } from '../contract/chat-nodes.ts'
import { isSettledTool } from '../contract/chat-nodes.ts'
import type { EventNoticeRole, EventNoticeSalience } from '../contract/event-notice.ts'
import { isAtOrOutside } from '../contract/group-tree.ts'
import type { ChatLocationNodeIndex, ChatNodeStore } from '../contract/snapshot.ts'
import type { ChatPresentationPolicy } from '../presentation-policy.ts'
import { classifyEventNoticeSalience, type EventNoticeBatchEntry } from '../chat/event-notice-parser.ts'
import { chatRenderKey } from '../chat/render-entry.ts'
import { turnTriggerDetails } from '../chat/turn-trigger.ts'

/** High-level turn salience tier produced by {@link classifyTurnSalience}. */
export type TurnSalience = 'quiet_turn' | 'substantive_event' | 'attention' | 'human'

/** Explicit Fail-Open escape hatch reason (E1–E10) when a turn does not fold. */
export type EscapeHatchReason =
  | 'E1_open_or_active_turn'
  | 'E2_error_or_tool_failure'
  | 'E3_attention_notice'
  | 'E4_approval_or_question'
  | 'E5_action_card'
  | 'E6_substantive_reply_or_artifact'
  | 'E7_human_input'
  | 'E8_receipt_anomaly'
  | 'E9_search_or_highlight'
  | 'E10_unknown_or_verbose'

/** Summarized activity metrics extracted from one closed Turn. */
export interface TurnActivityMetrics {
  readonly toolCallCount: number
  readonly readToolCount: number
  readonly writeActionCount: number
  readonly dispatchCount: number
  readonly quietReplyText: string | null
  readonly triggerKind: string | null
  readonly triggerNode: ContextMessageNode | null
  readonly contextNodes: readonly ContextMessageNode[]
  readonly time: number | undefined
  readonly searchText: string
}

/** Classification result for one Turn. */
export interface TurnSalienceResult {
  readonly salience: TurnSalience
  readonly escapeReason?: EscapeHatchReason | undefined
  readonly metrics: TurnActivityMetrics
}

/** Inputs accepted by {@link classifyTurnSalience}. */
export interface TurnSalienceInput {
  readonly turn: number
  readonly nodes: readonly ChatConversationViewNode[]
  readonly turnLocation?: TurnLocation | undefined
  readonly policy?: Pick<ChatPresentationPolicy, 'mode'> | undefined
  /** E9: explicitly revealed node keys (search match / deep link / highlight). */
  readonly revealedKeys?: ReadonlySet<string> | undefined
  /** E9: explicitly revealed turns (search match / deep link / navigation). */
  readonly revealedTurns?: ReadonlySet<number> | undefined
}

/** One member inside a collapsed {@link QuietActivityGroup}. */
export type QuietActivityMember =
  | {
    readonly kind: 'quiet-turn'
    readonly key: string
    readonly turn: number
    readonly entries: readonly RenderEntry[]
    readonly metrics: TurnActivityMetrics
  }
  | {
    readonly kind: 'ambient-notice'
    readonly key: string
    readonly turn: number | undefined
    readonly entry: Extract<RenderEntry, { kind: 'node' }>
    readonly node: ChatNode<'context' | 'turn-trigger'>
    readonly role: EventNoticeRole
    readonly time: number | undefined
    readonly searchText: string
  }

/** Aggregated quiet-activity display item covering 1+ quiet turns and adjacent ambient notices. */
export interface QuietActivityGroup {
  readonly kind: 'quiet-activity'
  /** Stable React key anchored on the first member's node key. */
  readonly key: string
  /** Primary anchor key for viewport scrolling (first quiet turn anchor or first member key). */
  readonly anchorKey: string
  /** Every member node key absorbed into this group (for deep-link / jump resolution). */
  readonly memberKeys: readonly string[]
  /** Ascending turn numbers covered by this group. */
  readonly turns: readonly number[]
  readonly firstTurn: number | undefined
  readonly members: readonly QuietActivityMember[]
  readonly quietTurnCount: number
  readonly ambientNoticeCount: number
  readonly totalToolCallCount: number
  readonly totalReadToolCount: number
  readonly totalWriteActionCount: number
  readonly totalDispatchCount: number
  readonly startTime: number | undefined
  readonly endTime: number | undefined
}

/** Consecutive notice batch item rendered by `NoticeBatchView`. */
export interface NoticeBatchFlowItem {
  readonly kind: 'notice-batch'
  readonly key: string
  readonly firstEntry: Extract<RenderEntry, { kind: 'node' }>
  readonly entries: readonly Extract<RenderEntry, { kind: 'node' }>[]
  readonly items: readonly EventNoticeBatchEntry[]
  readonly hasTrigger: boolean
  readonly turn: number | undefined
}

/** Top-level projected display item rendered by `ChatFlow`. */
export type FlowDisplayItem =
  | {
    readonly kind: 'entry'
    readonly key: string
    readonly entry: RenderEntry
  }
  | NoticeBatchFlowItem
  | QuietActivityGroup

/** Additional runtime options for {@link groupChatFlowEntries}. */
export interface GroupChatFlowOptions {
  readonly locations?: ChatLocationNodeIndex | undefined
  /** Keep the latest completed Turn uncollapsed while `collapseTiming === 'next-input'`. */
  readonly deferCollapse?: boolean | undefined
  readonly revealedKeys?: ReadonlySet<string> | undefined
  readonly revealedTurns?: ReadonlySet<number> | undefined
}

const QUIET_NO_REPLY_RE = /^[\s`*_~"'“”‘’([{【「『<（]*NO_REPLY[\s`*_~"'“”‘’)\]}】」』>）.!。！]*$/u
const ACTION_CARD_FENCE_RE = /(?:\`\`\`|~~~)\s*action-card\b/i
const COS_RECEIPT_FENCE_RE = /```cos-receipt\b([\s\S]*?)```/i
const REPLY_ONLY_PROPOSAL_RE = /\bREPLY_ONLY\b/
const COS_ATTENTION_TEXT_RE = /\[needs_attention\]|\b(?:needs_attention|chain_halt|routine_due|escalation)\b/i
const COS_WORKER_ANOMALY_RE = /\boutcome=(?:error|failed|blocked)\b|\banomaly=\S+/i
const COS_RECEIPT_ERR_RE = /\breceipt=(?:structured|extracted)\((?:failed|blocked|error)\)/i
const ACP_TIMEOUT_PREFIX_RE = /^Subagent\s+.+?\s+\([^)]+\)\s+ended an earlier turn with pending\s+/i
const ACP_ATTENTION_TEXT_RE = /\b(timeout|timed out|failed|error)\b/i

const MAX_TOOL_SUBCALL_DEPTH = 16
const MAX_SEARCH_TEXT_CHARS = 1200

const HUMAN_NODE_KINDS = new Set<string>([
  'user',
  'steering',
  'command',
  'command-input',
  'manual-compaction',
])

const INTERACTION_NODE_KINDS = new Set<string>([
  'user-approval',
  'question-reply',
  'acp.interaction',
  'submitted-plan',
])

const SAFE_QUIET_TURN_NODE_KINDS = new Set<string>([
  'turn-trigger',
  'context',
  'turn-process',
  'assistant-step',
  'tool-call',
  'turn-tail',
  'model-retry',
  'batch-top',
  'tool-tail',
  'request-prompt',
])

const ATTENTION_SEVERITIES = new Set<string>([
  'error',
  'warning',
  'urgent',
  'urgent_action',
  'attention',
  'critical',
])

const ATTENTION_STATUSES = new Set<string>([
  'error',
  'warning',
  'failed',
  'timeout',
  'aborted',
  'killed',
  'denied',
  'blocked',
  'unconfirmed',
  'stopped',
  'rejected',
  'interrupted',
  'unknown',
])

const INTERACTIVE_TOOL_NAMES = new Set<string>([
  'ask_user_question',
  'ask_question',
  'exit_plan_mode',
  'request_approval',
  'cos_propose',
  'dsh_propose',
])

const ARTIFACT_TOOL_NAMES = new Set<string>([
  'artifact_present',
  'present_artifact',
  'cos_artifact',
])

const DISPATCH_TOOL_NAMES = new Set<string>([
  'cos_dispatch',
  'spawn_agent',
  'subagent',
])

const WRITE_ACTION_TOOL_NAMES = new Set<string>([
  'cos_dispatch',
  'cos_steer',
  'cos_manage',
  'cos_chain',
  'cos_shift',
  'spawn_agent',
  'subagent',
  'send_message',
  'dsh_act',
  'paseo_sync',
  'write',
  'edit',
  'bash',
  'notebook_edit',
])

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function normalizeToolName(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  const mcpSep = trimmed.lastIndexOf('__')
  return (mcpSep >= 0 ? trimmed.slice(mcpSep + 2) : trimmed).toLowerCase()
}

function joinContentText(content: ContextMessageNode['content']): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && block.text.trim() !== '') {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

function hasUnknownNoticeBlock(content: ContextMessageNode['content']): boolean {
  for (const block of content) {
    if (block.type !== 'text' && block.type !== 'tool-addition' && block.type !== 'tool-removal') {
      return true
    }
  }
  return false
}

function locationTurn(location: ConversationLocation | undefined): TurnLocation | undefined {
  if (location === undefined) return undefined
  return location.kind === 'turn' || location.kind === 'step' ? location.turn : undefined
}

function turnOfNode(node: ChatConversationViewNode | undefined): number | undefined {
  return locationTurn(node?.location)?.turn
}

function firstMemberKeyOfGroupKey(groupKey: string): string | undefined {
  if (!groupKey.startsWith('[')) return undefined
  try {
    const parsed: unknown = JSON.parse(groupKey)
    if (Array.isArray(parsed) && parsed[0] === 'process' && typeof parsed[1] === 'string') {
      return parsed[1]
    }
  } catch {
    return undefined
  }
  return undefined
}

function turnOfEntry(entry: RenderEntry, nodeStore: ChatNodeStore): number | undefined {
  if (entry.kind === 'node') return turnOfNode(nodeStore.get(entry.key))
  const firstMemberKey = firstMemberKeyOfGroupKey(entry.key)
  return firstMemberKey === undefined ? undefined : turnOfNode(nodeStore.get(firstMemberKey))
}

function primaryKeyOfEntry(entry: RenderEntry): string {
  if (entry.kind === 'node') return entry.key
  return firstMemberKeyOfGroupKey(entry.key) ?? entry.key
}

function boundSearchText(parts: readonly string[]): string {
  let out = ''
  for (const part of parts) {
    const cleaned = part.replace(/\s+/g, ' ').trim()
    if (cleaned === '') continue
    out = out === '' ? cleaned : `${out} ${cleaned}`
    if (out.length >= MAX_SEARCH_TEXT_CHARS) return out.slice(0, MAX_SEARCH_TEXT_CHARS)
  }
  return out
}

function checkNoticeEscape(
  role: EventNoticeRole,
  data: ContextMessageNode,
): EscapeHatchReason | null {
  if (hasUnknownNoticeBlock(data.content)) return 'E10_unknown_or_verbose'
  const source = asRecord(data.source)
  const kind = readString(source, 'kind')
  const rawText = joinContentText(data.content)

  if (kind === 'chief-of-staff-reply-only') return 'E5_action_card'
  if (ACTION_CARD_FENCE_RE.test(rawText) || REPLY_ONLY_PROPOSAL_RE.test(rawText)) {
    return 'E5_action_card'
  }

  const builtInSalience = classifyEventNoticeSalience(role, data)
  if (builtInSalience === 'attention') {
    return kind === 'action-cards' ? 'E5_action_card' : 'E3_attention_notice'
  }

  const declaredSalience = readString(source, 'salience')?.toLowerCase()
  if (declaredSalience === 'attention') return 'E3_attention_notice'

  const severity = readString(source, 'severity')?.toLowerCase()
  if (severity !== undefined && ATTENTION_SEVERITIES.has(severity)) return 'E3_attention_notice'

  const state = readString(source, 'state')?.toLowerCase()
  const status = readString(source, 'status')?.toLowerCase()
  if ((state !== undefined && ATTENTION_STATUSES.has(state)) || (status !== undefined && ATTENTION_STATUSES.has(status))) {
    return 'E3_attention_notice'
  }

  if (kind === 'acp-delivery' && (ACP_TIMEOUT_PREFIX_RE.test(rawText) || ACP_ATTENTION_TEXT_RE.test(rawText))) {
    return 'E3_attention_notice'
  }

  if (
    (kind === 'chief-of-staff' || kind === 'chief-of-staff-auto-relay')
    && (
      COS_ATTENTION_TEXT_RE.test(rawText)
      || COS_WORKER_ANOMALY_RE.test(rawText)
      || COS_RECEIPT_ERR_RE.test(rawText)
    )
  ) {
    return 'E3_attention_notice'
  }

  return null
}

function parseJsonRecord(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    return asRecord(JSON.parse(trimmed))
  } catch {
    return null
  }
}

function hasReceiptPayloadAnomaly(payload: Record<string, unknown>, toolName?: string): boolean {
  if (payload['ok'] === false) return true
  if (payload['startFailed'] === true || payload['bookkeepingPending'] === true) return true
  if (payload['unknown'] === true || payload['executionDegraded'] === true) return true
  if (asRecord(payload['executionWarning']) !== null) return true
  if (payload['unconfirmed'] === true || payload['confirmed'] === false) return true
  if (payload['needsConfirmation'] === true || payload['needsAttention'] === true) return true
  const code = readString(payload, 'code')?.toLowerCase()
  if (code === 'dispatch_outcome_unknown') return true
  const sendStatus = readString(payload, 'sendStatus')?.toLowerCase()
  if (sendStatus === 'failed' || sendStatus === 'unknown') return true
  const stopStatus = readString(payload, 'stopStatus')?.toLowerCase()
  if (stopStatus === 'failed' || stopStatus === 'unknown') return true
  if (toolName === 'cos_steer' && readString(payload, 'behavior')?.toLowerCase() === 'interrupt') {
    const confirmedStop = payload['cancelled'] === true
      || payload['alreadyIdle'] === true
      || stopStatus === 'stopped'
      || stopStatus === 'idle'
    if (!confirmedStop) return true
  }
  const outcome = readString(payload, 'outcome')?.toLowerCase()
  if (outcome !== undefined && ATTENTION_STATUSES.has(outcome)) return true
  const actionResult = readString(payload, 'actionResult')?.toLowerCase()
  if (actionResult !== undefined && ATTENTION_STATUSES.has(actionResult)) return true
  const status = readString(payload, 'status')?.toLowerCase()
  if (status !== undefined && ATTENTION_STATUSES.has(status)) return true
  return false
}

interface ToolInspectionResult {
  readonly escape: EscapeHatchReason | null
  readonly toolCallCount: number
  readonly readToolCount: number
  readonly writeActionCount: number
  readonly dispatchCount: number
}

function inspectToolTree(root: ToolCallBlock): ToolInspectionResult {
  let toolCallCount = 0
  let readToolCount = 0
  let writeActionCount = 0
  let dispatchCount = 0
  const seen = new Set<string>()

  const visit = (block: ToolCallBlock, depth: number): EscapeHatchReason | null => {
    if (depth > MAX_TOOL_SUBCALL_DEPTH) return null
    if (block.callId !== '') {
      if (seen.has(block.callId)) return null
      seen.add(block.callId)
    }

    if (!isSettledTool(block)) return 'E1_open_or_active_turn'
    if (block.isError || block.error !== undefined) return 'E2_error_or_tool_failure'

    const name = normalizeToolName(block.name !== '' ? block.name : (block.call?.name ?? ''))
    if (INTERACTIVE_TOOL_NAMES.has(name)) {
      return name === 'cos_propose' || name === 'dsh_propose'
        ? 'E5_action_card'
        : 'E4_approval_or_question'
    }
    if (ARTIFACT_TOOL_NAMES.has(name)) return 'E6_substantive_reply_or_artifact'

    const text = joinContentText(block.content)
    const payload = parseJsonRecord(text)
    if (payload !== null && hasReceiptPayloadAnomaly(payload, name)) {
      return 'E8_receipt_anomaly'
    }

    toolCallCount += 1
    if (DISPATCH_TOOL_NAMES.has(name)) {
      dispatchCount += 1
      writeActionCount += 1
    } else if (WRITE_ACTION_TOOL_NAMES.has(name)) {
      writeActionCount += 1
    } else {
      readToolCount += 1
    }

    for (const sub of block.subCalls) {
      const subEscape = visit(sub, depth + 1)
      if (subEscape !== null) return subEscape
    }
    return null
  }

  const escape = visit(root, 0)
  return { escape, toolCallCount, readToolCount, writeActionCount, dispatchCount }
}

function inspectAssistantBlocks(
  blocks: readonly AssistantBlock[],
): { readonly escape: EscapeHatchReason | null; readonly quietReplyText: string | null } {
  const textParts: string[] = []
  for (const block of blocks) {
    switch (block.kind) {
      case 'tool-call':
      case 'reasoning':
        continue
      case 'image':
        return { escape: 'E6_substantive_reply_or_artifact', quietReplyText: null }
      case 'other':
        return { escape: 'E10_unknown_or_verbose', quietReplyText: null }
      case 'text': {
        const trimmed = block.text.trim()
        if (trimmed === '') continue
        if (ACTION_CARD_FENCE_RE.test(trimmed) || REPLY_ONLY_PROPOSAL_RE.test(trimmed)) {
          return { escape: 'E5_action_card', quietReplyText: null }
        }
        const receiptMatch = COS_RECEIPT_FENCE_RE.exec(trimmed)
        if (receiptMatch !== null) {
          const parsed = parseJsonRecord(receiptMatch[1] ?? '')
          if (parsed !== null && hasReceiptPayloadAnomaly(parsed)) {
            return { escape: 'E8_receipt_anomaly', quietReplyText: null }
          }
          return { escape: 'E6_substantive_reply_or_artifact', quietReplyText: null }
        }
        textParts.push(trimmed)
        break
      }
      default:
        return { escape: 'E10_unknown_or_verbose', quietReplyText: null }
    }
  }
  if (textParts.length === 0) return { escape: null, quietReplyText: null }
  const joined = textParts.join('\n')
  if (isQuietReplyText(joined)) {
    return { escape: null, quietReplyText: joined }
  }
  return { escape: 'E6_substantive_reply_or_artifact', quietReplyText: null }
}

function nodeTimeOf(node: ChatNode): number | undefined {
  switch (node.kind) {
    case 'turn-trigger':
    case 'context':
    case 'assistant-step':
    case 'turn-tail':
      return node.data.time
    case 'tool-call':
      return isSettledTool(node.data.root) ? node.data.root.time : undefined
    default:
      return undefined
  }
}

/**
 * Host-native check for canonical quiet confirmation replies (`NO_REPLY` with
 * optional markdown/punctuation wrapping). Applies to every session, not only
 * Chief-of-Staff sessions.
 * @param text - candidate assistant text.
 * @returns true when the text is a pure single-line `NO_REPLY` confirmation.
 */
export function isQuietReplyText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.includes('\n') || trimmed.includes('\r')) return false
  return QUIET_NO_REPLY_RE.test(trimmed)
}

/**
 * Classify a Turn into one of four salience tiers while enforcing all 10
 * Fail-Open escape hatches (E1–E10). Any ambiguity or failure exits folding.
 * @param input - Turn nodes, lifecycle boundary, presentation mode, and reveal overrides.
 * @returns Turn salience, optional escape reason, and extracted audit metrics.
 */
export function classifyTurnSalience(input: TurnSalienceInput): TurnSalienceResult {
  const { turn, nodes, policy, revealedKeys, revealedTurns } = input
  let triggerNode: ContextMessageNode | null = null
  let triggerKind: string | null = null
  const contextNodes: ContextMessageNode[] = []
  let toolCallCount = 0
  let readToolCount = 0
  let writeActionCount = 0
  let dispatchCount = 0
  let quietReplyText: string | null = null
  let latestTime: number | undefined
  const searchParts: string[] = []
  let hasVisibleNode = false

  const turnLoc = input.turnLocation ?? nodes.reduce<TurnLocation | undefined>(
    (found, node) => found ?? locationTurn(node.location),
    undefined,
  )

  if (turnLoc?.end?.time !== undefined) latestTime = turnLoc.end.time
  else if (turnLoc?.start?.time !== undefined) latestTime = turnLoc.start.time

  let hasHuman = false
  let hasInteraction = false
  let hasActionCard = false
  let hasErrorOrFailure = false
  let hasAttentionNotice = false
  let hasSubstantiveReply = false
  let hasReceiptAnomaly = false
  let hasUnknown = false
  let hasRunning = false

  for (const raw of nodes) {
    const node = raw as ChatNode
    if (node.visibility === 'visible') hasVisibleNode = true
    const time = nodeTimeOf(node)
    if (time !== undefined && (latestTime === undefined || time > latestTime)) latestTime = time

    if (HUMAN_NODE_KINDS.has(node.kind)) {
      hasHuman = true
      continue
    }
    if (INTERACTION_NODE_KINDS.has(node.kind)) {
      hasInteraction = true
      continue
    }
    if (node.kind === 'action-card' as string) {
      hasActionCard = true
      continue
    }
    if (node.kind === 'turn-error' || node.kind === 'turn-max-tokens') {
      hasErrorOrFailure = true
      continue
    }
    if (!SAFE_QUIET_TURN_NODE_KINDS.has(node.kind)) {
      hasUnknown = true
      continue
    }

    switch (node.kind) {
      case 'model-retry': {
        if (node.data.failed || node.data.inFlight) hasErrorOrFailure = true
        break
      }
      case 'turn-trigger': {
        if (triggerNode === null) {
          triggerNode = node.data
          triggerKind = readString(asRecord(node.data.source), 'kind')
        }
        const text = joinContentText(node.data.content)
        if (text !== '') searchParts.push(text)
        const noticeEscape = checkNoticeEscape('turn-trigger', node.data)
        if (noticeEscape === 'E5_action_card') hasActionCard = true
        else if (noticeEscape === 'E10_unknown_or_verbose') hasUnknown = true
        else if (noticeEscape !== null) hasAttentionNotice = true
        break
      }
      case 'context': {
        contextNodes.push(node.data)
        const text = joinContentText(node.data.content)
        if (text !== '') searchParts.push(text)
        const noticeEscape = checkNoticeEscape('context', node.data)
        if (noticeEscape === 'E5_action_card') hasActionCard = true
        else if (noticeEscape === 'E10_unknown_or_verbose') hasUnknown = true
        else if (noticeEscape !== null) hasAttentionNotice = true
        break
      }
      case 'tool-call': {
        const inspected = inspectToolTree(node.data.root)
        toolCallCount += inspected.toolCallCount
        readToolCount += inspected.readToolCount
        writeActionCount += inspected.writeActionCount
        dispatchCount += inspected.dispatchCount
        if (inspected.escape === 'E1_open_or_active_turn') hasRunning = true
        else if (inspected.escape === 'E2_error_or_tool_failure') hasErrorOrFailure = true
        else if (inspected.escape === 'E4_approval_or_question') hasInteraction = true
        else if (inspected.escape === 'E5_action_card') hasActionCard = true
        else if (inspected.escape === 'E6_substantive_reply_or_artifact') hasSubstantiveReply = true
        else if (inspected.escape === 'E8_receipt_anomaly') hasReceiptAnomaly = true
        break
      }
      case 'assistant-step': {
        if (node.data.status === 'running') {
          hasRunning = true
          break
        }
        if (node.data.status === 'interrupted') {
          hasErrorOrFailure = true
          break
        }
        const inspected = inspectAssistantBlocks(node.data.blocks)
        if (inspected.quietReplyText !== null) {
          quietReplyText = inspected.quietReplyText
          searchParts.push(inspected.quietReplyText)
        }
        if (inspected.escape === 'E5_action_card') hasActionCard = true
        else if (inspected.escape === 'E6_substantive_reply_or_artifact') hasSubstantiveReply = true
        else if (inspected.escape === 'E8_receipt_anomaly') hasReceiptAnomaly = true
        else if (inspected.escape === 'E10_unknown_or_verbose') hasUnknown = true
        break
      }
      default:
        break
    }
  }

  const metrics: TurnActivityMetrics = {
    toolCallCount,
    readToolCount,
    writeActionCount,
    dispatchCount,
    quietReplyText,
    triggerKind,
    triggerNode,
    contextNodes,
    time: latestTime,
    searchText: boundSearchText(searchParts),
  }

  // E10: verbose mode never folds.
  if (policy?.mode === 'verbose') {
    return { salience: hasHuman ? 'human' : 'substantive_event', escapeReason: 'E10_unknown_or_verbose', metrics }
  }
  // E7: any human participation keeps the Turn out of quiet folding.
  if (hasHuman) {
    return { salience: 'human', escapeReason: 'E7_human_input', metrics }
  }
  // E1: open, unclosed, running, or mid-window truncated Turns never fold.
  if (turnLoc === undefined || turnLoc.status !== 'closed' || turnLoc.start === undefined || hasRunning) {
    return { salience: 'substantive_event', escapeReason: 'E1_open_or_active_turn', metrics }
  }
  // E2: non-completed Turn end or any error/max-tokens/failed retry/tool error.
  const endReasonKind = turnLoc.end?.data.reason.kind
  if (hasErrorOrFailure || (endReasonKind !== undefined && endReasonKind !== 'completed')) {
    return { salience: 'attention', escapeReason: 'E2_error_or_tool_failure', metrics }
  }
  // E3: warning/error/attention notice.
  if (hasAttentionNotice) {
    return { salience: 'attention', escapeReason: 'E3_attention_notice', metrics }
  }
  // E4: approval / question / interaction / plan submission.
  if (hasInteraction) {
    return { salience: 'attention', escapeReason: 'E4_approval_or_question', metrics }
  }
  // E5: action-card fence, proposal, or failed action-card receipt.
  if (hasActionCard) {
    return { salience: 'attention', escapeReason: 'E5_action_card', metrics }
  }
  // E8: coordination receipt anomaly (failed / unconfirmed / blocked / pending bookkeeping).
  if (hasReceiptAnomaly) {
    return { salience: 'attention', escapeReason: 'E8_receipt_anomaly', metrics }
  }
  // E6: substantive assistant reply prose or image/artifact deliverable (also implements Q3 Tier 2).
  if (hasSubstantiveReply) {
    return { salience: 'substantive_event', escapeReason: 'E6_substantive_reply_or_artifact', metrics }
  }
  // E10: unknown surface nodes or non-text unknown blocks.
  if (hasUnknown) {
    return { salience: 'substantive_event', escapeReason: 'E10_unknown_or_verbose', metrics }
  }
  // E9: search match / deep link / highlight override.
  if (revealedTurns?.has(turn) === true || (revealedKeys !== undefined && nodes.some(node => revealedKeys.has(node.key)))) {
    return { salience: 'substantive_event', escapeReason: 'E9_search_or_highlight', metrics }
  }

  // Tier 1 closing proof: explicit NO_REPLY, silent tool run, or background/ambient notice with empty reply.
  const hasQuietClosingEvidence = quietReplyText !== null
    || toolCallCount > 0
    || triggerNode !== null
    || contextNodes.length > 0

  if (!hasVisibleNode || !hasQuietClosingEvidence) {
    return { salience: 'substantive_event', escapeReason: 'E10_unknown_or_verbose', metrics }
  }

  return { salience: 'quiet_turn', metrics }
}

interface BatchableNotice {
  readonly role: EventNoticeRole
  readonly node: ChatNode<'turn-trigger' | 'context'>
  readonly turn: number | undefined
  readonly salience: EventNoticeSalience
}

function isTurnProcessContextMember(
  node: ChatNode<'context'>,
  nodeStore: ChatNodeStore,
  foldCompleted: boolean,
): boolean {
  if (!foldCompleted) return false
  const presentation = nodeStore.processSource(node.key).getSnapshot()
  const spec = presentation?.spec
  if (presentation === undefined || spec === undefined) return false
  if (presentation.turn !== spec.turn || (!presentation.turnStarted && !presentation.turnClosed)) return false
  if (isAtOrOutside(node, 'turn')) return false
  if (node.anchorSeq < spec.processStartSeq) return false
  return !presentation.turnClosed || spec.answerAnchorSeq === null || node.anchorSeq < spec.answerAnchorSeq
}

function asBatchableNotice(
  node: ChatConversationViewNode | undefined,
  nodeStore: ChatNodeStore,
  foldCompleted: boolean,
): BatchableNotice | null {
  if (node === undefined || node.visibility === 'hidden') return null
  if (node.kind === 'turn-trigger') {
    const turn = turnOfNode(node)
    if (turn === undefined) return null
    const routed = node as ChatNode<'turn-trigger'>
    if (turnTriggerDetails(routed.data).compact) return null
    return {
      role: 'turn-trigger',
      node: routed,
      turn,
      salience: classifyEventNoticeSalience('turn-trigger', routed.data),
    }
  }
  if (node.kind === 'context') {
    const routed = node as ChatNode<'context'>
    if (isTurnProcessContextMember(routed, nodeStore, foldCompleted)) return null
    if (checkNoticeEscape('context', routed.data) !== null) return null
    const salience = classifyEventNoticeSalience('context', routed.data)
    if (salience === 'attention') return null
    return {
      role: 'context',
      node: routed,
      turn: turnOfNode(node),
      salience,
    }
  }
  return null
}

function canJoinNoticeBatch(
  batch: readonly BatchableNotice[],
  batchTurn: number | undefined,
  next: BatchableNotice,
): { readonly ok: boolean; readonly turn: number | undefined } {
  const hasContext = batch.some(item => item.role === 'context')
  const hasAttention = batch.some(item => item.salience === 'attention')

  if (next.salience === 'attention' && hasContext) return { ok: false, turn: batchTurn }
  if (hasAttention && next.role === 'context') return { ok: false, turn: batchTurn }

  if (batchTurn !== undefined) {
    return next.turn === batchTurn
      ? { ok: true, turn: batchTurn }
      : { ok: false, turn: batchTurn }
  }
  if (next.turn === undefined) return { ok: true, turn: undefined }
  // Ambient context emitted outside a Turn (e.g. idle [SCHEDULE CHANGE]) may merge
  // with the opening boundary of the immediately following Turn.
  const allAmbientContext = batch.every(item => item.role === 'context' && item.salience === 'ambient')
  return allAmbientContext
    ? { ok: true, turn: next.turn }
    : { ok: false, turn: batchTurn }
}

type SegmentUnit =
  | { readonly kind: 'quiet-turn'; readonly member: Extract<QuietActivityMember, { kind: 'quiet-turn' }> }
  | { readonly kind: 'ambient-notice'; readonly member: Extract<QuietActivityMember, { kind: 'ambient-notice' }> }
  | { readonly kind: 'raw'; readonly entry: RenderEntry }

function collectTurnNodes(
  turn: number,
  nodeStore: ChatNodeStore,
  locations?: ChatLocationNodeIndex,
): readonly ChatConversationViewNode[] {
  if (locations !== undefined) {
    const out: ChatConversationViewNode[] = []
    for (const key of locations.getTurn(turn)) {
      const node = nodeStore.get(key)
      if (node !== undefined) out.push(node)
    }
    return out
  }
  const out: ChatConversationViewNode[] = []
  for (const node of nodeStore.values()) {
    if (turnOfNode(node) === turn) out.push(node)
  }
  return out
}

function buildQuietActivityGroup(members: readonly QuietActivityMember[]): QuietActivityGroup {
  const firstMember = members[0]
  if (firstMember === undefined) {
    throw new Error('QuietActivityGroup requires at least one member')
  }
  const turns: number[] = []
  const seenTurns = new Set<number>()
  const memberKeys: string[] = []
  const seenKeys = new Set<string>()
  const addKey = (key: string): void => {
    if (key !== '' && !seenKeys.has(key)) {
      seenKeys.add(key)
      memberKeys.push(key)
    }
  }

  let quietTurnCount = 0
  let ambientNoticeCount = 0
  let totalToolCallCount = 0
  let totalReadToolCount = 0
  let totalWriteActionCount = 0
  let totalDispatchCount = 0
  let startTime: number | undefined
  let endTime: number | undefined
  let firstQuietTurnAnchor: string | undefined

  const recordTime = (time: number | undefined): void => {
    if (time === undefined || !Number.isFinite(time)) return
    if (startTime === undefined || time < startTime) startTime = time
    if (endTime === undefined || time > endTime) endTime = time
  }

  for (const member of members) {
    addKey(member.key)
    if (member.kind === 'quiet-turn') {
      quietTurnCount += 1
      if (!seenTurns.has(member.turn)) {
        seenTurns.add(member.turn)
        turns.push(member.turn)
      }
      if (firstQuietTurnAnchor === undefined) firstQuietTurnAnchor = member.key
      for (const entry of member.entries) {
        addKey(primaryKeyOfEntry(entry))
      }
      totalToolCallCount += member.metrics.toolCallCount
      totalReadToolCount += member.metrics.readToolCount
      totalWriteActionCount += member.metrics.writeActionCount
      totalDispatchCount += member.metrics.dispatchCount
      recordTime(member.metrics.time)
    } else {
      ambientNoticeCount += 1
      addKey(member.entry.key)
      recordTime(member.time)
    }
  }

  return {
    kind: 'quiet-activity',
    key: firstMember.key,
    anchorKey: firstQuietTurnAnchor ?? firstMember.key,
    memberKeys,
    turns,
    firstTurn: turns[0],
    members,
    quietTurnCount,
    ambientNoticeCount,
    totalToolCallCount,
    totalReadToolCount,
    totalWriteActionCount,
    totalDispatchCount,
    startTime,
    endTime,
  }
}

function flushRawEntries(
  rawEntries: readonly RenderEntry[],
  nodeStore: ChatNodeStore,
  foldCompleted: boolean,
  out: FlowDisplayItem[],
): void {
  for (let index = 0; index < rawEntries.length; index += 1) {
    const entry = rawEntries[index]
    if (entry === undefined) continue
    if (entry.kind === 'node' && entry.groupPart === undefined) {
      const firstNotice = asBatchableNotice(nodeStore.get(entry.key), nodeStore, foldCompleted)
      if (firstNotice !== null) {
        const batchEntries: Extract<RenderEntry, { kind: 'node' }>[] = [entry]
        const batchMembers: BatchableNotice[] = [firstNotice]
        let batchTurn = firstNotice.turn
        while (index + 1 < rawEntries.length) {
          const nextEntry = rawEntries[index + 1]
          if (nextEntry === undefined || nextEntry.kind !== 'node' || nextEntry.groupPart !== undefined) break
          const nextNotice = asBatchableNotice(nodeStore.get(nextEntry.key), nodeStore, foldCompleted)
          if (nextNotice === null) break
          const join = canJoinNoticeBatch(batchMembers, batchTurn, nextNotice)
          if (!join.ok) break
          batchTurn = join.turn
          batchEntries.push(nextEntry)
          batchMembers.push(nextNotice)
          index += 1
        }
        if (batchEntries.length >= 2) {
          out.push({
            kind: 'notice-batch',
            key: chatRenderKey(entry),
            firstEntry: entry,
            entries: batchEntries,
            items: batchMembers.map(member => ({ role: member.role, node: member.node.data })),
            hasTrigger: batchMembers.some(member => member.role === 'turn-trigger'),
            turn: batchTurn,
          })
          continue
        }
      }
    }
    out.push({ kind: 'entry', key: chatRenderKey(entry), entry })
  }
}

/**
 * Pure projection transforming raw `RenderEntry[]` into stable `FlowDisplayItem[]`
 * (regular entries, `NoticeBatchFlowItem`, and cross-turn `QuietActivityGroup`).
 *
 * - `verbose` mode: emits every entry unchanged (E10).
 * - `detailed` mode: folds each `quiet_turn` into its own 1-line group without
 *   merging across turns.
 * - `compact` / `standard` modes: merges 1+ consecutive `quiet_turn`s together
 *   with directly adjacent idle `ambient` notices into one `QuietActivityGroup`,
 *   using the first member's `nodeKey` as its stable key.
 * - Non-quiet entries continue through `NoticeBatchView` batching (Tier 2 / Q3).
 *
 * @param entries - ordered root entries from the conversation group store.
 * @param nodeStore - live Chat node store.
 * @param timeline - live turn timeline snapshot.
 * @param policy - active presentation policy (`mode`, `foldCompletedTurns`, `collapseTiming`).
 * @param options - optional locations index, deferred-collapse flag, and E9 reveal sets.
 * @returns projected flow display items.
 */
export function groupChatFlowEntries(
  entries: readonly RenderEntry[],
  nodeStore: ChatNodeStore,
  timeline: ConversationTimelineSnapshot,
  policy: Pick<ChatPresentationPolicy, 'mode' | 'foldCompletedTurns' | 'collapseTiming'>,
  options?: GroupChatFlowOptions,
): readonly FlowDisplayItem[] {
  if (policy.mode === 'verbose') {
    return entries.map(entry => ({ kind: 'entry', key: chatRenderKey(entry), entry }))
  }

  const latestTurn = timeline.turnOrder.at(-1)
  const deferLatestTurn = policy.collapseTiming === 'next-input' && options?.deferCollapse === true
  const turnClassification = new Map<number, TurnSalienceResult>()

  const classifyTurn = (turn: number): TurnSalienceResult => {
    const cached = turnClassification.get(turn)
    if (cached !== undefined) return cached
    if (deferLatestTurn && turn === latestTurn) {
      const deferred: TurnSalienceResult = {
        salience: 'substantive_event',
        escapeReason: 'E1_open_or_active_turn',
        metrics: {
          toolCallCount: 0,
          readToolCount: 0,
          writeActionCount: 0,
          dispatchCount: 0,
          quietReplyText: null,
          triggerKind: null,
          triggerNode: null,
          contextNodes: [],
          time: timeline.turns.get(turn)?.end?.time,
          searchText: '',
        },
      }
      turnClassification.set(turn, deferred)
      return deferred
    }
    const turnNodes = collectTurnNodes(turn, nodeStore, options?.locations)
    const result = classifyTurnSalience({
      turn,
      nodes: turnNodes,
      turnLocation: timeline.turns.get(turn),
      policy,
      revealedKeys: options?.revealedKeys,
      revealedTurns: options?.revealedTurns,
    })
    turnClassification.set(turn, result)
    return result
  }

  // Step 1: Segment `entries` into quiet turns, standalone idle ambient notices, and raw entries.
  const units: SegmentUnit[] = []
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry === undefined) continue
    const turn = turnOfEntry(entry, nodeStore)
    if (turn !== undefined) {
      const classification = classifyTurn(turn)
      if (classification.salience === 'quiet_turn') {
        const turnEntries: RenderEntry[] = [entry]
        while (index + 1 < entries.length) {
          const next = entries[index + 1]
          if (next === undefined || turnOfEntry(next, nodeStore) !== turn) break
          turnEntries.push(next)
          index += 1
        }
        units.push({
          kind: 'quiet-turn',
          member: {
            kind: 'quiet-turn',
            key: primaryKeyOfEntry(entry),
            turn,
            entries: turnEntries,
            metrics: classification.metrics,
          },
        })
        continue
      }
    } else if (entry.kind === 'node' && entry.groupPart === undefined) {
      const node = nodeStore.get(entry.key)
      if (
        node !== undefined
        && node.visibility === 'visible'
        && node.kind === 'context'
        && options?.revealedKeys?.has(entry.key) !== true
      ) {
        const contextNode = node as ChatNode<'context'>
        if (checkNoticeEscape('context', contextNode.data) === null
          && classifyEventNoticeSalience('context', contextNode.data) === 'ambient') {
          units.push({
            kind: 'ambient-notice',
            member: {
              kind: 'ambient-notice',
              key: entry.key,
              turn: undefined,
              entry,
              node: contextNode,
              role: 'context',
              time: contextNode.data.time,
              searchText: boundSearchText([joinContentText(contextNode.data.content)]),
            },
          })
          continue
        }
      }
    }
    units.push({ kind: 'raw', entry })
  }

  // Step 2: Merge quiet-activity runs (cross-turn in compact/standard, per-turn in detailed)
  // and pass remaining raw entries through NoticeBatchView grouping.
  const result: FlowDisplayItem[] = []
  const rawBuffer: RenderEntry[] = []
  const flushRaw = (): void => {
    if (rawBuffer.length === 0) return
    flushRawEntries(rawBuffer, nodeStore, policy.foldCompletedTurns, result)
    rawBuffer.length = 0
  }

  if (policy.mode === 'detailed') {
    for (const unit of units) {
      if (unit.kind === 'quiet-turn') {
        flushRaw()
        result.push(buildQuietActivityGroup([unit.member]))
      } else if (unit.kind === 'ambient-notice') {
        rawBuffer.push(unit.member.entry)
      } else {
        rawBuffer.push(unit.entry)
      }
    }
    flushRaw()
    return result
  }

  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index]
    if (unit === undefined) continue
    if (unit.kind === 'raw') {
      rawBuffer.push(unit.entry)
      continue
    }

    // Gather a contiguous run of quiet-turn and idle ambient-notice units.
    const run: (Extract<SegmentUnit, { kind: 'quiet-turn' | 'ambient-notice' }>)[] = [unit]
    let hasQuietTurn = unit.kind === 'quiet-turn'
    while (index + 1 < units.length) {
      const next = units[index + 1]
      if (next === undefined || next.kind === 'raw') break
      run.push(next)
      if (next.kind === 'quiet-turn') hasQuietTurn = true
      index += 1
    }

    if (!hasQuietTurn) {
      // Pure idle ambient notices with no adjacent quiet turn fall back to NoticeBatchView.
      for (const item of run) {
        if (item.kind === 'ambient-notice') rawBuffer.push(item.member.entry)
      }
      continue
    }

    flushRaw()
    result.push(buildQuietActivityGroup(run.map(item => item.member)))
  }

  flushRaw()
  return result
}
