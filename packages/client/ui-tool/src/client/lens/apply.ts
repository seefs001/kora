/** Mount the Tool Lens domain: service contribution registry, locales, native tool views, batches, and highlights. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { MenuAction } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { CONVERSATION_NS } from '../locale.ts'
import { AUGMENT_PRIORITY, createAugmentLens, createDocumentPanelActions } from './AugmentedRow.tsx'
import { registerBatchDefinitions } from './batch.ts'
import {
  AUGMENTED_TOOLS,
  fileAddressFor,
  parseFileResourcePath,
  resolveFilePathFor,
} from './extractors.ts'
import { registerLensHighlights } from './highlights.ts'
import {
  BatchTailView,
  BatchTopView,
  SkillRow,
  type SkillRowInjected,
} from './InspectViews.tsx'
import { LENS_DICTIONARIES, LENS_NS } from './locales.ts'
import { resolvePanelActionForPath } from './panel-nav.ts'
import { createCheckoutResolver, createSkillResolver, sessionDir } from './resolvers.ts'
import { ToolLensService } from './service.ts'
import type { ToolLensApplyOptions } from './types.ts'

const LENS_PRIORITY = -10

/**
 * Mount all Tool Lens capabilities onto the client context.
 * @param ctx - Client root context.
 * @param options - Optional assembly-injected fallback renderer for unkeyed augmented tools.
 */
export function applyToolLens(ctx: ClientContext, options: ToolLensApplyOptions = {}): void {
  ctx.use(ToolLensService)

  ctx.inject(['locale'], (scope) => {
    scope.effect(
      () => scope.locale.register(LENS_NS, LENS_DICTIONARIES),
      'tool-lens: dictionaries',
    )
  })

  const skillResolver = createSkillResolver(ctx)
  const checkoutResolver = createCheckoutResolver(ctx)

  ctx.on('connection/reset', () => {
    skillResolver.clear()
    checkoutResolver.clear()
  })

  ctx.effect(() => {
    const offs: (() => void)[] = []
    if (typeof ctx.remote.$on === 'function') {
      offs.push(ctx.remote.$on('agent-preset/selected', () => { skillResolver.clear() }))
      offs.push(ctx.remote.$on('plugin-manager/changed', () => { skillResolver.clear() }))
    }
    return () => {
      for (const off of offs) {
        try {
          off()
        } catch (error: unknown) {
          void error
        }
      }
      skillResolver.clear()
      checkoutResolver.clear()
    }
  }, 'tool-lens: skill catalog')

  const skillInject = (sessionId: SessionId): SkillRowInjected => ({
    async openSkill(name: string, baseDir?: string): Promise<boolean> {
      const list = await skillResolver.catalog(sessionId)
      const matched = list.find(skill => skill.name === name)?.path
      const path = matched ?? (baseDir !== undefined ? `${baseDir.replace(/[\\/]+$/, '')}/SKILL.md` : undefined)
      if (path === undefined) return false
      const sidebarRight = ctx.get('sidebarRight')
      if (sidebarRight === undefined) return false
      const cwd = sessionDir(ctx, sessionId)
      try {
        sidebarRight.openResource(fileAddressFor(sessionId, cwd, path))
        return true
      } catch (error: unknown) {
        console.error('[ui-tool/lens] open skill failed:', error)
        return false
      }
    },
  })

  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: 'skill',
    priority: LENS_PRIORITY,
    locale: LENS_NS,
    inject: skillInject,
  }, SkillRow))

  const AugmentedRow = createAugmentLens(ctx, checkoutResolver, options.renderFallback)
  ctx.slots.inject('tool.call.toolview', function* () {
    for (const key of AUGMENTED_TOOLS) {
      yield ctx.slots.register({
        name: 'tool.call.toolview',
        key,
        priority: AUGMENT_PRIORITY,
        locale: CONVERSATION_NS,
      }, AugmentedRow)
    }
  })

  const { DocumentPanelAction, UnpreviewablePanelAction } = createDocumentPanelActions(ctx)
  ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.actions',
    id: 'tool-lens-panel',
    order: -10,
    locale: LENS_NS,
  }, DocumentPanelAction))
  ctx.slots.inject('sidebar.right.tab.document.unpreviewable', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.unpreviewable',
    id: 'tool-lens-panel',
    order: -10,
    locale: LENS_NS,
  }, UnpreviewablePanelAction))

  const fileMenuActions = (
    sessionId: SessionId | undefined,
    rawPath: string,
    separatorBefore: boolean,
  ): readonly MenuAction[] => {
    const cwd = sessionDir(ctx, sessionId)
    const resolved = resolveFilePathFor(cwd, rawPath)
    const action = resolvePanelActionForPath(ctx, resolved || rawPath, [], { sessionId })
    if (action === null) return []
    return [{
      id: 'open-panel',
      label: action.label,
      icon: { key: action.iconKey },
      ...(separatorBefore ? { separatorBefore: true } : {}),
      run: action.run,
    }]
  }

  const observePanelSources = () => {
    const locale = ctx.get('locale')
    const toolLens = ctx.get('toolLens')
    return [
      ...(locale !== undefined ? [locale] : []),
      ...(toolLens !== undefined ? [toolLens] : []),
    ]
  }

  ctx.inject(['contextMenus'], (scope) => {
    scope.effect(() => scope.contextMenus.register({
      id: 'tool-lens.panel.file',
      target: 'file',
      order: 50,
      observe: observePanelSources,
      resolve: ({ sessionId, path }) => fileMenuActions(sessionId, path, false),
    }), 'tool-lens: file panel menu')

    scope.effect(() => scope.contextMenus.register({
      id: 'tool-lens.panel.tab',
      target: 'tab',
      order: 150,
      observe: observePanelSources,
      resolve: ({ sessionId, tab }) => {
        const parsed = parseFileResourcePath(tab.contentId)
        if (parsed === null) return []
        const targetSessionId = (parsed.sessionId as SessionId | undefined) ?? sessionId
        return fileMenuActions(targetSessionId, parsed.path, true)
      },
    }), 'tool-lens: tab panel menu')
  })

  registerBatchDefinitions(ctx)
  ctx.slots.inject('conversation.chat.node', function* () {
    yield ctx.slots.register({
      name: 'conversation.chat.node',
      key: 'batch-top',
      locale: LENS_NS,
    }, BatchTopView)
    yield ctx.slots.register({
      name: 'conversation.chat.node',
      key: 'tool-tail',
      locale: LENS_NS,
    }, BatchTailView)
  })

  registerLensHighlights(ctx)
}
