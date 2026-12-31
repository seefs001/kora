/** Specialized Tool Lens cards, expandable detail lists, subagent jump, and batch headers. */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import clsx from 'clsx'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ContextMenuBindings, ContextMenuTriggerProps } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { OpenFileOptions } from '@deepseek-ai/dsh-client-ui-chat/client'
import {
  DiffBlock,
  DisclosureRow,
  FileTypeIcon,
  IconBranchOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconGlobeOutlineRegular,
  IconHubOutlineRegular,
  IconLayersOutlineRegular,
  IconSkillOutlineRegular,
  InspectButton,
  Tag,
  TextShimmer,
  Tooltip,
  diffTotals,
  type DiffBlockLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  LocaleKeysOf,
  PropsLocale,
  PropsRenderFactories,
  PropsRuntime,
  TranslateNS,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ToolCallViewProps } from '../contract/slots.ts'
import {
  LIST_CAP,
  MAX_LINE_JUMPS,
  MISSING_MS,
  WEB_FETCH_FAILURE_KEYS,
  baseDirectory,
  callState,
  displayPath,
  failedToolSummary,
  firstLine,
  firstNonEmptyLine,
  formatInputText,
  githubFetchSummary,
  hostOf,
  isRecord,
  isWebUrl,
  nativeToolTitleKey,
  nonEmptyText,
  openExternalUrl,
  parseArgs,
  parseJsonObject,
  paseoOpenablePath,
  paseoSyncSummary,
  proposedEditDiffs,
  resultText,
  validDiffs,
  type LensTranslate,
} from './extractors.ts'
import { IconChat, IconSidePanel, nativeToolIcon } from './LensIcons.tsx'
import { dshPanelTarget } from './panel-nav.ts'
import { lookupSubagent, resolveSubagentAddress } from './resolvers.ts'
import type { EditedFileItem, SearchFileItem, WebLinkItem } from './types.ts'
import css from './Lens.module.css'

type ConversationTranslate = TranslateNS<'conversation'>

const noopToggle = (): void => undefined

function errorTag(message: string): ReactElement {
  return (
    <Tag tone="neutral" className={css.errBadge}>
      <span className={css.errDot} aria-hidden="true" />
      <span className={css.errText} title={message}>{message}</span>
    </Tag>
  )
}

function diffLabelsOf(ct: ConversationTranslate): DiffBlockLabels {
  return {
    codeLabel: ct('codeBlock.title'),
    wrapLabel: ct('codeBlock.wrap'),
    unwrapLabel: ct('codeBlock.unwrap'),
    copy: ct('copy'),
    copied: ct('copied'),
    collapseAria: ct('diff.collapseAria'),
    expandAria: count => ct('diff.expandAria', { count }),
    collapse: ct('collapse'),
    expand: count => ct('diff.expandRest', { count }),
  }
}

function preparingCard(tool: string, icon: ReactNode, title: string): ReactElement {
  return (
    <div className={css.card} data-tool={tool} data-state="preparing">
      <DisclosureRow
        rowClassName={css.row}
        icon={icon}
        title={title}
        running
        open={false}
        expandable={false}
        onToggle={noopToggle}
      />
    </div>
  )
}

interface IoBodyProps {
  readonly inputText: string | null
  readonly outputBody: string | null
  readonly isError: boolean
  readonly inspect?: (() => void) | undefined
  readonly inputLabel: string
  readonly outputLabel: string
  readonly inspectLabel: string
  readonly extra?: ReactNode
}

function IoBody({
  inputText,
  outputBody,
  isError,
  inspect,
  inputLabel,
  outputLabel,
  inspectLabel,
  extra,
}: IoBodyProps): ReactElement {
  return (
    <div className={css.body}>
      {(inputText !== null || outputBody !== null) && (
        <div className={css.io}>
          {inputText !== null && (
            <div className={css.ioSection}>
              <span className={css.ioLabel}>{inputLabel}</span>
              <span className={css.ioText}>{inputText}</span>
            </div>
          )}
          {inputText !== null && outputBody !== null && (
            <span className={css.ioDivider} aria-hidden="true" />
          )}
          {outputBody !== null && (
            <div className={css.ioSection}>
              <span className={css.ioLabel}>{outputLabel}</span>
              <span className={css.ioText} data-error={isError || undefined}>{outputBody}</span>
            </div>
          )}
        </div>
      )}
      {extra}
      {inspect !== undefined && <InspectButton label={inspectLabel} onClick={inspect} />}
    </div>
  )
}

/** Props for one floating Tool Lens quick-action chip. */
export interface ActionChipProps {
  readonly icon?: ReactNode
  readonly label: string
  readonly title?: string | undefined
  readonly pressed?: boolean | undefined
  readonly contextProps?: ContextMenuTriggerProps | undefined
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

/**
 * Compact pill button rendered in a tool row's floating quick-action toolbar.
 * @param props - Chip icon, label, accessibility metadata, and click handler.
 * @returns Pill button element.
 */
export function ActionChip({ icon, label, title, pressed, contextProps, onClick }: ActionChipProps): ReactElement {
  return (
    <button
      type="button"
      className={css.chip}
      title={title}
      aria-pressed={pressed}
      {...contextProps}
      onClick={(event) => {
        event.stopPropagation()
        onClick(event)
      }}
    >
      {icon}
      <span className={css.chipLabel}>{label}</span>
    </button>
  )
}

interface SkillOutputViewProps {
  readonly renderFactorySlot: PropsRenderFactories['renderFactorySlot']
  readonly output: string | null
  readonly path: string
  readonly isError: boolean
}

function SkillOutputView({ renderFactorySlot, output, path, isError }: SkillOutputViewProps): ReactElement {
  const [failed, setFailed] = useState(false)
  const onLoadFailure = useCallback(() => { setFailed(true) }, [])
  const fallback = <pre className={css.pre} data-error={isError || undefined}>{output}</pre>
  if (isError || failed || output === null || output === '') return fallback
  return (
    <div className={css.codeView}>
      {renderFactorySlot('code.viewer', {
        code: output,
        path,
        wrap: true,
        partial: false,
        onLoadFailure,
      }, { fallback })}
    </div>
  )
}

/** Injected action props for {@link SkillRow}. */
export interface SkillRowInjected {
  /**
   * Open the skill's `SKILL.md` in the right sidebar.
   * @param name - Skill name.
   * @param baseDir - Optional base directory from output.
   * @returns Whether a file could be opened.
   */
  readonly openSkill: (name: string, baseDir?: string) => Promise<boolean>
}

/** Full props of {@link SkillRow}. */
export type SkillRowProps = ToolCallViewProps & PropsLocale<'toolLens'> & PropsRenderFactories & SkillRowInjected

/**
 * Enhanced `skill` tool row with clickable `SKILL.md` side-panel preview and code-viewer body.
 * @param props - Tool call stage, factory renderer, locale translator, and skill opener.
 * @returns Rendered skill tool card.
 */
export function SkillRow(props: SkillRowProps): ReactElement {
  const { phase, block, inspect, sessionId, t, openSkill, renderFactorySlot, useDisclosure, useContextMenu } = props
  const { expanded, toggle } = useDisclosure()
  const { getTriggerProps } = useContextMenu()
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    if (!missing) return undefined
    const timer = setTimeout(() => { setMissing(false) }, MISSING_MS)
    return () => { clearTimeout(timer) }
  }, [missing])

  if (phase === 'preparing') {
    return preparingCard('skill', <IconSkillOutlineRegular size={14} />, t('skill.title'))
  }

  const state = callState(block)
  const { raw, args } = parseArgs(block)
  const argObj = isRecord(args) ? args : null
  const skillNameArg = typeof argObj?.name === 'string' && argObj.name.trim() !== '' ? argObj.name : undefined
  const hasParsedName = skillNameArg !== undefined
  let displayName: string
  if (skillNameArg !== undefined) displayName = firstLine(skillNameArg)
  else if (raw === '') displayName = block.callId
  else displayName = firstLine(raw)

  const output = resultText(block)
  const baseDir = baseDirectory(output)
  const skillFilePath = baseDir !== undefined ? `${baseDir.replace(/[\\/]+$/, '')}/SKILL.md` : undefined
  const expandable = output !== null
  const open = expanded && expandable
  const running = state === 'running'
  const canOpen = state !== 'error' && skillNameArg !== undefined

  const handleOpenFile = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    if (skillNameArg === undefined) return
    void openSkill(skillNameArg, baseDir).then((ok) => {
      if (!ok) setMissing(true)
    })
  }

  const contextProps: ContextMenuTriggerProps | undefined = skillFilePath !== undefined
    ? getTriggerProps(() => ({ kind: 'file', value: { sessionId, path: skillFilePath } }))
    : undefined

  const errorLine = state === 'error' && output !== null ? firstNonEmptyLine(output) : ''
  const showErrorBadge = state === 'error' && hasParsedName && errorLine !== ''

  let summaryNode: ReactElement
  if (state === 'stopped') {
    summaryNode = (
      <span className={clsx(css.summary, css.stopped)}>
        <TextShimmer>{t('skill.stopped')}</TextShimmer>
      </span>
    )
  } else if (state === 'error' && !hasParsedName && errorLine !== '') {
    summaryNode = (
      <span className={clsx(css.summary, css.error)} title={errorLine}>
        <TextShimmer>{errorLine}</TextShimmer>
      </span>
    )
  } else if (canOpen) {
    const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
      contextProps?.onKeyDown?.(event)
    }
    summaryNode = (
      <button
        type="button"
        className={clsx(css.btn, css.link)}
        title={t('skill.open')}
        {...contextProps}
        onClick={handleOpenFile}
        onKeyDown={handleKeyDown}
      >
        <span className={css.summary}><TextShimmer>{displayName}</TextShimmer></span>
        <span className={css.linkIcon}><IconSidePanel /></span>
      </button>
    )
  } else {
    summaryNode = (
      <span className={css.summary} title={displayName}>
        <TextShimmer>{displayName}</TextShimmer>
      </span>
    )
  }

  return (
    <div className={css.card} data-inspect-scope="" data-tool="skill" data-state={state}>
      <DisclosureRow
        rowClassName={css.row}
        icon={<IconSkillOutlineRegular size={14} />}
        title={t('skill.title')}
        running={running}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={(
          <>
            <span className={css.sep} data-shimmer-decoration="true" aria-hidden="true" />
            {summaryNode}
            {showErrorBadge && errorTag(errorLine)}
            {missing && <span className={css.hint} role="status">{t('skill.notFound')}</span>}
          </>
        )}
      >
        {open && (
          <div className={css.body}>
            <section className={css.panel} aria-label={t('skill.instructions')}>
              <div className={css.panelHead}>
                <span className={css.panelLabel}>{t('skill.instructions')}</span>
                {canOpen && (
                  <button
                    type="button"
                    className={clsx(css.btn, css.panelAction)}
                    {...contextProps}
                    onClick={handleOpenFile}
                  >
                    <IconSidePanel />
                    {t('skill.openShort')}
                  </button>
                )}
              </div>
              <SkillOutputView
                renderFactorySlot={renderFactorySlot}
                output={output}
                path={skillFilePath ?? 'SKILL.md'}
                isError={state === 'error'}
              />
            </section>
            {inspect !== undefined && <InspectButton label={t('skill.inspect')} onClick={inspect} />}
          </div>
        )}
      </DisclosureRow>
    </div>
  )
}

/** Injected local-file opener shared by {@link GithubFetchRow} and {@link PaseoSyncRow}. */
export interface OpenLocalInjected {
  /**
   * Open a local path in the right sidebar when `openFile` is not used.
   * @param path - Target path.
   * @param cwd - Optional working directory.
   */
  readonly openLocalPath: (path: string, cwd?: string) => void
}

function openReturnedFilePath(
  event: MouseEvent<HTMLButtonElement>,
  filePath: string,
  openFile: ToolCallViewProps['openFile'],
  openLocalPath: OpenLocalInjected['openLocalPath'],
  cwd: string | undefined,
): void {
  event.stopPropagation()
  if (filePath === '') return
  if (typeof openFile === 'function') openFile(filePath)
  else openLocalPath(filePath, cwd)
}

/** Full props of {@link GithubFetchRow}. */
export type GithubFetchRowProps = ToolCallViewProps & PropsLocale<'toolLens'> & OpenLocalInjected

/**
 * Dedicated `github_fetch` tool row with GitHub web link and fetched-file quick actions.
 * @param props - Tool call stage, locale translator, and file openers.
 * @returns Rendered GitHub fetch row wrapped with optional quick actions.
 */
export function GithubFetchRow(props: GithubFetchRowProps): ReactElement {
  const { phase, block, cwd, home, inspect, sessionId, openFile, openLocalPath, t, useDisclosure, useContextMenu } = props
  const { expanded, toggle } = useDisclosure()
  const { getTriggerProps } = useContextMenu()

  const preparing = phase === 'preparing'
  const state = preparing ? 'running' : callState(block)
  const { raw, args } = preparing ? { raw: '', args: undefined } : parseArgs(block)
  const argObj = isRecord(args) ? args : null
  const output = preparing ? null : resultText(block)
  const payload = preparing ? null : parseJsonObject(output)
  const filePath = !preparing && state !== 'error' && typeof payload?.path === 'string' ? payload.path.trim() : ''
  const ghTarget = !preparing && state !== 'error' && filePath !== '' ? dshPanelTarget(filePath, [], t) : null
  let webUrl = ''
  if (!preparing && state !== 'error') {
    if (isWebUrl(payload?.url)) webUrl = payload.url
    else if (ghTarget?.kind === 'github' && ghTarget.webUrl !== undefined) webUrl = ghTarget.webUrl
  }

  const openReturned = useCallback((event: MouseEvent<HTMLButtonElement>): void => {
    openReturnedFilePath(event, filePath, openFile, openLocalPath, cwd)
  }, [cwd, filePath, openFile, openLocalPath])

  const onOpenWebUrl = useCallback((): void => {
    if (webUrl !== '') openExternalUrl(webUrl)
  }, [webUrl])

  if (preparing) {
    return preparingCard('github_fetch', <IconBranchOutlineRegular size={14} />, t('githubFetch.title'))
  }

  const summary = githubFetchSummary(args, payload, t)
  const resolvedKind = payload?.kind ?? argObj?.kind
  const rawJob = resolvedKind === 'log'
    ? (payload?.jobId ?? payload?.job_id ?? argObj?.jobId ?? argObj?.job_id)
    : null
  const jobLabel = typeof rawJob === 'string' || typeof rawJob === 'number' ? String(rawJob).trim() : ''
  const errorLine = state === 'error' && output !== null ? firstNonEmptyLine(output) : ''
  const displaySummary = state === 'stopped' ? t('githubFetch.stopped') : (summary || errorLine)
  const summaryIsError = state === 'error' && summary === '' && errorLine !== ''
  const showErrorBadge = state === 'error' && summary !== '' && errorLine !== ''
  const inputText = formatInputText(args, raw)

  let outputBody: string | null = output
  if (state !== 'error' && payload !== null) {
    const lines = [
      typeof payload.title === 'string' && payload.title !== payload.summary ? payload.title : '',
      typeof payload.summary === 'string' && payload.summary !== '' ? payload.summary : '',
      jobLabel !== '' ? `${t('githubFetch.log')} #${jobLabel}` : '',
      payload.cached === true ? `[${t('githubFetch.cached')}]` : '',
      filePath !== '' ? displayPath(filePath, cwd, home) : '',
    ].filter(Boolean)
    outputBody = lines.length > 0 ? lines.join('\n') : output
  }

  const expandable = inputText !== null || outputBody !== null
  const open = expanded && expandable
  const running = state === 'running'

  const contextProps = filePath !== ''
    ? getTriggerProps(() => ({ kind: 'file', value: { sessionId, path: filePath } }))
    : undefined
  const repoName = typeof payload?.repo === 'string' ? payload.repo : ''
  const summaryTitle = repoName !== '' && summary !== '' && !summary.includes(repoName)
    ? `${summary} · ${repoName}`
    : displaySummary

  let summaryClassName = css.summary
  if (state === 'stopped') summaryClassName = clsx(css.summary, css.stopped)
  else if (summaryIsError) summaryClassName = clsx(css.summary, css.error)

  const card = (
    <div className={css.card} data-inspect-scope="" data-tool="github_fetch" data-state={state}>
      <DisclosureRow
        rowClassName={css.row}
        icon={<IconBranchOutlineRegular size={14} />}
        title={t('githubFetch.title')}
        running={running}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={displaySummary !== '' ? (
          <>
            <span className={css.sep} data-shimmer-decoration="true" aria-hidden="true" />
            <span className={summaryClassName} title={summaryTitle}>
              <TextShimmer>{displaySummary}</TextShimmer>
            </span>
            {showErrorBadge && errorTag(errorLine)}
          </>
        ) : undefined}
      >
        {open && (
          <IoBody
            inputText={inputText}
            outputBody={outputBody}
            isError={state === 'error'}
            inspect={inspect}
            inputLabel={t('row.input')}
            outputLabel={t('row.output')}
            inspectLabel={t('row.inspect')}
          />
        )}
      </DisclosureRow>
    </div>
  )

  const webLabel = ghTarget?.kind === 'github' && ghTarget.label !== undefined && ghTarget.label !== ''
    ? ghTarget.label
    : t('lens.openGithub')

  if (filePath === '' && webUrl === '') return card

  return (
    <div className={css.wrap} data-tool-lens="github_fetch">
      {card}
      <div className={css.float} role="toolbar" aria-label={t('lens.actions')}>
        {webUrl !== '' && (
          <ActionChip
            icon={<IconBranchOutlineRegular size={12} />}
            label={webLabel}
            title={`${t('lens.openGithubTitle')} · ${webUrl}`}
            contextProps={getTriggerProps(() => ({ kind: 'url', value: { sessionId, url: webUrl } }))}
            onClick={onOpenWebUrl}
          />
        )}
        {filePath !== '' && (
          <ActionChip
            icon={<IconSidePanel />}
            label={t('lens.openFile')}
            title={`${t('lens.openFile')}: ${filePath}`}
            contextProps={contextProps}
            onClick={openReturned}
          />
        )}
      </div>
    </div>
  )
}

/** Injected actions for {@link PaseoSyncRow}. */
export interface PaseoSyncRowInjected extends OpenLocalInjected {
  /** Switch to the Paseo Hub panel when installed. @param trigger - Optional trigger name to focus. */
  readonly openPaseoHub?: ((trigger?: string) => void) | undefined
  /** Bound conversation translator used for `DiffBlock` labels. */
  readonly getConvTranslate: () => ConversationTranslate
}

/** Full props of {@link PaseoSyncRow}. */
export type PaseoSyncRowProps = ToolCallViewProps & PropsLocale<'toolLens'> & PaseoSyncRowInjected

/**
 * Dedicated `paseo_sync` tool row with diff stats, inline diff block, and Paseo Hub/file quick actions.
 * @param props - Tool call stage, locale translators, and navigation callbacks.
 * @returns Rendered Paseo sync row.
 */
export function PaseoSyncRow(props: PaseoSyncRowProps): ReactElement {
  const {
    phase,
    block,
    cwd,
    home,
    inspect,
    sessionId,
    openFile,
    openLocalPath,
    openPaseoHub,
    getConvTranslate,
    t,
    useDisclosure,
    useContextMenu,
  } = props
  const { expanded, toggle } = useDisclosure()
  const { getTriggerProps } = useContextMenu()

  const preparing = phase === 'preparing'
  const rawState = preparing ? 'running' : callState(block)
  const { raw, args } = preparing ? { raw: '', args: undefined } : parseArgs(block)
  const argObj = isRecord(args) ? args : null
  const output = preparing ? null : resultText(block)
  const payload = preparing ? null : parseJsonObject(output)
  const state = rawState === 'ok' && payload?.ok === false ? 'error' : rawState
  const filePath = !preparing && state !== 'error' ? paseoOpenablePath(payload) : ''
  const payloadTrigger = isRecord(payload?.trigger) ? payload.trigger.name : payload?.trigger
  const triggerName = preparing ? undefined : nonEmptyText(argObj?.trigger, argObj?.name, payloadTrigger)

  const openReturned = useCallback((event: MouseEvent<HTMLButtonElement>): void => {
    openReturnedFilePath(event, filePath, openFile, openLocalPath, cwd)
  }, [cwd, filePath, openFile, openLocalPath])

  const onOpenPaseo = useCallback((): void => {
    openPaseoHub?.(triggerName)
  }, [openPaseoHub, triggerName])

  if (preparing) {
    return preparingCard('paseo_sync', <IconHubOutlineRegular size={14} />, t('paseoSync.title'))
  }

  const summary = paseoSyncSummary(args, payload, cwd, home, t)

  let errorLine = ''
  if (state === 'error') {
    errorLine = nonEmptyText(payload?.message, payload?.error, payload?.code) ?? (output !== null ? firstNonEmptyLine(output) : '')
  }

  const displaySummary = state === 'stopped' ? t('paseoSync.stopped') : (summary || errorLine)
  const summaryIsError = state === 'error' && summary === '' && errorLine !== ''
  const showErrorBadge = state === 'error' && summary !== '' && errorLine !== ''
  const diffs = validDiffs(payload?.diffs)
  const totals = diffs.length > 0 ? diffTotals(diffs) : null
  const inputText = formatInputText(args, raw)

  let outputBody: string | null = output
  if (payload !== null) {
    const rest = diffs.length > 0
      ? Object.fromEntries(Object.entries(payload).filter(([key]) => key !== 'diffs'))
      : payload
    outputBody = Object.keys(rest).length > 0 ? JSON.stringify(rest, null, 2) : null
  }

  const expandable = inputText !== null || outputBody !== null || diffs.length > 0
  const open = expanded && expandable
  const running = state === 'running'

  const contextProps = filePath !== ''
    ? getTriggerProps(() => ({ kind: 'file', value: { sessionId, path: filePath } }))
    : undefined

  let summaryClassName = css.summary
  if (state === 'stopped') summaryClassName = clsx(css.summary, css.stopped)
  else if (summaryIsError) summaryClassName = clsx(css.summary, css.error)

  const diffNode = diffs.length > 0
    ? <DiffBlock diffs={diffs} labels={diffLabelsOf(getConvTranslate())} maxLines={12} className={css.diff} />
    : undefined

  const card = (
    <div className={css.card} data-inspect-scope="" data-tool="paseo_sync" data-state={state}>
      <DisclosureRow
        rowClassName={css.row}
        icon={<IconHubOutlineRegular size={14} />}
        title={t('paseoSync.title')}
        running={running}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={(displaySummary !== '' || totals !== null) ? (
          <>
            {displaySummary !== '' && (
              <>
                <span className={css.sep} data-shimmer-decoration="true" aria-hidden="true" />
                <span className={summaryClassName} title={displaySummary}>
                  <TextShimmer>{displaySummary}</TextShimmer>
                </span>
              </>
            )}
            {totals !== null && state !== 'stopped' && (
              <TextShimmer className={css.diffStat}>
                <span className={css.diffAdd}>{`+${String(totals.added)}`}</span>
                {' '}
                <span className={css.diffDel}>{`-${String(totals.removed)}`}</span>
              </TextShimmer>
            )}
            {showErrorBadge && errorTag(errorLine)}
          </>
        ) : undefined}
      >
        {open && (
          <IoBody
            inputText={inputText}
            outputBody={outputBody}
            isError={state === 'error'}
            inspect={inspect}
            inputLabel={t('row.input')}
            outputLabel={t('row.output')}
            inspectLabel={t('row.inspect')}
            extra={diffNode}
          />
        )}
      </DisclosureRow>
    </div>
  )

  const hasHubBtn = openPaseoHub !== undefined
  if (filePath === '' && !hasHubBtn) return card

  return (
    <div className={css.wrap} data-tool-lens="paseo_sync">
      {card}
      <div className={css.float} role="toolbar" aria-label={t('lens.actions')}>
        {hasHubBtn && (
          <ActionChip
            icon={<IconHubOutlineRegular size={12} />}
            label={t('lens.openPaseo')}
            title={t('lens.openPaseoTitle')}
            onClick={onOpenPaseo}
          />
        )}
        {filePath !== '' && (
          <ActionChip
            icon={<IconSidePanel />}
            label={t('lens.openFile')}
            title={`${t('lens.openFile')}: ${filePath}`}
            contextProps={contextProps}
            onClick={openReturned}
          />
        )}
      </div>
    </div>
  )
}

/** Props of {@link FailedToolRow}. */
export type FailedToolRowProps = ToolCallViewProps & PropsLocale<'conversation'> & {
  /** Tool Lens translator for lens-owned labels. */
  readonly lensT: LensTranslate
}

/**
 * Error presentation for native failed Tool calls with parsed target summary and proposed edit diff.
 * @param props - Failed Tool call props and translators.
 * @returns Styled error row.
 */
export function FailedToolRow({ toolName, block, cwd, home, inspect, useDisclosure, t, lensT }: FailedToolRowProps): ReactElement {
  const { expanded, toggle } = useDisclosure()
  const { raw, args } = parseArgs(block)
  const summary = failedToolSummary(toolName, block, cwd, home)
  const output = resultText(block)
  const errorCode = 'kind' in block ? block.error?.code : undefined
  const webFailureKey = toolName === 'web_fetch' && typeof errorCode === 'string' && Object.hasOwn(WEB_FETCH_FAILURE_KEYS, errorCode)
    ? WEB_FETCH_FAILURE_KEYS[errorCode]
    : undefined

  let errorBadge = ''
  if (webFailureKey !== undefined) {
    errorBadge = t(webFailureKey as LocaleKeysOf<'conversation'>)
  } else if (output !== null) {
    errorBadge = firstNonEmptyLine(output)
  }

  const displaySummary = summary || errorBadge
  const summaryIsError = summary === '' && errorBadge !== ''
  const showErrorBadge = summary !== '' && errorBadge !== ''
  const proposed = proposedEditDiffs(toolName, args, cwd, home)
  const inputText = proposed !== null ? null : formatInputText(args, raw)
  const expandable = inputText !== null || output !== null || proposed !== null
  const open = expanded && expandable
  const title = t(nativeToolTitleKey(toolName, args) as LocaleKeysOf<'conversation'>)
  const proposedNode = proposed !== null ? (
    <div className={css.diffWrap}>
      <span className={css.diffHead}>{lensT('row.proposedDiff')}</span>
      <DiffBlock diffs={proposed} labels={diffLabelsOf(t)} maxLines={10} className={css.diff} />
    </div>
  ) : undefined

  return (
    <div className={clsx(css.card, css.cardError)} data-inspect-scope="" data-tool={toolName} data-state="error">
      <DisclosureRow
        rowClassName={css.row}
        leadingClassName={css.errLead}
        titleClassName={css.errTitle}
        icon={nativeToolIcon(toolName)}
        title={title}
        running={false}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={displaySummary !== '' ? (
          <>
            <span className={css.sep} data-shimmer-decoration="true" aria-hidden="true" />
            <span className={clsx(css.summary, summaryIsError && css.error)} title={displaySummary}>
              <TextShimmer>{displaySummary}</TextShimmer>
            </span>
            {showErrorBadge && errorTag(errorBadge)}
          </>
        ) : undefined}
      >
        {open && (
          <IoBody
            inputText={inputText}
            outputBody={output}
            isError
            inspect={inspect}
            inputLabel={t('row.input')}
            outputLabel={t('row.output')}
            inspectLabel={t('row.inspect')}
            extra={proposedNode}
          />
        )}
      </DisclosureRow>
    </div>
  )
}

interface DetailListItem {
  readonly key: string
  readonly icon: ReactNode
  readonly primary: string
  readonly secondary?: string | undefined
  readonly title?: string | undefined
  readonly lines?: readonly number[] | undefined
  readonly onLineClick?: ((line: number) => void) | undefined
  readonly contextProps?: ContextMenuTriggerProps | undefined
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

function ItemList({ items, more, moreLabel }: {
  readonly items: readonly DetailListItem[]
  readonly more: number
  readonly moreLabel: string
}): ReactElement {
  return (
    <ul className={css.list}>
      {items.map(item => (
        <li key={item.key} className={css.itemRow}>
          <button
            type="button"
            className={clsx(css.btn, css.item)}
            title={item.title ?? item.primary}
            {...item.contextProps}
            onClick={item.onClick}
          >
            {item.icon}
            <span className={css.itemPrimary}>{item.primary}</span>
            {item.secondary !== undefined && (
              <span className={css.itemSecondary} title={item.secondary}>{item.secondary}</span>
            )}
          </button>
          {item.lines !== undefined && item.onLineClick !== undefined && (
            <span className={css.lines}>
              {item.lines.slice(0, MAX_LINE_JUMPS).map(line => (
                <button
                  key={line}
                  type="button"
                  className={css.lineBtn}
                  title={`${item.primary}:${String(line)}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    item.onLineClick?.(line)
                  }}
                >
                  {`:${String(line)}`}
                </button>
              ))}
              {item.lines.length > MAX_LINE_JUMPS && (
                <span className={css.itemSecondary}>{`+${String(item.lines.length - MAX_LINE_JUMPS)}`}</span>
              )}
            </span>
          )}
        </li>
      ))}
      {more > 0 && <li className={css.itemMore}>{moreLabel}</li>}
    </ul>
  )
}

/** Props of {@link DetailPanel}. */
export interface DetailPanelProps {
  readonly list: 'diffs' | 'files' | 'links'
  readonly edits: readonly EditedFileItem[]
  readonly files: readonly SearchFileItem[]
  readonly links: readonly WebLinkItem[]
  readonly cwd?: string | undefined
  readonly home?: string | undefined
  readonly sessionId: SessionId
  readonly getTriggerProps: ContextMenuBindings['getTriggerProps']
  readonly fileTrigger: (path: string, line?: number) => ContextMenuTriggerProps
  readonly triggerGitChange: (path: string) => void
  readonly openFile: (path: string, options?: OpenFileOptions) => void
  readonly openUrl: (url: string, event: MouseEvent<HTMLButtonElement>) => void
  readonly t: LensTranslate
}

/**
 * Expandable drawer listing edited files, search/LSP hits with line jumps, or web source links.
 * @param props - Selected drawer kind, item arrays, and navigation callbacks.
 * @returns List drawer or null when empty.
 */
export function DetailPanel({
  list,
  edits,
  files,
  links,
  cwd,
  home,
  sessionId,
  getTriggerProps,
  fileTrigger,
  triggerGitChange,
  openFile,
  openUrl,
  t,
}: DetailPanelProps): ReactElement | null {
  if (list === 'diffs' && edits.length > 0) {
    const more = edits.length - LIST_CAP
    return (
      <ItemList
        items={edits.slice(0, LIST_CAP).map(file => ({
          key: file.path,
          icon: <FileTypeIcon path={file.path} size={14} />,
          primary: displayPath(file.path, cwd, home) || file.path,
          title: `${file.path} · ${t('lens.diffTitle')}`,
          contextProps: fileTrigger(file.path),
          onClick: () => { triggerGitChange(file.path) },
        }))}
        more={more}
        moreLabel={more > 0 ? t('lens.more', { n: more }) : ''}
      />
    )
  }

  if (list === 'files' && files.length > 0) {
    const more = files.length - LIST_CAP
    return (
      <ItemList
        items={files.slice(0, LIST_CAP).map((file) => {
          const hasMultiLines = file.lines !== undefined && file.lines.length > 1
          return {
            key: file.path,
            icon: <FileTypeIcon path={file.path} size={14} />,
            primary: file.path,
            secondary: file.count !== undefined && !hasMultiLines ? String(file.count) : undefined,
            lines: hasMultiLines ? file.lines : undefined,
            onLineClick: (line: number) => { openFile(file.path, { line }) },
            contextProps: fileTrigger(file.path, file.line),
            onClick: () => { openFile(file.path, file.line !== undefined ? { line: file.line } : undefined) },
          }
        })}
        more={more}
        moreLabel={more > 0 ? t('lens.more', { n: more }) : ''}
      />
    )
  }

  if (list === 'links' && links.length > 0) {
    const more = links.length - LIST_CAP
    return (
      <ItemList
        items={links.slice(0, LIST_CAP).map((link, index) => ({
          key: `${String(index)}:${link.url}`,
          icon: <IconGlobeOutlineRegular size={14} />,
          primary: link.title ?? link.url,
          secondary: hostOf(link.url),
          title: link.url,
          contextProps: getTriggerProps(() => ({ kind: 'url', value: { sessionId, url: link.url } })),
          onClick: (event) => { openUrl(link.url, event) },
        }))}
        more={more}
        moreLabel={more > 0 ? t('lens.more', { n: more }) : ''}
      />
    )
  }

  return null
}

/** Props of {@link SubagentAction}. */
export interface SubagentActionProps {
  readonly ctx: ClientContext
  readonly parent: SessionId
  readonly reference: string
  readonly t: LensTranslate
}

type LocateStatus = '' | 'locating' | 'failed' | 'parentFailed'

/**
 * Quick action to locate and open a subagent conversation in the right sidebar.
 * @param props - Client context, parent Session id, subagent reference name, and translator.
 * @returns Quick action chip or inline status controls.
 */
export function SubagentAction({ ctx, parent, reference, t }: SubagentActionProps): ReactElement {
  const [status, setStatus] = useState<LocateStatus>('')
  const [parentId, setParentId] = useState<SessionId>(parent)
  const active = useRef(true)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const subscribeCatalog = useCallback(
    (notify: () => void) => ctx.sessions.list.subscribe(notify),
    [ctx],
  )
  const external = useSyncExternalStore(
    subscribeCatalog,
    () => lookupSubagent(ctx.sessions, parent, reference)?.mode === 'external',
  )

  const onOpen = useCallback((): void => {
    setStatus('locating')
    void (async () => {
      try {
        const address = await resolveSubagentAddress(ctx.sessions, parent, reference, status === 'failed')
        if (!active.current) return
        if (address !== undefined) setParentId(address.parentSessionId)
        if (address?.childSessionId === undefined || address.mode === 'external') {
          setStatus('failed')
          return
        }
        const sidebarRight = ctx.get('sidebarRight')
        if (sidebarRight === undefined) {
          setStatus('failed')
          return
        }
        const query = new URLSearchParams({
          parent: address.parentSessionId,
          mode: address.mode ?? 'unknown',
        })
        sidebarRight.openResource(
          `dsh-resource://subagentchat/session/${encodeURIComponent(address.childSessionId)}?${query.toString()}`,
          { kind: 'subagentchat', preferNewPane: true },
        )
        setStatus('')
      } catch (error: unknown) {
        void error
        setStatus('failed')
      }
    })()
  }, [ctx, parent, reference, status])

  const workspace = ctx.get('uiWorkspace')
  const openParent = useCallback((): void => {
    if (workspace === undefined) {
      setStatus('parentFailed')
      return
    }
    try {
      workspace.openSession(ctx.sessions.subagentAddress(parentId) ?? parentId)
      setStatus('')
    } catch (error: unknown) {
      void error
      setStatus('parentFailed')
    }
  }, [ctx, parentId, workspace])

  if (external) {
    return (
      <span role="status" data-locate={status || undefined} className={clsx(css.chip, css.statusChip)}>
        {t('lens.external')}
      </span>
    )
  }

  if (status === '') {
    return (
      <ActionChip
        icon={<IconChat />}
        label={t('lens.subagent')}
        title={t('lens.subagentTitle')}
        onClick={onOpen}
      />
    )
  }

  let statusText: string
  if (status === 'locating') statusText = t('lens.locating')
  else if (status === 'parentFailed') statusText = t('lens.parentFailed')
  else statusText = t('lens.failed')

  return (
    <>
      <span role="status" data-locate={status}>{statusText}</span>
      {status !== 'locating' && (
        <ActionChip label={t('lens.refresh')} onClick={onOpen} />
      )}
      {status !== 'locating' && workspace !== undefined && (
        <ActionChip label={t('lens.parent')} onClick={openParent} />
      )}
    </>
  )
}

/** Props of {@link BatchTopView}. */
export type BatchTopViewProps = PropsRuntime<'conversation.chat.node', 'batch-top'> & PropsLocale<'toolLens'>

/**
 * Opening bracket header above a multi-call tool batch from one model request.
 * @param props - Batch node payload, trajectory inspector callback, and translator.
 * @returns Header bar with inspect, error-jump, and expand/collapse-all controls.
 */
export function BatchTopView({ node, inspectRequest, t }: BatchTopViewProps): ReactElement {
  const { turn, step, count, errors } = node.data
  const headRef = useRef<HTMLDivElement | null>(null)
  const [allExpanded, setAllExpanded] = useState(false)
  const label = t('batch.label', { n: count })
  const canInspect = inspectRequest !== undefined

  const collectBatchNodes = (): HTMLElement[] => {
    const el = headRef.current
    if (el === null) return []
    let host: HTMLElement = el
    while (
      host.parentElement !== null
      && host.nextElementSibling === null
      && !host.parentElement.hasAttribute('data-conversation-scroll')
    ) {
      host = host.parentElement
    }
    const nodes: HTMLElement[] = []
    for (let cur = host.nextElementSibling; cur !== null; cur = cur.nextElementSibling) {
      if (!(cur instanceof HTMLElement)) continue
      if (cur.hasAttribute('data-tool-batch-tail') || cur.querySelector('[data-tool-batch-tail]') !== null) break
      if (cur.hasAttribute('data-tool-batch-head') || cur.querySelector('[data-tool-batch-head]') !== null) break
      nodes.push(cur)
    }
    return nodes
  }

  const toggleBatch = (): void => {
    const toggles: HTMLElement[] = []
    for (const row of collectBatchNodes()) {
      const btn = row.querySelector<HTMLElement>('[data-disclosure-row] > button[aria-expanded]')
        ?? row.querySelector<HTMLElement>('[data-disclosure-row][aria-expanded]')
        ?? row.querySelector<HTMLElement>('button[aria-expanded]:not([aria-haspopup])')
      if (btn !== null) toggles.push(btn)
    }
    if (toggles.length === 0) return
    const anyOpen = toggles.some(btn => btn.getAttribute('aria-expanded') === 'true')
    const targetState = anyOpen ? 'true' : 'false'
    for (const btn of toggles) {
      if (btn.getAttribute('aria-expanded') === targetState) btn.click()
    }
    setAllExpanded(!anyOpen)
  }

  const jumpFirstError = (): void => {
    for (const row of collectBatchNodes()) {
      const failed = row.matches('[data-state="error"]') ? row : row.querySelector<HTMLElement>('[data-state="error"]')
      if (failed === null) continue
      failed.scrollIntoView({ block: 'nearest' })
      const btn = failed.querySelector<HTMLElement>('button[aria-expanded="false"]')
      btn?.click()
      break
    }
  }

  const inner = (
    <span className={css.batchLabel}>
      <IconLayersOutlineRegular size={11} />
      <span>{label}</span>
    </span>
  )
  const badge = canInspect ? (
    <button
      type="button"
      className={clsx(css.btn, css.batchTag)}
      aria-label={`${label} · ${t('batch.inspect')}`}
      onClick={() => { inspectRequest(turn, step) }}
    >
      {inner}
    </button>
  ) : (
    <span className={css.batchTag}>{inner}</span>
  )

  const errLabel = errors > 0 ? t('batch.errors', { n: errors }) : ''
  const errBtn = errors > 0 ? (
    <button
      type="button"
      className={clsx(css.btn, css.batchErr)}
      aria-label={`${errLabel} · ${t('batch.jumpError')}`}
      onClick={jumpFirstError}
    >
      <span className={css.batchErrDot} aria-hidden="true" />
      <span>{errLabel}</span>
    </button>
  ) : null

  const toggleLabel = allExpanded ? t('batch.collapseAll') : t('batch.expandAll')
  const toggleBtn = (
    <button
      type="button"
      className={clsx(css.btn, css.batchToggle)}
      aria-label={toggleLabel}
      aria-pressed={allExpanded}
      onClick={toggleBatch}
    >
      {allExpanded ? <IconChevronUpOutlineRegular size={11} /> : <IconChevronDownOutlineRegular size={11} />}
      <span className={css.batchToggleLabel}>{toggleLabel}</span>
    </button>
  )

  return (
    <div
      ref={headRef}
      className={css.batchHead}
      data-tool-batch-head=""
      data-tool-batch-count={count}
      data-tool-batch-step={step}
    >
      <span className={clsx(css.batchCorner, css.batchCornerTop)} aria-hidden="true" />
      {canInspect ? (
        <Tooltip label={t('batch.inspect')} side="top" delayMs={400} portal>{badge}</Tooltip>
      ) : badge}
      {errBtn !== null && (
        <Tooltip label={t('batch.jumpError')} side="top" delayMs={400} portal>{errBtn}</Tooltip>
      )}
      <span className={css.batchLine} aria-hidden="true" />
      <Tooltip label={toggleLabel} side="top" delayMs={400} portal>{toggleBtn}</Tooltip>
    </div>
  )
}

/** Props of {@link BatchTailView}. */
export type BatchTailViewProps = PropsRuntime<'conversation.chat.node', 'tool-tail'> & PropsLocale<'toolLens'>

/**
 * Closing bracket hairline below a multi-call tool batch.
 * @param props - Batch tail node payload.
 * @returns Decorative closing bracket element.
 */
export function BatchTailView({ node }: BatchTailViewProps): ReactElement {
  return (
    <div className={css.batchTail} aria-hidden="true" data-tool-batch-tail="" data-tool-batch-count={node.data.count}>
      <span className={clsx(css.batchCorner, css.batchCornerBottom)} />
      <span className={css.batchLine} />
    </div>
  )
}
