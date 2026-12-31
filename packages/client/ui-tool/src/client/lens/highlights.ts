/** Native `chatToolHighlights` contributions for plugin-contributed DSH-FS commits and MCP memory/skill writes. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  ProcessHighlight,
  ProcessHighlightActionContext,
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
import type { DshFsCommit, ToolLensResolvedTarget } from './types.ts'

const MCP_MEM_WRITE_RE = /(?:^|__)(memory_(?:add|update|delete|supersede)|memory_evolves_revise|create_skill|propose_skill_improvement)$/

function isSettledOk(block: ProcessHighlightInput['block']): block is Extract<ProcessHighlightInput['block'], { kind: 'tool-result' }> {
  return 'kind' in block && !block.isError
}

/**
 * Register Tool Lens highlight extractors directly on the native `chatToolHighlights` service.
 * @param ctx - Client context.
 */
export function registerLensHighlights(ctx: ClientContext): void {
  ctx.inject(['chatToolHighlights'], (scope) => {
    const registry = scope.chatToolHighlights

    const openTargetOrFile = (
      target: ToolLensResolvedTarget | null,
      filePath: string | undefined,
      callId: string,
    ) => ({ sessionId, openFile, revealCall }: ProcessHighlightActionContext): void => {
      const action = target !== null ? ctx.get('toolLens')?.resolveAction(target, { sessionId }) ?? null : null
      if (action !== null) action.run()
      else if (filePath !== undefined && filePath !== '') openFile(filePath)
      else revealCall(callId)
    }

    const extractDshFs = ({ toolName, block, locale }: ProcessHighlightInput): ProcessHighlight | null => {
      if (!isSettledOk(block)) return null
      const toolLens = ctx.get('toolLens')
      if (toolLens === undefined) return null
      const rawPath = fileToolTargetPath(toolName, block)
      const meta = isRecord(block.meta) ? block.meta : null
      const metaCommit = isRecord(meta?.dshFsCommit) ? toDshFsCommit(meta.dshFsCommit) : null
      const commits: DshFsCommit[] = [
        ...parseDshFsCommits(block),
        ...(metaCommit !== null ? [metaCommit] : []),
      ]
      const commit = commits.at(-1)
      let target = rawPath !== '' ? toolLens.resolvePathTarget(rawPath, commits, locale) : null
      if (target === null && commit !== undefined) {
        target = toolLens.resolveCommitTarget(commit, locale)
      }
      if (target === null) return null

      const entityId = target.entityId ?? ''
      const prefix = target.highlightLabel ?? target.label ?? ''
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
        icon: target.highlightIcon ?? 'edit',
        label: `${base}${versionSuffix}`,
        detail: commit?.title ?? filePath,
        callId: block.callId,
        filePath,
        onActivate: openTargetOrFile(target, filePath, block.callId),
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
    scope.effect(() => registry.register('*', extractMcpMemoryWrite), 'tool-lens: highlight mcp memory')
  })
}
