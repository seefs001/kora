/** Conversation event definitions that group parallel tool calls from one model request. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  ConversationLocation,
  ConversationMatch,
  ConversationMatchResult,
  ConversationNodeContext,
  ConversationNodeDefinitionInput,
  ConversationPublication,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { isRecord } from './extractors.ts'
import type { BatchNodeData } from './types.ts'

interface BatchCallEntry {
  readonly firstSeq: number
  readonly committed: boolean
  readonly named: boolean
  readonly failed: boolean
}

interface BatchState {
  readonly turn: number
  readonly step: number
  readonly calls: Map<string, BatchCallEntry>
}

interface BatchEventInfo {
  readonly id: string
  readonly role: 'start' | 'update'
  readonly kind: 'committed' | 'live' | 'retry'
  readonly turn: number
  readonly step: number
  readonly seq: number
  readonly callId?: string | undefined
  readonly visible?: boolean | undefined
  readonly isError?: boolean | undefined
}

interface BatchViewNode extends ChatConversationViewNode {
  readonly kind: 'batch-top' | 'tool-tail'
  readonly data: BatchNodeData
}

function validCoord(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function extractBatchEvent(event: SessionEventLike): BatchEventInfo | null {
  const rawData: unknown = event.data
  const data = isRecord(rawData) ? rawData : null
  if (data === null) return null
  const turn = validCoord(data.turn)
  const step = validCoord(data.step)
  if (turn === undefined || step === undefined) return null
  const id = `${String(turn)}:${String(step)}`
  const seq = typeof event.seq === 'number' ? event.seq : 0

  if (event.type === 'tool/call') {
    const callId = data.callId == null ? '' : String(data.callId)
    return callId !== '' ? { id, role: 'start', kind: 'committed', turn, step, callId, seq } : null
  }

  if (event.type === 'tool/result') {
    if ('surfaceOp' in event && event.surfaceOp !== 'append') return null
    const message = isRecord(data.message) ? data.message : null
    const source = isRecord(message?.source) ? message.source : null
    const errorObj = isRecord(message?.error) ? message.error : null
    const callId = source?.callId == null ? '' : String(source.callId)
    const isError = Boolean(message?.isError || data.isError) && errorObj?.code !== 'interrupted'
    return callId !== '' ? { id, role: 'update', kind: 'committed', turn, step, callId, seq, isError } : null
  }

  if (event.type === 'assistant/live-chunk') {
    const chunk = isRecord(data.chunk) ? data.chunk : null
    if (chunk === null) return null
    if (chunk.type === 'block-end' && isRecord(chunk.block) && chunk.block.type === 'tool-call') {
      const callId = chunk.block.id == null ? '' : String(chunk.block.id)
      return callId !== ''
        ? { id, role: 'start', kind: 'live', visible: Boolean(chunk.block.name), turn, step, callId, seq }
        : null
    }
    if (chunk.type === 'tool-call-delta') {
      const callId = chunk.id == null ? '' : String(chunk.id)
      return callId !== ''
        ? { id, role: 'start', kind: 'live', visible: Boolean(chunk.name), turn, step, callId, seq }
        : null
    }
    return null
  }

  if (event.type === 'llm/retry') {
    return { id, role: 'start', kind: 'retry', turn, step, seq }
  }

  return null
}

function applyBatchEvent(state: BatchState | undefined, info: BatchEventInfo | null): BatchState | undefined {
  if (info === null) return state
  const calls = new Map<string, BatchCallEntry>(state?.calls ?? [])

  if (info.kind === 'retry') {
    let changed = state === undefined
    for (const [key, value] of calls) {
      if (!value.committed) {
        calls.delete(key)
        changed = true
      }
    }
    return changed ? { turn: info.turn, step: info.step, calls } : state
  }

  if (info.callId === undefined) return state
  const prev = calls.get(info.callId)
  const firstSeq = prev !== undefined ? Math.min(prev.firstSeq, info.seq) : info.seq
  const committed = Boolean(prev?.committed || info.kind === 'committed')
  const named = Boolean(prev?.named || committed || info.visible)
  let failed = Boolean(prev?.failed)
  if (info.isError === true) failed = true
  else if (info.kind === 'committed' && info.role === 'update') failed = false

  if (
    prev !== undefined
    && prev.firstSeq === firstSeq
    && prev.committed === committed
    && prev.named === named
    && prev.failed === failed
  ) {
    return state
  }

  calls.set(info.callId, { firstSeq, committed, named, failed })
  return { turn: info.turn, step: info.step, calls }
}

function makeBatchDefinition(
  kind: 'batch-top' | 'tool-tail',
  edge: 'start' | 'end',
): ConversationNodeDefinitionInput<BatchState | undefined> {
  const match = (event: SessionEventLike): ConversationMatchResult | null => {
    const info = extractBatchEvent(event)
    return info !== null ? { id: info.id, role: info.role } : null
  }
  const publication = (matched: ConversationMatch): ConversationPublication => (
    matched.event.type === 'assistant/live-chunk' ? 'animation-frame' : 'immediate'
  )

  return {
    kind,
    target: 'chat',
    match: {
      'assistant/live-chunk': match,
      'tool/call': match,
      'tool/result': match,
      'llm/retry': match,
    },
    start: (_context, matched) => applyBatchEvent(undefined, extractBatchEvent(matched.event)),
    update: (context, matched) => applyBatchEvent(context.state, extractBatchEvent(matched.event)),
    publication,
    buildViewNode: (context: ConversationNodeContext<BatchState | undefined>): BatchViewNode | null => {
      const current = context.current.get('chat') as BatchViewNode | undefined
      let state = context.state
      if (state === undefined) {
        for (const matched of context.matches) {
          state = applyBatchEvent(state, extractBatchEvent(matched.event))
        }
      }
      const location: ConversationLocation = context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' }
      const closed = (location.kind === 'step' && location.step.status === 'closed')
        || ((location.kind === 'step' || location.kind === 'turn') && location.turn.status === 'closed')

      const active: BatchCallEntry[] = []
      if (state !== undefined) {
        for (const entry of state.calls.values()) {
          if (closed ? entry.committed : (entry.committed || entry.named)) {
            active.push(entry)
          }
        }
      }

      const count = active.length
      if (count < 2 || state === undefined) {
        if (current === undefined) return null
        if (current.visibility === 'hidden') return current
        return { ...current, visibility: 'hidden' }
      }

      const firstEntry = active[0]
      if (firstEntry === undefined) return null
      let anchorSeq = firstEntry.firstSeq
      let errors = 0
      for (let i = 0; i < active.length; i += 1) {
        const item = active[i]
        if (item === undefined) continue
        if (item.failed) errors += 1
        if (i > 0) {
          anchorSeq = edge === 'start'
            ? Math.min(anchorSeq, item.firstSeq)
            : Math.max(anchorSeq, item.firstSeq)
        }
      }

      const reuseData = current !== undefined
        && current.data.turn === state.turn
        && current.data.step === state.step
        && current.data.count === count
        && current.data.errors === errors
      const data: BatchNodeData = reuseData
        ? current.data
        : { turn: state.turn, step: state.step, count, errors }

      if (
        current !== undefined
        && current.visibility === 'visible'
        && current.anchorSeq === anchorSeq
        && current.location === location
        && current.data === data
      ) {
        return current
      }

      return {
        key: context.key,
        id: context.id,
        kind,
        target: 'chat',
        anchorSeq,
        location,
        visibility: 'visible',
        data,
      }
    },
  }
}

/**
 * Register the `batch-top` and `tool-tail` Conversation event definitions when `uiConversation` is active.
 * @param ctx - Client context.
 */
export function registerBatchDefinitions(ctx: ClientContext): void {
  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(() => scope.uiConversation.events.register(makeBatchDefinition('batch-top', 'start')), 'tool-lens: batch-top')
    scope.effect(() => scope.uiConversation.events.register(makeBatchDefinition('tool-tail', 'end')), 'tool-lens: tool-tail')
  })
}
