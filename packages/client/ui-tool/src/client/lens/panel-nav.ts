/** Native DSH-FS path routing and layout panel navigation for Tool Lens actions. */
import type { ComponentType } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  IconBranchOutlineRegular,
  IconChecklistOutlineRegular,
  IconCordisPluginOutlineRegular,
  IconEditOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconGoalOutlineRegular,
  IconHubOutlineRegular,
  IconUsersOutlineRegular,
  type IconProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LensTranslate } from './extractors.ts'
import { isWebUrl, openExternalUrl } from './extractors.ts'
import type { ToolLensKey } from './locales.ts'
import type { DshFsCommit, DshPanelKind, DshPanelTarget, ResolvedPanelAction } from './types.ts'

interface PanelNavSpec {
  readonly Icon: ComponentType<IconProps>
  readonly slot: string
  readonly needLayout: boolean
  readonly labelKey: ToolLensKey
  readonly titleKey: ToolLensKey
  readonly payload: (target: DshPanelTarget, sessionId?: string) => Record<string, unknown> | null
}

interface GithubPanelSpec {
  readonly Icon: ComponentType<IconProps>
  readonly labelKey: ToolLensKey
  readonly titleKey: ToolLensKey
}

/** Union of host-panel navigation specs and the external GitHub spec. */
export type PanelSpecEntry = PanelNavSpec | GithubPanelSpec

const SIDEBAR_PANELLIST_SLOT = 'sidebar.panellist'

function makePanelSpec(
  Icon: ComponentType<IconProps>,
  labelKey: ToolLensKey,
  titleKey: ToolLensKey,
  payload: (target: DshPanelTarget, sessionId?: string) => Record<string, unknown> | null,
  slot = SIDEBAR_PANELLIST_SLOT,
  needLayout = true,
): PanelNavSpec {
  return { Icon, slot, needLayout, labelKey, titleKey, payload }
}

/** Specification table for every DSH panel kind and GitHub link recognized by Tool Lens. */
export const PANEL_SPECS: Readonly<Record<DshPanelKind, PanelSpecEntry>> = {
  board: makePanelSpec(
    IconChecklistOutlineRegular,
    'lens.openBoard',
    'lens.openBoardTitle',
    (target, sessionId) => ({
      ...(target.uid !== undefined ? { uid: target.uid } : {}),
      ...(target.taskId !== undefined ? { taskId: target.taskId } : {}),
      ...(target.routineId !== undefined ? { routineId: target.routineId, layout: 'routines' } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
    }),
  ),
  cos: makePanelSpec(
    IconGoalOutlineRegular,
    'lens.openCos',
    'lens.openCosTitle',
    target => ({
      ...(target.deskId !== undefined ? { deskId: target.deskId } : {}),
      ...(target.tab !== undefined ? { tab: target.tab } : {}),
      ...(target.wikiPage !== undefined ? { wikiPage: target.wikiPage } : {}),
    }),
  ),
  roles: makePanelSpec(
    IconUsersOutlineRegular,
    'lens.openRole',
    'lens.openRoleTitle',
    target => ({
      ...(target.roleId !== undefined ? { roleId: target.roleId } : {}),
      ...(target.skill !== undefined ? { skill: target.skill, tab: 'skills' } : {}),
    }),
  ),
  paseo: makePanelSpec(
    IconHubOutlineRegular,
    'lens.openPaseo',
    'lens.openPaseoTitle',
    target => ({
      tab: 'api',
      ...(target.trigger !== undefined ? { trigger: target.trigger } : {}),
    }),
  ),
  snippets: makePanelSpec(
    IconEditOutlineRegular,
    'lens.openSnippet',
    'lens.openSnippetTitle',
    (target, sessionId) => ({
      ...(target.snippetId !== undefined ? { snippetId: target.snippetId } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
    }),
    'conversation.input.left',
    false,
  ),
  'session-groups': makePanelSpec(
    IconFolderOpenOutlineRegular,
    'lens.openGroups',
    'lens.openGroupsTitle',
    () => null,
  ),
  acp: makePanelSpec(
    IconCordisPluginOutlineRegular,
    'lens.openAcp',
    'lens.openAcpTitle',
    () => null,
  ),
  github: {
    Icon: IconBranchOutlineRegular,
    labelKey: 'lens.openGithub',
    titleKey: 'lens.openGithubTitle',
  },
}

function isPanelNavSpec(spec: PanelSpecEntry): spec is PanelNavSpec {
  return 'slot' in spec
}

function lastMatchingCommit(
  commits: readonly DshFsCommit[],
  predicate: (commit: DshFsCommit) => boolean,
): DshFsCommit | null {
  for (let i = commits.length - 1; i >= 0; i -= 1) {
    const item = commits[i]
    if (item !== undefined && predicate(item)) return item
  }
  return null
}

function nonEmpty(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : ''
}

function cleanId(segment: string, disallowNew = true): string {
  if (segment === '' || segment.startsWith('_')) return ''
  if (disallowNew && segment.startsWith('new-')) return ''
  if (segment.endsWith('.conflict') || segment.endsWith('.conflict.md') || segment.endsWith('.error.json')) return ''
  return segment
}

/**
 * Map a read-only DSH-FS GitHub path (`~/.dsh/ro/github/...` or `dshfs://ro/github/...`) to a GitHub HTTPS URL.
 * @param norm - Forward-slash normalized path.
 * @param t - Optional translator for localized GitHub section labels.
 * @returns GitHub target descriptor, or null when the path is invalid or unmapped.
 */
export function githubDshFsTarget(norm: string, t?: LensTranslate): DshPanelTarget | null {
  const match = /(?:^|\/)\.dsh\/ro\/github\/(.+?)\/*$/.exec(norm) ?? /^dshfs:\/\/ro\/github\/(.+?)\/*$/.exec(norm)
  const captured = match?.[1]
  if (captured === undefined) return null

  const segs = captured.split('/')
  if (segs.length < 3 || segs.some(seg => seg === '' || seg === '.' || seg === '..') || segs.at(-1) === '_SCHEMA.md') {
    return null
  }
  const [host, owner, repo, ...rest] = segs
  if (host === undefined || owner === undefined || repo === undefined) return null
  if (
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?$/i.test(host)
    || host.includes('..')
    || !/^[a-z0-9][a-z0-9._-]*$/i.test(owner)
    || owner.includes('..')
  ) {
    return null
  }

  const enc = encodeURIComponent
  const len = rest.length
  const [sec, a, b, c] = rest
  let suffix = ''
  let targetLabel = ''

  if (len === 0 && repo === '_repos.json') {
    targetLabel = owner
  } else {
    if (
      !/^[a-z0-9._-]+$/i.test(repo)
      || repo.startsWith('_')
      || repo.includes('..')
      || /\.(?:error\.json|conflict\.md)$/.test(repo)
    ) {
      return null
    }
    const pre = `/${enc(repo)}`
    const isPositiveDigits = (val: string | undefined): val is string => val !== undefined && /^[1-9]\d*$/.test(val)

    if (len === 0 || (len === 1 && (sec === 'overview.json' || sec === 'index.json'))) {
      suffix = pre
      targetLabel = `${owner}/${repo}`
    } else if (sec === 'prs') {
      if (len === 1 || (len === 2 && a === '_open.json')) {
        suffix = `${pre}/pulls`
        targetLabel = t !== undefined ? t('githubFetch.prs') : ''
      } else if (isPositiveDigits(a)) {
        const prNum = Number(a)
        const prBase = t !== undefined ? t('githubFetch.prNumber', { n: prNum }) : `#${a}`
        if (len === 2 || (len === 3 && b === 'detail.md')) {
          suffix = `${pre}/pull/${a}`
          targetLabel = prBase
        } else if (len === 3 && b === 'diff.patch') {
          suffix = `${pre}/pull/${a}/files`
          targetLabel = t !== undefined ? `${prBase} ${t('githubFetch.diff')}` : prBase
        } else if (len === 3 && b === 'reviews.md') {
          suffix = `${pre}/pull/${a}`
          targetLabel = t !== undefined ? `${prBase} ${t('githubFetch.reviews')}` : prBase
        } else if (len === 3 && b === 'checks.json') {
          suffix = `${pre}/pull/${a}/checks`
          targetLabel = t !== undefined ? `${prBase} ${t('githubFetch.checks')}` : prBase
        } else if (len === 4 && b === 'logs' && c !== undefined && /^[A-Za-z0-9][A-Za-z0-9_-]*\.log$/.test(c)) {
          suffix = `${pre}/actions/jobs/${enc(c.slice(0, -4))}`
          targetLabel = t !== undefined ? `${prBase} ${t('githubFetch.log')}` : prBase
        }
      }
    } else if (sec === 'issues') {
      if (len === 1 || (len === 2 && a === '_open.json')) {
        suffix = `${pre}/issues`
        targetLabel = t !== undefined ? t('githubFetch.issues') : ''
      } else if (isPositiveDigits(a) && (len === 2 || (len === 3 && b === 'detail.md'))) {
        suffix = `${pre}/issues/${a}`
        targetLabel = t !== undefined ? t('githubFetch.issueNumber', { n: Number(a) }) : `#${a}`
      }
    } else if (sec === 'releases') {
      if (len === 1 || (len === 2 && a === '_index.json')) {
        suffix = `${pre}/releases`
        targetLabel = t !== undefined ? t('githubFetch.releases') : ''
      } else if (len === 2 && a !== undefined && a.endsWith('.md')) {
        let tag = a.slice(0, -3)
        try {
          tag = decodeURIComponent(tag)
        } catch (error: unknown) {
          void error
        }
        if (tag !== '' && tag !== '.' && tag !== '..' && !/(?:^|\/)\.\.(?:\/|$)/.test(tag)) {
          suffix = `${pre}/releases/tag/${enc(tag)}`
          targetLabel = tag
        }
      }
    } else if (sec === 'tree' && len >= 2 && a !== undefined) {
      let ref = ''
      try {
        ref = decodeURIComponent(a)
      } catch (error: unknown) {
        void error
      }
      const parts = ref.split('/')
      if (ref !== '' && !parts.some(part => part === '' || part === '.' || part === '..')) {
        const refPath = parts.map(enc).join('/')
        suffix = len === 2
          ? `${pre}/tree/${refPath}`
          : `${pre}/blob/${refPath}/${rest.slice(2).map(enc).join('/')}`
        targetLabel = `${repo}@${ref}`
      }
    }

    if (suffix === '') return null
  }

  const webUrl = `https://${host}/${enc(owner)}${suffix}`
  if (!URL.canParse(webUrl)) return null
  const parsed = new URL(webUrl)
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== host.replace(/:\d+$/, '').toLowerCase()) {
    return null
  }
  return {
    kind: 'github',
    webUrl,
    ...(targetLabel !== '' ? { label: targetLabel, title: `${targetLabel} · ${webUrl}` } : { title: webUrl }),
  }
}

/**
 * Resolve a host panel or GitHub target from a DSH-FS path and optional commit receipts.
 * @param rawPath - Recorded file path.
 * @param commits - Parsed `DSH_FS_COMMIT` entries from the same call.
 * @param t - Optional translator for localized GitHub section labels.
 * @returns Matching target descriptor, or null when the path does not belong to a known panel.
 */
export function dshPanelTarget(
  rawPath: unknown,
  commits: readonly DshFsCommit[] = [],
  t?: LensTranslate,
): DshPanelTarget | null {
  if (typeof rawPath !== 'string' || rawPath === '') return null
  const norm = rawPath.replace(/\\/g, '/')
  const rel = /(?:^|\/)\.dsh\/(.+)$/.exec(norm)?.[1] ?? /^dshfs:\/\/((?:fs|ro|run)(?:\/.*)?)$/.exec(norm)?.[1] ?? ''

  if (/^fs\/board\/chief-of-staff(?:\/|$)/.test(rel)) {
    const cm = /^fs\/board\/chief-of-staff\/desks\/([^/]+)(?:\/wiki\/(.+\.md))?/.exec(rel)
    const deskId = cleanId(cm?.[1] ?? '', false)
    const wikiPage = cm?.[2] ?? ''
    return {
      kind: 'cos',
      panelId: 'chief-of-staff',
      ...(deskId !== '' ? { deskId } : {}),
      ...(wikiPage !== '' ? { tab: 'wiki', wikiPage } : {}),
    }
  }

  if (/^fs\/board(?:\/|$)/.test(rel)) {
    const routineId = cleanId(/^fs\/board\/routines\/([^/]+?)\.md$/.exec(rel)?.[1] ?? '')
    const pathTaskId = cleanId(/^fs\/board\/tasks\/([^/]+?)(?:\.notes\.jsonl|\.md)$/.exec(rel)?.[1] ?? '')
    const commit = lastMatchingCommit(commits, item => nonEmpty(item.uid) !== '' || nonEmpty(item.id) !== '')
    const uid = nonEmpty(commit?.uid)
    const taskId = nonEmpty(commit?.id) || pathTaskId
    return {
      kind: 'board',
      panelId: 'task-board',
      ...(taskId !== '' ? { taskId } : {}),
      ...(uid !== '' ? { uid } : {}),
      ...(routineId !== '' ? { routineId } : {}),
    }
  }

  if (/^ro\/board(?:\/|$)/.test(rel)) return { kind: 'board', panelId: 'task-board' }

  if (/^fs\/roles(?:\/|$)/.test(rel)) {
    const rm = /^fs\/roles\/([^/]+)(?:\/(?:ROLE\.md|skills\/([^/]+)\/SKILL\.md))?$/.exec(rel)
    const seg = rm?.[1] ?? ''
    const pathRoleId = seg === 'sessions' ? '' : cleanId(seg, false)
    const commit = lastMatchingCommit(commits, item => nonEmpty(item.roleId) !== '')
    const roleId = nonEmpty(commit?.roleId) || pathRoleId
    const skill = nonEmpty(commit?.skill) || (rm?.[2] ?? '')
    return {
      kind: 'roles',
      panelId: 'roles',
      ...(roleId !== '' ? { roleId } : {}),
      ...(skill !== '' ? { skill } : {}),
    }
  }

  if (/^fs\/snippets(?:\/|$)/.test(rel)) {
    const pathSnippetId = cleanId(/^fs\/snippets\/([^/]+)\.md$/.exec(rel)?.[1] ?? '', false)
    const commit = lastMatchingCommit(commits, item => nonEmpty(item.id) !== '' || nonEmpty(item.safeId) !== '')
    const snippetId = nonEmpty(commit?.id) || nonEmpty(commit?.safeId) || pathSnippetId
    return {
      kind: 'snippets',
      panelId: 'prompt-shortcut',
      ...(snippetId !== '' ? { snippetId } : {}),
    }
  }

  if (/^(?:fs|ro)\/paseo(?:\/|$)/.test(rel)) {
    const trigger = /^fs\/paseo\/triggers\/([^/]+)\.ya?ml$/.exec(rel)?.[1] ?? ''
    return {
      kind: 'paseo',
      panelId: 'paseo-hub',
      ...(trigger !== '' ? { trigger } : {}),
    }
  }

  if (/^fs\/prefs\/session-groups\.ya?ml$/.test(rel)) {
    return { kind: 'session-groups', panelId: 'session-groups' }
  }

  if (/^(?:ro\/acp|run\/[^/]+\/view\/agents)(?:\/|$)/.test(rel)) {
    return { kind: 'acp', panelId: 'acp-workbench' }
  }

  return githubDshFsTarget(norm, t)
}

/**
 * Test whether a slot currently has an entry with the given id or key.
 * @param ctx - Client context carrying the slot registry.
 * @param slotName - Slot name to inspect.
 * @param key - Target entry id or key.
 * @returns True when at least one registered entry matches `key`.
 */
export function hasSlotKey(ctx: ClientContext, slotName: string, key: string): boolean {
  const readEntries = ctx.slots.entries as (name: string) => readonly StoredEntry[]
  const entries = readEntries.call(ctx.slots, slotName)
  if (entries.length === 0) return false
  return entries.some(entry => (entry.options.id ?? entry.options.key) === key)
}

/**
 * Build an executable action for navigating to a DSH panel via `ctx.layout.navigatePanel` or opening GitHub.
 * @param ctx - Client context.
 * @param panelTarget - Parsed DSH panel or GitHub target.
 * @param options - Optional session id and translator for action labels.
 * @returns Executable action descriptor, or null when the target panel is not installed.
 */
export function resolvePanelAction(
  ctx: ClientContext,
  panelTarget: DshPanelTarget | null,
  options: { readonly sessionId?: string | undefined; readonly t?: LensTranslate | undefined } = {},
): ResolvedPanelAction | null {
  if (panelTarget === null) return null
  const spec = PANEL_SPECS[panelTarget.kind]
  const { sessionId, t } = options
  const iconKey = `tool-lens.panel.${panelTarget.kind}`

  if (panelTarget.kind === 'github' || !isPanelNavSpec(spec)) {
    const webUrl = isWebUrl(panelTarget.webUrl) ? panelTarget.webUrl : ''
    if (webUrl === '') return null
    const baseLabel = t !== undefined ? t(spec.labelKey) : spec.labelKey
    const actionLabel = panelTarget.label !== undefined && panelTarget.label !== '' ? panelTarget.label : baseLabel
    const baseTitle = t !== undefined ? t(spec.titleKey) : ''
    const actionTitle = baseTitle !== '' ? `${baseTitle} · ${webUrl}` : (panelTarget.title ?? webUrl)
    return {
      kind: panelTarget.kind,
      Icon: spec.Icon,
      iconKey,
      label: actionLabel,
      title: actionTitle,
      webUrl,
      run: () => { openExternalUrl(webUrl) },
    }
  }

  const panelId = panelTarget.panelId
  if (panelId === undefined || !hasSlotKey(ctx, spec.slot, panelId)) return null
  const layout = ctx.get('layout')
  if (spec.needLayout && layout === undefined) return null

  const actionLabel = t !== undefined ? t(spec.labelKey) : spec.labelKey
  const actionTitle = t !== undefined ? t(spec.titleKey) : spec.titleKey

  return {
    kind: panelTarget.kind,
    Icon: spec.Icon,
    iconKey,
    label: actionLabel,
    title: actionTitle,
    run: () => {
      const currentLayout = ctx.get('layout')
      if (currentLayout?.navigatePanel === undefined) return
      const params = spec.payload(panelTarget, sessionId)
      const navOptions = params !== null ? { params } : undefined
      void currentLayout.navigatePanel(panelId, navOptions).catch((error: unknown) => {
        console.error('[ui-tool/lens] panel navigation failed:', error)
      })
    },
  }
}
