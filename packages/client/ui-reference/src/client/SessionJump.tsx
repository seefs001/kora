/** Presentation components for clickable `@session` chips, inline `session-*` pills, and the destination picker overlay. */
import { useCallback, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { UserTextNodeProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  Button, HoverCard, Menu, ReferenceChip, StateDot, Toast,
  type MenuEntry, type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { NS, ReferenceKey } from './locales.ts'
import css from './SessionJump.module.css'

/** Supported target destinations for opening a referenced Session. */
export type SessionJumpDestination = 'sidebar' | 'float' | 'main'

/** Ordered destinations offered in the session-jump destination menu. */
export const SESSION_JUMP_DESTINATIONS: readonly SessionJumpDestination[] = ['sidebar', 'float', 'main']

/** Immutable snapshot of the currently open destination picker menu. */
export interface SessionJumpMenuState {
  readonly id: number
  readonly sid: SessionId
  readonly label: string
  readonly hasAnchor: boolean
  readonly anchorPoint: { readonly x: number; readonly y: number } | undefined
  readonly saved: SessionJumpDestination | null
  readonly remember: boolean
}

/** Immutable snapshot of an active fallback notification toast. */
export interface SessionJumpToastState {
  readonly id: number
  readonly text: string
}

/** Immutable snapshot backing the session-jump overlay slot. */
export interface SessionJumpOverlayState {
  readonly menu: SessionJumpMenuState | null
  readonly toast: SessionJumpToastState | null
}

/** Injected capabilities for clickable `@session` user-text chips. */
export interface SessionJumpChipInjected {
  /** Whether the current primary input device uses a coarse pointer (touch). */
  readonly isCoarsePointer: () => boolean
  /**
   * Resolve and activate a clicked `@session` reference chip.
   * @param params - chip identity, raw spelling, DOM anchor, originating Session, and whether to force the menu.
   */
  readonly activateChip: (params: {
    readonly raw: string
    readonly label: string
    readonly anchorEl: HTMLElement | null
    readonly currentSessionId: SessionId
    readonly forceMenu: boolean
  }) => void
}

/** Props of the `conversation.user.text.node` (`key: 'session'`) chip entry. */
export type SessionJumpChipProps =
  UserTextNodeProps<'session'> & InjectFace<SessionJumpChipInjected> & PropsLocale<typeof NS>

/** Injected capabilities for settled-Markdown inline `session-*` pills. */
export interface SessionInlinePillInjected {
  readonly hooks: {
    /** Live Session list catalog. */
    readonly sessionList: HostObservable<SessionListState>
    /** Live Session UI status table, or undefined when the status plugin is absent. */
    readonly sessionStatus: HostObservable<SessionStatusSnapshot | undefined>
  }
  /** Resolve a matched `session-*` token against the live catalog. */
  readonly resolveLiveSession: (
    rawId: string,
    byId: Readonly<Record<SessionId, SessionSummary>>,
  ) => SessionSummary | null
  /** Map live status and catalog facts to a 5-state dot value. */
  readonly resolveStatus: (
    sid: SessionId,
    record: SessionSummary,
    statuses: SessionStatusSnapshot | undefined,
  ) => StateDotState
  /** Resolve the best human-facing title for a catalog record. */
  readonly titleOf: (record: SessionSummary) => string
  /** Truncate a display label to a bounded character length. */
  readonly truncateLabel: (text: string, max: number) => string
  /** Extract the terminal path segment of a working directory. */
  readonly pathBase: (raw: string | undefined) => string
  /** Whether right-sidebar split opening is available. */
  readonly canSplit: () => boolean
  /** Open or prompt for destination on pill activation. */
  readonly activateSession: (
    sid: SessionId,
    label: string,
    anchorEl: HTMLElement | null,
    forceMenu: boolean,
  ) => void
  /** Open a Session directly in a specific destination. */
  readonly openDestination: (destination: SessionJumpDestination, sid: SessionId) => void
}

/** Props of the `conversation.chat.markdown.inline` (`key: 'session'`) pill entry. */
export type SessionInlinePillProps =
  PropsRuntime<'conversation.chat.markdown.inline'> & InjectFace<SessionInlinePillInjected> & PropsLocale<typeof NS>

/** Injected capabilities for the `shell.overlay` destination picker menu and toast. */
export interface SessionJumpOverlayInjected {
  readonly hooks: {
    /** Active menu and fallback toast state. */
    readonly overlay: HostObservable<SessionJumpOverlayState>
  }
  /** Whether the current primary input device uses a coarse pointer. */
  readonly isCoarsePointer: () => boolean
  /** Whether right-sidebar split and floating destinations are available. */
  readonly canSplit: () => boolean
  /** Live ref pointing to the current menu anchor element. */
  readonly anchorRef: RefObject<HTMLElement | null>
  /** Handle selection of a menu item or footer control. */
  readonly selectMenuItem: (id: string) => void
  /** Close the destination picker menu. */
  readonly closeMenu: (restoreFocus: boolean) => void
  /** Dismiss the active fallback toast. */
  readonly clearToast: () => void
}

/** Props of the `shell.overlay` (`id: 'session-jump-overlay'`) entry. */
export type SessionJumpOverlayProps =
  PropsRuntime<'shell.overlay'> & InjectFace<SessionJumpOverlayInjected> & PropsLocale<typeof NS>

const DESTINATION_ICON_PATHS: Readonly<Record<SessionJumpDestination, string>> = {
  sidebar: 'M2.5 3h11v10h-11ZM10 3v10',
  float: 'M2.5 3h11v10h-11Zm5 3h4.5v4H7.5Z',
  main: 'M7 3.5H3v9.5h9.5V9M9 2.5h4.5V7m0-4.5L7.5 8.5',
}

const DESTINATION_KEYS: Readonly<Record<SessionJumpDestination, ReferenceKey>> = {
  sidebar: 'jump.sidebar',
  float: 'jump.float',
  main: 'jump.main',
}

const STATUS_KEYS: Readonly<Record<StateDotState, ReferenceKey>> = {
  ongoing: 'jump.statusRunning',
  warning: 'jump.statusAttention',
  error: 'jump.statusError',
  done: 'jump.statusDone',
  idle: 'jump.statusIdle',
}

const MODIFIER_WINDOW_MS = 1500
const PILL_TITLE_MAX_LEN = 28
const SHORT_ID_LEN = 16
const HOVER_OPEN_DELAY_MS = 260
const TOAST_HOLD_MS = 2600

function DestinationIcon({ destination }: { readonly destination: SessionJumpDestination }): ReactNode {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={DESTINATION_ICON_PATHS[destination]} />
    </svg>
  )
}

function readTokenRawId(data: Readonly<Record<string, unknown>> | undefined, fallbackText: string): string {
  const rawId = data?.rawId
  if (typeof rawId === 'string' && rawId.length > 0) return rawId
  return fallbackText
}

function focusTargetOf(anchor: HTMLElement | null): HTMLElement | null {
  if (anchor === null || !anchor.isConnected) return null
  return anchor.querySelector<HTMLElement>('button,[tabindex]') ?? anchor
}

/**
 * Render an interactive `@session` chip inside user messages that opens the destination menu or jumps directly.
 * @param props - matched user-text session node, interaction flag, jump controller callbacks, and locale seat.
 * @returns a static chip in non-interactive views, or a clickable chip with modifier/context-menu support.
 */
export function SessionJumpChip({
  node, raw, interactive, sessionId, isCoarsePointer, activateChip, t,
}: SessionJumpChipProps): ReactNode {
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const modRef = useRef(false)
  const modAtRef = useRef(0)

  const trigger = useCallback((forceMenu: boolean): void => {
    activateChip({
      raw,
      label: node.data.label,
      anchorEl: anchorRef.current,
      currentSessionId: sessionId,
      forceMenu,
    })
  }, [activateChip, node.data.label, raw, sessionId])

  const onPointerDown = useCallback((event: PointerEvent<HTMLSpanElement>): void => {
    modRef.current = event.altKey || event.shiftKey || event.pointerType === 'touch'
    modAtRef.current = Date.now()
  }, [])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLSpanElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    modRef.current = event.altKey || event.shiftKey
    modAtRef.current = Date.now()
  }, [])

  const onContextMenu = useCallback((event: MouseEvent<HTMLSpanElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    trigger(true)
  }, [trigger])

  const onActivate = useCallback((): void => {
    const forceMenu = modRef.current && Date.now() - modAtRef.current < MODIFIER_WINDOW_MS
    modRef.current = false
    trigger(forceMenu)
  }, [trigger])

  if (!interactive) {
    return <ReferenceChip appearance="session" label={node.data.label} title={raw} />
  }

  return (
    <span
      ref={anchorRef}
      className={css.chip}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
    >
      <ReferenceChip
        appearance="session"
        label={node.data.label}
        title={isCoarsePointer() ? t('jump.menu') : t('jump.hint')}
        onActivate={onActivate}
      />
    </span>
  )
}

/**
 * Render a settled-Markdown `session-*` token as a live-status pill with a HoverCard preview and quick actions.
 * @param props - matched token, fallback rendering when no live Session matches, injected catalog/status hooks, and locale seat.
 * @returns the original fallback when the ID does not match a known Session, otherwise an interactive pill with HoverCard.
 */
export function SessionInlinePill({
  text, token, fallback, useSessionList, useSessionStatus,
  resolveLiveSession, resolveStatus, titleOf, truncateLabel, pathBase,
  canSplit, activateSession, openDestination, t,
}: SessionInlinePillProps): ReactNode {
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const modRef = useRef(false)
  const modAtRef = useRef(0)

  const rawId = readTokenRawId(token.data, text)
  const record = useSessionList(list => resolveLiveSession(rawId, list.byId))
  const status = useSessionStatus(
    statuses => (record === null ? 'idle' : resolveStatus(record.id, record, statuses)),
  )

  const recordId = record?.id
  const onOpenMain = useCallback((event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    if (recordId !== undefined) openDestination('main', recordId)
  }, [openDestination, recordId])

  const onOpenSidebar = useCallback((event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    if (recordId !== undefined) openDestination('sidebar', recordId)
  }, [openDestination, recordId])

  if (record === null) return fallback

  const sid = record.id
  const fullTitle = titleOf(record)
  const shortTitle = truncateLabel(fullTitle, PILL_TITLE_MAX_LEN)
  const shortId = sid.length > SHORT_ID_LEN ? sid.slice(0, SHORT_ID_LEN) : sid
  const cwdBase = pathBase(record.cwd)
  const statusLabel = t(STATUS_KEYS[status])
  const splitAvailable = canSplit()

  const dotElement = status === 'ongoing'
    ? (
      <span className={css.inlineDotSpinner} aria-hidden="true">
        <StateDot state="ongoing" size={8} />
      </span>
    )
    : <span className={css.inlineDot} data-state={status} aria-hidden="true" />

  const anchor = (
    <button
      ref={anchorRef}
      type="button"
      className={css.inlinePill}
      aria-label={t('jump.inlineAria', { title: fullTitle, id: sid })}
      onPointerDown={(event) => {
        modRef.current = event.altKey || event.shiftKey || event.pointerType === 'touch'
        modAtRef.current = Date.now()
      }}
      onClick={(event) => {
        event.stopPropagation()
        const recentMod = modRef.current && Date.now() - modAtRef.current < MODIFIER_WINDOW_MS
        const forceMenu = event.altKey || event.shiftKey || recentMod
        modRef.current = false
        activateSession(sid, fullTitle, anchorRef.current, forceMenu)
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        activateSession(sid, fullTitle, anchorRef.current, true)
      }}
    >
      {dotElement}
      {shortTitle}
    </button>
  )

  const content = (
    <div className={css.hoverCard}>
      <div className={css.hoverHeader}>
        <span className={css.hoverTitle} title={fullTitle}>{fullTitle}</span>
        <span className={css.hoverStatus}>
          <StateDot state={status} size={status === 'ongoing' ? 10 : 8} />
          <span>{statusLabel}</span>
        </span>
      </div>
      <div className={css.hoverMeta}>
        <span className={css.hoverId}>{shortId}</span>
        {cwdBase.length > 0 && <span className={css.hoverSep} aria-hidden="true">·</span>}
        {cwdBase.length > 0 && (
          <span className={css.hoverCwd} title={record.cwd ?? cwdBase}>{cwdBase}</span>
        )}
      </div>
      <div className={css.hoverActions}>
        <Button
          size="sm"
          variant="outline"
          onClick={onOpenMain}
        >
          {t('jump.inlineOpen')}
        </Button>
        {splitAvailable && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onOpenSidebar}
          >
            {t('jump.inlineSplit')}
          </Button>
        )}
      </div>
    </div>
  )

  return (
    <HoverCard
      inline
      fitContent
      openDelayMs={HOVER_OPEN_DELAY_MS}
      anchor={anchor}
      content={content}
    />
  )
}

/**
 * Render the destination picker menu and fallback toast inside the `shell.overlay` slot.
 * @param props - reactive overlay state, anchor reference, menu actions, and locale seat.
 * @returns the conditional destination Menu and Toast.
 */
export function SessionJumpOverlay({
  useOverlay, isCoarsePointer, canSplit, anchorRef, selectMenuItem, closeMenu, clearToast, t,
}: SessionJumpOverlayProps): ReactNode {
  const view = useOverlay(state => state)
  const { menu, toast } = view

  const returnFocus = useCallback((): HTMLElement | null => focusTargetOf(anchorRef.current), [anchorRef])
  const handleClose = useCallback((): void => { closeMenu(false) }, [closeMenu])

  const renderMenu = (): ReactNode => {
    if (menu === null) return null
    const splitAvailable = canSplit()
    const visibleDestinations: readonly SessionJumpDestination[] = splitAvailable
      ? SESSION_JUMP_DESTINATIONS
      : ['main']
    const items: MenuEntry[] = []
    if (menu.label.length > 0) {
      items.push({ type: 'label', id: 'header', text: menu.label })
    }
    for (const destination of visibleDestinations) {
      const destLabel = t(DESTINATION_KEYS[destination])
      const label = menu.saved === destination
        ? t('jump.defaultOption', { destination: destLabel })
        : destLabel
      items.push({
        id: `dest:${destination}`,
        icon: <DestinationIcon destination={destination} />,
        label,
      })
    }
    const footer: MenuEntry[] = []
    if (!isCoarsePointer()) {
      footer.push({ id: 'toggle:remember', label: t('jump.remember') })
    }
    if (menu.saved !== null) {
      footer.push({ id: 'action:ask', label: t('jump.ask') })
    }
    const selectedIds: string[] = []
    if (menu.saved !== null) selectedIds.push(`dest:${menu.saved}`)
    if (menu.remember) selectedIds.push('toggle:remember')

    return (
      <Menu
        key={menu.id}
        open
        portal
        autoFocus
        contextual
        dense
        anchor={null}
        {...(menu.hasAnchor ? { anchorRef } : { anchorPoint: menu.anchorPoint })}
        returnFocus={returnFocus}
        items={items}
        footer={footer}
        selectedIds={selectedIds}
        onSelect={selectMenuItem}
        onClose={handleClose}
      />
    )
  }

  return (
    <>
      {renderMenu()}
      {toast !== null && (
        <Toast
          key={toast.id}
          text={toast.text}
          holdMs={TOAST_HOLD_MS}
          onDone={clearToast}
        />
      )}
    </>
  )
}
