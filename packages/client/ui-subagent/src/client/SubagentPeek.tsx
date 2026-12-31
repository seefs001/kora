/** Header subagent count pill with tree popover and background waiting dock. */
import {
  useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore,
  type ChangeEvent, type KeyboardEvent, type ReactNode, type RefObject,
} from 'react'
import type { SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  InjectFace, PropsLocale, PropsRuntime, TranslateNS,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  Button, Input, Menu, Modal, StateDot, Tag, TextShimmer, Tooltip,
  IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular,
  IconPanelLeftOutlineRegular, IconSearchOutlineRegular, IconWindowOutlineRegular,
  type StateDotState, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { NS } from './locales.ts'
import {
  COMPACT_WIDTH, MAX_WAIT_CHIPS, SEARCH_THRESHOLD,
  attentionLocaleKey, buildAncestorChain, buildDescendantTree, formatAge, formatElapsed,
  parentStatusFor, rowDisplayName, rowElapsedText, sameDescendantRows, selectVisibleRows,
  selectWaitingDockState, sessionTargetForRow, summarizePeekRows,
  type PeekAncestor, type PeekCounts, type PeekFilterId, type PeekRow,
  type PeekSeenStore, type PeekTargetHost, type PeekWaitingDockState,
} from './subagent-peek-model.ts'
import css from './SubagentPeek.module.css'

/** Host navigation and projection actions injected into SubagentPeek and SubagentWaitingDock. */
export interface SubagentPeekInjected {
  /** Open a subagent or ancestor session in the main window, right sidebar, or floating panel. */
  readonly openTarget: (target: SessionTarget, host: PeekTargetHost) => void
  /** Request fresh projections for a session before inspecting or expanding its subagents. */
  readonly refreshProjections: (sessionId: SessionId) => Promise<void>
  /** Shared seen-completion timestamp store for unread subagent indicators. */
  readonly seenStore: PeekSeenStore
}

/** Full props for the session-header subagent count pill and tree popover. */
export type SubagentPeekProps =
  PropsRuntime<'conversation.session.header.utilities'> & InjectFace<SubagentPeekInjected> & PropsLocale<typeof NS>

/** Full props for the composer-dock background subagent waiting card. */
export type SubagentWaitingDockProps =
  PropsRuntime<'conversation.input.dock'> & InjectFace<SubagentPeekInjected> & PropsLocale<typeof NS>

interface FilterTab {
  readonly id: PeekFilterId
  readonly label: string
  readonly count: number
  readonly tone?: 'warn' | 'run' | 'error' | 'done'
}

interface RowPresentation {
  readonly dotClass: string
  readonly metaText: string
  readonly metaTone: 'warn' | 'run' | 'error' | undefined
}

interface OpenFailure {
  readonly sessionId: SessionId
  readonly name: string
}

function cx(...classes: readonly (string | false | undefined)[]): string {
  const present: string[] = []
  for (const name of classes) {
    if (typeof name === 'string' && name !== '') present.push(name)
  }
  return present.join(' ')
}

function IconTree({ size = 13 }: { readonly size?: number }): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx={6} cy={6} r={2.5} />
      <circle cx={18} cy={10} r={2.5} />
      <circle cx={18} cy={18} r={2.5} />
      <path d="M8.5 6h3a2 2 0 0 1 2 2v8a2 2 0 0 0 2 2M13.5 10h2" />
    </svg>
  )
}

function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState<boolean>(() => (
    typeof document !== 'undefined' && document.hidden
  ))
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const sync = (): void => { setHidden(document.hidden) }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => { document.removeEventListener('visibilitychange', sync) }
  }, [])
  return hidden
}

function useSecondClock(active: boolean): void {
  const [, bump] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!active) return undefined
    let timer: ReturnType<typeof setInterval> | null = null
    const stop = (): void => {
      if (timer === null) return
      clearInterval(timer)
      timer = null
    }
    const start = (): void => {
      if (timer !== null) return
      if (typeof document !== 'undefined' && document.hidden) return
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return
        bump()
      }, 1_000)
    }
    const onVisibility = (): void => {
      if (typeof document !== 'undefined' && document.hidden) {
        stop()
      } else {
        bump()
        start()
      }
    }
    start()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      stop()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [active])
}

function useCompact(
  ref: RefObject<HTMLElement | null>,
  visible: boolean,
  sessionId: SessionId,
  nativeCompact?: boolean,
): boolean {
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const anchor = ref.current
    if (nativeCompact !== undefined || !visible || anchor === null) return undefined
    let signal = anchor.closest('[data-composer-dock],[data-composer-card]')
    const pane = anchor.closest('[data-session-id],main,[role="main"]')
    if (signal === null && pane !== null) {
      const docks = pane.querySelectorAll('[data-composer-dock]')
      if (docks.length === 1) signal = docks[0] ?? null
    }
    let container: Element | null = null
    if (signal !== null && signal.hasAttribute('data-composer-dock')) {
      container = signal.parentElement
    } else if (signal !== null) {
      container = signal
    } else {
      container = anchor.closest('header') ?? pane ?? anchor.parentElement
    }
    if (container === null) return undefined
    const seat = signal?.closest('[data-composer-seat]') ?? anchor.closest('[data-composer-seat]')
    const update = (): void => {
      if (seat?.hasAttribute('data-composer-compact') === true) {
        setCompact(true)
        return
      }
      if (seat?.querySelector('[data-composer-tools]') !== null && seat !== null) {
        setCompact(false)
        return
      }
      setCompact(container.clientWidth <= COMPACT_WIDTH)
    }
    update()
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    resize?.observe(container)
    const attributes = seat !== null && typeof MutationObserver === 'function'
      ? new MutationObserver(update)
      : null
    if (seat !== null) {
      attributes?.observe(seat, { attributes: true, attributeFilter: ['data-composer-compact'] })
    }
    return () => {
      resize?.disconnect()
      attributes?.disconnect()
    }
  }, [ref, visible, sessionId, nativeCompact])
  return nativeCompact ?? compact
}

function useMobileViewport(): boolean {
  const [mobile, setMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    const noFineHover = !window.matchMedia('(hover: hover) and (pointer: fine)').matches
    const narrowScreen = window.matchMedia('(max-width: 600px)').matches
    return noFineHover || narrowScreen
  })
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const fineHover = window.matchMedia('(hover: hover) and (pointer: fine)')
    const smallViewport = window.matchMedia('(max-width: 600px)')
    const update = (): void => { setMobile(!fineHover.matches || smallViewport.matches) }
    update()
    fineHover.addEventListener('change', update)
    smallViewport.addEventListener('change', update)
    return () => {
      fineHover.removeEventListener('change', update)
      smallViewport.removeEventListener('change', update)
    }
  }, [])
  return mobile
}

function dotClassForRow(row: Pick<PeekRow, 'attention' | 'running' | 'failed' | 'unseenDone'>): string {
  if (row.attention !== null) return cx(css.dotWarn)
  if (row.running) return cx(css.dotRun)
  if (row.failed) return cx(css.dotErr)
  if (row.unseenDone) return cx(css.dotDone)
  return cx(css.dotIdle)
}

function dotClassForAncestor(ancestor: PeekAncestor): string {
  if (ancestor.attention !== null) return cx(css.dotWarn)
  if (ancestor.running) return cx(css.dotRun)
  return cx(css.dotIdle)
}

function presentRow(row: PeekRow, now: number, t: TranslateNS<typeof NS>): RowPresentation {
  const dotClass = dotClassForRow(row)
  let metaText = ''
  let metaTone: RowPresentation['metaTone']
  if (row.external) {
    metaText = t('peek.external')
  } else if (row.attention !== null) {
    metaText = t(attentionLocaleKey(row.attention))
    metaTone = 'warn'
  } else if (row.running) {
    metaText = rowElapsedText(row, now, t)
    metaTone = 'run'
  } else if (row.failed) {
    metaText = t('peek.failed')
    metaTone = 'error'
  } else {
    metaText = formatAge(row.idleAt, now, t)
  }
  return { dotClass, metaText, metaTone }
}

function tagToneForMeta(metaTone: 'warn' | 'run' | 'error'): TagTone {
  if (metaTone === 'warn') return 'warning'
  if (metaTone === 'error') return 'danger'
  return 'info'
}

function chipDotClassForTone(tone: FilterTab['tone']): string {
  if (tone === 'warn') return cx(css.chipDot, css.chipDotWarn)
  if (tone === 'error') return cx(css.chipDot, css.chipDotError)
  if (tone === 'run') return cx(css.chipDot, css.chipDotRun)
  if (tone === 'done') return cx(css.chipDot, css.chipDotDone)
  return cx(css.chipDot)
}

function pillToneForCounts(counts: PeekCounts): 'warn' | 'error' | undefined {
  if (counts.attention > 0) return 'warn'
  if (counts.running === 0 && counts.failed > 0) return 'error'
  return undefined
}

function pillLeadGlyph(counts: PeekCounts, paused: boolean): ReactNode {
  if (counts.attention > 0) {
    return <span className={cx(css.dotWarn)} aria-hidden="true" />
  }
  if (counts.running > 0) {
    return <span className={cx(css.dotRun)} data-paused={paused ? 'true' : undefined} aria-hidden="true" />
  }
  return <IconTree size={12} />
}

function stateDotForRow(row: Pick<PeekRow, 'attention' | 'running' | 'failed'>, ongoingSize = 14): ReactNode {
  let state: StateDotState = 'done'
  if (row.attention !== null) state = 'warning'
  else if (row.running) state = 'ongoing'
  else if (row.failed) state = 'error'
  const size = state === 'ongoing' ? ongoingSize : Math.max(8, ongoingSize - 4)
  return <StateDot state={state} size={size} />
}

function waitHeadLabel(waitState: PeekWaitingDockState, t: TranslateNS<typeof NS>): string {
  if (waitState.attention.length > 0 && waitState.running.length > 0) {
    return t('peek.waitMixed', { a: waitState.attention.length, r: waitState.running.length })
  }
  if (waitState.attention.length > 0) {
    return t('peek.waitAttentionMany', { n: waitState.attention.length })
  }
  return t('peek.waitMany', { n: waitState.active.length })
}

function waitDetailMeta(row: PeekRow, now: number, t: TranslateNS<typeof NS>): {
  readonly text: string
  readonly tone: 'warn' | 'run' | 'error'
} {
  if (row.attention !== null) {
    return { text: t(attentionLocaleKey(row.attention)), tone: 'warn' }
  }
  if (row.running) {
    return { text: rowElapsedText(row, now, t), tone: 'run' }
  }
  return { text: t('peek.failed'), tone: 'error' }
}

function usePeekNavigation(
  sessionId: SessionId,
  openTarget: SubagentPeekInjected['openTarget'],
  seenStore: PeekSeenStore,
  t: TranslateNS<typeof NS>,
): {
  readonly openRow: (row: PeekRow, host: PeekTargetHost) => boolean
  readonly openAncestor: (ancestor: PeekAncestor, host: PeekTargetHost) => boolean
  readonly errorNotice: ReactNode
  readonly clearError: () => void
} {
  const [failure, setFailure] = useState<OpenFailure | null>(null)

  const openRow = (row: PeekRow, host: PeekTargetHost): boolean => {
    if (row.external) return false
    setFailure(null)
    try {
      openTarget(sessionTargetForRow(row), host)
      seenStore.mark(row.id, Math.max(Date.now(), row.finishedAt))
      return true
    } catch (_openError) {
      setFailure({ sessionId, name: row.name })
      return false
    }
  }

  const openAncestor = (ancestor: PeekAncestor, host: PeekTargetHost): boolean => {
    setFailure(null)
    try {
      openTarget(sessionTargetForRow(ancestor), host)
      return true
    } catch (_openError) {
      setFailure({ sessionId, name: ancestor.name })
      return false
    }
  }

  const errorNotice = failure !== null && failure.sessionId === sessionId
    ? (
      <div className={cx(css.empty)} role="status">
        {`${failure.name} · ${t('peek.openFailed')}`}
      </div>
    )
    : null

  return {
    openRow,
    openAncestor,
    errorNotice,
    clearError: () => { setFailure(null) },
  }
}

function useStableDescendantRows(
  sessionId: SessionId,
  useSessions: SubagentPeekProps['useSessions'],
  useSessionStatus: SubagentPeekProps['useSessionStatus'],
  useWorkspaces: SubagentPeekProps['useWorkspaces'],
  seenStore: PeekSeenStore,
  unavailableLabel: string,
): { readonly rows: readonly PeekRow[]; readonly ancestors: readonly PeekAncestor[] } {
  const list = useSessions(state => state)
  const statuses = useSessionStatus(value => value)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const seenVersion = useSyncExternalStore(seenStore.subscribe, seenStore.getVersion)
  const archivedIds = useMemo(() => new Set<SessionId>(archivedSessionIds), [archivedSessionIds])
  const stableRowsRef = useRef<readonly PeekRow[]>([])

  const rows = useMemo(() => {
    const next = buildDescendantTree(sessionId, list, statuses, seenStore, 0, archivedIds, unavailableLabel)
    if (sameDescendantRows(stableRowsRef.current, next)) {
      return stableRowsRef.current
    }
    stableRowsRef.current = next
    return next
  }, [sessionId, list, statuses, seenStore, seenVersion, archivedIds, unavailableLabel])

  const ancestors = useMemo(
    () => buildAncestorChain(sessionId, list, statuses, unavailableLabel),
    [sessionId, list, statuses, unavailableLabel],
  )

  return { rows, ancestors }
}

/**
 * Live subagent count pill and interactive descendant/ancestor tree popover in the session header utilities slot.
 * Shows active/total subagent counts, an attention badge when user input is pending, filter/search controls,
 * and actions to open any subagent or ancestor in the main window, right sidebar, or floating panel.
 * @param props - Session runtime hooks, injected navigation/projection actions, and subagent locale translator.
 * @returns the header utility pill and its popover/sheet, or null when the session has no subagents.
 */
export function SubagentPeek({
  sessionId, useSessions, useSessionStatus, useWorkspaces,
  openTarget, refreshProjections, seenStore, t,
}: SubagentPeekProps): ReactNode {
  const unavailableLabel = t('peek.unavailable')
  const { rows, ancestors } = useStableDescendantRows(
    sessionId, useSessions, useSessionStatus, useWorkspaces, seenStore, unavailableLabel,
  )
  const navigation = usePeekNavigation(sessionId, openTarget, seenStore, t)
  const [menuOpen, setMenuOpen] = useState(false)
  const [filter, setFilter] = useState<PeekFilterId>('all')
  const [query, setQuery] = useState('')
  const btnRef = useRef<HTMLButtonElement>(null)
  const paused = useDocumentHidden()
  const narrow = useCompact(btnRef, rows.length > 0, sessionId)
  const mobileViewport = useMobileViewport()
  const useSheet = narrow && mobileViewport

  const counts = useMemo(() => summarizePeekRows(rows), [rows])
  useSecondClock(menuOpen && counts.running > 0)

  useEffect(() => {
    if (!menuOpen || !useSheet || typeof document === 'undefined') return undefined
    const sheetClass = css.sheet
    const checkOtherModal = (): void => {
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      for (const dialog of dialogs) {
        if (sheetClass === undefined || !dialog.classList.contains(sheetClass)) {
          setMenuOpen(false)
          setFilter('all')
          setQuery('')
          return
        }
      }
    }
    checkOtherModal()
    document.addEventListener('focusin', checkOtherModal, true)
    return () => { document.removeEventListener('focusin', checkOtherModal, true) }
  }, [menuOpen, useSheet])

  const visibleRows = useMemo(
    () => (menuOpen ? selectVisibleRows(rows, filter, query) : rows),
    [menuOpen, rows, filter, query],
  )

  const closeMenu = useCallback((): void => {
    navigation.clearError()
    setMenuOpen(false)
    setFilter('all')
    setQuery('')
  }, [navigation])

  const resetFilters = useCallback((): void => {
    setFilter('all')
    setQuery('')
  }, [])

  const activateRow = useCallback((row: PeekRow, host: PeekTargetHost): void => {
    if (!navigation.openRow(row, host)) return
    closeMenu()
  }, [closeMenu, navigation])

  const onSearchChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setQuery(event.target.value)
  }, [])

  const onSearchKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      if (query !== '') {
        event.preventDefault()
        event.stopPropagation()
        setQuery('')
      }
      return
    }
    if (event.key === 'Enter') {
      const first = visibleRows.find(row => !row.external)
      if (first !== undefined) {
        event.preventDefault()
        activateRow(first, 'main')
      }
    }
  }, [activateRow, query, visibleRows])

  if (rows.length === 0) return null

  const now = menuOpen ? Date.now() : 0
  const filterTabs: FilterTab[] = [{ id: 'all', label: t('peek.filterAll'), count: counts.total }]
  if (counts.attention > 0 || filter === 'attention') {
    filterTabs.push({ id: 'attention', label: t('peek.filterAttention'), count: counts.attention, tone: 'warn' })
  }
  if (counts.running > 0 || filter === 'running') {
    filterTabs.push({ id: 'running', label: t('peek.filterRunning'), count: counts.running, tone: 'run' })
  }
  if (counts.failed > 0 || filter === 'failed') {
    filterTabs.push({ id: 'failed', label: t('peek.filterFailed'), count: counts.failed, tone: 'error' })
  }
  if (counts.unseen > 0 || filter === 'unseen') {
    filterTabs.push({ id: 'unseen', label: t('peek.filterUnseen'), count: counts.unseen, tone: 'done' })
  }

  const hasActiveFilter = filter !== 'all' || query.trim().length > 0
  const showSearch = rows.length >= SEARCH_THRESHOLD || query.length > 0
  const tone = pillToneForCounts(counts)

  const summaryParts: string[] = [t('peek.pillTitle', { count: counts.total })]
  if (counts.attention > 0) summaryParts.push(t('peek.pillAttention', { n: counts.attention }))
  if (counts.running > 0) summaryParts.push(t('peek.pillRunning', { n: counts.running }))
  if (counts.failed > 0) summaryParts.push(t('peek.pillFailed', { n: counts.failed }))
  const tooltip = summaryParts.join(' · ')
  const pillCountText = counts.active > 0 ? `${counts.active}/${counts.total}` : String(counts.total)

  const toggleMenu = (): void => {
    if (menuOpen) {
      closeMenu()
      return
    }
    void refreshProjections(sessionId).catch((_refreshError: unknown) => undefined)
    setMenuOpen(true)
  }

  const activateAncestor = (ancestor: PeekAncestor, host: PeekTargetHost): void => {
    if (!navigation.openAncestor(ancestor, host)) return
    closeMenu()
  }

  const renderLastFailure = (row: PeekRow): ReactNode => {
    if (!row.failed || (!row.running && row.attention === null)) return null
    return <span className={cx(css.waitStat)} data-tone="error">{t('peek.lastFailed')}</span>
  }

  const renderFilters = (compact: boolean): ReactNode => (
    <div
      className={cx(css.filters, compact && css.filtersCompact)}
      role="tablist"
      aria-label={t('peek.menuHeader')}
    >
      {filterTabs.map((tab) => {
        const selected = filter === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            className={cx(css.chip)}
            data-active={selected ? 'true' : undefined}
            data-tone={tab.tone}
            onClick={() => { setFilter(selected ? 'all' : tab.id) }}
          >
            {tab.tone !== undefined && (
              <span className={chipDotClassForTone(tab.tone)} aria-hidden="true" />
            )}
            <span>{tab.label}</span>
            <span className={cx(css.chipCount)}>{tab.count}</span>
          </button>
        )
      })}
    </div>
  )

  const renderEmpty = (): ReactNode => (
    <div className={cx(css.empty)}>
      <span>{hasActiveFilter ? t('peek.noMatches') : t('peek.noEntries')}</span>
      {hasActiveFilter && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={resetFilters}
        >
          {t('peek.resetFilters')}
        </Button>
      )}
    </div>
  )

  const renderHostActions = (
    name: string,
    onSidebar: () => void,
    onFloat: () => void,
  ): ReactNode => (
    <span className={cx(css.rowActions)}>
      <Tooltip label={t('peek.openAside')} side="left" delayMs={400} portal>
        <button
          type="button"
          className={cx(css.rowAction)}
          aria-label={t('peek.openAside.aria', { name })}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onSidebar()
          }}
        >
          <IconPanelLeftOutlineRegular size={13} />
        </button>
      </Tooltip>
      <Tooltip label={t('peek.openFloat')} side="left" delayMs={400} portal>
        <button
          type="button"
          className={cx(css.rowAction)}
          aria-label={t('peek.openFloat.aria', { name })}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onFloat()
          }}
        >
          <IconWindowOutlineRegular size={13} />
        </button>
      </Tooltip>
    </span>
  )

  const renderAncestors = (showHostButtons: boolean): ReactNode => {
    if (ancestors.length === 0) return null
    return (
      <div className={cx(css.ancestors)}>
        <div className={cx(css.ancestorsLabel)}>{t('peek.ancestors')}</div>
        {ancestors.map(ancestor => (
          <div key={ancestor.id} className={cx(css.ancestorRow)}>
            <button
              type="button"
              role={showHostButtons ? 'menuitem' : undefined}
              className={cx(css.ancestorMain)}
              onClick={() => { activateAncestor(ancestor, 'main') }}
            >
              <span
                className={dotClassForAncestor(ancestor)}
                data-paused={ancestor.running && paused ? 'true' : undefined}
                aria-hidden="true"
              />
              <span className={cx(css.rowName)} title={ancestor.name}>{ancestor.name}</span>
              {ancestor.attention !== null && (
                <span className={cx(css.rowMeta)} data-tone="warn">
                  {t(attentionLocaleKey(ancestor.attention))}
                </span>
              )}
            </button>
            {showHostButtons && renderHostActions(
              ancestor.name,
              () => { activateAncestor(ancestor, 'sidebar') },
              () => { activateAncestor(ancestor, 'float') },
            )}
          </div>
        ))}
      </div>
    )
  }

  const pillButton = (
    <button
      ref={btnRef}
      type="button"
      className={cx(css.pill)}
      data-subagent-peek-pill=""
      data-tone={tone}
      aria-label={tooltip}
      aria-haspopup={useSheet ? 'dialog' : 'menu'}
      aria-expanded={menuOpen}
      onClick={toggleMenu}
    >
      {pillLeadGlyph(counts, paused)}
      <span className={cx(css.pillCount)}>{pillCountText}</span>
      {counts.attention > 0 && (
        <span className={cx(css.pillBadge)} data-attention-badge="" aria-hidden="true">
          {counts.attention}
        </span>
      )}
    </button>
  )

  const pillAnchor = (
    <Tooltip
      label={tooltip}
      side="bottom"
      delayMs={500}
      disabled={menuOpen || mobileViewport}
      portal
    >
      {pillButton}
    </Tooltip>
  )

  if (useSheet) {
    return (
      <>
        {pillAnchor}
        <Modal
          open={menuOpen}
          onClose={closeMenu}
          title={t('peek.menuHeader')}
          headless
          backdropBlur={false}
          rootClassName={cx(css.sheetRoot)}
          className={cx(css.sheet)}
        >
          <div className={cx(css.sheetHandle)} aria-hidden="true" />
          <div className={cx(css.sheetHead)}>
            <div className={cx(css.sheetTitleWrap)}>
              <h2 className={cx(css.sheetTitle)}>{t('peek.menuHeader')}</h2>
              <span className={cx(css.sheetCount)}>
                {hasActiveFilter ? `${visibleRows.length}/${counts.total}` : counts.total}
              </span>
            </div>
            <button
              type="button"
              className={cx(css.sheetClose)}
              aria-label={t('peek.close')}
              onClick={closeMenu}
            >
              <IconCloseOutlineRegular size={16} />
            </button>
          </div>
          {navigation.errorNotice}
          {renderAncestors(false)}
          {filterTabs.length > 1 && renderFilters(false)}
          {showSearch && (
            <div className={cx(css.searchWrap)}>
              <Input
                type="search"
                className={cx(css.searchField)}
                icon={<IconSearchOutlineRegular size={14} />}
                value={query}
                placeholder={t('peek.searchPlaceholder')}
                aria-label={t('peek.searchPlaceholder')}
                onChange={onSearchChange}
                onKeyDown={onSearchKeyDown}
              />
              {query !== '' && (
                <button
                  type="button"
                  className={cx(css.searchClear)}
                  aria-label={t('peek.clearSearch')}
                  onClick={() => { setQuery('') }}
                >
                  <IconCloseOutlineRegular size={13} />
                </button>
              )}
            </div>
          )}
          <div className={cx(css.sheetList)}>
            {visibleRows.length === 0
              ? renderEmpty()
              : visibleRows.map((row) => {
                const { dotClass, metaText, metaTone } = presentRow(row, now, t)
                const fullName = rowDisplayName(row)
                return (
                  <button
                    key={row.id}
                    type="button"
                    className={cx(css.sheetRow)}
                    disabled={row.external}
                    style={row.depth > 0 ? { paddingLeft: `${14 + Math.min(row.depth, 3) * 14}px` } : undefined}
                    onClick={() => { activateRow(row, 'main') }}
                  >
                    <span
                      className={cx(dotClass, css.sheetRowDot)}
                      data-paused={row.running && paused ? 'true' : undefined}
                      aria-hidden="true"
                    />
                    <span className={cx(css.sheetRowName)} title={fullName}>
                      {row.unnamed ? fullName : row.name}
                    </span>
                    {renderLastFailure(row)}
                    {metaText !== '' && metaTone !== undefined && (
                      <Tag tone={tagToneForMeta(metaTone)} className={cx(css.sheetRowTag)}>
                        {metaText}
                      </Tag>
                    )}
                    {metaText !== '' && metaTone === undefined && (
                      <span className={cx(css.sheetRowMeta)}>{metaText}</span>
                    )}
                  </button>
                )
              })}
          </div>
        </Modal>
      </>
    )
  }

  return (
    <Menu
      open={menuOpen}
      anchor={pillAnchor}
      anchorRef={btnRef}
      portal
      autoFocus
      align="end"
      maxVisibleRows={12}
      listClassName={cx(css.menuList)}
      onClose={closeMenu}
      search={showSearch
        ? {
          value: query,
          onChange: setQuery,
          label: t('peek.searchPlaceholder'),
          clearLabel: t('peek.clearSearch'),
          skipAutoFocusOnTouch: true,
        }
        : undefined}
    >
      <div className={cx(css.menuHead)}>
        <span>{t('peek.menuHeader')}</span>
        <span>{hasActiveFilter ? `${visibleRows.length}/${counts.total}` : counts.total}</span>
      </div>
      {navigation.errorNotice}
      {renderAncestors(!mobileViewport)}
      {filterTabs.length > 1 && renderFilters(true)}
      {visibleRows.length === 0
        ? renderEmpty()
        : visibleRows.map((row) => {
          const { dotClass, metaText, metaTone } = presentRow(row, now, t)
          const fullName = rowDisplayName(row)
          return (
            <div
              key={row.id}
              className={cx(css.row)}
              data-disabled={row.external ? 'true' : undefined}
              style={{ paddingLeft: `${4 + Math.min(row.depth, 4) * 14}px` }}
            >
              <button
                type="button"
                role="menuitem"
                className={cx(css.rowMain)}
                disabled={row.external}
                onClick={() => { activateRow(row, 'main') }}
              >
                <span
                  className={dotClass}
                  data-paused={row.running && paused ? 'true' : undefined}
                  aria-hidden="true"
                />
                <span className={cx(css.rowName)} title={fullName}>
                  {row.unnamed ? fullName : row.name}
                </span>
                {renderLastFailure(row)}
                {metaText !== '' && (
                  <span className={cx(css.rowMeta)} data-tone={metaTone}>
                    {metaText}
                  </span>
                )}
              </button>
              {!mobileViewport && !row.external && renderHostActions(
                row.name,
                () => { activateRow(row, 'sidebar') },
                () => { activateRow(row, 'float') },
              )}
            </div>
          )
        })}
    </Menu>
  )
}

/**
 * Background subagent waiting dock rendered above the composer while the parent session waits on active descendants.
 * Supports single-child summary and multi-child expandable chips with direct main-window, sidebar, and float open actions.
 * @param props - Input-dock runtime hooks, compact layout flag, injected navigation/projection actions, and translator.
 * @returns the waiting dock section, or null while the parent is running or no descendants are active.
 */
export function SubagentWaitingDock({
  sessionId, compact, useSession, useSessions, useSessionStatus, useWorkspaces,
  openTarget, refreshProjections, seenStore, t,
}: SubagentWaitingDockProps): ReactNode {
  const sessionRunning = useSession(value => value.running)
  const list = useSessions(state => state)
  const statuses = useSessionStatus(value => value)
  const unavailableLabel = t('peek.unavailable')
  const { rows } = useStableDescendantRows(
    sessionId, useSessions, useSessionStatus, useWorkspaces, seenStore, unavailableLabel,
  )
  const parentStatus = useMemo(
    () => parentStatusFor(sessionId, list, statuses),
    [sessionId, list, statuses],
  )
  const dockRef = useRef<HTMLElement>(null)
  const navigation = usePeekNavigation(sessionId, openTarget, seenStore, t)
  const [expanded, setExpanded] = useState(false)
  const paused = useDocumentHidden()

  const waitState = useMemo(() => selectWaitingDockState(rows), [rows])
  const visible = !sessionRunning && !parentStatus.running && !parentStatus.pending && waitState.visible
  const narrow = useCompact(dockRef, visible, sessionId, compact)
  const hasClock = visible && (waitState.running.length > 0 || waitState.earliestSince > 0)

  useSecondClock(hasClock)

  useEffect(() => {
    setExpanded(false)
  }, [sessionId])

  useEffect(() => {
    if (!visible || (waitState.active.length <= 1 && waitState.failed.length === 0)) {
      setExpanded(false)
    }
  }, [visible, waitState.active.length, waitState.failed.length])

  if (!visible) return null

  const firstActive = waitState.active[0]
  if (firstActive === undefined) return null

  const now = Date.now()
  const canAuxOpen = !narrow

  const renderLastFailure = (row: PeekRow): ReactNode => {
    if (!row.failed || (!row.running && row.attention === null)) return null
    return <span className={cx(css.waitStat)} data-tone="error">{t('peek.lastFailed')}</span>
  }

  const renderAuxActions = (row: PeekRow): ReactNode => {
    if (!canAuxOpen) return null
    return (
      <>
        <Tooltip label={t('peek.openAside')} side="top" delayMs={400} portal>
          <button
            type="button"
            className={cx(css.waitAside)}
            aria-label={t('peek.openAside.aria', { name: row.name })}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              navigation.openRow(row, 'sidebar')
            }}
          >
            <IconPanelLeftOutlineRegular size={13} />
          </button>
        </Tooltip>
        <Tooltip label={t('peek.openFloat')} side="top" delayMs={400} portal>
          <button
            type="button"
            className={cx(css.waitAside)}
            aria-label={t('peek.openFloat.aria', { name: row.name })}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              navigation.openRow(row, 'float')
            }}
          >
            <IconWindowOutlineRegular size={13} />
          </button>
        </Tooltip>
      </>
    )
  }

  const renderDetailRow = (row: PeekRow): ReactNode => {
    const label = rowDisplayName(row)
    const meta = waitDetailMeta(row, now, t)
    return (
      <div key={row.id} className={cx(css.waitRow)}>
        <button
          type="button"
          className={cx(css.waitRowMain)}
          aria-label={t('peek.waitOpenAria', { name: label })}
          onClick={() => { navigation.openRow(row, 'main') }}
        >
          <span className={cx(css.waitRowGlyph)} aria-hidden="true">
            {stateDotForRow(row, 14)}
          </span>
          <span className={cx(css.waitRowName)} title={label}>{label}</span>
          {row.model !== '' && (
            <span className={cx(css.waitModel)} title={row.model}>{row.model}</span>
          )}
          {renderLastFailure(row)}
          {meta.text !== '' && (
            <span className={cx(css.waitRowMeta)} data-tone={meta.tone}>{meta.text}</span>
          )}
        </button>
        {renderAuxActions(row)}
      </div>
    )
  }

  const toggleExpand = (): void => {
    if (!expanded) {
      void refreshProjections(sessionId).catch((_refreshError: unknown) => undefined)
    }
    setExpanded(previous => !previous)
  }

  const chevronIcon = expanded
    ? <IconChevronDownOutlineRegular size={14} />
    : <IconChevronUpOutlineRegular size={14} />

  if (waitState.active.length === 1) {
    const row = firstActive
    const label = rowDisplayName(row)
    const headline = row.attention !== null ? t('peek.waitAttentionSingle') : t('peek.waitSingle')
    const elapsed = rowElapsedText(row, now, t)
    const hasFailed = waitState.failed.length > 0
    return (
      <section
        ref={dockRef}
        className={cx(css.dock)}
        aria-label={t('peek.waitRegion')}
        data-subagent-waiting-dock=""
      >
        <div
          className={cx(css.waitCard)}
          data-tone={waitState.tone}
          data-running={waitState.running.length > 0 ? 'true' : undefined}
          data-paused={paused ? 'true' : undefined}
          data-layout="single"
          data-expanded={expanded ? 'true' : undefined}
        >
          <div className={cx(css.waitSingle)}>
            <button
              type="button"
              className={cx(css.waitSingleMain)}
              aria-label={t('peek.waitOpenAria', { name: label })}
              onClick={() => { navigation.openRow(row, 'main') }}
            >
              <span className={cx(css.waitGlyph)} aria-hidden="true">
                {stateDotForRow(row, 14)}
              </span>
              <span className={cx(css.waitCopy)}>
                <span className={cx(css.waitLine1)}>
                  <TextShimmer
                    active={row.attention === null}
                    className={cx(css.waitLead)}
                    contentClassName={cx(css.waitLeadContent)}
                  >
                    {headline}
                  </TextShimmer>
                  <span className={cx(css.waitSep)} aria-hidden="true">·</span>
                  <span className={cx(css.waitName)} title={label}>{label}</span>
                  {row.model !== '' && (
                    <span className={cx(css.waitModel)} title={row.model}>{row.model}</span>
                  )}
                </span>
                <span className={cx(css.waitLine2)}>
                  {row.attention !== null
                    ? (
                      <Tag tone="warning" className={cx(css.waitPtag)}>
                        {t(attentionLocaleKey(row.attention))}
                      </Tag>
                    )
                    : (
                      <span className={cx(css.waitHint)} title={t('peek.waitAutoResume')}>
                        {t('peek.waitAutoResume')}
                      </span>
                    )}
                  {renderLastFailure(row)}
                  {waitState.doneCount > 0 && (
                    <span className={cx(css.waitStat)}>
                      {t('peek.waitDoneSummary', { n: waitState.doneCount })}
                    </span>
                  )}
                  {hasFailed && (
                    <span className={cx(css.waitStat)} data-tone="error">
                      {t('peek.waitFailedSummary', { n: waitState.failed.length })}
                    </span>
                  )}
                </span>
              </span>
              {elapsed !== '' && (
                <span
                  className={cx(css.waitTime)}
                  data-tone={row.attention !== null ? 'warn' : 'run'}
                >
                  {elapsed}
                </span>
              )}
            </button>
            <div className={cx(css.waitActions)}>
              {hasFailed && (
                <button
                  type="button"
                  className={cx(css.waitAside)}
                  aria-expanded={expanded}
                  aria-label={expanded ? t('peek.waitCollapse') : t('peek.waitExpand')}
                  onClick={toggleExpand}
                >
                  {chevronIcon}
                </button>
              )}
              {renderAuxActions(row)}
            </div>
          </div>
          {navigation.errorNotice}
          {hasFailed && expanded && (
            <div className={cx(css.waitList)}>
              {waitState.failed.map(renderDetailRow)}
            </div>
          )}
        </div>
      </section>
    )
  }

  const headText = waitHeadLabel(waitState, t)
  const totalElapsed = waitState.earliestSince > 0
    ? formatElapsed(Math.max(0, now - waitState.earliestSince), t)
    : ''
  const inlineRows = waitState.active.slice(0, narrow ? 2 : MAX_WAIT_CHIPS)
  const overflowCount = Math.max(0, waitState.active.length - inlineRows.length)
  const detailRows = [...waitState.active, ...waitState.failed]

  return (
    <section
      ref={dockRef}
      className={cx(css.dock)}
      aria-label={t('peek.waitRegion')}
      data-subagent-waiting-dock=""
    >
      <div
        className={cx(css.waitCard)}
        data-tone={waitState.tone}
        data-running={waitState.running.length > 0 ? 'true' : undefined}
        data-paused={paused ? 'true' : undefined}
        data-layout="multi"
        data-expanded={expanded ? 'true' : undefined}
      >
        <button
          type="button"
          className={cx(css.waitHead)}
          aria-expanded={expanded}
          aria-label={expanded ? t('peek.waitCollapse') : t('peek.waitExpand')}
          onClick={toggleExpand}
        >
          <span className={cx(css.waitGlyph)} aria-hidden="true">
            {stateDotForRow(firstActive, 14)}
          </span>
          <TextShimmer
            active={waitState.attention.length === 0}
            className={cx(css.waitLead)}
            contentClassName={cx(css.waitLeadContent)}
          >
            {headText}
          </TextShimmer>
          {waitState.doneCount > 0 && (
            <span className={cx(css.waitHeadStat)}>
              {t('peek.waitDoneSummary', { n: waitState.doneCount })}
            </span>
          )}
          {waitState.failed.length > 0 && (
            <span className={cx(css.waitHeadStat)} data-tone="error">
              {t('peek.waitFailedSummary', { n: waitState.failed.length })}
            </span>
          )}
          {totalElapsed !== '' && (
            <span
              className={cx(css.waitTime, css.waitHeadTime)}
              data-tone={waitState.attention.length > 0 ? 'warn' : 'run'}
            >
              {totalElapsed}
            </span>
          )}
          <span
            className={cx(css.waitChev, totalElapsed === '' && css.waitChevAuto)}
            aria-hidden="true"
          >
            {chevronIcon}
          </span>
        </button>
        {navigation.errorNotice}
        {!expanded && (
          <div className={cx(css.waitChipsBar)}>
            <div className={cx(css.waitChips)}>
              {inlineRows.map((row) => {
                const label = rowDisplayName(row)
                const meta = row.attention !== null
                  ? t(attentionLocaleKey(row.attention))
                  : rowElapsedText(row, now, t)
                const chipTone = row.attention !== null ? 'warn' : 'run'
                const chipBtn = (
                  <button
                    key={row.id}
                    type="button"
                    className={cx(css.waitChip)}
                    data-tone={chipTone}
                    title={narrow ? label : undefined}
                    aria-label={t('peek.waitOpenAria', { name: label })}
                    onClick={() => { navigation.openRow(row, 'main') }}
                  >
                    <span
                      className={row.attention !== null ? cx(css.dotWarn) : cx(css.dotRun)}
                      data-paused={row.attention === null && paused ? 'true' : undefined}
                      aria-hidden="true"
                    />
                    <span className={cx(css.waitChipName)} title={narrow ? row.name : undefined}>
                      {row.name}
                    </span>
                    {meta !== '' && <span className={cx(css.waitChipMeta)}>{meta}</span>}
                  </button>
                )
                const tipParts = [label, row.model, meta].filter(part => part !== '')
                if (narrow) return chipBtn
                return (
                  <Tooltip key={row.id} label={tipParts.join(' · ')} side="top" delayMs={450} portal>
                    {chipBtn}
                  </Tooltip>
                )
              })}
            </div>
            {overflowCount > 0 && (
              <button
                type="button"
                className={cx(css.waitChip, css.waitChipMore)}
                aria-label={t('peek.waitExpand')}
                onClick={toggleExpand}
              >
                {t('peek.waitMoreChips', { n: overflowCount })}
              </button>
            )}
          </div>
        )}
        {expanded && (
          <>
            <div className={cx(css.waitList)}>
              {detailRows.map(renderDetailRow)}
            </div>
            <div className={cx(css.waitFoot)}>{t('peek.waitAutoResume')}</div>
          </>
        )}
      </div>
    </section>
  )
}
