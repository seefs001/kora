/** Fixed-pitch virtual turn rail with independent activation and scroll controls. */
import {
  forwardRef, memo, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type ForwardedRef,
} from 'react'
import { defaultRangeExtractor, elementScroll, observeElementOffset, useVirtualizer, type Range } from '@tanstack/react-virtual'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { TurnRailItem } from './turn-rail-items.ts'
import css from './TurnNavigator.module.css'

interface TurnNavigatorProps {
  readonly items: readonly TurnRailItem[]
  readonly activeTurn: number | null
  /** Turn whose jump is still paging history in; its mark pulses. */
  readonly busyTurn: number | null
  /** Cluster consecutive quiet background turns into dimmed dots (disabled in verbose mode). */
  readonly clusterQuiet?: boolean | undefined
  readonly onNavigate: (item: TurnRailItem) => void
  readonly onHiddenBlur?: () => void
  readonly t: ChatViewSlotProps['t']
}

type DisplayRailEntry =
  | {
    readonly kind: 'turn'
    readonly keyTurn: number
    readonly item: TurnRailItem
  }
  | {
    readonly kind: 'quiet-cluster'
    readonly keyTurn: number
    readonly items: readonly TurnRailItem[]
    readonly first: TurnRailItem
    readonly last: TurnRailItem
  }

function buildDisplayRailEntries(
  items: readonly TurnRailItem[],
  clusterQuiet: boolean,
): readonly DisplayRailEntry[] {
  if (!clusterQuiet) {
    return items.map(item => ({ kind: 'turn', keyTurn: item.turn, item }))
  }
  const entries: DisplayRailEntry[] = []
  for (let index = 0; index < items.length; index += 1) {
    const current = items[index]
    if (current === undefined) continue
    if (current.quiet === true) {
      const cluster: TurnRailItem[] = [current]
      while (index + 1 < items.length && items[index + 1]?.quiet === true) {
        const next = items[index + 1]
        if (next === undefined) break
        cluster.push(next)
        index += 1
      }
      const last = cluster.at(-1) ?? current
      entries.push({
        kind: 'quiet-cluster',
        keyTurn: current.turn,
        items: cluster,
        first: current,
        last,
      })
    } else {
      entries.push({ kind: 'turn', keyTurn: current.turn, item: current })
    }
  }
  return entries
}

/** Imperative controls for known turns; unknown turn numbers are ignored. */
export interface TurnNavigatorHandle {
  /** @param turn - turn to activate through the navigation callback. */
  activateTurn(turn: number): void
  /** @param turn - turn to center in the rail without navigating the transcript. */
  scrollToTurn(turn: number): void
}

/** Fixed pitch between neighbouring marks; overflow scrolls inside the frame. */
const TURN_SPACING_PX = 10
/** Rail padding above the first mark and below the last one, per end. */
const RAIL_INSET_PX = 6
/** Fade band the mask reserves at a scrollable end. */
const FADE_PX = 24

function preferredScrollBehavior(): 'auto' | 'smooth' {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth'
}

interface TurnMarkProps extends Pick<TurnNavigatorProps, 'onNavigate' | 't'> {
  readonly entry: DisplayRailEntry
  readonly index: number
  readonly active: boolean
  readonly busy: boolean
  readonly previewId: string | undefined
  readonly registerElement: (element: HTMLButtonElement | null) => void
  readonly onPreview: (turn: number | null) => void
  readonly onFocusChange: (turn: number | null) => void
}

const TurnMark = memo(function TurnMark({
  entry, index, active, busy, previewId, registerElement, onNavigate, onPreview, onFocusChange, t,
}: TurnMarkProps) {
  const target = entry.kind === 'turn' ? entry.item : entry.first
  const isQuiet = entry.kind === 'quiet-cluster' || target.quiet === true
  const classes = [css.mark]
  if (isQuiet) classes.push(css.markQuiet)
  if (target.anchor.kind === 'unloaded') classes.push(css.markUnloaded)
  if (active) classes.push(css.markActive)
  else if (previewId !== undefined) classes.push(css.markPreview)
  if (busy) classes.push(css.markBusy)
  const ariaLabel = entry.kind === 'quiet-cluster'
    ? t('chat.turnNavigation.quietCluster', { count: entry.items.length })
    : t(
      target.anchor.kind === 'loaded' ? 'chat.turnNavigation.jump' : 'chat.turnNavigation.jumpLoad',
      { turn: target.turn },
    )
  return (
    <button
      ref={registerElement}
      data-index={index}
      data-quiet-cluster={entry.kind === 'quiet-cluster' ? '' : undefined}
      data-quiet-count={entry.kind === 'quiet-cluster' ? entry.items.length : undefined}
      type="button"
      className={classes.join(' ')}
      aria-label={ariaLabel}
      aria-current={active ? 'true' : undefined}
      aria-busy={busy ? 'true' : undefined}
      aria-describedby={previewId}
      onPointerMove={() => { onPreview(entry.keyTurn) }}
      onClick={() => { onNavigate(target) }}
      onFocus={() => { onFocusChange(entry.keyTurn) }}
      onBlur={() => { onFocusChange(null) }}
    />
  )
})

function TurnNavigatorRail(
  { items, activeTurn, busyTurn, clusterQuiet = true, onNavigate, onHiddenBlur, t }: TurnNavigatorProps,
  ref: ForwardedRef<TurnNavigatorHandle>,
) {
  const [previewTurn, setPreviewTurn] = useState<number | null>(null)
  const [focusedTurn, setFocusedTurn] = useState<number | null>(null)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const initialization = useRef({
    placed: false,
    index: 0,
    follow: null as { index: number; count: number; height: number } | null,
    publishOffset: null as ((offset: number, scrolling: boolean) => void) | null,
  })
  /** While the pointer works the rail, follow must not move it under the hand. */
  const pointerInsideRef = useRef(false)
  const previewId = useId()
  const displayEntries = useMemo(
    () => buildDisplayRailEntries(items, clusterQuiet),
    [items, clusterQuiet],
  )
  const itemsByTurn = useMemo(() => {
    const map = new Map<number, TurnRailItem>()
    for (const item of items) map.set(item.turn, item)
    return map
  }, [items])
  const turnIndexes = useMemo(() => {
    const indexes = new Map<number, number>()
    displayEntries.forEach((entry, index) => {
      if (entry.kind === 'turn') {
        indexes.set(entry.item.turn, index)
      } else {
        for (const member of entry.items) indexes.set(member.turn, index)
      }
    })
    return indexes
  }, [displayEntries])
  const activeIndex = activeTurn === null ? undefined : turnIndexes.get(activeTurn)
  useLayoutEffect(() => { initialization.current.index = activeIndex ?? 0 }, [activeIndex])
  const focusedIndex = focusedTurn === null ? undefined : turnIndexes.get(focusedTurn)
  const previewIndex = previewTurn === null ? undefined : turnIndexes.get(previewTurn)
  const onFocusChange = useCallback((turn: number | null) => {
    setFocusedTurn(turn)
    setPreviewTurn(turn)
  }, [])
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLButtonElement>({
    count: displayEntries.length,
    enabled: displayEntries.length >= 2,
    directDomUpdates: true,
    directDomUpdatesMode: 'transform',
    useScrollendEvent: true,
    getScrollElement: useCallback(() => scrollerRef.current, []),
    getItemKey: useCallback((index: number) => displayEntries[index]?.keyTurn ?? index, [displayEntries]),
    estimateSize: () => TURN_SPACING_PX,
    measureElement: () => TURN_SPACING_PX,
    initialRect: { width: 0, height: 0 },
    initialOffset: 0,
    scrollToFn: (offset, options, instance) => {
      if (initialization.current.placed) elementScroll(offset, options, instance)
    },
    observeElementOffset: (instance, notify) => {
      initialization.current.publishOffset = notify
      const dispose = observeElementOffset(instance, notify)
      return () => {
        dispose?.()
        initialization.current.placed = false
        initialization.current.follow = null
        initialization.current.publishOffset = null
      }
    },
    observeElementRect: (instance, notify) => {
      const element = instance.scrollElement
      const Observer = instance.targetWindow?.ResizeObserver
      if (element === null || Observer === undefined) return
      const observer = new Observer(([entry]) => {
        if (entry === undefined) return
        const box = entry.borderBoxSize[0]
        const rect = {
          width: Math.round(box?.inlineSize ?? entry.contentRect.width),
          height: Math.round(box?.blockSize ?? entry.contentRect.height),
        }
        const initial = initialization.current
        if (!initial.placed && rect.height > 0) {
          const max = Math.max(0, instance.getTotalSize() - rect.height)
          const center = initial.index * TURN_SPACING_PX + RAIL_INSET_PX
          const target = Math.max(0, Math.min(max, center - rect.height / 2))
          initial.placed = true
          initial.follow = { index: initial.index, count: instance.options.count, height: rect.height }
          element.scrollTop = target
          initial.publishOffset?.(target, false)
        }
        notify(rect)
      })
      observer.observe(element, { box: 'border-box' })
      return () => { observer.disconnect() }
    },
    paddingStart: RAIL_INSET_PX - TURN_SPACING_PX / 2,
    paddingEnd: RAIL_INSET_PX - TURN_SPACING_PX / 2,
    scrollPaddingStart: FADE_PX,
    scrollPaddingEnd: FADE_PX,
    overscan: 3,
    rangeExtractor: useCallback((range: Range) => {
      const indexes = defaultRangeExtractor(range)
      if (focusedIndex !== undefined) {
        const last = Math.min(range.count - 1, focusedIndex + 1)
        for (let index = Math.max(0, focusedIndex - 1); index <= last; index++) {
          if (!indexes.includes(index)) indexes.push(index)
        }
        indexes.sort((left, right) => left - right)
      }
      return indexes
    }, [focusedIndex]),
  })
  const scrollTop = virtualizer.scrollOffset ?? 0
  const viewHeight = virtualizer.scrollRect?.height ?? 0
  const virtualItems = virtualizer.getVirtualItems()

  const scrollToIndex = useCallback((
    index: number, reveal: 'if-needed' | 'always', behavior: 'auto' | 'smooth' | 'instant' = preferredScrollBehavior(),
  ): void => {
    const item = virtualizer.measurementsCache[index]
    const height = virtualizer.scrollRect?.height ?? 0
    if (item === undefined || height <= 0) return
    const current = virtualizer.scrollOffset ?? 0
    const center = item.start + item.size / 2
    if (reveal === 'if-needed') {
      const { scrollPaddingStart, scrollPaddingEnd } = virtualizer.options
      if (center >= current + scrollPaddingStart && center <= current + height - scrollPaddingEnd) return
    }
    const target = center - height / 2
    const max = Math.max(0, virtualizer.getTotalSize() - height)
    const delta = Math.max(0, Math.min(max, target)) - current
    if (delta !== 0) virtualizer.scrollBy(delta, { behavior })
  }, [virtualizer])

  useImperativeHandle(ref, (): TurnNavigatorHandle => ({
    activateTurn(turn) {
      const item = itemsByTurn.get(turn)
      if (item !== undefined) onNavigate(item)
    },
    scrollToTurn(turn) {
      const index = turnIndexes.get(turn)
      if (index !== undefined) scrollToIndex(index, 'always')
    },
  }), [itemsByTurn, turnIndexes, onNavigate, scrollToIndex])

  useEffect(() => {
    if (viewHeight <= 0) {
      initialization.current.follow = null
      return
    }
    if (activeIndex === undefined || pointerInsideRef.current) return
    const previous = initialization.current.follow
    if (previous?.index === activeIndex && previous.count === displayEntries.length && previous.height === viewHeight) return
    initialization.current.follow = { index: activeIndex, count: displayEntries.length, height: viewHeight }
    const behavior = previous?.count === displayEntries.length && previous.height === viewHeight
      ? preferredScrollBehavior()
      : 'instant'
    scrollToIndex(activeIndex, 'if-needed', behavior)
  }, [activeIndex, displayEntries.length, viewHeight, scrollToIndex])

  if (displayEntries.length < 2) return null
  const previewEntry = previewIndex === undefined ? undefined : displayEntries[previewIndex]
  const previewPosition = virtualItems.find(item => item.index === previewIndex)
  const fadeClasses = [css.scroller]
  if (scrollTop > 1) fadeClasses.push(css.fadeTop)
  if (scrollTop < virtualizer.getTotalSize() - viewHeight - 1) fadeClasses.push(css.fadeBottom)
  return (
    <div className={css.slot}>
      <nav
        className={css.frame}
        aria-label={t('chat.turnNavigation.label')}
        onBlur={(event) => {
          // A width change can hide the focused mark without another element taking focus.
          if (event.relatedTarget === null && getComputedStyle(event.currentTarget).display === 'none') onHiddenBlur?.()
        }}
        onPointerEnter={() => { pointerInsideRef.current = true }}
        onPointerLeave={() => {
          pointerInsideRef.current = false
          setPreviewTurn(null)
        }}
      >
        <div ref={scrollerRef} className={fadeClasses.join(' ')}>
          <div ref={virtualizer.containerRef} className={css.marks}>
            {virtualItems.map(({ index, key }) => {
              const entry = displayEntries[index]
              if (entry === undefined) return null
              const isEntryActive = activeIndex === index
              const isEntryBusy = entry.kind === 'turn'
                ? entry.item.turn === busyTurn
                : entry.items.some(member => member.turn === busyTurn)
              return (
                <TurnMark
                  key={key}
                  entry={entry}
                  index={index}
                  active={isEntryActive}
                  busy={isEntryBusy}
                  previewId={previewIndex === index ? previewId : undefined}
                  registerElement={virtualizer.measureElement}
                  onNavigate={onNavigate}
                  onPreview={setPreviewTurn}
                  onFocusChange={onFocusChange}
                  t={t}
                />
              )
            })}
          </div>
        </div>
        {previewEntry !== undefined && previewPosition !== undefined && (
          <div
            id={previewId}
            role="tooltip"
            className={css.preview}
            style={{
              '--turn-preview-center': `${String(previewPosition.start + previewPosition.size / 2 - scrollTop)}px`,
            } as CSSProperties}
          >
            {previewEntry.kind === 'quiet-cluster' ? (
              <>
                <div className={css.previewPrompt}>
                  {t('chat.turnNavigation.quietClusterPreview', { count: previewEntry.items.length })}
                </div>
                <div className={css.previewResponse}>
                  {previewEntry.items.length > 1
                    ? t('chat.turnNavigation.quietRange', {
                      start: previewEntry.first.turn,
                      end: previewEntry.last.turn,
                    })
                    : t('chat.turnNavigation.turn', { turn: previewEntry.first.turn })}
                </div>
              </>
            ) : (
              <>
                <div className={css.previewPrompt}>
                  {previewEntry.item.prompt || t('chat.turnNavigation.turn', { turn: previewEntry.item.turn })}
                </div>
                {previewEntry.item.response !== '' && (
                  <div className={css.previewResponse}>{previewEntry.item.response}</div>
                )}
              </>
            )}
          </div>
        )}
      </nav>
    </div>
  )
}

/**
 * Fixed-pitch rail of every known Turn — loaded marks scroll, unloaded marks
 * page history in first — with hover and focus previews. Overflow scrolls
 * inside the frame, gradient fades marking each scrollable end, and the
 * active mark centers only outside the fade-free band while the pointer is
 * elsewhere. Previews follow pointer movement or focus, not scrolling under
 * a stationary pointer.
 */
export const TurnNavigator = memo(forwardRef(TurnNavigatorRail))
