/**
 * Exposes root store actions for panel selection and geometry. Session selection stays with the sessions
 * service.
 * @see [Understand the implementation](../../README.md#understand-the-implementation)
 */
import type { BoundActions, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { createLayoutStore } from './stores.ts'

/** Identity shared by a sidebar panel entry and its main-slot occupant. */
export type MainPanelId = Branded<'MainPanelId'>

/** Target payload passed to a registered panel navigator. */
export interface PanelNavigationTarget {
  /** Target panel identifier. */
  readonly panelId: string
  /** Optional sub-route or view key inside the panel. */
  readonly route?: string
  /** Optional structured navigation parameters. */
  readonly params?: Readonly<Record<string, unknown>>
}

/** Result returned by {@link ILayout.navigatePanel}. */
export interface PanelNavigationResult {
  /** True when a panel navigator or main panel handled the request. */
  readonly handled: boolean
  /** Optional error reason when handling failed. */
  readonly error?: string
}

/** Handler invoked when another feature navigates to a registered panel. */
export type PanelNavigator = (
  target: PanelNavigationTarget,
) => PanelNavigationResult | Promise<PanelNavigationResult> | boolean | void

/** Root-scoped navigation state exposed to panel-aware components. */
export interface PanelInfo {
  /** Null displays the Conversation. A global panel hides it without releasing the main Session. */
  readonly activePanelId: MainPanelId | null
}

/** The layout store's bound action set (framework-baked, draft params peeled). */
export type PanelActions = BoundActions<ReturnType<typeof createLayoutStore>>

/** Panel navigation and geometry actions exposed through ctx.layout. */
export interface ILayout {
  /** Selected central panel from the same root store used by `usePanelInfo`. */
  readonly panelInfo: HostObservable<PanelInfo>
  /**
   * Select a global central panel without changing the current Session.
   * @param panelId - registered main key, or null to show the Conversation.
   * @throws if the selected main key is not registered; preserves the current selection.
   */
  selectPanel(panelId: MainPanelId | null): void
  /**
   * Start an asynchronous navigation, superseding any earlier pending navigation.
   * @returns a signal aborted by the next navigation or layout disposal; check it before committing UI state.
   */
  beginNavigation(): AbortSignal
  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void
  /**
   * Report the right panel's presentation without changing its expanded state.
   * @param track - whether the normal panel width reserves a grid track,
   *   including beneath a fullscreen overlay.
   * @param fullscreen - whether the panel covers the frame and hides its outer
   *   resize handle; independent of the underlying grid track.
   * @param instant - true drops the frame's track transition, including one in
   *   progress, for a report that replaces the layout without the panel
   *   opening; omitted or false leaves the choice to the frame, which still
   *   installs a fullscreen exit at once.
   */
  openRightbar(track: boolean, fullscreen: boolean, instant?: boolean): void
  /**
   * Report the right panel as hidden: no track, no handle.
   * @param instant - true drops the frame's track transition, including one in
   *   progress, for a report that replaces the layout without the panel
   *   closing; omitted or false leaves the choice to the frame, which still
   *   installs a fullscreen exit at once.
   */
  closeRightbar(instant?: boolean): void
  /**
   * Register a panel-specific navigation handler for cross-feature deep links.
   * @param panelId - target panel key.
   * @param navigator - callback executed when {@link navigatePanel} targets this panel.
   * @returns disposer that unregisters this handler.
   */
  registerPanelNavigator?(panelId: string, navigator: PanelNavigator): () => void
  /**
   * Navigate to a panel by id, delegating to a registered {@link PanelNavigator} when present
   * or falling back to {@link selectPanel} for registered main panels.
   * @param panelId - target panel key.
   * @param options - optional sub-route and structured parameters.
   * @returns whether a navigator or main panel handled the request.
   */
  navigatePanel?(
    panelId: string,
    options?: { readonly route?: string; readonly params?: Readonly<Record<string, unknown>> },
  ): Promise<PanelNavigationResult>
}

/** Time window (ms) to retain an unhandled panel navigation target during plugin cold start. */
const PENDING_NAVIGATION_TTL_MS = 15_000

/** Cross-plugin panel-action face (ctx.layout). */
export class LayoutController implements ILayout {
  private navigation = new AbortController()
  private readonly panelNavigators = new Map<string, PanelNavigator>()
  private readonly pendingNavigations = new Map<string, { readonly target: PanelNavigationTarget; readonly ts: number }>()

  /**
   * @param panels - actions of the instance shared with the root entry.
   * @param hasMainPanel - checks the live main-slot registry for a panel id.
   * @param panelInfo - root store's shared central-panel selection source.
   * @param dismissDrawer - optional callback to close an open narrow drawer as navigation starts.
   */
  constructor(
    private readonly panels: PanelActions,
    private readonly hasMainPanel: (id: MainPanelId) => boolean,
    readonly panelInfo: HostObservable<PanelInfo>,
    private readonly dismissDrawer?: () => void,
  ) {}

  /** Select a global panel or return to the Conversation. */
  selectPanel(panelId: MainPanelId | null): void {
    if (panelId !== null && !this.hasMainPanel(panelId)) {
      throw new Error(`layout.selectPanel: main panel "${panelId}" is not registered`)
    }
    this.navigation.abort()
    this.panels.selectPanel(panelId)
  }

  /** @returns the new pending navigation's cancellation signal. */
  beginNavigation(): AbortSignal {
    this.navigation.abort()
    this.navigation = new AbortController()
    this.dismissDrawer?.()
    return this.navigation.signal
  }

  /** Invalidate pending navigations when the layout owner is unloaded. */
  dispose(): void {
    this.navigation.abort()
    this.panelNavigators.clear()
    this.pendingNavigations.clear()
  }

  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void {
    this.panels.toggleSidebar()
  }

  /** Report the right panel's track and fullscreen presentation. */
  openRightbar(track: boolean, fullscreen: boolean, instant?: boolean): void {
    this.panels.openRightbar(track, fullscreen, instant)
  }

  /** Report the right panel as hidden: no track, no handle. */
  closeRightbar(instant?: boolean): void {
    this.panels.closeRightbar(instant)
  }

  /** Register a panel-specific navigation handler for cross-feature deep links. */
  registerPanelNavigator(panelId: string, navigator: PanelNavigator): () => void {
    this.panelNavigators.set(panelId, navigator)
    const pending = this.pendingNavigations.get(panelId)
    if (pending !== undefined) {
      this.pendingNavigations.delete(panelId)
      if (Date.now() - pending.ts <= PENDING_NAVIGATION_TTL_MS) {
        void Promise.resolve().then(async () => {
          if (this.panelNavigators.get(panelId) !== navigator) return
          try {
            await navigator(pending.target)
          } catch (error: unknown) {
            console.error(`[ui-layout] deferred panel navigation for "${panelId}" failed:`, error)
          }
        })
      }
    }
    return () => {
      if (this.panelNavigators.get(panelId) === navigator) {
        this.panelNavigators.delete(panelId)
      }
    }
  }

  /** Navigate to a panel via its registered handler or main-slot fallback. */
  async navigatePanel(
    panelId: string,
    options?: { readonly route?: string; readonly params?: Readonly<Record<string, unknown>> },
  ): Promise<PanelNavigationResult> {
    const target: PanelNavigationTarget = {
      panelId,
      ...(options?.route !== undefined ? { route: options.route } : {}),
      ...(options?.params !== undefined ? { params: options.params } : {}),
    }
    const navigator = this.panelNavigators.get(panelId)
    if (navigator !== undefined) {
      this.pendingNavigations.delete(panelId)
      const outcome = await navigator(target)
      if (typeof outcome === 'boolean') return { handled: outcome }
      if (outcome !== undefined) return outcome
      return { handled: true }
    }
    this.pendingNavigations.set(panelId, { target, ts: Date.now() })
    const mainId = panelId as MainPanelId
    if (this.hasMainPanel(mainId)) {
      this.selectPanel(mainId)
      return { handled: true }
    }
    return { handled: false }
  }
}
