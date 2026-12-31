/**
 * Host-filesystem implementation of `ctx.fs`. Realpath-derived target identity makes aliases
 * share stale guards, and writes through a symlink update its target without replacing the link.
 * @module @deepseek-ai/dsh-fs-local
 */

import type { PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import { Context } from '@deepseek-ai/cordis'
import { constants as bufferConstants } from 'node:buffer'
import { once } from 'node:events'
import { watch } from 'chokidar'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { FileSystem, FsError, FsTargetKey, type FsVersion } from '@deepseek-ai/dsh-fs'
import type {
  FsDeleteOutcome,
  FsMoveOutcome,
  FsDirEntry,
  FsEditOutcome,
  FsEditRequest,
  FsInfo,
  FsPathInfo,
  FsTarget,
  FsWriteOptions,
  FsWriteBytesOutcome,
  FsWriteOutcome,
} from '@deepseek-ai/dsh-fs'
import {
  assertDshFsNotReadOnly,
  finalizeDshFsMutation,
  hasDshFsGovernance,
  prepareDshFsMutation,
  previewLiteralEdit,
  previewPatchHunks,
  readOptionalBeforeText,
} from './dsh-fs-guard.ts'
import { expandHomePrefix, localFileOperation, readByteWindow, streamWholeText } from './fsio.ts'
import { fileOperations, type FileOperationHooks, type SharedFileOperations } from '@deepseek-ai/dsh-util-file-operations'

export type { FileOperationHooks } from '@deepseek-ai/dsh-util-file-operations'
export { tryResolveDaemonFsRouter } from './daemon-dispatch.ts'
export type { DaemonFsRegistryLookup, RemoteDaemonFileRouter } from './daemon-dispatch.ts'

/** Configuration for the local filesystem backend. */
export interface Config {
  /** Base directory for relative paths. Defaults to `process.cwd()`. */
  cwd?: string
  /**
   * Exclusive UTF-8 byte limit on each overwrite-diff side, capped by the
   * runtime's safe allocation/decode maximum. Defaults to 10 MiB.
   */
  diffBasisMaxBytes?: number
}

type ResolvedConfig = Required<Config>
const DEFAULT_DIFF_BASIS_MAX_BYTES = 10 * 1024 * 1024
const MAX_DIFF_BASIS_BYTES = Math.min(
  bufferConstants.MAX_LENGTH,
  bufferConstants.MAX_STRING_LENGTH,
)

/**
 * The host-filesystem backend. Reads resolve relative paths from {@link Config.cwd}
 * (a resolution default, NOT a containment boundary — see the filesystem
 * capability-seam Agent Note); enforce
 * containment with a stricter backend or a `tools/execute` permission plugin.
 */
export class LocalFileSystem extends FileSystem {
  override async watch(target: FsTarget, changed: (error?: Error) => void, signal: AbortSignal): Promise<() => Promise<void>> {
    signal.throwIfAborted()
    const path = resolve(this.processPath(target))
    const directory = (await this.stat(target, signal))?.type === 'directory'
    signal.throwIfAborted()
    const root = directory ? path : dirname(path)
    const watcher = watch(root, {
      ignoreInitial: true, depth: 0,
      ignored: (entry, stats) => {
        if (!directory) return resolve(entry) !== root && resolve(entry) !== path
        // Chokidar opens a separate file watcher (kqueue FD on macOS) for every
        // unignored direct child file even at depth: 0. Ignore direct children
        // once stats are known and rely on the root directory watcher's raw
        // events below for direct-child create/modify/remove notifications.
        return stats !== undefined && resolve(entry) !== root
      },
    })
    watcher.on('all', (_event, entry) => {
      if (directory || resolve(entry) === path) changed()
    })
    if (directory) {
      watcher.on('raw', (_event, evPath, details) => {
        const watchedPath = typeof details === 'object' && details !== null && 'watchedPath' in details
          ? (details as { watchedPath?: unknown }).watchedPath
          : undefined
        if (typeof watchedPath !== 'string' || resolve(watchedPath) !== root) return
        if (typeof evPath === 'string' && (evPath.includes('/') || evPath.includes('\\'))) return
        changed()
      })
    }
    watcher.on('error', (error) => { changed(error instanceof Error ? error : new Error(String(error))) })
    try {
      await once(watcher, 'ready', { signal })
      return () => watcher.close()
    } catch (error) {
      await watcher.close()
      throw error
    }
  }

  static Config: z<Config> = z.object({
    cwd: z.string().default(process.cwd()),
    diffBasisMaxBytes: z.number().default(DEFAULT_DIFF_BASIS_MAX_BYTES),
  })

  /** Validated config (schemastery applied the defaults before construction). */
  readonly config: ResolvedConfig
  /** Native publication steps and test hooks passed to every file operation. */
  internals: FileOperationHooks = {}
  /** Per-targetKey tail promise: serializes mutating ops so the read→guard→write
   * window can't interleave, making concurrent writes/edits deterministically
   * ordered (one wins, the rest see the new version and reject as stale). */
  private locks = new Map<string, Promise<unknown>>()
  /** The shared file operations on this machine. */
  private readonly files: SharedFileOperations

  constructor(ctx: Context, config: Config) {
    super(ctx)
    const resolved = config as ResolvedConfig
    if (!Number.isSafeInteger(resolved.diffBasisMaxBytes)
      || resolved.diffBasisMaxBytes <= 0
      || resolved.diffBasisMaxBytes > MAX_DIFF_BASIS_BYTES) {
      throw new Error(`fs-local: diffBasisMaxBytes must be a positive safe integer no greater than ${MAX_DIFF_BASIS_BYTES}`)
    }
    this.config = resolved
    this.files = fileOperations((request, signal) => localFileOperation(request, signal, this.internals), {
      keyOf: real => real, pathOf: target => target.targetKey, cwd: resolved.cwd, expandPath: expandHomePrefix,
      basisMaxBytes: resolved.diffBasisMaxBytes,
    })
  }

  /** Run one mutation under the same lock ordering as multi-target operations. */
  private withLock<T>(targetKey: string, op: () => Promise<T>): Promise<T> {
    return this.withLocks([targetKey], op)
  }

  /** Acquire distinct keys in lexical order and release inner locks before outer locks. */
  private withLocks<T>(keys: string[], op: () => Promise<T>): Promise<T> {
    const ordered = [...new Set(keys)].sort()
    const acquire = async (index: number): Promise<T> => {
      const key = ordered[index]
      if (key === undefined) return op()
      const prior = this.locks.get(key) ?? Promise.resolve()
      const run = prior.then(() => acquire(index + 1))
      const tail = run.then(() => undefined, () => undefined)
      this.locks.set(key, tail)
      try {
        return await run
      } finally {
        if (this.locks.get(key) === tail) this.locks.delete(key)
      }
    }
    return acquire(0)
  }

  override resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget> {
    return this.files.resolve(path, opts)
  }

  override processPath(target: FsTarget): string {
    return String(target.targetKey)
  }

  override processPathFromHostPath(hostPath: string): string | undefined {
    return isAbsolute(hostPath) ? resolve(hostPath) : undefined
  }

  override fileUrl(target: FsTarget): string {
    return pathToFileURL(this.processPath(target)).href
  }

  override contains(parent: FsTarget, child: FsTarget): boolean {
    const path = relative(this.processPath(parent), this.processPath(child))
    return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  }

  override stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    return this.files.stat(target, signal)
  }

  override lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined> {
    return this.files.lstat(path, opts, signal)
  }

  override readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    return this.files.readText(target, signal)
  }

  override streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    return Promise.resolve(streamWholeText({ displayPath: target.displayPath, targetKey: target.targetKey }, signal))
  }

  override readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    return this.files.readBytes(target, signal, maxBytes)
  }

  override async readByteRange(target: FsTarget, range: { offset: number; length: number }, signal?: AbortSignal): Promise<Uint8Array> {
    return readByteWindow({ displayPath: target.displayPath, targetKey: target.targetKey }, range, signal)
  }

  override listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]> {
    return this.files.listDir(target, signal)
  }

  override writeText(target: FsTarget, content: string, options: FsWriteOptions, signal?: AbortSignal): Promise<FsWriteOutcome> {
    return this.withLock(target.targetKey, async () => {
      const targetPath = this.processPath(target)
      if (!hasDshFsGovernance(this.ctx, targetPath)) {
        return this.files.writeText(target, content, options, signal)
      }
      const beforeText = await readOptionalBeforeText(targetPath)
      const prepared = await prepareDshFsMutation({
        ctx: this.ctx,
        canonicalPath: targetPath,
        displayPath: target.displayPath,
        beforeText,
        afterText: content,
      })
      const effectiveTarget = prepared !== undefined && prepared.finalPath !== targetPath
        ? { targetKey: FsTargetKey(prepared.finalPath), displayPath: target.displayPath }
        : target
      const finalText = prepared?.finalText ?? content
      const outcome = await this.files.writeText(effectiveTarget, finalText, options, signal)
      await finalizeDshFsMutation(prepared)
      return outcome
    })
  }

  override writeBytes(target: FsTarget, data: Uint8Array, options: FsWriteOptions, signal?: AbortSignal): Promise<FsWriteBytesOutcome> {
    return this.withLock(target.targetKey, async () => {
      const targetPath = this.processPath(target)
      if (!hasDshFsGovernance(this.ctx, targetPath)) {
        return this.files.writeBytes(target, data, options, signal)
      }
      const beforeText = await readOptionalBeforeText(targetPath)
      const decoded = new TextDecoder('utf-8', { fatal: false }).decode(data)
      const prepared = await prepareDshFsMutation({
        ctx: this.ctx,
        canonicalPath: targetPath,
        displayPath: target.displayPath,
        beforeText,
        afterText: decoded,
      })
      const effectiveTarget = prepared !== undefined && prepared.finalPath !== targetPath
        ? { targetKey: FsTargetKey(prepared.finalPath), displayPath: target.displayPath }
        : target
      const effectiveData = prepared !== undefined && prepared.finalText !== decoded
        ? new TextEncoder().encode(prepared.finalText)
        : data
      const outcome = await this.files.writeBytes(effectiveTarget, effectiveData, options, signal)
      await finalizeDshFsMutation(prepared)
      return outcome
    })
  }

  override editText(
    target: FsTarget, edit: FsEditRequest, expected?: { version: FsVersion }, signal?: AbortSignal,
  ): Promise<FsEditOutcome> {
    return this.withLock(target.targetKey, async () => {
      const targetPath = this.processPath(target)
      if (!hasDshFsGovernance(this.ctx, targetPath)) {
        return this.files.editText(target, edit, expected, signal)
      }
      await assertDshFsNotReadOnly(this.ctx, targetPath, target.displayPath)
      const beforeText = await readOptionalBeforeText(targetPath)
      const candidateAfter = beforeText !== undefined ? previewLiteralEdit(beforeText, edit) : undefined
      if (candidateAfter === undefined || beforeText === undefined) {
        return this.files.editText(target, edit, expected, signal)
      }
      const prepared = await prepareDshFsMutation({
        ctx: this.ctx,
        canonicalPath: targetPath,
        displayPath: target.displayPath,
        beforeText,
        afterText: candidateAfter,
      })
      let outcome: FsEditOutcome
      if (prepared !== undefined && (prepared.finalText !== candidateAfter || prepared.finalPath !== targetPath)) {
        const effectiveTarget = prepared.finalPath !== targetPath
          ? { targetKey: FsTargetKey(prepared.finalPath), displayPath: target.displayPath }
          : target
        const writeOptions: FsWriteOptions = expected !== undefined
          ? { createMode: 0o666, expected: { kind: 'replaceIfVersion', version: expected.version } }
          : { createMode: 0o666 }
        const written = await this.files.writeText(effectiveTarget, prepared.finalText, writeOptions, signal)
        outcome = {
          version: written.version,
          before: beforeText.replaceAll('\r\n', '\n'),
          after: prepared.finalText.replaceAll('\r\n', '\n'),
        }
      } else {
        outcome = await this.files.editText(target, edit, expected, signal)
      }
      await finalizeDshFsMutation(prepared)
      return outcome
    })
  }

  override patchText(
    target: FsTarget, hunks: readonly PatchHunk[], expected?: { version: FsVersion }, signal?: AbortSignal,
  ): Promise<FsEditOutcome> {
    return this.withLock(target.targetKey, async () => {
      const targetPath = this.processPath(target)
      if (!hasDshFsGovernance(this.ctx, targetPath)) {
        return this.files.patchText(target, hunks, expected, signal)
      }
      await assertDshFsNotReadOnly(this.ctx, targetPath, target.displayPath)
      const beforeText = await readOptionalBeforeText(targetPath)
      const candidateAfter = beforeText !== undefined ? previewPatchHunks(beforeText, hunks) : undefined
      if (candidateAfter === undefined || beforeText === undefined) {
        return this.files.patchText(target, hunks, expected, signal)
      }
      const prepared = await prepareDshFsMutation({
        ctx: this.ctx,
        canonicalPath: targetPath,
        displayPath: target.displayPath,
        beforeText,
        afterText: candidateAfter,
      })
      let outcome: FsEditOutcome
      if (prepared !== undefined && (prepared.finalText !== candidateAfter || prepared.finalPath !== targetPath)) {
        const effectiveTarget = prepared.finalPath !== targetPath
          ? { targetKey: FsTargetKey(prepared.finalPath), displayPath: target.displayPath }
          : target
        const writeOptions: FsWriteOptions = expected !== undefined
          ? { createMode: 0o666, expected: { kind: 'replaceIfVersion', version: expected.version } }
          : { createMode: 0o666 }
        const written = await this.files.writeText(effectiveTarget, prepared.finalText, writeOptions, signal)
        outcome = {
          version: written.version,
          before: beforeText.replaceAll('\r\n', '\n'),
          after: prepared.finalText.replaceAll('\r\n', '\n'),
        }
      } else {
        outcome = await this.files.patchText(target, hunks, expected, signal)
      }
      await finalizeDshFsMutation(prepared)
      return outcome
    })
  }

  override deleteFile(target: FsTarget, expected?: { version: FsVersion }, signal?: AbortSignal): Promise<FsDeleteOutcome> {
    return this.withLock(target.targetKey, async () => {
      const targetPath = this.processPath(target)
      if (hasDshFsGovernance(this.ctx, targetPath)) {
        await assertDshFsNotReadOnly(this.ctx, targetPath, target.displayPath)
      }
      return this.files.deleteFile(target, expected, signal)
    })
  }

  override async moveFile(
    source: FsTarget, destination: FsTarget, options: Parameters<FileSystem['moveFile']>[2], signal?: AbortSignal,
  ): Promise<FsMoveOutcome> {
    if (source.targetKey === destination.targetKey) {
      throw new FsError(`cannot move "${source.displayPath}" to itself`, 'FS_SAME_TARGET')
    }
    return this.withLocks([source.targetKey, destination.targetKey], async () => {
      const sourcePath = this.processPath(source)
      const destPath = this.processPath(destination)
      if (hasDshFsGovernance(this.ctx, sourcePath)) {
        await assertDshFsNotReadOnly(this.ctx, sourcePath, source.displayPath)
      }
      let prepared: Awaited<ReturnType<typeof prepareDshFsMutation>>
      let candidateMoved: string | undefined
      if (hasDshFsGovernance(this.ctx, destPath)) {
        await assertDshFsNotReadOnly(this.ctx, destPath, destination.displayPath)
        const sourceRaw = await readOptionalBeforeText(sourcePath)
        candidateMoved = sourceRaw !== undefined
          ? (options.hunks !== undefined ? previewPatchHunks(sourceRaw, options.hunks) : sourceRaw)
          : undefined
        if (candidateMoved !== undefined) {
          const destBefore = await readOptionalBeforeText(destPath)
          prepared = await prepareDshFsMutation({
            ctx: this.ctx,
            canonicalPath: destPath,
            displayPath: destination.displayPath,
            beforeText: destBefore,
            afterText: candidateMoved,
          })
        }
      }
      const outcome = await this.files.moveFile(source, destination, options, signal)
      if (prepared !== undefined) {
        if (candidateMoved !== undefined && prepared.finalText !== candidateMoved) {
          const effectiveTarget = prepared.finalPath !== destPath
            ? { targetKey: FsTargetKey(prepared.finalPath), displayPath: destination.displayPath }
            : destination
          const written = await this.files.writeText(effectiveTarget, prepared.finalText, { createMode: 0o666 }, signal)
          outcome.destination.version = written.version
          outcome.destination.after = written.after
        }
        await finalizeDshFsMutation(prepared)
      }
      return outcome
    })
  }
}

export default LocalFileSystem
