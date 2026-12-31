import type { Context } from '@deepseek-ai/cordis'
import type {
  ContextMessageNode, ConversationContextReader, ConversationLocation, ConversationNodeDefinition,
  SteeringMessageNode, UserMessageNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  isAppendSurfaceEvent,
  isReplacementSurfaceEvent,
  isRetryTriggerEvent,
  isRevisionContinuationRetryEvent,
  isUserMessageRevisionEvent,
  type MessageRevisionRange,
  type SessionSeq,
} from '@deepseek-ai/dsh-session/types'
import type { InboxState } from './inbox.ts'
import type { ProcessEvidenceState } from './turn-process.ts'
import { chatNode, contextLocation } from './common.ts'
import { contextForm, contextProducer } from './event-projection.ts'

interface UserRevisionMetadata {
  /** Sequence number of the latest committed in-place revision, when revised. */
  readonly revisionSeq?: SessionSeq
  /** Timestamp of the latest committed in-place revision, when revised. */
  readonly revisionTime?: number
  /** Count of committed in-place revisions applied to this message. */
  readonly revisionCount?: number
  /** Original content blocks before the first revision, when revised. */
  readonly originalContent?: UserMessageNode['content']
  /** Whether a revision on this message shadowed later surface nodes. */
  readonly clearedLater?: boolean
  /** Exclusive sequence ranges `(afterSeq, beforeSeq)` shadowed by branching revisions. */
  readonly supersededRanges?: readonly MessageRevisionRange[]
}

interface ReferencedUserMessageNode extends UserMessageNode, UserRevisionMetadata {
  /** Labels cited by the immediately following session-reference context. */
  readonly referenceLabels?: readonly string[]
  /** Skill names the same step's `skill-invocation` injections loaded. */
  readonly skillNames?: readonly string[]
}

interface ReferencedSteeringMessageNode extends SteeringMessageNode, UserRevisionMetadata {
  /** Labels cited by the immediately following session-reference context. */
  readonly referenceLabels?: readonly string[]
  /** Skill names the same step's `skill-invocation` injections loaded. */
  readonly skillNames?: readonly string[]
  /**
   * First human message of its `next-step` claim that Chat orders after its Turn's process control;
   * the row keeps the Turn tail slot above it.
   */
  readonly batchStart?: true
}

type MessageNode = ReferencedUserMessageNode | ReferencedSteeringMessageNode | (ContextMessageNode & { readonly waking?: boolean })

declare module '../contract/chat-nodes.ts' {
  interface ChatNodeDataMap {
    /** Ordinary turn-opening user message. */
    user: ReferencedUserMessageNode
    /** User message admitted into an active turn. */
    steering: ReferencedSteeringMessageNode
    /** Non-user context injected into model history. */
    context: ContextMessageNode
    /** Recorded notification or manual continuation that starts a Turn. */
    'turn-trigger': ContextMessageNode
  }
}

function isCompactionCheckpoint(event: Parameters<ConversationNodeDefinition['match']>[0]): boolean {
  if (event.type !== 'user/message' || !isReplacementSurfaceEvent(event)) return false
  const source = event.data.source as { kind?: unknown }
  return source.kind === 'compact-checkpoint'
}

/** Context presentation shared by user-role injections and developer messages. */
function contextMessage(
  event: Pick<ContextMessageNode, 'seq' | 'time'>,
  message: Pick<ContextMessageNode, 'content' | 'source'>,
): ContextMessageNode {
  return {
    kind: 'context',
    seq: event.seq,
    time: event.time,
    content: message.content,
    source: message.source,
    producer: contextProducer(message.source),
    form: contextForm(message.source),
  }
}

/**
 * Decide whether an input follows its Turn's process control in Chat order. The control anchors at the
 * Turn's first process evidence, so the input follows it exactly when its Turn recorded evidence earlier;
 * the nearest earlier evidence record then belongs to the input's own Turn.
 * @param location - the input's Location.
 * @param reader - strictly-backward Context lookup of the input's start.
 * @returns whether Chat orders the input after the control.
 */
function followsProcessEvidence(location: ConversationLocation, reader: ConversationContextReader): boolean {
  if (location.kind !== 'turn' && location.kind !== 'step') return false
  return reader.previous<ProcessEvidenceState>('process-evidence')?.state.turn === location.turn.turn
}

/** User, steering, and injected-context message classification Definition. */
export const messageDefinition: ConversationNodeDefinition<MessageNode> = {
  kind: 'input-message',
  target: 'chat',
  match: (event) => {
    if (event.type === 'user/message') {
      if (isAppendSurfaceEvent(event) && !isCompactionCheckpoint(event)) {
        return { id: String(event.data.id), role: 'start' }
      }
      if (isUserMessageRevisionEvent(event)) {
        return { id: String(event.data.id), role: 'update' }
      }
      return null
    }
    return null
  },
  start: (_context, match, reader) => {
    const event = match.event
    if (event.type !== 'user/message') throw new Error('input-message start requires user/message')
    if (event.data.source.kind !== 'user') {
      const nextTurn = reader.previous<InboxState>('inbox-next-turn')?.state
      const nextStep = reader.previous<InboxState>('inbox-next-step')?.state
      const location = match.location
      const turnStart = location.kind === 'step' ? location.turn.start?.seq : undefined
      // An idle steer opens Step 1 without a next-turn claim in this Turn.
      // A human in that same next-step claim owns the opening instead of its notices.
      const idleSteer = location.kind === 'step' && location.step.step === 1
        && turnStart !== undefined && (nextStep?.claimSeq ?? -1) > turnStart
        && (nextTurn?.claimSeq ?? -1) < turnStart && nextStep !== undefined
        && nextStep.firstClaimedHuman === undefined && nextStep.currentClaimed.has(String(event.data.id))

      return {
        ...contextMessage(event, event.data),
        waking: nextTurn?.currentClaimed.has(String(event.data.id)) === true || idleSteer,
      }
    }
    const id = String(event.data.id)
    const claim = reader.previous<InboxState>('inbox-next-step')?.state
    return claim?.currentClaimed.has(id) === true
      ? {
        kind: 'steering',
        messageId: event.data.id,
        seq: event.seq,
        time: event.time,
        content: event.data.content,
        source: event.data.source,
        ...claim.firstClaimedHuman === id && followsProcessEvidence(match.location, reader)
          ? { batchStart: true }
          : {},
      }
      : {
        kind: 'user',
        messageId: event.data.id,
        seq: event.seq,
        time: event.time,
        content: event.data.content,
        source: event.data.source,
      }
  },
  update: (context, match) => {
    const prev = context.state
    if (prev === undefined) return prev
    if (match.event.type !== 'user/message' || !isUserMessageRevisionEvent(match.event)) return prev
    if (prev.kind !== 'user' && prev.kind !== 'steering') return prev
    const op = match.event.surfaceOp
    const clearedLater = op.endSeq > op.startSeq
    const nextRange: MessageRevisionRange | undefined = clearedLater
      ? [prev.seq as SessionSeq, match.event.seq]
      : undefined
    const existingRanges = prev.supersededRanges ?? []
    const supersededRanges = nextRange === undefined
      ? prev.supersededRanges
      : [...existingRanges, nextRange]
    return {
      ...prev,
      content: match.event.data.content,
      revisionSeq: match.event.seq,
      revisionTime: match.event.time,
      revisionCount: (prev.revisionCount ?? 0) + 1,
      originalContent: prev.originalContent ?? prev.content,
      ...prev.clearedLater === true || clearedLater ? { clearedLater: true } : {},
      ...supersededRanges === undefined ? {} : { supersededRanges },
    }
  },
  buildViewNode: (context) => {
    if (context.state === undefined) return null
    const location = contextLocation(context)
    if (context.state.kind === 'context' && context.start?.event.type === 'user/message'
      && isRetryTriggerEvent(context.start.event)) {
      const visibility = isRevisionContinuationRetryEvent(context.start.event) ? 'hidden' : 'visible'
      return chatNode(context, 'turn-trigger', context.state.seq, context.state, {
        location,
        groupTree: 'input',
        visibility,
      })
    }
    const waking = context.state.kind === 'context'
      && context.start?.event.type === 'user/message'
      && context.state.waking === true
    // Human input claimed for Step 1 opens an exchange; Notice-woken Turns and
    // later steering stay in the current exchange, so they never fold earlier Turns.
    const human = context.state.kind === 'user' || context.state.kind === 'steering'
    const opensExchange = human && location.kind === 'step' && location.step.step === 1
    return chatNode(
      context,
      waking ? 'turn-trigger' : context.state.kind,
      context.state.seq,
      context.state,
      { location, groupTree: opensExchange ? 'exchange' : (human || waking) ? 'input' : undefined },
    )
  },
}

/** Developer history uses the input-message lifecycle and context presentation. */
export const developerMessageDefinition: ConversationNodeDefinition<MessageNode> = {
  ...messageDefinition,
  kind: 'developer-message',
  match: event => event.type === 'developer/message'
    ? { id: String(event.data.message.id), role: 'start' }
    : null,
  start: (_context, match) => {
    const event = match.event
    if (event.type !== 'developer/message') throw new Error('developer-message start requires developer/message')
    return contextMessage(event, event.data.message)
  },
}

/**
 * Register user, steering, injected-context, and developer message contributions.
 * @param ctx - owning UI Conversation context.
 */
export function registerMessageConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(messageDefinition)
  ctx.uiConversation.events.register(developerMessageDefinition)
}
