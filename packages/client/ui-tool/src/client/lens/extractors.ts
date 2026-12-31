/** Pure Tool call parsers, path helpers, summary builders, and quick-action extractors. */
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { DiffHunk } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolLensKey } from './locales.ts'
import type {
  DshFsCommit,
  EditedFileItem,
  LensCallState,
  ParsedFileResource,
  ParsedToolArgs,
  SearchFileItem,
  WebLinkItem,
} from './types.ts'

/** Translator scoped to the `toolLens` namespace. */
export type LensTranslate = Translate<ToolLensKey>

/** Transient missing-target hint duration in milliseconds. */
export const MISSING_MS = 2400

/** Maximum items rendered in a quick-action detail drawer before showing an overflow count. */
export const LIST_CAP = 50

/** Maximum inline line-jump chips shown for one search/LSP file row. */
export const MAX_LINE_JUMPS = 6

/** Mapping from LSP operation name to the conversation `tool.title.*` locale key. */
export const LSP_TITLE_KEYS: Readonly<Record<string, string>> = {
  goToDefinition: 'tool.title.findDefinition',
  findReferences: 'tool.title.findReferences',
  goToImplementation: 'tool.title.findImplementation',
  hover: 'tool.title.hoverSymbol',
}

/** Mapping from `web_fetch` error codes to `tool.webFetch.failure.*` locale keys. */
export const WEB_FETCH_FAILURE_KEYS: Readonly<Record<string, string>> = {
  WEB_FETCH_DNS_FAILED: 'tool.webFetch.failure.dns',
  WEB_FETCH_CONNECTION_REFUSED: 'tool.webFetch.failure.refused',
  WEB_FETCH_CONNECTION_TIMEOUT: 'tool.webFetch.failure.connectionTimeout',
  WEB_FETCH_CERTIFICATE_INVALID: 'tool.webFetch.failure.certificate',
  WEB_FETCH_CONNECTION_INTERRUPTED: 'tool.webFetch.failure.interrupted',
  WEB_FETCH_NETWORK_UNREACHABLE: 'tool.webFetch.failure.unreachable',
  WEB_FETCH_NETWORK_ERROR: 'tool.webFetch.failure.network',
}

/** Native wire tool names mapped to their conversation `tool.title.*` locale key. */
export const NATIVE_TITLE_KEYS: Readonly<Record<string, string>> = {
  read: 'tool.title.read',
  write: 'tool.title.write',
  edit: 'tool.title.edit',
  apply_patch: 'tool.title.applyPatch',
  document_render: 'tool.title.officeRender',
  document_convert: 'tool.title.officeConvert',
  document_recalculate: 'tool.title.officeRecalculate',
  office_render: 'tool.title.officeRender',
  office_convert: 'tool.title.officeConvert',
  office_recalculate: 'tool.title.officeRecalculate',
  bash: 'tool.title.bash',
  pwsh: 'tool.title.pwsh',
  grep: 'tool.title.grep',
  glob: 'tool.title.glob',
  web_search: 'tool.title.webSearch',
  web_fetch: 'tool.title.webFetch',
  subagent: 'tool.title.subagent',
  subagent_fork: 'tool.title.subagentFork',
  spawn_teammate: 'tool.title.spawnTeammate',
  wait_agent: 'tool.title.waitAgent',
  send_message: 'tool.title.sendMessage',
  session_send_message: 'tool.title.sendMessage',
  interrupt_agent: 'tool.title.interruptAgent',
  list_agents: 'tool.title.listAgents',
  list_subagent_models: 'tool.title.listModels',
  job_list: 'tool.title.listJobs',
  job_output: 'tool.title.readJob',
  job_kill: 'tool.title.killJob',
  terminal_open: 'tool.title.openTerminal',
  terminal_read: 'tool.title.readTerminal',
  terminal_list: 'tool.title.listTerminals',
  terminal_signal: 'tool.title.signalTerminal',
  terminal_close: 'tool.title.closeTerminal',
  workflow: 'tool.title.workflow',
  ralph: 'tool.title.ralph',
  lsp: 'tool.title.lsp',
  cordis_inspect: 'tool.title.inspect',
  cordis_inspect_list: 'tool.title.inspectProviders',
  cordis_inspect_query: 'tool.title.queryRuntime',
  cordis_inspect_self: 'tool.title.inspectPlugins',
  session_event_read: 'tool.title.readEvent',
  session_event_search: 'tool.title.searchEvents',
  session_event_trace: 'tool.title.traceEvent',
  session_search: 'tool.title.searchSessions',
  session_trace: 'tool.title.traceSession',
  create_goal: 'tool.title.createGoal',
  get_goal: 'tool.title.getGoal',
  update_goal: 'tool.title.updateGoal',
  schedule_create: 'tool.title.createSchedule',
  schedule_list: 'tool.title.listSchedules',
  schedule_view: 'tool.title.viewSchedule',
  schedule_edit: 'tool.title.editSchedule',
  schedule_delete: 'tool.title.deleteSchedule',
  schedule_update: 'tool.title.updateSchedule',
  team_task_create: 'tool.title.createTeamTask',
  team_task_get: 'tool.title.getTeamTask',
  team_task_update: 'tool.title.updateTeamTask',
  team_task_list: 'tool.title.listTeamTasks',
}

/** Wire tool names wrapped by the Tool Lens augmentation layer. */
export const AUGMENTED_TOOLS: readonly string[] = [
  ...Object.keys(NATIVE_TITLE_KEYS),
  'ls',
  'find',
  'grok_search',
  'openai_search',
  'read_agent_result',
]

/** Agent delegation and coordination wire tool names. */
export const AGENT_TOOLS: ReadonlySet<string> = new Set([
  'subagent',
  'subagent_fork',
  'list_subagent_models',
  'spawn_teammate',
  'list_agents',
  'send_message',
  'session_send_message',
  'interrupt_agent',
  'wait_agent',
])

const FILE_TARGET_TOOLS: ReadonlySet<string> = new Set(['read', 'write', 'edit', 'grep', 'glob', 'ls', 'find'])
const SPILL_MARK = ' Full formatted result stored at: '
const CLAUDE_SPILL_MARK = 'full output saved to '

const PASEO_ACTION_KEYS: Readonly<Record<string, ToolLensKey>> = {
  status: 'paseoSync.action.status',
  check: 'paseoSync.action.check',
  pull: 'paseoSync.action.pull',
  validate: 'paseoSync.action.validate',
  apply: 'paseoSync.action.apply',
  dispatch: 'paseoSync.action.dispatch',
  'rotate-webhook-secret': 'paseoSync.action.rotate',
}

/**
 * Narrow an unknown value to a plain object record.
 * @param value - Candidate value.
 * @returns True when `value` is a non-null, non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Return the first non-empty string among candidate values.
 * @param values - Candidate values in priority order.
 * @returns First string with non-whitespace characters, or undefined.
 */
export function nonEmptyText(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

/**
 * Narrow an unknown value to a positive integer (>= 1).
 * @param value - Candidate value.
 * @returns The integer or undefined.
 */
export function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

/**
 * Return the substring before the first newline.
 * @param input - Input string.
 * @returns First physical line.
 */
export function firstLine(input: string): string {
  const index = input.indexOf('\n')
  return index === -1 ? input : input.slice(0, index)
}

/**
 * Return the first trimmed non-empty line in a string.
 * @param input - Optional text value.
 * @returns First non-empty trimmed line, or an empty string.
 */
export function firstNonEmptyLine(input: unknown): string {
  if (typeof input !== 'string') return ''
  for (const line of input.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed !== '') return trimmed
  }
  return ''
}

/**
 * Extract the serialized result text of a settled Tool call block.
 * @param block - Tool call block at any phase.
 * @returns Joined result text, or null while running or empty.
 */
export function resultText(block: ToolCallBlock): string | null {
  if (!('kind' in block)) return null
  const parts: string[] = []
  for (const item of block.content) {
    parts.push(item.type === 'text' ? item.text : JSON.stringify(item, null, 2))
  }
  if (parts.length === 0 && block.error !== undefined) {
    parts.push(`${block.error.name}: ${block.error.code}`)
  }
  const joined = parts.join('\n')
  return joined !== '' ? joined : null
}

/**
 * Derive the lens lifecycle state from a Tool call block.
 * @param block - Tool call block at any phase.
 * @returns Normalized lifecycle state.
 */
export function callState(block: ToolCallBlock): LensCallState {
  if (!('kind' in block)) return 'running'
  if (block.error?.code === 'interrupted') return 'stopped'
  return block.isError ? 'error' : 'ok'
}

/**
 * Parse the raw JSON argument string of a Tool call block.
 * @param block - Tool call block at any phase.
 * @returns Raw argument string and parsed object/array or null.
 */
export function parseArgs(block: ToolCallBlock): ParsedToolArgs {
  let raw = ''
  if ('kind' in block) {
    raw = block.call?.argsRaw ?? ''
  } else if ('argsRaw' in block && typeof block.argsRaw === 'string') {
    raw = block.argsRaw
  }
  if (raw.trim() === '') return { raw, args: null }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      return { raw, args: parsed as Record<string, unknown> | unknown[] }
    }
  } catch (error: unknown) {
    void error
  }
  return { raw, args: null }
}

/**
 * Report whether a Tool call carries non-empty input arguments.
 * @param block - Tool call block.
 * @returns True when parsed args have keys or raw text is non-empty beyond `{}`.
 */
export function hasNonEmptyInput(block: ToolCallBlock): boolean {
  const { raw, args } = parseArgs(block)
  if (args !== null) return Object.keys(args).length > 0
  const trimmed = raw.trim()
  return trimmed !== '' && trimmed !== '{}'
}

/**
 * Format parsed or raw Tool arguments for the expanded input section.
 * @param args - Parsed arguments or null.
 * @param raw - Raw serialized arguments.
 * @returns Pretty-printed JSON or raw text, or null when empty.
 */
export function formatInputText(args: Record<string, unknown> | unknown[] | null, raw: string): string | null {
  if (args !== null && Object.keys(args).length > 0) return JSON.stringify(args, null, 2)
  const trimmed = raw.trim()
  return trimmed !== '' && trimmed !== '{}' ? trimmed : null
}

function decodeEntities(input: string): string {
  return input.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}

/**
 * Extract the skill base directory header from skill Tool output.
 * @param output - Settled skill output text.
 * @returns Base directory path, or undefined when absent.
 */
export function baseDirectory(output: string | null): string | undefined {
  const match = /^Base directory for this skill: (.+)$/m.exec(output ?? '')
  const group = match?.[1]
  return group === undefined ? undefined : decodeEntities(group.trim())
}

/**
 * Parse a JSON string into a plain object record.
 * @param input - Candidate JSON text.
 * @returns Parsed record, or null on parse failure or non-object JSON.
 */
export function parseJsonObject(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'string' || input.trim() === '') return null
  try {
    const parsed: unknown = JSON.parse(input)
    return isRecord(parsed) ? parsed : null
  } catch (error: unknown) {
    void error
    return null
  }
}

/**
 * Test whether a value is a valid HTTP or HTTPS URL string.
 * @param value - Candidate URL.
 * @returns True when `value` parses as `http:` or `https:`.
 */
export function isWebUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false
  const { protocol } = new URL(value)
  return protocol === 'https:' || protocol === 'http:'
}

/**
 * Open a validated HTTP(S) URL in a new browser tab.
 * @param url - Validated external URL.
 */
export function openExternalUrl(url: string): void {
  if (!isWebUrl(url)) return
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

/**
 * Normalize a GitHub URL or `host/owner/repo` path to `owner/repo`.
 * @param raw - Raw repository identifier.
 * @returns Normalized `owner/repo` string or trimmed input.
 */
export function normalizeGitHubRepo(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  const urlMatch = /^https?:\/\/[^/]+\/([^/]+\/[^/?#]+)/i.exec(trimmed)
  if (urlMatch?.[1] !== undefined) return urlMatch[1].replace(/\.git$/i, '')
  const parts = trimmed.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean)
  if (parts.length === 3 && parts[1] !== undefined && parts[2] !== undefined) {
    return `${parts[1]}/${parts[2]}`
  }
  return trimmed
}

/**
 * Abbreviate an absolute path relative to `cwd` or `home`.
 * @param rawPath - Raw path value.
 * @param cwd - Optional Session working directory.
 * @param home - Optional Host account home directory.
 * @returns Abbreviated display path.
 */
export function displayPath(rawPath: unknown, cwd?: string, home?: string): string {
  if (typeof rawPath !== 'string') return ''
  const path = firstLine(rawPath).trim()
  if (path === '') return ''
  const normPath = path.replace(/\\/g, '/')
  if (typeof cwd === 'string' && cwd !== '') {
    const normCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    if (normPath === normCwd) return '.'
    if (normCwd !== '' && normPath.startsWith(`${normCwd}/`)) return normPath.slice(normCwd.length + 1)
  }
  if (typeof home === 'string' && home !== '') {
    const normHome = home.replace(/\\/g, '/').replace(/\/+$/, '')
    if (normPath === normHome) return '~'
    if (normHome !== '' && normPath.startsWith(`${normHome}/`)) return `~/${normPath.slice(normHome.length + 1)}`
  }
  return path
}

/**
 * Build a concise one-line description for a `github_fetch` call.
 * @param args - Parsed call arguments.
 * @param payload - Parsed JSON response payload.
 * @param t - Localized translator for the `toolLens` namespace.
 * @returns Concise localized summary string.
 */
export function githubFetchSummary(
  args: Record<string, unknown> | unknown[] | null,
  payload: Record<string, unknown> | null,
  t: LensTranslate,
): string {
  const argObj = isRecord(args) ? args : null
  let kind = ''
  if (typeof payload?.kind === 'string') kind = payload.kind
  else if (typeof argObj?.kind === 'string') kind = argObj.kind

  const num = positiveInt(payload?.number ?? argObj?.number)
  const repoName = normalizeGitHubRepo(nonEmptyText(payload?.repo, argObj?.repo))
  let head = ''
  let includeRepo = true

  if (kind === 'pr') {
    head = num !== undefined ? t('githubFetch.prNumber', { n: num }) : t('githubFetch.pr')
  } else if (kind === 'issue') {
    head = num !== undefined ? t('githubFetch.issueNumber', { n: num }) : t('githubFetch.issue')
  } else if (kind === 'checks') {
    head = num !== undefined ? `${t('githubFetch.checks')} #${String(num)}` : t('githubFetch.checks')
  } else if (kind === 'overview') {
    head = t('githubFetch.overview')
  } else if (kind === 'diff' || kind === 'reviews') {
    const prHead = num !== undefined ? t('githubFetch.prNumber', { n: num }) : t('githubFetch.pr')
    const suffix = kind === 'diff' ? t('githubFetch.diff') : t('githubFetch.reviews')
    head = `${prHead} ${suffix}`
  } else if (kind === 'log') {
    const prPart = num !== undefined ? t('githubFetch.prNumber', { n: num }) : ''
    head = [prPart, t('githubFetch.log')].filter(Boolean).join(' ')
  } else if (kind === 'releases') {
    const tag = nonEmptyText(payload?.tag, payload?.release, argObj?.tag, argObj?.release)?.trim()
    head = tag !== undefined ? `${t('githubFetch.release')} ${tag}` : t('githubFetch.releases')
  } else if (kind === 'tree' || kind === 'file') {
    const ref = nonEmptyText(payload?.ref, argObj?.ref)?.trim()
    let repoRef = ''
    if (repoName !== '' && ref !== undefined) repoRef = `${repoName}@${ref}`
    else if (repoName !== '') repoRef = repoName
    else if (ref !== undefined) repoRef = `@${ref}`

    const sub = (nonEmptyText(
      payload?.repoPath,
      payload?.filePath,
      payload?.subPath,
      argObj?.path,
      argObj?.filePath,
      argObj?.subPath,
    ) ?? '').trim().replace(/^\/+/, '')

    let loc = ''
    if (repoRef !== '' && sub !== '') loc = `${repoRef}:${sub}`
    else loc = repoRef || sub

    if (kind === 'tree') {
      head = loc !== '' ? `${loc} ${t('githubFetch.tree')}` : t('githubFetch.tree')
    } else if (sub !== '') {
      head = loc
    } else {
      head = repoRef !== '' ? `${repoRef} ${t('githubFetch.file')}` : t('githubFetch.file')
    }
    includeRepo = false
  } else {
    head = kind
  }

  let heading = ''
  if (kind === 'pr' || kind === 'issue') {
    heading = firstNonEmptyLine(nonEmptyText(payload?.title, payload?.summary))
    const prefixes = [repoName, head, num !== undefined ? `#${String(num)}` : '']
    for (const prefix of prefixes) {
      if (prefix !== '' && heading.startsWith(prefix) && !/\w/.test(heading[prefix.length] ?? '')) {
        heading = heading.slice(prefix.length).replace(/^[\s:·–-]+/u, '')
      }
    }
    const chars = Array.from(heading)
    if (chars.length > 60) heading = `${chars.slice(0, 59).join('')}…`
  }

  return [head, includeRepo ? repoName : '', heading].filter(Boolean).join(' · ')
}

/**
 * Trim `.dsh/fs/paseo/` prefixes for concise Paseo path display.
 * @param raw - Raw path string.
 * @param cwd - Optional working directory.
 * @param home - Optional home directory.
 * @returns Short display path.
 */
export function shortPaseoPath(raw: unknown, cwd?: string, home?: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  const norm = firstLine(raw).trim().replace(/\\/g, '/')
  for (const marker of ['/.dsh/fs/paseo/', '/.dsh/ro/paseo/']) {
    const idx = norm.indexOf(marker)
    if (idx >= 0) return norm.slice(idx + marker.length)
  }
  return displayPath(norm, cwd, home)
}

/**
 * Build a concise one-line description for a `paseo_sync` call.
 * @param args - Parsed call arguments.
 * @param payload - Parsed JSON response payload.
 * @param cwd - Optional working directory.
 * @param home - Optional home directory.
 * @param t - Localized translator for the `toolLens` namespace.
 * @returns Concise localized summary string.
 */
export function paseoSyncSummary(
  args: Record<string, unknown> | unknown[] | null,
  payload: Record<string, unknown> | null,
  cwd: string | undefined,
  home: string | undefined,
  t: LensTranslate,
): string {
  const argObj = isRecord(args) ? args : null
  let action = ''
  if (typeof payload?.action === 'string') action = payload.action
  else if (typeof argObj?.action === 'string') action = argObj.action

  const actionKey = action !== '' && Object.hasOwn(PASEO_ACTION_KEYS, action) ? PASEO_ACTION_KEYS[action] : undefined
  const actionLabel = actionKey !== undefined ? t(actionKey) : action

  let trigger = ''
  if (typeof payload?.trigger === 'string' && payload.trigger.trim() !== '') {
    trigger = payload.trigger.trim()
  } else if (isRecord(payload?.trigger) && typeof payload.trigger.name === 'string' && payload.trigger.name.trim() !== '') {
    trigger = payload.trigger.name.trim()
  } else if (typeof argObj?.trigger === 'string' && argObj.trigger.trim() !== '') {
    trigger = argObj.trigger.trim()
  }

  const projectSlug = nonEmptyText(payload?.projectSlug, argObj?.projectSlug)?.trim() ?? ''
  const runId = nonEmptyText(payload?.runId, argObj?.runId)?.trim() ?? ''
  const explicitPath = nonEmptyText(argObj?.path, payload?.path)

  let target = ''
  if (action === 'validate' || action === 'apply') {
    const shortPath = explicitPath !== undefined ? shortPaseoPath(explicitPath, cwd, home) : ''
    target = shortPath || trigger || projectSlug
  } else if (action === 'dispatch') {
    target = [projectSlug, trigger].filter(Boolean).join('/')
  } else if (actionKey === 'paseoSync.action.rotate') {
    target = trigger || nonEmptyText(payload?.triggerId, argObj?.triggerId)?.trim() || projectSlug
  } else if (action === 'pull') {
    if (trigger !== '') target = trigger
    else if (runId !== '') target = runId
    else if (projectSlug !== '') target = projectSlug
    else if (Array.isArray(payload?.pulled)) target = t('paseoSync.pulledCount', { n: payload.pulled.length })
    else target = nonEmptyText(payload?.target, argObj?.target)?.trim() ?? ''
  } else if (action === 'status' || action === 'check') {
    const summaryObj = isRecord(payload?.summary) ? payload.summary : null
    const triggersObj = isRecord(summaryObj?.triggers) ? summaryObj.triggers : null
    if (typeof argObj?.query === 'string' && argObj.query.trim() !== '') {
      target = argObj.query.trim()
    } else if (payload?.configured === false) {
      target = t('paseoSync.unconfigured')
    } else if (typeof triggersObj?.total === 'number') {
      target = t('paseoSync.triggersTotal', { n: triggersObj.total })
    }
  }

  return [actionLabel, target].filter(Boolean).join(' · ')
}

/**
 * Pick the primary openable file path from a `paseo_sync` payload.
 * @param payload - Parsed JSON response payload.
 * @returns Openable file path, or empty string when none applies.
 */
export function paseoOpenablePath(payload: Record<string, unknown> | null): string {
  if (payload === null) return ''
  const primary = typeof payload.path === 'string' ? payload.path.trim() : ''
  const isDir = payload.kind === 'configuration'
    || payload.code === 'unsupported_remote_bundle_pull'
    || /(?:^|[\\/])\.paseo[\\/]?$/.test(primary)
  if (primary !== '' && !isDir) return primary
  if (typeof payload.statusPath === 'string' && payload.statusPath.trim() !== '') {
    return payload.statusPath.trim()
  }
  if (Array.isArray(payload.paths)) {
    for (const item of payload.paths) {
      if (typeof item === 'string' && item.trim() !== '') return item.trim()
    }
  }
  return ''
}

/**
 * Parse every `DSH_FS_COMMIT <json>` line embedded in a Tool result.
 * @param block - Tool call block.
 * @returns Parsed commit payloads in line order.
 */
export function parseDshFsCommits(block: ToolCallBlock): DshFsCommit[] {
  const output = resultText(block)
  if (output === null || !output.includes('DSH_FS_COMMIT ')) return []
  const commits: DshFsCommit[] = []
  const marker = 'DSH_FS_COMMIT '
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim()
    let idx = -1
    let source = line
    if (trimmed.startsWith(marker)) {
      idx = 0
      source = trimmed
    } else {
      const pos = line.indexOf(marker)
      const prevChar = pos > 0 ? line[pos - 1] : undefined
      if (pos > 0 && prevChar !== undefined && /\s/u.test(prevChar)) idx = pos
    }
    if (idx < 0) continue
    const parsed = parseJsonObject(source.slice(idx + marker.length).trim())
    if (parsed !== null) commits.push(toDshFsCommit(parsed))
  }
  return commits
}

/**
 * Coerce a plain record into a typed {@link DshFsCommit}.
 * @param record - Parsed JSON record.
 * @returns Narrowed commit structure.
 */
export function toDshFsCommit(record: Record<string, unknown>): DshFsCommit {
  return {
    kind: typeof record.kind === 'string' ? record.kind : undefined,
    id: typeof record.id === 'string' ? record.id : undefined,
    identifier: typeof record.identifier === 'string' ? record.identifier : undefined,
    safeId: typeof record.safeId === 'string' ? record.safeId : undefined,
    uid: typeof record.uid === 'string' ? record.uid : undefined,
    roleId: typeof record.roleId === 'string' ? record.roleId : undefined,
    skill: typeof record.skill === 'string' ? record.skill : undefined,
    version: typeof record.version === 'number' ? record.version : undefined,
    rev: typeof record.rev === 'number' ? record.rev : undefined,
    title: typeof record.title === 'string' ? record.title : undefined,
    canonicalPath: typeof record.canonicalPath === 'string' ? record.canonicalPath : undefined,
  }
}

/**
 * Summarize affected files from an `apply_patch` patch body.
 * @param patchText - Patch text containing file headers.
 * @param cwd - Optional working directory.
 * @param home - Optional home directory.
 * @returns Comma-separated affected paths.
 */
export function patchTargetsSummary(patchText: string, cwd?: string, home?: string): string {
  if (patchText === '') return ''
  const targets: { display: string }[] = []
  for (const line of patchText.split(/\r?\n/u)) {
    const header = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/u.exec(line)
    if (header?.[1] !== undefined) {
      targets.push({ display: displayPath(header[1].trim(), cwd, home) })
      continue
    }
    const move = /^\*\*\* Move to:\s*(.+)$/u.exec(line)
    const last = targets.at(-1)
    if (move?.[1] !== undefined && last !== undefined) {
      last.display = `${last.display} → ${displayPath(move[1].trim(), cwd, home)}`
    }
  }
  return targets.map(item => item.display).filter(Boolean).join(', ')
}

function fallbackArgText(block: ToolCallBlock, keys: readonly string[]): string | undefined {
  if (!('args' in block)) return undefined
  const view = block.args
  if (typeof view.text !== 'function') return undefined
  for (const key of keys) {
    const value = view.text(key)
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

/**
 * Derive a compact fallback summary for a failed native Tool call.
 * @param toolName - Wire tool name.
 * @param block - Settled failed Tool call block.
 * @param cwd - Optional working directory.
 * @param home - Optional home directory.
 * @returns Concise target description, or empty string when unavailable.
 */
export function failedToolSummary(
  toolName: string,
  block: ToolCallBlock,
  cwd?: string,
  home?: string,
): string {
  const { args } = parseArgs(block)
  const obj = isRecord(args) ? args : null

  if (toolName === 'read') {
    const rawPath = nonEmptyText(
      obj?.file_path, obj?.path, obj?.Path, obj?.AbsolutePath, obj?.filePath, obj?.TargetFile, obj?.target_file,
      fallbackArgText(block, ['file_path', 'path', 'Path', 'AbsolutePath', 'filePath']),
    )
    if (rawPath === undefined) {
      const desc = nonEmptyText(obj?.description, fallbackArgText(block, ['description']))
      return desc !== undefined ? firstLine(desc).trim() : ''
    }
    const base = displayPath(rawPath, cwd, home)
    const offset = positiveInt(obj?.offset ?? obj?.start_line ?? obj?.StartLine)
    const endLine = positiveInt(obj?.end_line ?? obj?.EndLine)
    const limit = positiveInt(obj?.limit)
    if (offset !== undefined && endLine !== undefined) return `${base}:${String(offset)}-${String(endLine)}`
    if (offset !== undefined && limit !== undefined) {
      return limit === 1 ? `${base}:${String(offset)}` : `${base}:${String(offset)}-${String(offset + limit - 1)}`
    }
    if (offset !== undefined) return `${base}:${String(offset)}`
    if (endLine !== undefined) return `${base}:1-${String(endLine)}`
    return base
  }

  if (toolName === 'write' || toolName === 'edit' || toolName.startsWith('document_') || toolName.startsWith('office_')) {
    const rawPath = nonEmptyText(obj?.file_path, obj?.path, obj?.input_path, fallbackArgText(block, ['file_path', 'path', 'input_path']))
    return rawPath !== undefined ? displayPath(rawPath, cwd, home) : ''
  }

  if (toolName === 'apply_patch') {
    const patch = nonEmptyText(obj?.input, fallbackArgText(block, ['input']))
    return patch !== undefined ? patchTargetsSummary(patch, cwd, home) : ''
  }

  if (toolName === 'bash' || toolName === 'pwsh') {
    const cmd = nonEmptyText(obj?.description, obj?.command, fallbackArgText(block, ['description', 'command']))
    return cmd !== undefined ? firstLine(cmd).trim() : ''
  }

  if (toolName === 'grep' || toolName === 'glob') {
    const pattern = nonEmptyText(obj?.pattern, obj?.query, fallbackArgText(block, ['pattern', 'query']))
    const dir = nonEmptyText(obj?.path, obj?.file_path, fallbackArgText(block, ['path', 'file_path']))
    return [
      pattern !== undefined ? firstLine(pattern).trim() : '',
      dir !== undefined ? displayPath(dir, cwd, home) : '',
    ].filter(Boolean).join(' · ')
  }

  if (toolName === 'web_fetch') {
    const url = nonEmptyText(obj?.url, fallbackArgText(block, ['url']))
    return url !== undefined ? firstLine(url).trim() : ''
  }

  if (toolName === 'web_search') {
    if (Array.isArray(obj?.queries)) {
      const queries = obj.queries
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .map(item => firstLine(item).trim())
      if (queries.length > 0) return queries.join(', ')
    }
    const query = nonEmptyText(obj?.query, fallbackArgText(block, ['query']))
    return query !== undefined ? firstLine(query).trim() : ''
  }

  if (toolName === 'subagent' || toolName === 'subagent_fork') {
    const desc = nonEmptyText(obj?.description, obj?.prompt, fallbackArgText(block, ['description', 'prompt']))
    return desc !== undefined ? firstLine(desc).trim() : ''
  }

  if (AGENT_TOOLS.has(toolName)) {
    const agent = nonEmptyText(obj?.name, obj?.agent, obj?.target, obj?.description, fallbackArgText(block, ['name', 'agent', 'target', 'description']))
    return agent !== undefined ? firstLine(agent).trim() : ''
  }

  if (toolName === 'lsp') {
    const file = nonEmptyText(obj?.file_path, obj?.path, fallbackArgText(block, ['file_path', 'path']))
    const symbol = nonEmptyText(obj?.symbol, obj?.query, fallbackArgText(block, ['symbol', 'query']))
    const line = positiveInt(obj?.line)
    const lineSuffix = line !== undefined ? `:${String(line)}` : ''
    const loc = file !== undefined ? `${displayPath(file, cwd, home)}${lineSuffix}` : ''
    return [loc, symbol !== undefined ? firstLine(symbol).trim() : ''].filter(Boolean).join(' · ')
  }

  if (toolName === 'cordis_inspect' || toolName === 'cordis_inspect_query') {
    const query = toolName === 'cordis_inspect' ? obj?.query : obj
    if (!isRecord(query)) return ''
    const parts: string[] = []
    const head = [query.platform, query.provider, query.method]
      .filter((value): value is string => typeof value === 'string' && value !== '')
      .join('.')
    if (head !== '') parts.push(head)
    const input = isRecord(query.input) ? query.input : null
    if (input !== null) {
      const target = nonEmptyText(input.service, input.event, input.entry, input.name, input.root)
      if (target !== undefined) parts.push(target)
      for (const key of ['prefix', 'filter'] as const) {
        const val = input[key]
        if (typeof val === 'string' && val.trim() !== '') parts.push(`${key}=${val.trim()}`)
      }
      for (const key of ['offset', 'limit'] as const) {
        const val = input[key]
        if (typeof val === 'number' && Number.isInteger(val) && val > 0) parts.push(`${key}=${String(val)}`)
      }
    }
    return parts.join(' · ')
  }

  if (obj === null) {
    const fallback = fallbackArgText(block, ['description', 'title', 'name', 'file_path', 'path', 'query', 'pattern', 'command', 'url'])
    return fallback !== undefined ? firstLine(fallback).trim() : ''
  }

  const pathKey = nonEmptyText(obj.file_path, obj.path)
  if (pathKey !== undefined) return displayPath(pathKey, cwd, home)

  const picked = nonEmptyText(
    obj.description, obj.title, obj.name, obj.query, obj.pattern,
    obj.job_id, obj.terminal_id, obj.session_id, obj.schedule_id, obj.goal_id, obj.task_id, obj.id,
    obj.command, obj.url,
  )
  if (picked !== undefined) return firstLine(picked).trim()

  for (const value of Object.values(obj)) {
    if (typeof value === 'string' && value.trim() !== '') return firstLine(value).trim()
  }
  return ''
}

function metaOf(block: ToolCallBlock): Record<string, unknown> | undefined {
  if (!('kind' in block)) return undefined
  return isRecord(block.meta) ? block.meta : undefined
}

/**
 * Extract the spilled full-output file path from a truncated Tool result.
 * @param block - Tool call block.
 * @returns Absolute spill file path, or undefined when output was not spilled.
 */
export function spillPath(block: ToolCallBlock): string | undefined {
  if (!('kind' in block)) return undefined
  const output = resultText(block)
  if (output === null) return undefined

  const at = output.lastIndexOf(SPILL_MARK)
  if (at >= 0) {
    const rest = output.slice(at + SPILL_MARK.length)
    const end = rest.indexOf('. ')
    const path = (end < 0 ? rest.replace(/\)\s*$/, '') : rest.slice(0, end)).trim()
    if (/^(?:\/|[A-Za-z]:[\\/])/.test(path)) return path
  }

  const claudeAt = output.lastIndexOf(CLAUDE_SPILL_MARK)
  if (claudeAt >= 0) {
    const rest = output.slice(claudeAt + CLAUDE_SPILL_MARK.length)
    const end = rest.search(/[\]\r\n]/u)
    const path = (end < 0 ? rest : rest.slice(0, end)).trim()
    if (/^(?:\/|[A-Za-z]:[\\/])/.test(path)) return path
  }

  return undefined
}

/**
 * Extract the subagent reference name addressed by an agent delegation or messaging Tool call.
 * @param toolName - Wire tool name.
 * @param block - Tool call block.
 * @returns Non-empty subagent name/path, or undefined.
 */
export function subagentChild(toolName: string, block: ToolCallBlock): string | undefined {
  if (!('kind' in block) || block.isError) return undefined
  const parsed = parseArgs(block).args
  const argObj = isRecord(parsed) ? parsed : null

  if (toolName === 'subagent' || toolName === 'subagent_fork' || toolName === 'spawn_teammate') {
    const reference = metaOf(block)?.name ?? argObj?.name
    return typeof reference === 'string' && reference !== '' ? reference : undefined
  }
  if (
    toolName !== 'send_message'
    && toolName !== 'interrupt_agent'
    && toolName !== 'wait_agent'
    && toolName !== 'read_agent_result'
  ) {
    return undefined
  }
  const reference = argObj?.agent ?? argObj?.name
  return typeof reference === 'string' && reference !== '' ? reference : undefined
}

/**
 * Extract matched files and line numbers from `grep` or `glob` result metadata.
 * @param block - Tool call block.
 * @returns List of result files with deduplicated line jumps.
 */
export function searchFiles(block: ToolCallBlock): SearchFileItem[] {
  if (!('kind' in block) || block.isError) return []
  const meta = metaOf(block)
  if (meta?.shape === 'paths' && Array.isArray(meta.paths)) {
    return meta.paths
      .filter((path): path is string => typeof path === 'string')
      .map(path => ({ path }))
  }
  if (meta?.shape === 'matches' && Array.isArray(meta.files)) {
    const items: SearchFileItem[] = []
    for (const file of meta.files) {
      if (!isRecord(file) || typeof file.path !== 'string') continue
      const matches = Array.isArray(file.matches) ? file.matches : []
      const lineSet = new Set<number>()
      for (const match of matches) {
        if (isRecord(match) && typeof match.lineNumber === 'number' && Number.isInteger(match.lineNumber) && match.lineNumber > 0) {
          lineSet.add(match.lineNumber)
        }
      }
      const lines = [...lineSet]
      items.push({
        path: file.path,
        line: lines[0],
        lines,
        count: matches.length > 0 ? matches.length : undefined,
      })
    }
    return items
  }
  return []
}

/**
 * Extract `path:line` jump targets from settled LSP tool text output.
 * @param block - Tool call block.
 * @returns Deduplicated file list with sorted occurrence line numbers.
 */
export function lspLocations(block: ToolCallBlock): SearchFileItem[] {
  if (!('kind' in block) || block.isError) return []
  const output = resultText(block)
  if (output === null) return []
  const byFile = new Map<string, { path: string; line: number; lines: number[] }>()
  const pattern = new RegExp(
    [
      '(?:^|[\\s([{"\'])',
      '((?:\\/[A-Za-z0-9._-]+(?:\\/[A-Za-z0-9._-]+)*',
      '|[A-Za-z]:[\\\\/][A-Za-z0-9._\\\\/-]+',
      '|[A-Za-z0-9._-]+(?:\\/[A-Za-z0-9._-]+)+)',
      '\\.[A-Za-z0-9]{1,8}):(\\d+)(?::\\d+)?',
    ].join(''),
    'g',
  )
  for (const rawLine of output.split('\n')) {
    let match = pattern.exec(rawLine)
    while (match !== null) {
      const path = match[1]
      const line = Number(match[2])
      if (path !== undefined && Number.isInteger(line) && line > 0) {
        let entry = byFile.get(path)
        if (entry === undefined) {
          entry = { path, line, lines: [] }
          byFile.set(path, entry)
        }
        if (!entry.lines.includes(line)) entry.lines.push(line)
      }
      match = pattern.exec(rawLine)
    }
  }
  return [...byFile.values()].map(entry => ({
    path: entry.path,
    line: entry.line,
    lines: entry.lines,
    count: entry.lines.length,
  }))
}

/**
 * Extract validated HTTP(S) links from web search or fetch Tool results.
 * @param toolName - Wire tool name.
 * @param block - Tool call block.
 * @returns Validated web links.
 */
export function webLinks(toolName: string, block: ToolCallBlock): WebLinkItem[] {
  if (!('kind' in block) || block.isError) return []
  const meta = metaOf(block)
  if ((toolName === 'web_search' || toolName === 'grok_search' || toolName === 'openai_search') && Array.isArray(meta?.sources)) {
    const items: WebLinkItem[] = []
    for (const source of meta.sources) {
      if (!isRecord(source) || !isWebUrl(source.url)) continue
      items.push({
        url: source.url,
        title: typeof source.title === 'string' ? source.title : undefined,
      })
    }
    return items
  }
  if (toolName === 'web_fetch') {
    const parsed = parseArgs(block).args
    const argObj = isRecord(parsed) ? parsed : null
    const url = typeof meta?.url === 'string' ? meta.url : argObj?.url
    if (isWebUrl(url)) return [{ url }]
  }
  return []
}

/**
 * Extract the primary target path from a file-oriented Tool call.
 * @param toolName - Wire tool name.
 * @param block - Tool call block.
 * @returns Recorded file path, or empty string when unavailable.
 */
export function fileToolTargetPath(toolName: string, block: ToolCallBlock): string {
  if (toolName === 'apply_patch') {
    const { args } = parseArgs(block)
    const obj = isRecord(args) ? args : null
    const patch = nonEmptyText(obj?.input, fallbackArgText(block, ['input']))
    if (patch === undefined) return ''
    let target = ''
    for (const line of patch.split(/\r?\n/u)) {
      const header = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/u.exec(line)
      if (header?.[1] !== undefined) {
        target = header[1].trim()
        continue
      }
      const move = /^\*\*\* Move to:\s*(.+)$/u.exec(line)
      if (move?.[1] !== undefined && target !== '') {
        target = move[1].trim()
        break
      }
      if (target !== '') break
    }
    return target
  }

  if (!FILE_TARGET_TOOLS.has(toolName)) return ''
  const meta = metaOf(block)
  const piFile = isRecord(meta?.piFile) ? meta.piFile : null
  const fromMeta = nonEmptyText(piFile?.path, meta?.path)
  if (fromMeta !== undefined) return firstLine(fromMeta).trim()

  const { args } = parseArgs(block)
  const obj = isRecord(args) ? args : null
  const fromArgs = nonEmptyText(
    obj?.file_path, obj?.path, obj?.Path, obj?.AbsolutePath, obj?.filePath, obj?.target_file, obj?.TargetFile, obj?.dir, obj?.directory,
    fallbackArgText(block, ['file_path', 'path', 'Path', 'AbsolutePath', 'filePath']),
  )
  return fromArgs !== undefined ? firstLine(fromArgs).trim() : ''
}

/**
 * Extract modified files from settled `edit`, `write`, or `apply_patch` calls.
 * @param toolName - Wire tool name.
 * @param block - Tool call block.
 * @returns Unique edited file entries in patch order.
 */
export function editedFiles(toolName: string, block: ToolCallBlock): EditedFileItem[] {
  if (!('kind' in block) || block.isError) return []
  if (toolName === 'edit' || toolName === 'write') {
    const metaPath = metaOf(block)?.path
    if (typeof metaPath === 'string' && metaPath.trim() !== '') {
      return [{ path: firstLine(metaPath).trim() }]
    }
    const { args } = parseArgs(block)
    const obj = isRecord(args) ? args : null
    const rawPath = nonEmptyText(
      obj?.file_path, obj?.path, obj?.Path, obj?.filePath, obj?.target_file, obj?.TargetFile, obj?.AbsolutePath,
      fallbackArgText(block, ['file_path', 'path', 'Path', 'filePath']),
    )
    return rawPath !== undefined ? [{ path: firstLine(rawPath).trim() }] : []
  }

  if (toolName === 'apply_patch') {
    const { args } = parseArgs(block)
    const obj = isRecord(args) ? args : null
    const patch = nonEmptyText(obj?.input, fallbackArgText(block, ['input']))
    if (patch === undefined) return []
    const targets: EditedFileItem[] = []
    for (const line of patch.split(/\r?\n/u)) {
      const header = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/u.exec(line)
      if (header?.[1] !== undefined) {
        const path = header[1].trim()
        if (path !== '') targets.push({ path })
        continue
      }
      const move = /^\*\*\* Move to:\s*(.+)$/u.exec(line)
      if (move?.[1] !== undefined && targets.length > 0) {
        const nextPath = move[1].trim()
        if (nextPath !== '') targets[targets.length - 1] = { path: nextPath }
      }
    }
    const seen = new Set<string>()
    const unique: EditedFileItem[] = []
    for (const item of targets) {
      const norm = item.path.replace(/\\/g, '/')
      if (seen.has(norm)) continue
      seen.add(norm)
      unique.push(item)
    }
    return unique
  }
  return []
}

/**
 * Compute a repository-relative path when `absPath` lies under `root`.
 * @param absPath - Absolute file path.
 * @param root - Git checkout root path.
 * @returns Relative POSIX path inside the repository, or null when outside.
 */
export function repoRelativePath(absPath: string, root: string): string | null {
  if (absPath === '' || root === '') return null
  const normPath = absPath.replace(/\\/g, '/')
  const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
  if (normRoot === '') return null
  const prefix = `${normRoot}/`
  if (normPath.startsWith(prefix)) {
    const rel = normPath.slice(prefix.length)
    return rel !== '' ? rel : null
  }
  if (/^[A-Za-z]:\//.test(normRoot) && normPath.toLowerCase().startsWith(prefix.toLowerCase())) {
    const rel = normPath.slice(prefix.length)
    return rel !== '' ? rel : null
  }
  return null
}

/**
 * Parse a `dsh-resource://file/...` tab URI back into its session id and path.
 * @param address - Candidate resource URI.
 * @returns Parsed file location, or null when not a file resource address.
 */
export function parseFileResourcePath(address: unknown): ParsedFileResource | null {
  if (typeof address !== 'string' || !address.startsWith('dsh-resource://file/')) return null
  try {
    const end = address.search(/[?#]/)
    let query = ''
    if (end !== -1 && address[end] === '?') {
      const hashIdx = address.indexOf('#', end)
      query = address.slice(end + 1, hashIdx === -1 ? undefined : hashIdx)
    }
    const hostId = query !== '' ? new URLSearchParams(query).get('host') ?? undefined : undefined
    const body = address.slice('dsh-resource://file/'.length, end === -1 ? undefined : end)
    const [scope, ...rest] = body.split('/')
    if (scope === 'session') {
      const [id, ...segments] = rest
      if (id === undefined || id === '' || segments.length === 0) return null
      const decoded = segments.map(decodeURIComponent)
      const firstSeg = decoded[0] ?? ''
      const joined = decoded.join('/')
      const isRooted = /^[A-Za-z]:/.test(firstSeg)
        || joined.startsWith('/')
        || /^dshfs:\/\/(?:fs|ro|run)(?:\/|$)/.test(joined)
        || joined === '~'
        || joined.startsWith('~/')
      const path = isRooted ? joined : `/${joined}`
      return { sessionId: decodeURIComponent(id), path, hostId }
    }
    if (scope === 'absolute') {
      const unc = rest[0] === '' && rest.length > 1
      const segments = (unc ? rest.slice(1) : rest).map(decodeURIComponent)
      const firstSeg = segments[0]
      if (segments.length === 0 || firstSeg === undefined || firstSeg === '') return null
      let path: string
      if (unc) path = `//${segments.join('/')}`
      else if (/^[A-Za-z]:$/.test(firstSeg)) path = segments.join('/')
      else path = `/${segments.join('/')}`
      return { sessionId: undefined, path, hostId }
    }
  } catch (error: unknown) {
    void error
  }
  return null
}

/**
 * Filter an untrusted diff array down to valid {@link DiffHunk} records.
 * @param list - Candidate diff list from JSON metadata.
 * @returns Validated diff hunks.
 */
export function validDiffs(list: unknown): DiffHunk[] {
  if (!Array.isArray(list)) return []
  const out: DiffHunk[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    if (typeof item.path !== 'string' || typeof item.newText !== 'string') continue
    if (item.oldText !== null && item.oldText !== undefined && typeof item.oldText !== 'string') continue
    out.push({
      path: item.path,
      oldText: typeof item.oldText === 'string' ? item.oldText : null,
      newText: item.newText,
    })
  }
  return out
}

/**
 * Reconstruct proposed diff hunks from a failed `edit` call's arguments.
 * @param toolName - Wire tool name.
 * @param args - Parsed tool arguments.
 * @param cwd - Optional working directory.
 * @param home - Optional home directory.
 * @returns Proposed diff hunks, or null when not an edit payload.
 */
export function proposedEditDiffs(
  toolName: string,
  args: Record<string, unknown> | unknown[] | null,
  cwd?: string,
  home?: string,
): DiffHunk[] | null {
  if (toolName !== 'edit' || !isRecord(args)) return null
  const rawPath = nonEmptyText(args.file_path, args.path, args.Path, args.filePath, args.target_file)
  const path = rawPath !== undefined ? (displayPath(rawPath, cwd, home) || rawPath) : 'edit'
  const pairs: readonly (readonly [string, string])[] = [
    ['old_string', 'new_string'],
    ['oldText', 'newText'],
    ['old_str', 'new_str'],
  ]
  for (const [oldKey, newKey] of pairs) {
    const oldVal = args[oldKey]
    const newVal = args[newKey]
    if (typeof oldVal === 'string' && typeof newVal === 'string') {
      return [{ path, oldText: oldVal, newText: newVal }]
    }
  }
  if (Array.isArray(args.edits)) {
    const list: DiffHunk[] = []
    for (const entry of args.edits) {
      if (!isRecord(entry)) continue
      let oldText: string | null = null
      if (typeof entry.old_string === 'string') oldText = entry.old_string
      else if (typeof entry.oldText === 'string') oldText = entry.oldText
      else if (typeof entry.old_str === 'string') oldText = entry.old_str

      let newText: string | null = null
      if (typeof entry.new_string === 'string') newText = entry.new_string
      else if (typeof entry.newText === 'string') newText = entry.newText
      else if (typeof entry.new_str === 'string') newText = entry.new_str

      if (oldText !== null && newText !== null) {
        list.push({ path, oldText, newText })
      }
    }
    if (list.length > 0) return list
  }
  return null
}

/**
 * Resolve the conversation locale title key for a native Tool call.
 * @param toolName - Wire tool name.
 * @param args - Parsed tool arguments.
 * @returns Conversation locale key (`tool.title.*`).
 */
export function nativeToolTitleKey(toolName: string, args: Record<string, unknown> | unknown[] | null): string {
  const obj = isRecord(args) ? args : null
  if (toolName === 'lsp' && typeof obj?.operation === 'string' && Object.hasOwn(LSP_TITLE_KEYS, obj.operation)) {
    const key = LSP_TITLE_KEYS[obj.operation]
    if (key !== undefined) return key
  }
  if (toolName === 'cordis_inspect') {
    return obj?.query === undefined ? 'tool.title.inspectProviders' : 'tool.title.queryRuntime'
  }
  return NATIVE_TITLE_KEYS[toolName] ?? 'tool.title.generic'
}

/**
 * Return the trailing two path segments for compact quick-action chips.
 * @param path - Raw file path.
 * @returns Up to two trailing path segments.
 */
export function tailPath(path: string): string {
  const segments = path.replace(/\\/g, '/').split('/').filter(Boolean)
  return segments.slice(-2).join('/') || path
}

/**
 * Extract the host portion of a URL, falling back to the raw string.
 * @param url - URL string.
 * @returns Host string or original URL on parse failure.
 */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch (error: unknown) {
    void error
    return url
  }
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

function sessionFileAddress(sessionId: string, path: string, hostId?: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  const base = `dsh-resource://file/session/${encodeSegment(sessionId)}/${normalized.split('/').map(encodeSegment).join('/')}`
  return hostId !== undefined && hostId !== '' ? `${base}?host=${encodeURIComponent(hostId)}` : base
}

function joinCwd(cwd: string | undefined, rel: string): string {
  const rawBase = typeof cwd === 'string' ? cwd.replace(/\\/g, '/') : ''
  const stripped = rawBase.replace(/\/+$/, '')
  let base = stripped
  if (base === '' && rawBase.startsWith('/')) base = '/'
  if (base === '') return rel.replace(/^(?:\.\/)+/, '')
  const joined = base.endsWith('/') ? `${base}${rel}` : `${base}/${rel}`
  const prefixMatch = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/|\/)/.exec(joined)
  const prefix = prefixMatch?.[0] ?? ''
  const parts: string[] = []
  for (const segment of joined.slice(prefix.length).split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (parts.length > 0 && parts.at(-1) !== '..') parts.pop()
      else if (prefix === '') parts.push('..')
    } else {
      parts.push(segment)
    }
  }
  return `${prefix}${parts.join('/')}`
}

/**
 * Resolve a recorded file path against a Session working directory and optional home directory.
 * @param cwd - Session working directory.
 * @param path - Recorded relative, home-prefixed, absolute, or `dshfs://` path.
 * @param home - Optional host home directory.
 * @returns Normalized resolved path.
 */
export function resolveFilePathFor(cwd: string | undefined, path: string, home?: string): string {
  if (path === '') return ''
  const normalized = path.replace(/\\/g, '/')
  if (/^dshfs:\/\/(?:fs|ro|run)(?:\/|$)/.test(normalized)) return normalized
  if (normalized.startsWith('~/')) {
    return typeof home === 'string' && home !== '' ? joinCwd(home, normalized.slice(2)) : normalized
  }
  const absolute = normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')
  return absolute ? normalized : joinCwd(cwd, normalized)
}

/**
 * Build a `dsh-resource://file/session/...` address for opening a file in the right sidebar.
 * @param sessionId - Owning Session id.
 * @param cwd - Optional Session working directory.
 * @param path - File path to open.
 * @param hostId - Optional remote host id.
 * @returns Right-sidebar file resource URI.
 */
export function fileAddressFor(sessionId: string, cwd: string | undefined, path: string, hostId?: string): string {
  const resolved = resolveFilePathFor(cwd, path)
  const isDshFs = /^dshfs:\/\/(?:fs|ro|run)(?:\/|$)/.test(resolved)
  return sessionFileAddress(sessionId, resolved, isDshFs ? undefined : hostId)
}
