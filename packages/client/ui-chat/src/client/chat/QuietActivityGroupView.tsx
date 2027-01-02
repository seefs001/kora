/**
 * Calm Shell cross-turn quiet-activity disclosure strip (`QuietActivityGroupView`).
 *
 * Provides:
 * - Single-line collapsed summary strip (~28px) with mandatory Q2 auto-action
 *   count tags (`dispatchCount` / `writeActionCount`) and time range;
 * - HoverCard chronological timeline preview (up to 8 entries);
 * - Two-level in-place disclosure: Level 1 compact audit timeline list → Level 2
 *   full original `ChatNodeSeat` / `ChatGroupSeat` restoration;
 * - E9 search / deep-link auto-reveal via `useSearchableHidden` (`beforematch`),
 *   `data-highlight-flash`, and `QUIET_ACTIVITY_REVEAL_EVENT`.
 */
import {
  memo, useCallback, useEffect, useId, useMemo, useRef, useState,
  type MouseEvent, type ReactNode,
} from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  HoverCard,
  IconChevronDownOutlineRegular,
  StateDot,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { EventNoticeIcon } from '../contract/event-notice.ts'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type {
  QuietActivityGroup,
  QuietActivityMember,
} from '../conversation-nodes/quiet-activity.ts'
import { buildEventNoticeModel } from './event-notice-parser.ts'
import { EventNoticeIconGlyph, useNarrowSessions } from './EventNoticeView.tsx'
import { formatMessageClock } from './message-chrome.ts'
import { useSearchableHidden } from './searchable-hidden.ts'
import css from './QuietActivityGroupView.module.css'

/** Custom DOM event dispatched on a quiet-activity row when navigation or deep-link targets a member. */
export const QUIET_ACTIVITY_REVEAL_EVENT = 'dsh:quiet-reveal'

/** Event detail payload for {@link QUIET_ACTIVITY_REVEAL_EVENT}. */
export interface QuietActivityRevealDetail {
  readonly turn?: number | undefined
  readonly key?: string | undefined
  readonly expandRaw?: boolean | undefined
}

const HOVER_PREVIEW_LIMIT = 8
const FLASH_DURATION_MS = 1600
const EMPTY_SESSION_IDS: readonly SessionId[] = []

interface MemberDisplay {
  readonly key: string
  readonly kind: QuietActivityMember['kind']
  readonly turn: number | undefined
  readonly icon: EventNoticeIcon
  readonly entity: string
  readonly summary: string
  readonly conclusion: string
  readonly timeText: string | null
  readonly toolDetail: string | null
  readonly actionBadge: string | null
  readonly searchText: string
  readonly entries: readonly RenderEntry[]
}

function collectReferencedSessionIds(group: QuietActivityGroup): readonly SessionId[] {
  const seen = new Set<SessionId>()
  const addFromSource = (source: unknown): void => {
    if (typeof source !== 'object' || source === null || Array.isArray(source)) return
    const record = source as Record<string, unknown>
    for (const field of ['childSessionId', 'senderSessionId', 'sessionId'] as const) {
      const value = record[field]
      if (typeof value === 'string' && value.length > 0) seen.add(value as SessionId)
    }
  }
  for (const member of group.members) {
    if (member.kind === 'quiet-turn') {
      if (member.metrics.triggerNode !== null) addFromSource(member.metrics.triggerNode.source)
      for (const ctx of member.metrics.contextNodes) addFromSource(ctx.source)
    } else {
      addFromSource(member.node.data.source)
    }
  }
  return seen.size === 0 ? EMPTY_SESSION_IDS : [...seen]
}

function actionBadgeLabel(
  dispatchCount: number,
  writeActionCount: number,
  t: ChatViewSlotProps['t'],
): string | null {
  if (dispatchCount > 0 && writeActionCount === dispatchCount) {
    return t('quietActivity.dispatchBadge', { count: dispatchCount })
  }
  if (dispatchCount > 0) {
    return t('quietActivity.dispatchBadge', { count: dispatchCount })
  }
  if (writeActionCount > 0) {
    return t('quietActivity.writeActionBadge', { count: writeActionCount })
  }
  return null
}

function toolDetailLabel(
  toolCallCount: number,
  readToolCount: number,
  writeActionCount: number,
  t: ChatViewSlotProps['t'],
): string | null {
  if (toolCallCount <= 0) return null
  if (writeActionCount === 0 && readToolCount === toolCallCount) {
    return t('quietActivity.readCount', { count: readToolCount })
  }
  return t('quietActivity.toolCount', { count: toolCallCount })
}

function buildMemberDisplay(
  member: QuietActivityMember,
  t: ChatViewSlotProps['t'],
  currentSessionId: SessionId | undefined,
  sessions: SessionListState | undefined,
): MemberDisplay {
  if (member.kind === 'ambient-notice') {
    const model = buildEventNoticeModel({
      role: member.role,
      node: member.node.data,
      t,
      currentSessionId,
      sessions,
    })
    return {
      key: member.key,
      kind: 'ambient-notice',
      turn: member.turn,
      icon: model.icon,
      entity: model.entity,
      summary: model.summary ?? '',
      conclusion: t('quietActivity.ambientSummary'),
      timeText: member.time === undefined ? null : formatMessageClock(member.time, t),
      toolDetail: null,
      actionBadge: null,
      searchText: `${model.entity} ${model.summary ?? ''} ${member.searchText}`.trim(),
      entries: [member.entry],
    }
  }

  const primaryNotice = member.metrics.triggerNode ?? member.metrics.contextNodes[0] ?? null
  const noticeRole = member.metrics.triggerNode !== null ? 'turn-trigger' : 'context'
  const noticeModel = primaryNotice === null
    ? null
    : buildEventNoticeModel({
      role: noticeRole,
      node: primaryNotice,
      t,
      currentSessionId,
      sessions,
    })

  const entity = noticeModel?.entity ?? t('quietActivity.turnFallback')
  const icon: EventNoticeIcon = noticeModel?.icon ?? 'notice'
  const summary = noticeModel?.summary ?? ''
  const toolDetail = toolDetailLabel(
    member.metrics.toolCallCount,
    member.metrics.readToolCount,
    member.metrics.writeActionCount,
    t,
  )
  const actionBadge = actionBadgeLabel(
    member.metrics.dispatchCount,
    member.metrics.writeActionCount,
    t,
  )
  return {
    key: member.key,
    kind: 'quiet-turn',
    turn: member.turn,
    icon,
    entity,
    summary,
    conclusion: t('quietActivity.confirmedSummary'),
    timeText: member.metrics.time === undefined ? null : formatMessageClock(member.metrics.time, t),
    toolDetail,
    actionBadge,
    searchText: `${entity} ${summary} ${member.metrics.searchText}`.trim(),
    entries: member.entries,
  }
}

function summarizeCategoryCounts(
  displays: readonly MemberDisplay[],
  t: ChatViewSlotProps['t'],
): string {
  const counts = new Map<string, number>()
  const order: string[] = []
  for (const item of displays) {
    const prev = counts.get(item.entity)
    if (prev === undefined) {
      counts.set(item.entity, 1)
      order.push(item.entity)
    } else {
      counts.set(item.entity, prev + 1)
    }
  }
  return order.slice(0, 3).map((label) => {
    const count = counts.get(label) ?? 1
    return count > 1 ? t('quietActivity.categoryCount', { label, count }) : label
  }).join(' · ')
}

function formatTimeRange(
  startTime: number | undefined,
  endTime: number | undefined,
  t: ChatViewSlotProps['t'],
): { readonly label: string | null; readonly iso: string | null } {
  const startLabel = startTime === undefined ? null : formatMessageClock(startTime, t)
  const endLabel = endTime === undefined ? null : formatMessageClock(endTime, t)
  const latest = endTime ?? startTime
  const date = latest === undefined ? null : new Date(latest)
  const iso = date !== null && Number.isFinite(date.getTime()) ? date.toISOString() : null
  if (startLabel === null && endLabel === null) return { label: null, iso }
  if (startLabel !== null && endLabel !== null && startLabel !== endLabel) {
    return { label: `${startLabel}–${endLabel}`, iso }
  }
  return { label: endLabel ?? startLabel, iso }
}

interface AuditRowProps {
  readonly item: MemberDisplay
  readonly rawOpen: boolean
  readonly onToggleRaw: (key: string) => void
  readonly onRevealRaw: (key: string) => void
  readonly renderEntries: (entries: readonly RenderEntry[]) => ReactNode
  readonly t: ChatViewSlotProps['t']
}

const QuietAuditRow = memo(function QuietAuditRow({
  item, rawOpen, onToggleRaw, onRevealRaw, renderEntries, t,
}: AuditRowProps) {
  const rawId = useId()
  const revealThis = useCallback(() => {
    onRevealRaw(item.key)
  }, [item.key, onRevealRaw])
  const mirrorRef = useSearchableHidden(!rawOpen, revealThis)

  return (
    <div
      className={css.auditItem}
      data-quiet-audit-item=""
      data-quiet-member-key={item.key}
      data-quiet-member-turn={item.turn}
      data-open={rawOpen || undefined}
    >
      <button
        type="button"
        className={css.auditRow}
        aria-expanded={rawOpen}
        aria-controls={rawId}
        aria-label={rawOpen ? t('quietActivity.action.hideTurn') : t('quietActivity.action.inspectTurn')}
        onClick={() => { onToggleRaw(item.key) }}
      >
        {item.timeText !== null && <span className={css.auditTime}>{item.timeText}</span>}
        <span className={css.leading} aria-hidden="true">
          <EventNoticeIconGlyph icon={item.icon} size={13} />
        </span>
        <span className={css.auditEntity}>{item.entity}</span>
        {item.actionBadge !== null && (
          <Tag tone="neutral" className={css.tag}>{item.actionBadge}</Tag>
        )}
        {item.summary !== '' && (
          <>
            <span className={css.sep} aria-hidden="true" />
            <span className={css.auditSummary}>{item.summary}</span>
          </>
        )}
        {item.toolDetail !== null && (
          <span className={css.auditConclusion}>{item.toolDetail}</span>
        )}
        <span className={css.auditConclusion}>{item.conclusion}</span>
        <span className={css.auditChevron} data-open={rawOpen || undefined} aria-hidden="true">
          <IconChevronDownOutlineRegular size={11} />
        </span>
      </button>

      {!rawOpen && item.searchText !== '' && (
        <div ref={mirrorRef} className={css.searchableMirror} data-quiet-member-mirror="">
          {item.searchText}
        </div>
      )}

      {rawOpen && (
        <div id={rawId} className={css.rawNodes} data-quiet-raw-nodes="">
          {renderEntries(item.entries)}
        </div>
      )}
    </div>
  )
})

/** Props for {@link QuietActivityGroupView}. */
export interface QuietActivityGroupViewProps {
  readonly group: QuietActivityGroup
  readonly currentSessionId?: SessionId | undefined
  readonly useSessions?: ChatViewSlotProps['useSessions'] | undefined
  readonly renderEntries: (entries: readonly RenderEntry[]) => ReactNode
  readonly t: ChatViewSlotProps['t']
}

/**
 * Calm Shell single-line quiet-activity strip with HoverCard timeline preview,
 * two-level in-place disclosure, and search/deep-link auto-reveal.
 */
export const QuietActivityGroupView = memo(function QuietActivityGroupView({
  group,
  currentSessionId,
  useSessions,
  renderEntries,
  t,
}: QuietActivityGroupViewProps) {
  const [expanded, setExpanded] = useState(false)
  const [expandedRawKeys, setExpandedRawKeys] = useState<ReadonlySet<string>>(() => new Set())
  const rootRef = useRef<HTMLElement>(null)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const panelId = useId()

  const referencedIds = useMemo(() => collectReferencedSessionIds(group), [group])
  const sessions = useNarrowSessions(useSessions, referencedIds, currentSessionId)

  const displays = useMemo(
    () => group.members.map(member => buildMemberDisplay(member, t, currentSessionId, sessions)),
    [group.members, t, currentSessionId, sessions],
  )

  const triggerFlash = useCallback(() => {
    const flowItem = rootRef.current?.closest<HTMLElement>('[data-chat-flow-kind="quiet-activity"]')
    if (flowItem === null || flowItem === undefined) return
    flowItem.setAttribute('data-highlight-flash', 'true')
    if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => {
      flowItem.removeAttribute('data-highlight-flash')
      flashTimerRef.current = null
    }, FLASH_DURATION_MS)
  }, [])

  useEffect(() => () => {
    if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
  }, [])

  const revealFromSearch = useCallback(() => {
    setExpanded(true)
    triggerFlash()
  }, [triggerFlash])

  const searchableMirrorRef = useSearchableHidden(!expanded, revealFromSearch)

  const revealMemberRaw = useCallback((memberKey: string) => {
    setExpanded(true)
    setExpandedRawKeys((previous) => {
      if (previous.has(memberKey)) return previous
      const next = new Set(previous)
      next.add(memberKey)
      return next
    })
    triggerFlash()
  }, [triggerFlash])

  // E9: Watch outer flowItem for data-highlight-flash or custom quiet-reveal events.
  useEffect(() => {
    const flowItem = rootRef.current?.closest<HTMLElement>('[data-chat-flow-kind="quiet-activity"]')
    if (flowItem === null || flowItem === undefined) return

    const onRevealEvent = (event: Event): void => {
      const detail = (event as CustomEvent<QuietActivityRevealDetail | undefined>).detail
      setExpanded(true)
      if (detail?.expandRaw === true || detail?.key !== undefined || detail?.turn !== undefined) {
        const targetMember = group.members.find((member) => {
          if (detail.key !== undefined && member.key === detail.key) return true
          if (detail.turn !== undefined && member.kind === 'quiet-turn' && member.turn === detail.turn) return true
          return false
        })
        if (targetMember !== undefined && detail.expandRaw === true) {
          setExpandedRawKeys((previous) => {
            if (previous.has(targetMember.key)) return previous
            const next = new Set(previous)
            next.add(targetMember.key)
            return next
          })
        }
      }
      triggerFlash()
    }

    flowItem.addEventListener(QUIET_ACTIVITY_REVEAL_EVENT, onRevealEvent)

    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.attributeName !== 'data-highlight-flash') continue
          const target = mutation.target as HTMLElement
          if (target.getAttribute('data-highlight-flash') === 'true') {
            setExpanded(true)
          }
        }
      })
      : null
    observer?.observe(flowItem, {
      attributes: true,
      attributeFilter: ['data-highlight-flash'],
      subtree: true,
    })

    return () => {
      flowItem.removeEventListener(QUIET_ACTIVITY_REVEAL_EVENT, onRevealEvent)
      observer?.disconnect()
    }
  }, [group.members, triggerFlash])

  const toggleExpanded = useCallback(() => {
    setExpanded(open => !open)
  }, [])

  const toggleRawMember = useCallback((key: string) => {
    setExpandedRawKeys((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const allRawExpanded = displays.length > 0 && displays.every(item => expandedRawKeys.has(item.key))
  const toggleAllRaw = useCallback(() => {
    setExpandedRawKeys(allRawExpanded ? new Set() : new Set(displays.map(item => item.key)))
  }, [allRawExpanded, displays])

  const stopAndToggle = useCallback((event: MouseEvent) => {
    event.stopPropagation()
    toggleExpanded()
  }, [toggleExpanded])

  const isSingleTurnOnly = group.quietTurnCount === 1 && group.ambientNoticeCount === 0
  const singleDisplay = isSingleTurnOnly ? displays[0] : undefined
  const groupActionBadge = actionBadgeLabel(group.totalDispatchCount, group.totalWriteActionCount, t)

  const headerTitle = isSingleTurnOnly
    ? t('quietActivity.singleTitle')
    : group.ambientNoticeCount > 0
      ? t('quietActivity.mixedTitle', {
        turns: group.quietTurnCount,
        notices: group.ambientNoticeCount,
      })
      : t('quietActivity.multiTitle', { count: group.quietTurnCount })

  const headerSummary = useMemo(() => {
    if (singleDisplay !== undefined) {
      const parts: string[] = [singleDisplay.entity]
      if (singleDisplay.summary !== '') parts.push(singleDisplay.summary)
      else parts.push(singleDisplay.conclusion)
      if (singleDisplay.toolDetail !== null) parts.push(singleDisplay.toolDetail)
      return parts.join(' · ')
    }
    return summarizeCategoryCounts(displays, t)
  }, [singleDisplay, displays, t])

  const timeRange = formatTimeRange(group.startTime, group.endTime, t)
  const previewDisplays = displays.slice(0, HOVER_PREVIEW_LIMIT)
  const remainingPreviewCount = Math.max(0, displays.length - previewDisplays.length)

  const mainTrigger = (
    <button
      type="button"
      className={css.mainTrigger}
      aria-expanded={expanded}
      aria-controls={panelId}
      onClick={toggleExpanded}
    >
      <span className={css.leading} aria-hidden="true">
        <StateDot state="idle" size={7} />
      </span>
      <span className={css.title}>{headerTitle}</span>
      {groupActionBadge !== null && (
        <Tag tone="neutral" className={css.tag} data-quiet-action-badge="">{groupActionBadge}</Tag>
      )}
      {headerSummary !== '' && (
        <>
          <span className={css.sep} aria-hidden="true" />
          <span className={css.summary}>{headerSummary}</span>
        </>
      )}
    </button>
  )

  const hoverContent = (
    <div className={css.hoverBody} data-quiet-activity-hovercard="">
      <div className={css.hoverHeader}>
        <span className={css.leading} aria-hidden="true">
          <StateDot state="idle" size={7} />
        </span>
        <span className={css.hoverTitle}>{headerTitle}</span>
        {groupActionBadge !== null && (
          <Tag tone="neutral" className={css.tag}>{groupActionBadge}</Tag>
        )}
      </div>
      <ul className={css.hoverList}>
        {previewDisplays.map(item => (
          <li key={item.key} className={css.hoverRow}>
            {item.timeText !== null && <span className={css.hoverTime}>{item.timeText}</span>}
            <span className={css.leading} aria-hidden="true">
              <EventNoticeIconGlyph icon={item.icon} size={12} />
            </span>
            <span className={css.hoverEntity}>{item.entity}</span>
            {item.actionBadge !== null && (
              <Tag tone="neutral" className={css.tag}>{item.actionBadge}</Tag>
            )}
            <span className={css.hoverSummary}>
              {item.summary !== '' ? item.summary : item.conclusion}
            </span>
          </li>
        ))}
      </ul>
      {remainingPreviewCount > 0 && (
        <span className={css.hoverMore}>
          {t('quietActivity.hover.more', { count: remainingPreviewCount })}
        </span>
      )}
      <span className={css.hoverHint}>{t('quietActivity.hover.hint')}</span>
    </div>
  )

  const searchableAggregate = useMemo(
    () => displays.map(item => item.searchText).filter(Boolean).join('\n'),
    [displays],
  )

  return (
    <section
      ref={rootRef}
      className={css.root}
      data-quiet-activity-group=""
      data-quiet-turn-count={group.quietTurnCount}
      data-quiet-ambient-count={group.ambientNoticeCount}
      data-open={expanded || undefined}
    >
      <div className={css.bar}>
        <div className={css.hoverSlot}>
          <HoverCard
            variant="preview"
            widthAnchorRef={rootRef}
            openDelayMs={350}
            disabled={expanded}
            anchor={mainTrigger}
            content={hoverContent}
          />
        </div>
        <div className={css.endCluster}>
          {timeRange.label !== null && (
            <time className={css.time} dateTime={timeRange.iso ?? undefined}>{timeRange.label}</time>
          )}
          <button
            type="button"
            className={css.chevronBtn}
            tabIndex={-1}
            aria-hidden="true"
            data-open={expanded || undefined}
            onClick={stopAndToggle}
          >
            <IconChevronDownOutlineRegular size={12} />
          </button>
        </div>
      </div>

      {!expanded && searchableAggregate !== '' && (
        <div ref={searchableMirrorRef} className={css.searchableMirror} data-quiet-search-mirror="">
          {searchableAggregate}
        </div>
      )}

      {expanded && (
        <div id={panelId} className={css.expandedPanel} data-quiet-activity-panel="">
          <div className={css.toolbar}>
            <span className={css.toolbarCount}>
              {t('quietActivity.toolbar.count', { count: displays.length })}
            </span>
            <button
              type="button"
              className={css.toolbarBtn}
              data-quiet-toggle-all-raw=""
              onClick={toggleAllRaw}
            >
              {allRawExpanded
                ? t('quietActivity.action.collapseAllRaw')
                : t('quietActivity.action.expandAllRaw')}
            </button>
          </div>
          <div className={css.auditList} data-quiet-audit-list="">
            {displays.map(item => (
              <QuietAuditRow
                key={item.key}
                item={item}
                rawOpen={expandedRawKeys.has(item.key)}
                onToggleRaw={toggleRawMember}
                onRevealRaw={revealMemberRaw}
                renderEntries={renderEntries}
                t={t}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  )
})
