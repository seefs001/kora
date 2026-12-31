/** Official Tool Lens contribution registry (`ctx.toolLens`) for DSH-FS path routing and plugin tool views. */
import { createElement, type ComponentType } from 'react'
import { Service, type Context as ClientContext } from '@deepseek-ai/cordis'
import type { ProcessHighlightIcon } from '@deepseek-ai/dsh-client-ui-chat/client'
import {
  IconLayersOutlineRegular,
  type IconProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { fileAddressFor, isWebUrl, openExternalUrl } from './extractors.ts'
import { hasSlotKey } from './panel-nav.ts'
import { sessionDir } from './resolvers.ts'
import type {
  DshFsCommit,
  ResolvedPanelAction,
  ToolLensMatchedTarget,
  ToolLensPathContribution,
  ToolLensPathMatchInput,
  ToolLensResolvedTarget,
  ToolLensToolViewContribution,
} from './types.ts'

const DEFAULT_SLOT = 'sidebar.panellist'
const DEFAULT_TOOLVIEW_PRIORITY = -10

declare module '@deepseek-ai/cordis' {
  interface Context {
    toolLens: ToolLensService
  }
}

interface LiveState {
  readonly pathResolvers: ToolLensPathContribution[]
  readonly listeners: Set<() => void>
  version: number
}

function extractDshFsRel(norm: string): string {
  return /(?:^|\/)\.dsh\/(.+)$/.exec(norm)?.[1]
    ?? /^dshfs:\/\/((?:fs|ro|run)(?:\/.*)?)$/.exec(norm)?.[1]
    ?? ''
}

function normalizeTarget(
  resolver: ToolLensPathContribution,
  matched: ToolLensMatchedTarget,
): ToolLensResolvedTarget {
  const kind = matched.kind ?? resolver.kind ?? resolver.id
  const panelId = matched.panelId ?? resolver.panelId
  const slot = matched.slot ?? resolver.slot ?? DEFAULT_SLOT
  const needLayout = matched.needLayout ?? resolver.needLayout ?? true
  const icon = matched.icon ?? resolver.icon ?? IconLayersOutlineRegular
  const highlightIcon: ProcessHighlightIcon | undefined = matched.highlightIcon ?? resolver.highlightIcon
  return {
    id: resolver.id,
    kind,
    ...(panelId !== undefined ? { panelId } : {}),
    slot,
    needLayout,
    icon,
    ...(matched.route !== undefined ? { route: matched.route } : {}),
    ...(matched.params !== undefined ? { params: matched.params } : {}),
    ...(matched.buildParams !== undefined ? { buildParams: matched.buildParams } : {}),
    ...(matched.webUrl !== undefined ? { webUrl: matched.webUrl } : {}),
    ...(matched.label !== undefined ? { label: matched.label } : {}),
    ...(matched.title !== undefined ? { title: matched.title } : {}),
    ...(matched.entityId !== undefined ? { entityId: matched.entityId } : {}),
    ...(matched.highlightLabel !== undefined ? { highlightLabel: matched.highlightLabel } : {}),
    ...(highlightIcon !== undefined ? { highlightIcon } : {}),
  }
}

/**
 * Host contribution registry (`ctx.toolLens`) allowing workbench plugins to register
 * DSH-FS path/commit deep-link resolvers and dedicated `tool.call.toolview` renderers
 * without hardcoding external plugin topology inside `ui-tool`.
 */
export class ToolLensService extends Service {
  private readonly live: LiveState = {
    pathResolvers: [],
    listeners: new Set(),
    version: 0,
  }

  constructor(ctx: ClientContext) {
    super(ctx, 'toolLens')
  }

  /** Monotonic revision incremented whenever path resolvers are added or removed. */
  getSnapshot(): number {
    return this.live.version
  }

  /** Subscribe to contribution registry changes. */
  subscribe(listener: () => void): () => void {
    this.live.listeners.add(listener)
    return () => { this.live.listeners.delete(listener) }
  }

  /**
   * Register a DSH-FS path and/or commit deep-link resolver.
   * @param contribution - Plugin-supplied path/commit matcher and panel metadata.
   * @returns Disposer that removes the contribution and its context-menu icon.
   */
  registerPathResolver(contribution: ToolLensPathContribution): () => void {
    const { pathResolvers } = this.live
    const existingIdx = pathResolvers.findIndex(item => item.id === contribution.id)
    if (existingIdx >= 0) pathResolvers.splice(existingIdx, 1)
    pathResolvers.push(contribution)

    const kind = contribution.kind ?? contribution.id
    const IconComponent = contribution.icon
    let disposeIcon: (() => void) | undefined
    if (IconComponent !== undefined && this.ctx.get('slots') !== undefined) {
      disposeIcon = this.ctx.slots.inject('contextMenu.icon', () => this.ctx.slots.register({
        name: 'contextMenu.icon',
        key: `tool-lens.panel.${kind}`,
      }, () => createElement(IconComponent as ComponentType<IconProps>, { size: 16 })))
    }

    this.bump()
    return () => {
      const idx = pathResolvers.indexOf(contribution)
      if (idx >= 0) {
        pathResolvers.splice(idx, 1)
        this.bump()
      }
      disposeIcon?.()
    }
  }

  /**
   * Register a plugin-owned `tool.call.toolview` renderer with standard Tool Lens helpers
   * (`openLocalPath` and `navigatePanel`) injected per session.
   * @param contribution - Tool view registration descriptor.
   * @returns Disposer that unregisters the slot entry.
   */
  registerToolView(contribution: ToolLensToolViewContribution): () => void {
    const slots = this.ctx.get('slots')
    if (slots === undefined) return () => {}
    return slots.inject('tool.call.toolview', () => slots.register({
      name: 'tool.call.toolview',
      key: contribution.toolName,
      priority: contribution.priority ?? DEFAULT_TOOLVIEW_PRIORITY,
      ...(contribution.locale !== undefined ? { locale: contribution.locale as never } : {}),
      inject: (sessionId: SessionId) => {
        const base = {
          openLocalPath: (path: string, cwd?: string): void => {
            if (path === '') return
            const sidebarRight = this.ctx.get('sidebarRight')
            if (sidebarRight === undefined) return
            const dir = cwd ?? sessionDir(this.ctx, sessionId)
            try {
              sidebarRight.openResource(fileAddressFor(sessionId, dir, path))
            } catch (error: unknown) {
              console.error('[ui-tool/lens] open file failed:', error)
            }
          },
          navigatePanel: (
            panelId: string,
            options?: { readonly route?: string; readonly params?: Readonly<Record<string, unknown>> },
          ) => {
            const layout = this.ctx.get('layout')
            if (layout?.navigatePanel === undefined) return Promise.resolve({ handled: false })
            return layout.navigatePanel(panelId, options)
          },
        }
        const extra = contribution.inject?.(sessionId)
        return extra !== undefined ? { ...base, ...extra } : base
      },
    } as never, contribution.component as never))
  }

  /**
   * Match a recorded file path and optional `DSH_FS_COMMIT` entries against registered resolvers.
   * @param rawPath - Raw path recorded in a tool call or preview tab.
   * @param commits - Parsed `DSH_FS_COMMIT` receipts from the call.
   * @param locale - Optional active locale id.
   * @returns Matched target descriptor, or null when no resolver claimed the path.
   */
  resolvePathTarget(
    rawPath: unknown,
    commits: readonly DshFsCommit[] = [],
    locale?: string,
  ): ToolLensResolvedTarget | null {
    if (typeof rawPath !== 'string' || rawPath === '') return null
    const normalizedPath = rawPath.replace(/\\/g, '/')
    const dshFsRel = extractDshFsRel(normalizedPath)
    const activeLocale = locale ?? this.ctx.get('locale')?.getSnapshot().active
    const input: ToolLensPathMatchInput = {
      rawPath,
      normalizedPath,
      dshFsRel,
      commits,
      ...(activeLocale !== undefined ? { locale: activeLocale } : {}),
    }
    for (const resolver of this.sortedResolvers()) {
      if (typeof resolver.matchPath !== 'function') continue
      try {
        const matched = resolver.matchPath(input)
        if (matched !== null && matched !== undefined) return normalizeTarget(resolver, matched)
      } catch (error: unknown) {
        console.error(`[ui-tool/lens] path resolver "${resolver.id}" failed:`, error)
      }
    }
    return null
  }

  /**
   * Match a `DSH_FS_COMMIT` receipt against registered resolvers when no file path matched.
   * @param commit - Parsed commit receipt.
   * @param locale - Optional active locale id.
   * @returns Matched target descriptor, or null when no resolver claimed the commit.
   */
  resolveCommitTarget(commit: DshFsCommit, locale?: string): ToolLensResolvedTarget | null {
    const activeLocale = locale ?? this.ctx.get('locale')?.getSnapshot().active
    for (const resolver of this.sortedResolvers()) {
      if (typeof resolver.matchCommit !== 'function') continue
      if (resolver.commitKinds !== undefined && (commit.kind === undefined || !resolver.commitKinds.includes(commit.kind))) {
        continue
      }
      try {
        const matched = resolver.matchCommit(commit, activeLocale)
        if (matched !== null && matched !== undefined) return normalizeTarget(resolver, matched)
      } catch (error: unknown) {
        console.error(`[ui-tool/lens] commit resolver "${resolver.id}" failed:`, error)
      }
    }
    return null
  }

  /**
   * Turn a resolved target into an executable panel navigation or external URL action.
   * @param target - Target produced by {@link resolvePathTarget} or {@link resolveCommitTarget}.
   * @param options - Optional session id forwarded to `buildParams`.
   * @returns Executable action descriptor, or null when the target panel is not installed.
   */
  resolveAction(
    target: ToolLensResolvedTarget | null,
    options: { readonly sessionId?: string | undefined } = {},
  ): ResolvedPanelAction | null {
    if (target === null) return null
    const iconKey = `tool-lens.panel.${target.kind}`

    if (target.webUrl !== undefined) {
      const webUrl = isWebUrl(target.webUrl) ? target.webUrl : ''
      if (webUrl === '') return null
      const label = target.label !== undefined && target.label !== '' ? target.label : webUrl
      const title = target.title !== undefined && target.title !== '' ? target.title : webUrl
      return {
        kind: target.kind,
        Icon: target.icon,
        iconKey,
        label,
        title,
        webUrl,
        run: () => { openExternalUrl(webUrl) },
      }
    }

    const panelId = target.panelId
    if (panelId === undefined || panelId === '') return null
    if (target.slot !== '' && !hasSlotKey(this.ctx, target.slot, panelId)) return null
    const layout = this.ctx.get('layout')
    if (target.needLayout && layout === undefined) return null

    const label = target.label !== undefined && target.label !== '' ? target.label : panelId
    const title = target.title !== undefined && target.title !== '' ? target.title : label
    const { sessionId } = options

    return {
      kind: target.kind,
      Icon: target.icon,
      iconKey,
      label,
      title,
      run: () => {
        const currentLayout = this.ctx.get('layout')
        if (currentLayout?.navigatePanel === undefined) return
        const params = target.buildParams !== undefined ? target.buildParams(sessionId) : target.params
        const navOptions = {
          ...(target.route !== undefined ? { route: target.route } : {}),
          ...(params !== undefined && params !== null ? { params } : {}),
        }
        const hasOpts = navOptions.route !== undefined || navOptions.params !== undefined
        void currentLayout.navigatePanel(panelId, hasOpts ? navOptions : undefined).catch((error: unknown) => {
          console.error('[ui-tool/lens] panel navigation failed:', error)
        })
      },
    }
  }

  /**
   * Convenience helper combining {@link resolvePathTarget} and {@link resolveAction}.
   */
  resolvePathAction(
    rawPath: unknown,
    commits: readonly DshFsCommit[] = [],
    options: { readonly sessionId?: string | undefined; readonly locale?: string | undefined } = {},
  ): ResolvedPanelAction | null {
    const target = this.resolvePathTarget(rawPath, commits, options.locale)
    return this.resolveAction(target, { sessionId: options.sessionId })
  }

  private sortedResolvers(): ToolLensPathContribution[] {
    return [...this.live.pathResolvers].sort(
      (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
    )
  }

  private bump(): void {
    this.live.version += 1
    for (const listener of [...this.live.listeners]) {
      try {
        listener()
      } catch (error: unknown) {
        console.error('[ui-tool/lens] subscriber threw:', error)
      }
    }
  }
}
