/** Augmented native tool-call wrapper and document-preview panel navigation buttons. */
import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import clsx from 'clsx'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { FileTypeIcon, IconGlobeOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  PropsLocale,
  PropsRuntime,
  StoredEntry,
  Translate,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ToolCallViewProps } from '../contract/slots.ts'
import { CONVERSATION_NS } from '../locale.ts'
import {
  MISSING_MS,
  NATIVE_TITLE_KEYS,
  editedFiles,
  failedToolSummary,
  fileToolTargetPath,
  hasNonEmptyInput,
  isRecord,
  isWebUrl,
  lspLocations,
  parseDshFsCommits,
  repoRelativePath,
  resolveFilePathFor,
  searchFiles,
  spillPath,
  subagentChild,
  tailPath,
  webLinks,
  type LensTranslate,
} from './extractors.ts'
import { ActionChip, DetailPanel, FailedToolRow, SubagentAction } from './InspectViews.tsx'
import { IconFiles, IconGitDiff, IconOutput } from './LensIcons.tsx'
import { LENS_NS } from './locales.ts'
import { resolvePanelActionForPath } from './panel-nav.ts'
import { sessionDir } from './resolvers.ts'
import type { CheckoutResolver, LensFallbackRenderer, OptionalForgeChangesService } from './types.ts'
import css from './Lens.module.css'

/** Slot priority for Tool Lens augmentation wrappers over built-in toolviews. */
export const AUGMENT_PRIORITY = -20

type AugmentedRowProps = ToolCallViewProps & PropsLocale<'conversation'>

function optionalForgeChanges(ctx: ClientContext): OptionalForgeChangesService | undefined {
  const candidate: unknown = ctx.get('forgeChanges' as never)
  if (!isRecord(candidate) || typeof candidate.open !== 'function') return undefined
  return candidate as unknown as OptionalForgeChangesService
}

function readResolveFilePath(injected: Record<string, unknown> | undefined): ((path: string) => string) | undefined {
  if (injected === undefined) return undefined
  if (typeof injected.resolveFilePath === 'function') {
    return injected.resolveFilePath as (path: string) => string
  }
  const nativeProps = isRecord(injected.nativeProps) ? injected.nativeProps : undefined
  if (typeof nativeProps?.resolveFilePath === 'function') {
    return nativeProps.resolveFilePath as (path: string) => string
  }
  return undefined
}

/**
 * Create the priority-wrapped Tool row component that adds quick actions and failure diagnostics.
 * @param ctx - Client context.
 * @param checkoutResolver - Cached Git checkout probe.
 * @param renderFallback - Optional fallback renderer when no lower-priority keyed entry exists.
 * @returns Keyed `tool.call.toolview` component.
 */
export function createAugmentLens(
  ctx: ClientContext,
  checkoutResolver: CheckoutResolver,
  renderFallback?: LensFallbackRenderer,
): (props: AugmentedRowProps) => ReactNode {
  const subscribeLocale = (fn: () => void): (() => void) => {
    const locale = ctx.get('locale')
    return locale !== undefined ? locale.subscribe(fn) : () => undefined
  }
  const localeSnapshot = (): unknown => ctx.get('locale')?.getSnapshot()
  const subscribeLens = (fn: () => void): (() => void) => {
    const lens = ctx.get('toolLens')
    return lens !== undefined ? lens.subscribe(fn) : () => undefined
  }
  const lensSnapshot = (): number => ctx.get('toolLens')?.getSnapshot() ?? 0

  const openUrl = (url: string, event: MouseEvent<HTMLButtonElement>): void => {
    if (!isWebUrl(url)) return
    if (event.metaKey || event.ctrlKey) {
      window.open(url, '_blank', 'noopener,noreferrer')
      return
    }
    const sidebarRight = ctx.get('sidebarRight')
    const tabs = ctx.get('sidebarRightTabs')
    if (tabs?.get('browser') !== undefined && sidebarRight !== undefined) {
      try {
        sidebarRight.openTab('browser', { params: { url } as never })
        return
      } catch (error: unknown) {
        console.warn('[ui-tool/lens] side-panel browser unavailable, opening a tab:', error)
      }
    }
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  const openGitChange = async (sessionId: SessionId, cwd: string | undefined, rawPath: string): Promise<boolean> => {
    const forgeChanges = optionalForgeChanges(ctx)
    if (forgeChanges === undefined || rawPath === '') return false
    const absPath = resolveFilePathFor(cwd, rawPath)
    const checkout = await checkoutResolver.probe(sessionId, cwd)
    if (!checkout.ready || checkout.root === null) return false
    const relPath = repoRelativePath(absPath, checkout.root)
    if (relPath === null) return false
    const target = { sessionId, source: { kind: 'local' } } as const
    try {
      forgeChanges.open(target, { path: relPath })
      return true
    } catch (openError: unknown) {
      void openError
      const sidebarRight = ctx.get('sidebarRight')
      if (sidebarRight === undefined) return false
      try {
        const address = typeof forgeChanges.address === 'function'
          ? forgeChanges.address(target)
          : `dsh-resource://forge-changes/${encodeURIComponent(sessionId)}/local`
        sidebarRight.openResource(address, { params: { path: relPath } as never })
        return true
      } catch (fallbackError: unknown) {
        console.error('[ui-tool/lens] open git changes failed:', fallbackError)
        return false
      }
    }
  }

  const findBaseEntry = (key: string, self: unknown): StoredEntry | undefined => {
    let best: StoredEntry | undefined
    for (const entry of ctx.slots.entries('tool.call.toolview')) {
      if (entry.options.key !== key || entry.component === self) continue
      const priority = entry.options.priority ?? 0
      if (priority <= AUGMENT_PRIORITY) continue
      if (best === undefined || priority < (best.options.priority ?? 0)) best = entry
    }
    return best
  }

  function AugmentedRow(props: AugmentedRowProps): ReactNode {
    const localeSnap = useSyncExternalStore(subscribeLocale, localeSnapshot)
    const localeRev = isRecord(localeSnap) ? localeSnap.revision : localeSnap
    useSyncExternalStore(subscribeLens, lensSnapshot)
    const locale = ctx.get('locale')
    const lensT = useMemo<LensTranslate>(() => (
      locale !== undefined
        ? locale.bind(LENS_NS)
        : ((key: string) => key) as LensTranslate
    ), [locale, localeRev])

    const { toolName, block, phase, cwd, home, openFile, sessionId, useContextMenu } = props
    const { getTriggerProps } = useContextMenu()
    const [list, setList] = useState<'diffs' | 'files' | 'links' | null>(null)
    const [diffOutside, setDiffOutside] = useState(false)

    useEffect(() => {
      if (!diffOutside) return undefined
      const timer = setTimeout(() => { setDiffOutside(false) }, MISSING_MS)
      return () => { clearTimeout(timer) }
    }, [diffOutside])

    const meta = 'kind' in block && isRecord(block.meta) ? block.meta : null
    const hasPiVersion = typeof meta?.piVersion === 'string' && meta.piVersion.length > 0
    const isNativeFailure = phase === 'result'
      && 'kind' in block
      && block.isError
      && block.error?.code !== 'interrupted'
      && block.error?.code !== 'AUTO_REVIEW_DENIED'
      && !hasPiVersion
      && Object.hasOwn(NATIVE_TITLE_KEYS, toolName)
    const isParsedFailure = isNativeFailure
      && (failedToolSummary(toolName, block, cwd, home) !== '' || hasNonEmptyInput(block))

    const base = isParsedFailure ? undefined : findBaseEntry(toolName, AugmentedRow)
    const baseInjected = useMemo((): Record<string, unknown> | undefined => {
      if (base === undefined || typeof base.inject !== 'function') return undefined
      const injected = (base.inject as (id: SessionId) => Record<string, unknown>)(sessionId)
      return isRecord(injected) ? injected : undefined
    }, [base, sessionId])

    const baseProps = useMemo((): Record<string, unknown> | null => {
      if (base === undefined) return null
      const baseLocale = base.locale
      let baseT: Translate<string> | undefined
      if (baseLocale !== undefined && baseLocale !== CONVERSATION_NS && locale !== undefined) {
        const bound = locale.bind(baseLocale as never) as unknown as (key: string, params?: Record<string, unknown>) => string
        baseT = (key, params) => bound(key, params)
      }
      if (baseInjected === undefined && baseT === undefined) return null
      return {
        ...baseInjected,
        ...(baseT !== undefined ? { t: baseT } : {}),
      }
    }, [base, baseInjected, locale, localeRev])

    let inner: ReactNode
    if (isParsedFailure) {
      inner = <FailedToolRow {...props} lensT={lensT} />
    } else if (base !== undefined) {
      const BaseComponent = base.component as ComponentType<Record<string, unknown>>
      const mergedProps: Record<string, unknown> = baseProps !== null ? { ...props, ...baseProps } : { ...props }
      inner = createElement(BaseComponent, mergedProps)
    } else if (renderFallback !== undefined) {
      inner = renderFallback(props)
    } else {
      inner = null
    }

    const preparing = phase === 'preparing'
    const spill = preparing ? undefined : spillPath(block)
    const child = preparing ? undefined : subagentChild(toolName, block)
    let files = preparing ? [] : searchFiles(block)
    if (!preparing) {
      if (toolName === 'lsp') files = lspLocations(block)
      else if (toolName !== 'grep' && toolName !== 'glob') files = []
    }

    const links = !preparing
      && (toolName === 'web_search' || toolName === 'web_fetch' || toolName === 'grok_search' || toolName === 'openai_search')
      ? webLinks(toolName, block)
      : []

    const hasForge = optionalForgeChanges(ctx) !== undefined
    const edits = !preparing && hasForge && (toolName === 'edit' || toolName === 'write' || toolName === 'apply_patch')
      ? editedFiles(toolName, block)
      : []

    const singleEditPath = edits.length === 1 ? edits[0]?.path : undefined
    const firstFile = files[0]
    const firstLink = links[0]

    const injectedResolver = readResolveFilePath(baseInjected)
    const resolvedCwd = sessionDir(ctx, sessionId) ?? cwd

    const handleOpenUrl = useCallback((url: string, event: MouseEvent<HTMLButtonElement>): void => {
      openUrl(url, event)
    }, [])

    const fileTrigger = useCallback((path: string, line?: number) => getTriggerProps(() => ({
      kind: 'file',
      value: {
        sessionId,
        path: injectedResolver !== undefined ? injectedResolver(path) : resolveFilePathFor(resolvedCwd, path, home),
        ...(line !== undefined ? { line } : {}),
      },
    })), [getTriggerProps, home, injectedResolver, resolvedCwd, sessionId])

    const triggerGitChange = useCallback((rawPath: string): void => {
      void openGitChange(sessionId, resolvedCwd, rawPath).then((ok) => {
        if (!ok) setDiffOutside(true)
      })
    }, [resolvedCwd, sessionId])

    const onOpenSpill = useCallback((): void => {
      if (spill !== undefined) openFile(spill)
    }, [openFile, spill])

    const onOpenSingleDiff = useCallback((): void => {
      if (singleEditPath !== undefined) triggerGitChange(singleEditPath)
    }, [singleEditPath, triggerGitChange])

    const onToggleDiffs = useCallback((): void => {
      setList(current => (current === 'diffs' ? null : 'diffs'))
    }, [])

    const onOpenFirstFile = useCallback((): void => {
      if (firstFile !== undefined) {
        openFile(firstFile.path, firstFile.line !== undefined ? { line: firstFile.line } : undefined)
      }
    }, [firstFile, openFile])

    const onToggleFiles = useCallback((): void => {
      setList(current => (current === 'files' ? null : 'files'))
    }, [])

    const onOpenFirstLink = useCallback((event: MouseEvent<HTMLButtonElement>): void => {
      if (firstLink !== undefined) handleOpenUrl(firstLink.url, event)
    }, [firstLink, handleOpenUrl])

    const onToggleLinks = useCallback((): void => {
      setList(current => (current === 'links' ? null : 'links'))
    }, [])

    if (preparing) return inner

    const fileTarget = fileToolTargetPath(toolName, block)
    const commits = fileTarget !== '' ? parseDshFsCommits(block) : []
    const panelAction = fileTarget !== ''
      ? resolvePanelActionForPath(ctx, fileTarget, commits, { sessionId })
      : null

    const actions: ReactElement[] = []

    if (panelAction !== null) {
      const PanelIcon = panelAction.Icon
      const url = panelAction.webUrl
      actions.push(
        <ActionChip
          key="panel"
          icon={<PanelIcon size={12} />}
          label={panelAction.label}
          title={panelAction.title}
          contextProps={url !== undefined ? getTriggerProps(() => ({ kind: 'url', value: { sessionId, url } })) : undefined}
          onClick={panelAction.run}
        />,
      )
    }

    if (spill !== undefined) {
      actions.push(
        <ActionChip
          key="spill"
          icon={<IconOutput />}
          label={lensT('lens.spill')}
          title={lensT('lens.spillTitle')}
          contextProps={fileTrigger(spill)}
          onClick={onOpenSpill}
        />,
      )
    }

    if (edits.length === 1 && edits[0] !== undefined) {
      const targetPath = edits[0].path
      actions.push(
        <ActionChip
          key="diff"
          icon={<IconGitDiff />}
          label={lensT('lens.diff')}
          title={lensT('lens.diffTitle')}
          contextProps={fileTrigger(targetPath)}
          onClick={onOpenSingleDiff}
        />,
      )
    } else if (edits.length > 1) {
      actions.push(
        <ActionChip
          key="diffs"
          icon={<IconGitDiff />}
          label={lensT('lens.diffs', { n: edits.length })}
          title={lensT('lens.diffsTitle')}
          pressed={list === 'diffs'}
          onClick={onToggleDiffs}
        />,
      )
    }

    if (child !== undefined && child !== 'lead') {
      actions.push(
        <SubagentAction
          key={`sub:${sessionId}:${child}`}
          ctx={ctx}
          parent={sessionId}
          reference={child}
          t={lensT}
        />,
      )
    }

    const singleFileMultiLine = firstFile !== undefined && firstFile.lines !== undefined && firstFile.lines.length > 1
    if (files.length === 1 && firstFile !== undefined && !singleFileMultiLine) {
      const label = firstFile.line !== undefined ? `${tailPath(firstFile.path)}:${String(firstFile.line)}` : tailPath(firstFile.path)
      const title = firstFile.line !== undefined ? `${firstFile.path}:${String(firstFile.line)}` : firstFile.path
      actions.push(
        <ActionChip
          key="file"
          icon={<FileTypeIcon path={firstFile.path} size={12} />}
          label={label}
          title={title}
          contextProps={fileTrigger(firstFile.path, firstFile.line)}
          onClick={onOpenFirstFile}
        />,
      )
    } else if (files.length > 0) {
      const filesLabel = files.length === 1 && firstFile !== undefined && firstFile.lines !== undefined
        ? `${tailPath(firstFile.path)} (${String(firstFile.lines.length)})`
        : lensT('lens.files', { n: files.length })
      actions.push(
        <ActionChip
          key="files"
          icon={<IconFiles />}
          label={filesLabel}
          title={lensT('lens.filesTitle')}
          pressed={list === 'files'}
          onClick={onToggleFiles}
        />,
      )
    }

    if (toolName === 'web_fetch' && links.length === 1 && firstLink !== undefined) {
      actions.push(
        <ActionChip
          key="web"
          icon={<IconGlobeOutlineRegular size={12} />}
          label={lensT('lens.browse')}
          title={lensT('lens.browseTitle')}
          contextProps={getTriggerProps(() => ({ kind: 'url', value: { sessionId, url: firstLink.url } }))}
          onClick={onOpenFirstLink}
        />,
      )
    } else if (links.length > 0) {
      actions.push(
        <ActionChip
          key="links"
          icon={<IconGlobeOutlineRegular size={12} />}
          label={lensT('lens.sources', { n: links.length })}
          title={lensT('lens.browseTitle')}
          pressed={list === 'links'}
          onClick={onToggleLinks}
        />,
      )
    }

    if (actions.length === 0) return inner

    return (
      <div
        className={css.wrap}
        data-tool-lens={toolName}
        data-open={list !== null || diffOutside || undefined}
      >
        {inner}
        <div className={css.float} role="toolbar" aria-label={lensT('lens.actions')}>
          {actions}
          {diffOutside && <span className={css.hint} role="status">{lensT('lens.diffOutside')}</span>}
        </div>
        {list !== null && (
          <DetailPanel
            list={list}
            edits={edits}
            files={files}
            links={links}
            cwd={cwd}
            home={home}
            sessionId={sessionId}
            getTriggerProps={getTriggerProps}
            fileTrigger={fileTrigger}
            triggerGitChange={triggerGitChange}
            openFile={openFile}
            openUrl={handleOpenUrl}
            t={lensT}
          />
        )}
      </div>
    )
  }

  return AugmentedRow
}

/** Props of the document-preview toolbar panel navigation action. */
export type DocumentPanelActionProps =
  & PropsRuntime<'sidebar.right.tab.document.actions'>
  & PropsLocale<'toolLens'>

/** Props of the unpreviewable document panel navigation action. */
export type UnpreviewablePanelActionProps =
  & PropsRuntime<'sidebar.right.tab.document.unpreviewable'>
  & PropsLocale<'toolLens'>

/**
 * Create the document-preview toolbar and unpreviewable empty-state panel jump actions.
 * @param ctx - Client context.
 * @returns Toolbar button component and prominent unpreviewable button component.
 */
export function createDocumentPanelActions(ctx: ClientContext): {
  readonly DocumentPanelAction: (props: DocumentPanelActionProps) => ReactElement | null
  readonly UnpreviewablePanelAction: (props: UnpreviewablePanelActionProps) => ReactElement | null
} {
  const subscribeLens = (fn: () => void): (() => void) => {
    const lens = ctx.get('toolLens')
    return lens !== undefined ? lens.subscribe(fn) : () => undefined
  }
  const lensSnapshot = (): number => ctx.get('toolLens')?.getSnapshot() ?? 0

  function renderPanelButton(
    { absolutePath, sessionId }: DocumentPanelActionProps,
    prominent: boolean,
  ): ReactElement | null {
    useSyncExternalStore(subscribeLens, lensSnapshot)
    const action = resolvePanelActionForPath(ctx, absolutePath, [], { sessionId })
    if (action === null) return null
    const ActionIcon = action.Icon
    const button = (
      <button
        type="button"
        className={clsx(css.docBtn, prominent && css.docBtnLarge)}
        data-tool-lens-panel={action.kind}
        aria-label={action.title}
        title={prominent ? action.title : undefined}
        onClick={(event) => {
          event.stopPropagation()
          action.run()
        }}
      >
        <ActionIcon size={prominent ? 15 : 13} />
        <span className={css.docLabel}>{action.label}</span>
      </button>
    )
    return prominent
      ? button
      : <Tooltip label={action.title} side="bottom" delayMs={500} portal>{button}</Tooltip>
  }

  function DocumentPanelAction(props: DocumentPanelActionProps): ReactElement | null {
    return renderPanelButton(props, false)
  }

  function UnpreviewablePanelAction(props: UnpreviewablePanelActionProps): ReactElement | null {
    return renderPanelButton(props, true)
  }

  return { DocumentPanelAction, UnpreviewablePanelAction }
}
