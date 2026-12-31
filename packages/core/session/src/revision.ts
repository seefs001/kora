/**
 * First-class user message revision and explicit retry trigger primitives.
 *
 * Browser-safe: re-exported from `surface.ts` and `types.ts`, so this module
 * must stay free of `node:` imports.
 *
 * @module @deepseek-ai/dsh-session/revision
 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { ContentBlock, MessageId, UserMessage } from '@deepseek-ai/dsh-llm/types'
import type { SessionEvent, SessionSeq, SurfaceEvent, SurfaceOp } from './types.ts'

/** Shared fields carried by an explicit retry trigger message. */
export interface RetryTriggerSourceBase {
  readonly kind: 'retry'
  /** Optional durable message id whose revision or failure triggered this retry. */
  readonly targetMessageId?: string
  /** Optional sequence number of the revision event this retry continues. */
  readonly revisionSeq?: SessionSeq
  /** Optional client IANA time zone carried from the original user message. */
  readonly clientTimeZone?: string
}

/** Source metadata carried by an explicit retry trigger message. */
export type RetryTriggerSource =
  | (RetryTriggerSourceBase & {
    /** Caller-supplied correlation id for this retry invocation. */
    readonly rpcId: Branded<'session-request-id'>
  })
  | RetryTriggerSourceBase

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /** Explicit retry trigger waking a new turn after a message revision or failure. */
    'retry-revision': RetryTriggerSource
  }
}

/** Input options for constructing an explicit retry trigger message. */
export interface CreateRetryTriggerOptions {
  /** Stable durable message id for the retry trigger. */
  readonly id: string
  /** Optional caller-supplied correlation id for this retry invocation. */
  readonly rpcId?: string
  /** Optional durable message id whose revision or failure triggered this retry. */
  readonly targetMessageId?: string
  /** Optional sequence number of the revision event this retry continues. */
  readonly revisionSeq?: SessionSeq
  /** Optional client IANA time zone carried from the original user message. */
  readonly clientTimeZone?: string
}

/** Exclusive log sequence span `(afterSeq, beforeSeq)` shadowed by a branching revision. */
export type MessageRevisionRange = readonly [afterSeq: SessionSeq, beforeSeq: SessionSeq]

/** Resolved revision state of one user message across a session log. */
export interface UserMessageRevision {
  /** Durable message identity shared by the original event and all revisions. */
  readonly messageId: string
  /** Sequence number of the original append-origin user message. */
  readonly originalSeq: SessionSeq
  /** Sequence number of the latest revision (or originalSeq when unedited). */
  readonly currentSeq: SessionSeq
  /** Original content blocks from the append-origin user message. */
  readonly originalContent: readonly ContentBlock[]
  /** Current effective content blocks after the latest revision. */
  readonly content: readonly ContentBlock[]
  /** Number of committed in-place revisions applied to this message. */
  readonly edits: number
  /** Timestamp of the latest revision, or the original timestamp when unedited. */
  readonly time: number
  /** Whether the message's current sequence remains on the active model surface. */
  readonly inContext: boolean
  /** Whether a revision on this message cleared later surface nodes. */
  readonly clearedLater: boolean
}

/** Positional surface replacement plan for revising a user message on the active surface. */
export interface MessageRevisionPlan {
  /** Replacement operation covering either only the target or the target and all later nodes. */
  readonly surfaceOp: Extract<SurfaceOp, { op: 'replace' }>
  /** Complete list of shadowed surface event sequences required by `Session.append`. */
  readonly sourceEventSeqs: SessionSeq[]
}

/** Complete deterministic projection of user message revisions and superseded branches. */
export interface MessageRevisionTimeline {
  /** Revision metadata keyed by durable user message id. */
  readonly revisions: ReadonlyMap<string, UserMessageRevision>
  /** Exclusive sequence ranges `(afterSeq, beforeSeq)` shadowed by branching revisions. */
  readonly supersededRanges: readonly MessageRevisionRange[]
  /** Append-origin empty retry trigger sequences that only continued a revision. */
  readonly supersededRetrySeqs: ReadonlySet<SessionSeq>
  /** Active model-visible surface sequences after folding all replacements. */
  readonly activeSurfaceSeqs: readonly SessionSeq[]
  /** Ordered durable ids of user messages still live on the active surface. */
  readonly activeSurfaceUserIds: readonly string[]
}

/** Whether a runtime value is a non-null plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const SURFACE_EVENT_TYPE_SET = new Set<string>([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
])

function isAppendOp(event: SessionEvent): event is SurfaceEvent & { surfaceOp: 'append' } {
  return SURFACE_EVENT_TYPE_SET.has(event.type) && 'surfaceOp' in event && event.surfaceOp === 'append'
}

function isReplaceOpEvent(
  event: SessionEvent,
): event is SurfaceEvent & { surfaceOp: Extract<SurfaceOp, { op: 'replace' }> } {
  return SURFACE_EVENT_TYPE_SET.has(event.type)
    && 'surfaceOp' in event
    && event.surfaceOp !== undefined
    && event.surfaceOp !== 'append'
}

/** Whether a value is a non-negative safe integer sequence. */
function isValidSeq(value: unknown): value is SessionSeq {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
}

/**
 * Construct a canonical explicit retry trigger message (`source.kind === 'retry'`, empty content).
 * Unlike forging a `source.kind: 'user'` replay message, an explicit retry trigger wakes the
 * agent loop without triggering user-input middleware such as annotations or model references.
 * @param options - retry trigger identity and optional revision correlation metadata.
 * @returns a canonical empty-content `UserMessage` carrying `source.kind: 'retry'`.
 * @throws when `options.id` is empty.
 */
export function createRetryTriggerMessage(options: CreateRetryTriggerOptions): UserMessage {
  if (typeof options.id !== 'string' || options.id.length === 0) {
    throw new Error('Retry trigger message requires a non-empty id')
  }
  const source: RetryTriggerSource = {
    kind: 'retry',
    ...options.rpcId ? { rpcId: brandString<Branded<'session-request-id'>>(options.rpcId) } : {},
    ...options.targetMessageId ? { targetMessageId: options.targetMessageId } : {},
    ...options.revisionSeq !== undefined ? { revisionSeq: options.revisionSeq } : {},
    ...options.clientTimeZone ? { clientTimeZone: options.clientTimeZone } : {},
  }
  return {
    role: 'user',
    id: brandString<MessageId>(options.id),
    content: [],
    source,
  }
}

/**
 * Narrow an arbitrary value to an explicit empty retry trigger message.
 * @param message - candidate message payload.
 * @returns true when the message has `source.kind === 'retry'` and empty content.
 */
export function isRetryTriggerMessage(
  message: unknown,
): message is UserMessage & { readonly source: RetryTriggerSource } {
  if (!isRecord(message)) return false
  const source = message['source']
  if (!isRecord(source) || source['kind'] !== 'retry') return false
  const content = message['content']
  return Array.isArray(content) && content.length === 0
}

/**
 * Narrow a session event to an append-origin explicit retry trigger (`user/message` with
 * `source.kind === 'retry'` and empty content).
 * @param event - session event to inspect.
 * @returns true when the event is an append-origin empty retry trigger.
 */
export function isRetryTriggerEvent(
  event: SessionEvent,
): event is SurfaceEvent & { type: 'user/message'; surfaceOp: 'append' } {
  return event.type === 'user/message' && isAppendOp(event) && isRetryTriggerMessage(event.data)
}

/**
 * Whether a retry trigger event explicitly cites a user message revision via
 * `source.revisionSeq` or `source.targetMessageId`.
 * @param event - session event to inspect.
 * @returns true when the event is a revision-linked continuation retry trigger.
 */
export function isRevisionContinuationRetryEvent(
  event: SessionEvent,
): event is SurfaceEvent & { type: 'user/message'; surfaceOp: 'append' } {
  if (!isRetryTriggerEvent(event)) return false
  const source: unknown = event.data.source
  if (!isRecord(source)) return false
  return isValidSeq(source['revisionSeq'])
    || (typeof source['targetMessageId'] === 'string' && source['targetMessageId'].length > 0)
}

/**
 * Narrow a session event to a first-class user message revision: a positional `replace`
 * `user/message` carrying `source.kind === 'user'` and a durable message id.
 * Distinct from model-only replacements such as `compact-checkpoint`.
 * @param event - session event to inspect.
 * @returns true when the event revises an existing human user message.
 */
export function isUserMessageRevisionEvent(
  event: SessionEvent,
): event is SurfaceEvent & { type: 'user/message'; surfaceOp: Extract<SurfaceOp, { op: 'replace' }> } {
  if (event.type !== 'user/message' || !isReplaceOpEvent(event)) return false
  const data = event.data
  if (!isRecord(data)) return false
  const source = data['source']
  return isRecord(source) && source['kind'] === 'user' && typeof data['id'] === 'string' && data['id'].length > 0
}

/**
 * Check whether an event sequence falls strictly inside any superseded revision branch range.
 * @param seq - candidate sequence number.
 * @param ranges - superseded exclusive ranges `(afterSeq, beforeSeq)`.
 * @returns true when `seq` is shadowed by at least one revision branch range.
 */
export function isSeqInRevisionRanges(
  seq: number,
  ranges: readonly MessageRevisionRange[],
): boolean {
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return false
  for (const [afterSeq, beforeSeq] of ranges) {
    if (seq > afterSeq && seq < beforeSeq) return true
  }
  return false
}

/**
 * Compute the positional surface replacement intent for revising a user message on the
 * current model surface.
 * @param nodes - active model-visible surface sequences (`session.surface.nodes`).
 * @param targetSeq - current sequence of the user message being revised.
 * @param clearLater - whether to shadow every surface node after `targetSeq`.
 * @returns validated replacement intent ready for `session.append('user/message', data, plan)`.
 * @throws when `targetSeq` is not present on the active surface.
 */
export function planUserMessageRevision(
  nodes: readonly SessionSeq[],
  targetSeq: SessionSeq,
  clearLater: boolean,
): MessageRevisionPlan {
  const index = nodes.indexOf(targetSeq)
  if (index < 0) {
    throw new Error('This message is no longer in the model context')
  }
  const replaced = clearLater ? nodes.slice(index) : [targetSeq]
  const endSeq = replaced[replaced.length - 1]
  if (endSeq === undefined) {
    throw new Error('This message is no longer in the model context')
  }
  return {
    surfaceOp: { op: 'replace', startSeq: targetSeq, endSeq },
    sourceEventSeqs: [...replaced],
  }
}

interface MutableRevisionEntry {
  messageId: string
  originalSeq: SessionSeq
  currentSeq: SessionSeq
  originalContent: readonly ContentBlock[]
  content: readonly ContentBlock[]
  edits: number
  time: number
  inContext: boolean
  clearedLater: boolean
}

/**
 * Project user message revisions, superseded branch ranges, revision continuation retry
 * triggers, and active surface membership from a session event log in a single pass.
 * @param events - ordered session events.
 * @returns canonical revision timeline shared by host transcript views and plugins.
 */
export function projectMessageRevisions(events: readonly SessionEvent[]): MessageRevisionTimeline {
  const surface: SessionSeq[] = []
  const bySurfaceSeq = new Map<SessionSeq, MutableRevisionEntry>()
  const byMessageId = new Map<string, MutableRevisionEntry>()
  const supersededRanges: MessageRevisionRange[] = []
  const supersededRetrySeqs = new Set<SessionSeq>()
  let awaitingRevisionRetry = false
  let pendingTailRevision: { originalSeq: SessionSeq; replaceSeq: SessionSeq; messageId: string } | null = null

  for (const event of events) {
    const rawEvent: { readonly type: string; readonly data?: unknown } = event
    if (rawEvent.type === 'agent/inbox/spliced') {
      if (pendingTailRevision !== null) {
        const inserted = isRecord(rawEvent.data) ? rawEvent.data['inserted'] : undefined
        if (Array.isArray(inserted) && inserted.some(isRetryTriggerMessage)) {
          supersededRanges.push([pendingTailRevision.originalSeq, pendingTailRevision.replaceSeq])
          const entry = byMessageId.get(pendingTailRevision.messageId)
          if (entry !== undefined) entry.clearedLater = true
          pendingTailRevision = null
          awaitingRevisionRetry = true
        }
      }
      continue
    }

    if (isAppendOp(event)) {
      surface.push(event.seq)
      if (event.type === 'user/message' && event.data.source.kind === 'user') {
        const messageId = String(event.data.id)
        const entry: MutableRevisionEntry = {
          messageId,
          originalSeq: event.seq,
          currentSeq: event.seq,
          originalContent: event.data.content,
          content: event.data.content,
          edits: 0,
          time: event.time,
          inContext: true,
          clearedLater: false,
        }
        bySurfaceSeq.set(event.seq, entry)
        byMessageId.set(messageId, entry)
        awaitingRevisionRetry = false
        pendingTailRevision = null
      } else if (isRetryTriggerEvent(event)) {
        const explicitRevisionRetry = isRevisionContinuationRetryEvent(event)
        if (explicitRevisionRetry || awaitingRevisionRetry || pendingTailRevision !== null) {
          if (pendingTailRevision !== null) {
            supersededRanges.push([pendingTailRevision.originalSeq, pendingTailRevision.replaceSeq])
            const entry = byMessageId.get(pendingTailRevision.messageId)
            if (entry !== undefined) entry.clearedLater = true
            pendingTailRevision = null
          }
          supersededRetrySeqs.add(event.seq)
          awaitingRevisionRetry = false
        }
      } else if (event.type === 'assistant/message') {
        awaitingRevisionRetry = false
        pendingTailRevision = null
      }
      continue
    }

    if (isReplaceOpEvent(event)) {
      const { startSeq, endSeq } = event.surfaceOp
      const startIdx = surface.indexOf(startSeq)
      const endIdx = surface.indexOf(endSeq)
      const shadowed = startIdx >= 0 && endIdx >= startIdx
        ? surface.slice(startIdx, endIdx + 1)
        : (event.sourceEventSeqs ?? [])
      const clearedTail = startIdx >= 0 && endIdx === surface.length - 1
      if (startIdx >= 0 && endIdx >= startIdx) {
        surface.splice(startIdx, endIdx - startIdx + 1, event.seq)
      }
      const revisionEvent = isUserMessageRevisionEvent(event) ? event : null
      let revisedEntry: MutableRevisionEntry | null = null
      for (const seq of shadowed) {
        const entry = bySurfaceSeq.get(seq)
        if (entry === undefined) continue
        bySurfaceSeq.delete(seq)
        if (revisionEvent !== null && seq === startSeq && String(revisionEvent.data.id) === entry.messageId) {
          entry.currentSeq = revisionEvent.seq
          entry.content = revisionEvent.data.content
          entry.edits += 1
          entry.time = revisionEvent.time
          entry.inContext = true
          bySurfaceSeq.set(revisionEvent.seq, entry)
          revisedEntry = entry
        } else {
          entry.inContext = false
        }
      }
      if (revisedEntry !== null) {
        if (shadowed.length > 1) {
          revisedEntry.clearedLater = true
          supersededRanges.push([revisedEntry.originalSeq, event.seq])
          awaitingRevisionRetry = true
          pendingTailRevision = null
        } else if (clearedTail) {
          pendingTailRevision = {
            originalSeq: revisedEntry.originalSeq,
            replaceSeq: event.seq,
            messageId: revisedEntry.messageId,
          }
          awaitingRevisionRetry = false
        }
      }
    }
  }

  const activeSurfaceUserIds: string[] = []
  for (const seq of surface) {
    const entry = bySurfaceSeq.get(seq)
    if (entry !== undefined) activeSurfaceUserIds.push(entry.messageId)
  }

  return {
    revisions: byMessageId,
    supersededRanges,
    supersededRetrySeqs,
    activeSurfaceSeqs: surface,
    activeSurfaceUserIds,
  }
}
