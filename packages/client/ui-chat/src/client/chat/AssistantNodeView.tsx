import { memo, useCallback, useMemo, useState } from 'react'
import type { InjectFace, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  IconChevronDownOutlineRegular,
  useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ChatFileMentions, ChatNodeViewProps, ChatViewSlotProps, TurnTailOwnerProps } from '../contract/slots.ts'
import type { AssistantChatData } from '../contract/chat-nodes.ts'
import { isQuietReplyText } from '../conversation-nodes/quiet-activity.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'
import css from './AssistantMarkdown.module.css'

/** Business readers owned by the assistant renderer's existing Slot registration. */
export interface AssistantNodeInjected {
  /** Resolve against the live Session directory. @param path - Recorded path. @returns Host path. */
  resolveFilePath: (path: string) => string
  /** Read the active non-local execution host id at gesture time. */
  resolveFileHost?: () => string | undefined
  /** Resolve closing-Turn mentions with the supplied ordinary file gesture callback. */
  fileMentions: (owner: TurnTailOwnerProps, getFileTriggerProps: NonNullable<Parameters<ChatFileMentions['forClosing']>[2]>) => ReturnType<ChatFileMentions['forClosing']>
}

type AssistantNodeViewProps = ChatNodeViewProps<'assistant-step'> & InjectFace<AssistantNodeInjected>
  & PropsRenderSlots<'conversation.chat.reasoning.body' | 'conversation.chat.message.images'>

function extractQuietReplyText(
  data: AssistantChatData,
  groupPart: string | undefined,
  reasoningHidden: boolean,
): string | null {
  if (data.status !== 'settled' || groupPart === 'reasoning') return null
  if (data.blocks.length === 0) return null
  const parts: string[] = []
  for (const block of data.blocks) {
    if (block.kind === 'tool-call') continue
    if (block.kind === 'reasoning') {
      if (groupPart === 'response') continue
      if (block.text.trim() !== '' && !reasoningHidden) return null
      continue
    }
    if (block.kind !== 'text') return null
    const trimmed = block.text.trim()
    if (trimmed !== '') parts.push(trimmed)
  }
  if (parts.length === 0) return null
  const joined = parts.join('\n')
  return isQuietReplyText(joined) ? joined : null
}

const QuietReplyPill = memo(function QuietReplyPill({
  rawText,
  t,
}: {
  readonly rawText: string
  readonly t: ChatViewSlotProps['t']
}) {
  const [open, setOpen] = useState(false)
  const { copied, onCopy } = useClipboardCopy(rawText)
  const handleToggle = useCallback(() => {
    setOpen(prev => !prev)
  }, [])

  return (
    <div className={css.quietReply} data-quiet-reply={open ? 'expanded' : 'collapsed'}>
      <button
        type="button"
        className={css.quietReplyPill}
        aria-expanded={open}
        onClick={handleToggle}
      >
        <span className={css.quietReplyDot} aria-hidden="true" />
        <span className={css.quietReplyLabel}>{t('quietActivity.singleTitle')}</span>
        <span className={css.quietReplySep} aria-hidden="true">·</span>
        <span className={css.quietReplySummary}>{t('quietActivity.confirmedSummary')}</span>
        <span className={css.quietReplySep} aria-hidden="true">·</span>
        <span className={css.quietReplyAction}>
          {open ? t('eventNotice.action.collapse') : t('eventNotice.action.viewRaw')}
        </span>
        <span className={css.quietReplyChevron} data-open={open || undefined} aria-hidden="true">
          <IconChevronDownOutlineRegular size={11} />
        </span>
      </button>
      {open && (
        <div className={css.quietReplyBody} data-quiet-reply-raw="">
          <pre className={css.quietReplyRaw}>{rawText}</pre>
          <button
            type="button"
            className={css.quietReplyCopy}
            onClick={onCopy}
          >
            {copied ? t('copied') : t('copy')}
          </button>
        </div>
      )}
    </div>
  )
})

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, groupPart, useDisclosure, useGroupAction, useTurnData, turnProcess, openFile, loadImage, fileMentions,
  usePresentation, renderSlot, t, sessionId, useContextMenu, resolveFilePath, resolveFileHost,
}: AssistantNodeViewProps) {
  const { getTriggerProps } = useContextMenu()
  const getFileTriggerProps = useCallback((path: string) => getTriggerProps(() => {
    const hostId = resolveFileHost?.()
    return {
      kind: 'file',
      value: { sessionId, path: resolveFilePath(path), ...(hostId === undefined ? {} : { hostId }) },
    }
  }), [getTriggerProps, sessionId, resolveFilePath, resolveFileHost])
  const data = node.data
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions(owner, getFileTriggerProps),
    [fileMentions, owner, getFileTriggerProps],
  )
  const reasoningHidden = turnProcess !== undefined
    && turnProcess.foldable
    && turnProcess.spec.answerStep === data.step
    && turnProcess.spec.inlineReasoning
    && !turnProcess.open
  const revealProcess = useCallback(() => { turnProcess?.setOpen(true) }, [turnProcess])
  const quietReplyText = useMemo(
    () => extractQuietReplyText(data, groupPart, reasoningHidden),
    [data, groupPart, reasoningHidden],
  )
  if (quietReplyText !== null) {
    return <QuietReplyPill rawText={quietReplyText} t={t} />
  }
  return (
    <AssistantMarkdown
      blocks={data.blocks}
      groupPart={groupPart}
      useDisclosure={useDisclosure}
      streaming={data.status === 'running'}
      textInteractionSource={data.status === 'settled' && data.finalNode?.messageId !== undefined}
      interrupted={data.status === 'interrupted'}
      loadImage={loadImage}
      reasoningHidden={reasoningHidden}
      useGroupAction={useGroupAction}
      usePresentation={usePresentation}
      renderSlot={renderSlot}
      revealProcess={revealProcess}
      mentions={mentions}
      t={t}
    />
  )
})
