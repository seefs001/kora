/**
 * Synchronous DSH-FS validation and post-commit notification guard for host local filesystem writes.
 *
 * Ensures non-`pi-tools` writes through `ctx.fs` (`LocalFileSystem` and its subclass
 * `SandboxedFileSystem`) cannot bypass `ctx.dshFs` or mounted plugin bus `validateWrite` /
 * `commitWrite` contracts, raising an {@link FsError} containing the canonical single-line
 * `DSH_FS_ERROR <json>` envelope on rejection.
 *
 * @module @deepseek-ai/dsh-fs-local/dsh-fs-guard
 */

import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FsEditRequest } from '@deepseek-ai/dsh-fs'
import { applyHunks, type PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const BUS_KEY = Symbol.for('dsh-plugins.dsh-fs.bus.v1')
const DSH_FS_ERROR_PREFIX = 'DSH_FS_ERROR '

interface HostDshFsRoots {
  readonly fsRoot: string
  readonly roRoot: string
  readonly runRoot: string
}

interface HostDshFsValidationOutcome {
  readonly ok: boolean
  readonly code?: string
  readonly message?: string
  readonly allowed?: readonly string[]
  readonly latestRev?: number
}

interface HostDshFsLike {
  readonly roots: HostDshFsRoots
  validateWrite(uri: string, content: string, expectedRev?: number): HostDshFsValidationOutcome
  recordCommit?(uri: string): { readonly committedRev: number } | undefined
}

interface BusValidationResult {
  readonly ok?: boolean
  readonly error?: Record<string, unknown>
  readonly normalizedText?: string
  readonly canonicalPath?: string
  readonly receipt?: Record<string, unknown>
}

interface BusCommitResult {
  readonly ok?: boolean
  readonly code?: string
  readonly error?: string | Record<string, unknown>
  readonly currentRev?: number
  readonly receipt?: Record<string, unknown>
}

interface DshFsBusLike {
  validateWrite(input: {
    readonly path: string
    readonly canonicalPath: string
    readonly beforeText?: string
    readonly afterText: string
  }): Promise<BusValidationResult | undefined> | BusValidationResult | undefined
  commitWrite(input: {
    readonly path: string
    readonly canonicalPath: string
    readonly beforeText?: string
    readonly afterText: string
    readonly validation?: BusValidationResult
  }): Promise<BusCommitResult | undefined> | BusCommitResult | undefined
  resolveHandler?(canonicalPath: string): unknown
}

/** Pre-validated mutation context carried from pre-write guard to post-write commit hook. */
export interface DshFsPreparedMutation {
  readonly uri: string | undefined
  readonly hostDshFs: HostDshFsLike | undefined
  readonly bus: DshFsBusLike | undefined
  readonly busGoverned: boolean
  readonly displayPath: string
  readonly beforeText: string | undefined
  readonly finalText: string
  readonly finalPath: string
  readonly validation: BusValidationResult | undefined
}

function getDshHomeDir(): string {
  const custom = typeof process.env['DSH_HOME'] === 'string' ? process.env['DSH_HOME'].trim() : ''
  return custom.length > 0 ? resolve(custom) : join(homedir(), '.dsh')
}

function isWithinDir(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function candidateRoots(root: string): readonly string[] {
  const resolved = resolve(root)
  if (!existsSync(resolved)) return [resolved]
  try {
    const real = realpathSync(resolved)
    return real === resolved ? [resolved] : [real, resolved]
  } catch {
    return [resolved]
  }
}

function resolveDshFsUri(canonicalPath: string, roots: HostDshFsRoots): string | undefined {
  const areas: readonly (readonly ['fs' | 'ro' | 'run', string])[] = [
    ['fs', roots.fsRoot],
    ['ro', roots.roRoot],
    ['run', roots.runRoot],
  ]
  for (const [area, root] of areas) {
    for (const base of candidateRoots(root)) {
      if (!isWithinDir(base, canonicalPath)) continue
      const rel = relative(base, canonicalPath).split(sep).filter(Boolean).join('/')
      return rel.length > 0 ? `dshfs://${area}/${rel}` : `dshfs://${area}`
    }
  }
  return undefined
}

function isHostDshFs(candidate: unknown): candidate is HostDshFsLike {
  if (candidate === null || typeof candidate !== 'object') return false
  const record = candidate as Record<string, unknown>
  return (
    typeof record['validateWrite'] === 'function'
    && typeof record['handleRemoteRequest'] === 'function'
    && record['roots'] !== null
    && typeof record['roots'] === 'object'
  )
}

function isDshFsBus(candidate: unknown): candidate is DshFsBusLike {
  if (candidate === null || typeof candidate !== 'object') return false
  const record = candidate as Record<string, unknown>
  return (
    typeof record['validateWrite'] === 'function'
    && typeof record['commitWrite'] === 'function'
    && typeof record['subscribeChanges'] === 'function'
  )
}

function resolveGuards(ctx: Context): {
  readonly hostDshFs: HostDshFsLike | undefined
  readonly bus: DshFsBusLike | undefined
} {
  const maybeGet = (ctx as unknown as { get?: (key: string) => unknown }).get
  const rawDshFs = typeof maybeGet === 'function' ? maybeGet.call(ctx, 'dshFs') : undefined
  const rawBus = typeof maybeGet === 'function' ? maybeGet.call(ctx, 'dshFsBus') : undefined

  const hostDshFs = isHostDshFs(rawDshFs) ? rawDshFs : undefined
  const globalBus = (globalThis as Record<PropertyKey, unknown>)[BUS_KEY]
  const bus = isDshFsBus(rawBus)
    ? rawBus
    : (isDshFsBus(rawDshFs) ? rawDshFs : (isDshFsBus(globalBus) ? globalBus : undefined))

  return { hostDshFs, bus }
}

function isBusGovernedPath(canonicalPath: string, bus: DshFsBusLike | undefined): boolean {
  if (bus === undefined) return false
  if (typeof bus.resolveHandler === 'function' && bus.resolveHandler(canonicalPath) !== undefined) {
    return true
  }
  const dshHome = getDshHomeDir()
  for (const base of candidateRoots(dshHome)) {
    if (
      isWithinDir(join(base, 'fs'), canonicalPath)
      || isWithinDir(join(base, 'ro'), canonicalPath)
      || isWithinDir(join(base, 'run'), canonicalPath)
    ) {
      return true
    }
  }
  return false
}

function throwDshFsError(envelope: Readonly<Record<string, unknown>>, forbidden: boolean): never {
  const payload: Record<string, unknown> = { ok: false, ...envelope }
  const code = typeof payload['code'] === 'string' ? payload['code'] : 'validation_error'
  const detail = typeof payload['hint'] === 'string'
    ? payload['hint']
    : (typeof payload['message'] === 'string' ? payload['message'] : 'Write rejected')
  const message = `DSH-FS validation failed (${code}): ${detail}\n${DSH_FS_ERROR_PREFIX}${JSON.stringify(payload)}`
  throw new FsError(message, forbidden ? 'FS_PERMISSION_DENIED' : 'FS_INVALID_ARGUMENT')
}

function isForbiddenCode(code: unknown): boolean {
  return code === 'DSH_FS_FORBIDDEN' || code === 'DSH_FS_READ_ONLY' || code === 'read_only_path'
}

/**
 * Cheap synchronous check determining whether `canonicalPath` falls under either
 * host `ctx.dshFs` roots or any mounted DSH-FS plugin bus area.
 */
export function hasDshFsGovernance(ctx: Context, canonicalPath: string): boolean {
  const { hostDshFs, bus } = resolveGuards(ctx)
  if (hostDshFs !== undefined && resolveDshFsUri(canonicalPath, hostDshFs.roots) !== undefined) {
    return true
  }
  return isBusGovernedPath(canonicalPath, bus)
}

/**
 * Best-effort read of existing UTF-8 file text before mutation for validation context.
 */
export async function readOptionalBeforeText(canonicalPath: string): Promise<string | undefined> {
  try {
    return await readFile(canonicalPath, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Reject mutations (such as delete or early edit/patch checks) targeting read-only or protected
 * DSH-FS paths (`dshfs://ro/*`, `<run>/<session>/view/*`, `_SCHEMA.md`, `*.error.json`, read-only mounts).
 */
export async function assertDshFsNotReadOnly(
  ctx: Context,
  canonicalPath: string,
  displayPath: string,
): Promise<void> {
  const { hostDshFs, bus } = resolveGuards(ctx)
  if (hostDshFs !== undefined) {
    const uri = resolveDshFsUri(canonicalPath, hostDshFs.roots)
    if (uri !== undefined) {
      const outcome = hostDshFs.validateWrite(uri, '')
      if (!outcome.ok && isForbiddenCode(outcome.code)) {
        throwDshFsError(outcome as unknown as Record<string, unknown>, true)
      }
    }
  }
  if (bus !== undefined && isBusGovernedPath(canonicalPath, bus)) {
    const validation = await bus.validateWrite({
      path: displayPath,
      canonicalPath,
      afterText: '',
    })
    if (validation !== undefined && validation.ok === false) {
      const err = validation.error ?? { code: 'validation_error', path: canonicalPath }
      if (isForbiddenCode(err['code'])) {
        throwDshFsError(err, true)
      }
    }
  }
}

/**
 * Validate a proposed DSH-FS text write against both host `ctx.dshFs` and mounted plugin bus
 * validators before atomic publication. Returns `undefined` when the path is not governed.
 */
export async function prepareDshFsMutation(input: {
  readonly ctx: Context
  readonly canonicalPath: string
  readonly displayPath: string
  readonly beforeText: string | undefined
  readonly afterText: string
}): Promise<DshFsPreparedMutation | undefined> {
  const { ctx, canonicalPath, displayPath, beforeText, afterText } = input
  const { hostDshFs, bus } = resolveGuards(ctx)
  const uri = hostDshFs !== undefined ? resolveDshFsUri(canonicalPath, hostDshFs.roots) : undefined
  const busGoverned = isBusGovernedPath(canonicalPath, bus)
  if (uri === undefined && !busGoverned) return undefined

  let finalText = afterText
  let finalPath = canonicalPath
  let validation: BusValidationResult | undefined

  if (hostDshFs !== undefined && uri !== undefined) {
    const outcome = hostDshFs.validateWrite(uri, finalText)
    if (!outcome.ok) {
      throwDshFsError(outcome as unknown as Record<string, unknown>, isForbiddenCode(outcome.code))
    }
  }

  if (bus !== undefined && busGoverned) {
    validation = await bus.validateWrite({
      path: displayPath,
      canonicalPath,
      ...(beforeText !== undefined ? { beforeText } : {}),
      afterText: finalText,
    })
    if (validation !== undefined && validation.ok === false) {
      const err = validation.error ?? { code: 'validation_error', path: canonicalPath }
      throwDshFsError(err, isForbiddenCode(err['code']))
    }
    if (typeof validation?.normalizedText === 'string') {
      finalText = validation.normalizedText
    }
    if (typeof validation?.canonicalPath === 'string' && validation.canonicalPath.length > 0) {
      finalPath = validation.canonicalPath
    }
  }

  return {
    uri,
    hostDshFs,
    bus,
    busGoverned,
    displayPath,
    beforeText,
    finalText,
    finalPath,
    validation,
  }
}

/**
 * Run post-write commit notifications on the plugin bus and host `ctx.dshFs` after atomic publication.
 */
export async function finalizeDshFsMutation(prepared: DshFsPreparedMutation | undefined): Promise<void> {
  if (prepared === undefined) return
  if (prepared.bus !== undefined && prepared.busGoverned) {
    const committed = await prepared.bus.commitWrite({
      path: prepared.displayPath,
      canonicalPath: prepared.finalPath,
      ...(prepared.beforeText !== undefined ? { beforeText: prepared.beforeText } : {}),
      afterText: prepared.finalText,
      ...(prepared.validation !== undefined ? { validation: prepared.validation } : {}),
    })
    if (committed !== undefined && committed.ok === false) {
      const errObj = typeof committed.error === 'string'
        ? { hint: committed.error }
        : (committed.error ?? {})
      const currentRev = (errObj as Record<string, unknown>)['currentRev'] ?? committed.currentRev
      throwDshFsError({
        path: prepared.finalPath,
        code: committed.code ?? (currentRev === undefined ? 'commit_rejected' : 'rev_conflict'),
        ...errObj,
        ...(currentRev !== undefined ? { currentRev } : {}),
      }, false)
    }
  }
  if (prepared.hostDshFs !== undefined && prepared.uri !== undefined) {
    prepared.hostDshFs.recordCommit?.(prepared.uri)
  }
}

/**
 * Preview the resulting file text for a literal {@link FsEditRequest} without modifying disk,
 * matching `@deepseek-ai/dsh-util-file-operations` LF/CRLF handling. Returns `undefined` when
 * the edit does not cleanly match so the underlying provider can report `FS_EDIT_NOT_FOUND`
 * or `FS_AMBIGUOUS_EDIT`.
 */
export function previewLiteralEdit(beforeRaw: string, edit: FsEditRequest): string | undefined {
  if (edit.oldString.length === 0) return undefined
  const crlf = beforeRaw.includes('\r\n')
  const lfContent = beforeRaw.replaceAll('\r\n', '\n')
  const oldLf = edit.oldString.replaceAll('\r\n', '\n')
  const newLf = edit.newString.replaceAll('\r\n', '\n')
  const firstIdx = lfContent.indexOf(oldLf)
  if (firstIdx < 0) return undefined
  let afterLf: string
  if (edit.replaceAll) {
    afterLf = lfContent.split(oldLf).join(newLf)
  } else {
    if (lfContent.indexOf(oldLf, firstIdx + oldLf.length) >= 0) return undefined
    afterLf = `${lfContent.slice(0, firstIdx)}${newLf}${lfContent.slice(firstIdx + oldLf.length)}`
  }
  return crlf ? afterLf.replaceAll('\n', '\r\n') : afterLf
}

/**
 * Preview the resulting file text for {@link PatchHunk} application without modifying disk.
 * Returns `undefined` when hunks do not apply so the underlying provider can report `FS_PATCH_MISMATCH`.
 */
export function previewPatchHunks(beforeRaw: string, hunks: readonly PatchHunk[]): string | undefined {
  if (hunks.length === 0) return beforeRaw
  const crlf = beforeRaw.includes('\r\n')
  const lfContent = beforeRaw.replaceAll('\r\n', '\n')
  const result = applyHunks(lfContent, hunks)
  if (!result.ok) return undefined
  return crlf ? result.after.replaceAll('\n', '\r\n') : result.after
}
