import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { IconSlidersTwoOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { ConversationContentProps, ConversationViewsProps, InputZone } from '../contract/slots.ts'
import {
  collapsedDockDescriptors, dockDescriptorsEqual, resolveActiveDockId, scanDockStage, syncDockStageVisibility,
  type DockDescriptor,
} from './dock-arbiter.ts'
import { HeroShell, WorkspaceChip, workspaceLabel } from './EmptyHero.tsx'
import css from './ConversationRoot.module.css'

function ConversationSessionView({ renderSlot }: ConversationViewsProps) {
  return renderSlot('conversation.session', {})
}

function NoConversationWidthControls() {
  return null
}

/**
 * Render the shared Conversation body and its occurrence-selected local Components.
 * @param props - Factory input, standard Session sources, and Conversation seats.
 * @returns the Conversation view, Composer, and optional width controls.
 */
export function ConversationContent(props: ConversationContentProps) {
  const {
    sessionId, phase, hero, useSession, useSessions, useSessionStatus,
    useWorkspaces, useInput, useComposerBlock, useWorkspaceMark, useMediaQuery, renderSlot, renderSlotChain,
    moveDraft, t, useFactorySlot,
  } = props
  const narrowViewport = useMediaQuery('(max-width: 639px)')
  const mobileHero = hero && narrowViewport && props.variant !== 'embedded'
  const [heroOptionsOpen, setHeroOptionsOpen] = useState(false)
  const [heroAuxCount, setHeroAuxCount] = useState(0)
  const heroOptionsRef = useRef<HTMLDivElement>(null)
  const session = useSession(snapshot => snapshot)
  const Views = useFactorySlot('views', ConversationSessionView)
  const WidthControls = useFactorySlot('widthControls', NoConversationWidthControls)
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pendingWorkspaceId, setPendingWorkspaceId] = useState<WorkspaceId | undefined>()
  const pickerAnchor = useRef<HTMLButtonElement>(null)

  const pendingInteraction = useSessionStatus(snapshot =>
    sessionId === undefined ? undefined : snapshot.get(sessionId)?.pendingInteraction)
  const inputState = useInput(s => s)
  const cwd = useSessions(s => !hero || sessionId === undefined ? undefined : s.byId[sessionId]?.cwd)
  const trackWorkspaces = hero || pendingWorkspaceId !== undefined
  const workspacesPhase = useWorkspaces(s => (trackWorkspaces ? s.phase : undefined))
  const sessionWorkspaceId = useWorkspaces(s => (
    !trackWorkspaces || sessionId === undefined
      ? undefined
      : s.items.find(workspace => workspace.sessionIds.includes(sessionId))?.workspaceId
  ))
  const sessionWorkspaceTitle = useWorkspaces(s => (
    !hero || sessionId === undefined
      ? undefined
      : s.items.find(workspace => workspace.sessionIds.includes(sessionId))?.title
  ))
  const pendingWorkspaceTitle = useWorkspaces(s => (
    !hero || pendingWorkspaceId === undefined
      ? undefined
      : s.items.find(workspace => workspace.workspaceId === pendingWorkspaceId)?.title
  ))
  const pendingWorkspaceExists = useWorkspaces(s => (
    pendingWorkspaceId === undefined
      ? false
      : s.items.some(workspace => workspace.workspaceId === pendingWorkspaceId)
  ))
  // A plugin this package cannot import (ui-model-selection) says this session cannot
  // send; its reason is already localized by whoever raised it.
  const composerBlock = useComposerBlock(block => block)
  const marked = useWorkspaceMark(registered => registered)

  // Publish viewport and composer sizes for floating controls. Include scrollport padding so the
  // derived inset cannot change its own input. Keep the ref stable across the first Session mount to
  // avoid replacing observers.
  const seatObserver = useRef<ResizeObserver | null>(null)
  const seatResizeRef = useCallback((seat: HTMLDivElement | null): void => {
    seatObserver.current?.disconnect()
    seatObserver.current = null
    const scroller = seat?.parentElement ?? null
    if (seat === null || scroller === null) return
    const content = scroller.closest<HTMLElement>('[data-conversation-content]')
    /* v8 ignore next -- the scroll body renders only inside the Conversation body. */
    if (content === null) return
    let composerHeight: number | undefined
    let viewportHeight: number | undefined
    let width: number | undefined
    seatObserver.current = new ResizeObserver(() => {
      // Batch every layout read before mutating custom properties to avoid read/write thrashing.
      const nextComposerHeight = seat.offsetHeight
      const nextViewportHeight = scroller.clientHeight
      const nextWidth = scroller.clientWidth
      if (nextComposerHeight !== composerHeight) {
        composerHeight = nextComposerHeight
        scroller.style.setProperty('--dsh-composer-height', `${nextComposerHeight}px`)
      }
      if (nextViewportHeight !== viewportHeight) {
        viewportHeight = nextViewportHeight
        scroller.style.setProperty('--dsh-conversation-viewport-height', `${nextViewportHeight}px`)
      }
      // The body is an ancestor of the whole transcript: write its property only when the width changes,
      // not on every report of the composer's height.
      if (nextWidth !== width) {
        width = nextWidth
        content.style.setProperty('--dsh-conversation-viewport-width', `${nextWidth}px`)
      }
    })
    seatObserver.current.observe(seat)
    // The scrollport's border box: its end inset changes only the content box, and no published length depends on that.
    seatObserver.current.observe(scroller, { box: 'border-box' })
  }, [])

  // Clear the pending pick once the session lands in it, or when the picked
  // workspace disappears from a ready list (deleted from the sidebar).
  useEffect(() => {
    if (pendingWorkspaceId === undefined) return
    if (sessionWorkspaceId === pendingWorkspaceId
      || (workspacesPhase === 'ready' && !pendingWorkspaceExists)) {
      setPendingWorkspaceId(undefined)
    }
  }, [pendingWorkspaceId, sessionWorkspaceId, workspacesPhase, pendingWorkspaceExists])

  const [compact, setCompact] = useState(false)
  const heroCompact = compact || mobileHero

  const dockStageRef = useRef<HTMLDivElement | null>(null)
  const [dockDescriptors, setDockDescriptors] = useState<readonly DockDescriptor[]>([])
  const [preferredDockId, setPreferredDockId] = useState<string | null>(null)
  const preferredDockRef = useRef<string | null>(null)
  preferredDockRef.current = preferredDockId

  useEffect(() => {
    setPreferredDockId(null)
  }, [sessionId])

  useEffect(() => {
    setHeroOptionsOpen(false)
  }, [sessionId, mobileHero])

  useEffect(() => {
    const el = heroOptionsRef.current
    if (!hero || sessionId === undefined || el === null) {
      setHeroAuxCount(0)
      return
    }
    const measure = (): void => {
      const items = Array.from(el.querySelectorAll<HTMLElement>(':scope > [data-slot] > [data-slot-item]'))
        .filter(item =>
          item.childElementCount > 0
          && item.querySelector('[data-hero-primary]') === null
          && item.querySelector('[data-hero-active]') === null,
        )
      setHeroAuxCount(items.length)
      if (items.length === 0) setHeroOptionsOpen(false)
    }
    const observer = new MutationObserver(measure)
    observer.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-hero-primary', 'data-hero-active', 'hidden'],
    })
    measure()
    return () => { observer.disconnect() }
  }, [hero, sessionId])

  useEffect(() => {
    if (mobileHero || !heroOptionsOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const el = heroOptionsRef.current
      const target = event.target instanceof Node ? event.target : null
      if (el === null || target === null || el.contains(target)) return
      if (target instanceof Element && target.closest('[role="dialog"], [role="menu"], [data-menu-popup], [popover]:popover-open') !== null) {
        return
      }
      if (el.querySelector('[aria-expanded="true"]:not([data-hero-options-toggle])') !== null) return
      setHeroOptionsOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const el = heroOptionsRef.current
      if (el?.querySelector('[aria-expanded="true"]:not([data-hero-options-toggle])') !== null) return
      setHeroOptionsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [mobileHero, heroOptionsOpen])

  const zone: InputZone | undefined =
    session === undefined || inputState === undefined ? undefined : { session, input: inputState, compact }

  useLayoutEffect(() => {
    const stage = dockStageRef.current
    if (stage === null || zone === undefined) {
      setDockDescriptors(prev => (prev.length === 0 ? prev : []))
      return
    }
    const observerOpts: MutationObserverInit = {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-input-dock-id',
        'data-input-dock-priority',
        'data-input-dock-label',
        'data-input-dock-count',
        'data-input-dock-tone',
        'data-input-dock-expanded',
        'aria-expanded',
        'aria-label',
        'hidden',
      ],
    }
    const observer = new MutationObserver(() => { sync() })
    const sync = (): void => {
      observer.disconnect()
      const { active, inactive } = scanDockStage(stage, index => t('input.dockItemFallback', { index }))
      const descriptors = active.map(item => item.descriptor)
      const winnerId = resolveActiveDockId(descriptors, preferredDockRef.current)
      syncDockStageVisibility(active, inactive, winnerId)
      setDockDescriptors(prev => (dockDescriptorsEqual(prev, descriptors) ? prev : descriptors))
      if (preferredDockRef.current !== null && !descriptors.some(item => item.id === preferredDockRef.current)) {
        setPreferredDockId(null)
      }
      observer.observe(stage, observerOpts)
    }
    sync()
    return () => { observer.disconnect() }
  }, [zone !== undefined, sessionId, preferredDockId, t])

  const activeDockId = resolveActiveDockId(dockDescriptors, preferredDockId)
  const activeDock = dockDescriptors.find(item => item.id === activeDockId) ?? null
  const collapsedDocks = collapsedDockDescriptors(dockDescriptors, activeDockId)

  // Prefer a pending choice. Use the directory name only while workspace data loads. Once loaded, show
  // the placeholder for a missing workspace so a deleted name cannot reappear.
  const storedChipTitle = !hero
    ? undefined
    : pendingWorkspaceTitle
      ?? (sessionId === undefined
        ? undefined
        : sessionWorkspaceTitle
          ?? (workspacesPhase === 'ready' || cwd === undefined || cwd === ''
            ? undefined
            : workspaceLabel(cwd)))
  const chipTitle = storedChipTitle === undefined
    ? undefined
    : workspaceDisplayTitle(storedChipTitle, t('workspace.defaultName'))

  const toggleWorkspacePicker = useCallback((): void => { setPickerOpen(open => !open) }, [])
  const heroShellElement = useMemo(
    () => (hero ? <HeroShell t={t} renderSlot={renderSlot} headline={props.headline} standalone={props.variant !== 'embedded'} /> : null),
    [hero, t, renderSlot, props.headline, props.variant],
  )
  const viewsElement = useMemo(
    () => (sessionId === undefined ? null : <Views />),
    [Views, sessionId],
  )
  const widthControlsElement = useMemo(
    () => <WidthControls container={body} phase={phase} />,
    [WidthControls, body, phase],
  )

  const heroWorkspaceRow = !hero ? null : (
    <div
      className={css.heroWorkspaceRow}
      data-mobile-hero={mobileHero ? '' : undefined}
      data-hero-options-folded={heroAuxCount > 0 && !heroOptionsOpen ? '' : undefined}
      data-hero-options-open={heroAuxCount > 0 && heroOptionsOpen ? '' : undefined}
    >
      <div className={css.heroWorkspaceGroup}>
        <WorkspaceChip
          buttonRef={pickerAnchor}
          label={chipTitle}
          renderSlot={renderSlot}
          // A mark describes this Session, so it shows only while the control names this Session's workspace: not on
          // the placeholder, and not while a picked workspace is waiting for its own Session.
          marked={marked && sessionId !== undefined && chipTitle !== undefined && !pendingWorkspaceExists}
          menuOpen={pickerOpen}
          onClick={toggleWorkspacePicker}
          t={t}
        />
        {renderSlot('conversation.hero.workspace', {
          open: pickerOpen,
          anchorRef: pickerAnchor,
          selectedId: pendingWorkspaceId ?? sessionWorkspaceId,
          onPick: (workspaceId) => {
            setPickerOpen(false)
            setPendingWorkspaceId(workspaceId)
            void props.onWorkspaceSelected(workspaceId, moveDraft).catch(() => {
              setPendingWorkspaceId(current => current === workspaceId ? undefined : current)
            })
          },
          onClose: () => { setPickerOpen(false) },
        })}
        {sessionId === undefined ? null : (
          <div className={css.heroWorkspaceTrailing}>
            {renderSlot('conversation.hero.workspace.trailing', { compact: heroCompact })}
          </div>
        )}
      </div>
      {renderSlot('conversation.hero.agentPreset', {})}
      {sessionId === undefined ? null : (
        <div ref={heroOptionsRef} className={css.heroOptions}>
          {renderSlot('conversation.hero.options', { compact: heroCompact })}
          {heroAuxCount > 0 && (
            mobileHero
              ? (
                <button
                  type="button"
                  className={css.heroOptionsToggle}
                  data-hero-options-toggle=""
                  aria-expanded={heroOptionsOpen}
                  onClick={() => { setHeroOptionsOpen(open => !open) }}
                >
                  <IconSlidersTwoOutlineRegular size={14} />
                  <span>{heroOptionsOpen ? t('hero.optionsClose') : t('hero.options')}</span>
                  {!heroOptionsOpen && <span className={css.heroOptionsBadge}>{heroAuxCount}</span>}
                </button>
              )
              : (
                <Tooltip
                  label={heroOptionsOpen ? t('hero.optionsClose') : t('hero.options')}
                  side="bottom"
                  delayMs={350}
                  disabled={heroOptionsOpen}
                  portal
                >
                  <button
                    type="button"
                    className={css.heroOptionsToggleDesktop}
                    data-hero-options-toggle=""
                    aria-label={heroOptionsOpen ? t('hero.optionsClose') : t('hero.options')}
                    aria-expanded={heroOptionsOpen}
                    onClick={() => { setHeroOptionsOpen(open => !open) }}
                  >
                    <IconSlidersTwoOutlineRegular size={14} />
                  </button>
                </Tooltip>
              )
          )}
        </div>
      )}
    </div>
  )

  // The placeholder chip ("Choose workspace") and the Workspace-trigger input travel
  // together: no workspace picked yet (cold start, no session at all), or a
  // blank session whose workspace vanished (deleted from the sidebar). The
  // bar is ONE session-maybe slot rendered unconditionally — inert is a prop,
  // not a different tree, so the textarea DOM survives the transition.
  const inert = sessionId === undefined || (hero && chipTitle === undefined)
  // A raised block is the same inert posture with the blocker's own reason:
  // one disabled textarea, never a second tree. The no-workspace state wins
  // when both hold — picking a workspace is the earlier prerequisite.
  const blocked = !inert && composerBlock !== undefined
  const inputBar = renderSlot('conversation.composer.bar', {
    variant: hero ? 'hero' : 'composer',
    occurrence: props.variant,
    compact,
    onCompactChange: setCompact,
    ...(inert
      ? {
        disabled: true,
        placeholder: t('placeholder.workspace'),
        workspacePickerOpen: pickerOpen,
        onRequestWorkspace: () => { setPickerOpen(true) },
      }
      : blocked
        // `blocked`, not `disabled`: the bar refuses input either way, but a
        // block keeps the model seat live because choosing a model is how the
        // user clears it.
        ? { blocked: composerBlock, placeholder: composerBlock.reason }
        : hero ? { placeholder: mobileHero ? t('placeholder.hero.compact') : t('placeholder.hero') } : {}),
  })

  const composerBar = (
    <div className={clsx(css.composerStack, hero && css.composerHero, mobileHero && css.composerHeroMobile)}>
      {heroShellElement}
      <div className={css.composerHeroBottom}>
        {heroWorkspaceRow}
        {zone !== undefined && (
          <div
            className={css.dockArbiter}
            data-input-dock-arbiter=""
            data-dock-count={dockDescriptors.length}
            data-dock-active={activeDockId ?? undefined}
            data-dock-expanded={activeDock?.expanded ? '' : undefined}
          >
            <div ref={dockStageRef} className={css.dockStage} data-input-dock-stage="">
              {renderSlot('conversation.input.dock', zone)}
            </div>
            {collapsedDocks.length > 0 && (
              <div
                className={css.dockCapsules}
                role="tablist"
                aria-label={t('input.dockSwitcherAria')}
                data-input-dock-capsules=""
              >
                {collapsedDocks.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected="false"
                    className={css.dockCapsule}
                    data-dock-capsule={item.id}
                    data-dock-tone={item.tone}
                    title={item.count ? `${item.label} (${item.count})` : item.label}
                    onClick={() => { setPreferredDockId(item.id) }}
                  >
                    {item.tone !== 'neutral' && <span className={css.dockCapsuleDot} aria-hidden="true" />}
                    <span className={css.dockCapsuleLabel}>{item.label}</span>
                    {item.count !== undefined && <span className={css.dockCapsuleCount}>{item.count}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {inputBar}
      </div>
    </div>
  )

  const composer = renderSlotChain(
    'conversation.composer',
    { sessionId, session, pendingInteraction },
    { fallback: composerBar, fallbackOnly: sessionId === undefined, overlay: true },
  )

  // Sticky wraps the whole chain output (fallback + elected overlay), not
  // only `.composerStack`: overlay:true renders those as siblings, and sticky
  // on the fallback alone would leave a business-owned takeover at the content
  // end off-screen when the user is not pinned to the floor.
  const composerSeat = (
    <div ref={seatResizeRef} className={css.composerSeat} data-composer-seat="" data-composer-compact={compact ? '' : undefined} data-conversation-region="composer">
      {composer}
    </div>
  )

  return (
    <div
      ref={setBody}
      className={clsx(css.body, props.variant === 'embedded' && css.embeddedBody)}
      data-conversation-content=""
      data-conversation-variant={props.variant}
      data-conversation-session={sessionId}
      data-conversation-region="chat"
      data-content-phase={phase}
    >
      {/* The frame wraps the scroll body in every phase, so leaving the home keeps the composer mounted. */}
      {renderSlot('conversation.hero.frame', { hero: hero && props.variant !== 'embedded' }, {
        children: (
          <div className={css.scrollBody} data-conversation-scroll="">
            {viewsElement}
            {composerSeat}
          </div>
        ),
      })}
      {widthControlsElement}
    </div>
  )
}
