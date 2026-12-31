/** Native `chatToolHighlights` contributions for DSH-FS commits and MCP memory/skill writes. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  ProcessHighlight,
  ProcessHighlightActionContext,
  ProcessHighlightIcon,
  ProcessHighlightInput,
} from '@deepseek-ai/dsh-client-ui-chat/client'
import {
  fileToolTargetPath,
  isRecord,
  parseArgs,
  parseDshFsCommits,
  toDshFsCommit,
} from './extractors.ts'
import { LENS_DICTIONARIES, type ToolLensKey } from './locales.ts'
import { dshPanelTarget, resolvePanelAction } from './panel-nav.ts'
import type { DshFsCommit, DshPanelKind, DshPanelTarget } from './types.ts'

interface CommitPanelMapping {
  readonly kind: DshPanelKind
  readonly panelId: string
  readonly field: 'taskId' | 'trigger' | 'roleId' | 'snippetId'
}

const COMMIT_PANELS: Readonly<Record<string, CommitPanelMapping>> = {
  task: { kind: 'board', panelId: 'task-board', field: 'taskId' },
  routine: { kind: 'board', panelId: 'task-board', field: 'taskId' },
  paseo: { kind: 'paseo', panelId: 'paseo-hub', field: 'trigger' },
  trigger: { kind: 'paseo', panelId: 'paseo-hub', field: 'trigger' },
  role: { kind: 'roles', panelId: 'roles', field: 'roleId' },
  snippet: { kind: 'snippets', panelId: 'prompt-shortcut', field: 'snippetId' },
}

interface HighlightKindMeta {
  readonly key: ToolLensKey
  readonly icon: ProcessHighlightIcon
}

const KIND_META: Readonly<Partial<Record<DshPanelKind, HighlightKindMeta>>> = {
  board: { key: 'highlight.board', icon: 'board' },
  roles: { key: 'highlight.roles', icon: 'edit' },
  snippets: { key: 'highlight.snippets', icon: 'edit' },
  paseo: { key: 'highlight.paseo', icon: 'sync' },
  cos: { key: 'highlight.cos', icon: 'edit' },
}

const MCP_MEM_WRITE_RE = /(?:^|__)(memory_(?:add|update|delete|supersede)|memory_evolves_revise|create_skill|propose_skill_improvement)$/

function isSettledOk(block: ProcessHighlightInput['block']): block is Extract<ProcessHighlightInput['block'], { kind: 'tool-result' }> {
  return 'kind' in block && !block.isError
}

function buildPanelFromCommit(commit: DshFsCommit): DshPanelTarget | null {
  if (commit.kind === undefined) return null
  const mapping = COMMIT_PANELS[commit.kind]
  if (mapping === undefined) return null
  const entityId = commit.identifier ?? commit.id ?? ''
  return {
    kind: mapping.kind,
    panelId: mapping.panelId,
    ...(entityId !== '' ? { [mapping.field]: entityId } : {}),
    ...(commit.uid !== undefined ? { uid: commit.uid } : {}),
  }
}

/**
 * Register Tool Lens highlight extractors directly on the native `chatToolHighlights` service.
 * @param ctx - Client context.
 */
export function registerLensHighlights(ctx: ClientContext): void {
  ctx.inject(['chatToolHighlights'], (scope) => {
    const registry = scope.chatToolHighlights

    const openTargetOrFile = (
      panel: DshPanelTarget | null,
      filePath: string | undefined,
      callId: string,
    ) => ({ sessionId, openFile, revealCall }: ProcessHighlightActionContext): void => {
      const action = panel !== null ? resolvePanelAction(ctx, panel, { sessionId }) : null
      if (action !== null) action.run()
      else if (filePath !== undefined && filePath !== '') openFile(filePath)
      else revealCall(callId)
    }

    const extractDshFs = ({ toolName, block, locale }: ProcessHighlightInput): ProcessHighlight | null => {
      if (!isSettledOk(block)) return null
      const dict = LENS_DICTIONARIES[locale]
      const rawPath = fileToolTargetPath(toolName, block)
      const meta = isRecord(block.meta) ? block.meta : null
      const metaCommit = isRecord(meta?.dshFsCommit) ? toDshFsCommit(meta.dshFsCommit) : null
      const commits: DshFsCommit[] = [
        ...parseDshFsCommits(block),
        ...(metaCommit !== null ? [metaCommit] : []),
      ]
      const commit = commits.at(-1)
      let panel = rawPath !== '' ? dshPanelTarget(rawPath, commits) : null
      if (panel === null && commit !== undefined) {
        panel = buildPanelFromCommit(commit)
      }
      if (panel === null) return null

      const kindMeta = KIND_META[panel.kind]
      const entityId = panel.taskId
        ?? panel.routineId
        ?? panel.roleId
        ?? panel.snippetId
        ?? panel.trigger
        ?? panel.deskId
        ?? panel.label
        ?? ''
      const prefix = kindMeta !== undefined ? dict[kindMeta.key] : ''
      const base = [prefix, entityId].filter(Boolean).join(' ')
      if (base === '') return null

      const rev = commit?.version ?? commit?.rev
      const versionSuffix = typeof rev === 'number' && Number.isInteger(rev) ? ` · v${String(rev)}` : ''
      let filePath: string | undefined
      if (typeof commit?.canonicalPath === 'string' && commit.canonicalPath !== '') {
        filePath = commit.canonicalPath
      } else if (rawPath !== '') {
        filePath = rawPath
      }
      const dedupeTarget = commit?.identifier ?? commit?.id ?? (entityId !== '' ? entityId : undefined) ?? filePath ?? block.callId

      return {
        id: `tl:dshfs:${block.callId}`,
        dedupeKey: `dshfs:${dedupeTarget}`,
        priority: 1,
        tone: 'accent',
        icon: kindMeta !== undefined ? kindMeta.icon : 'edit',
        label: `${base}${versionSuffix}`,
        detail: commit?.title ?? filePath,
        callId: block.callId,
        filePath,
        onActivate: openTargetOrFile(panel, filePath, block.callId),
      }
    }

    const extractMcpMemoryWrite = ({ toolName, block, locale }: ProcessHighlightInput): ProcessHighlight | null => {
      if (!isSettledOk(block)) return null
      const match = MCP_MEM_WRITE_RE.exec(toolName)
      const op = match?.[1]
      if (op === undefined) return null

      const dict = LENS_DICTIONARIES[locale]
      const parsed = parseArgs(block).args
      const args = isRecord(parsed) ? parsed : null
      const subjectCandidates = [args?.title, args?.name, args?.skill_name, args?.memory_id]
      let subject = ''
      for (const candidate of subjectCandidates) {
        if (typeof candidate === 'string' && candidate.trim() !== '') {
          subject = candidate.trim()
          break
        }
      }

      const isSkill = op === 'create_skill' || op === 'propose_skill_improvement'
      let verbKey: ToolLensKey
      if (isSkill) verbKey = 'highlight.skillSaved'
      else if (op === 'memory_delete') verbKey = 'highlight.memoryDeleted'
      else if (op === 'memory_add') verbKey = 'highlight.memorySaved'
      else verbKey = 'highlight.memoryUpdated'

      const verb = dict[verbKey]
      return {
        id: `tl:mem:${block.callId}`,
        dedupeKey: isSkill ? 'memory:skill' : 'memory:write',
        priority: 2,
        tone: 'neutral',
        icon: 'memory',
        label: subject !== '' ? `${verb} · ${subject}` : verb,
        detail: subject !== '' ? `${toolName} · ${subject}` : toolName,
        callId: block.callId,
      }
    }

    scope.effect(() => registry.register('write', extractDshFs), 'tool-lens: highlight write')
    scope.effect(() => registry.register('edit', extractDshFs), 'tool-lens: highlight edit')
    scope.effect(() => registry.register('*', extractMcpMemoryWrite), 'tool-lens: highlight *')
  })
}
