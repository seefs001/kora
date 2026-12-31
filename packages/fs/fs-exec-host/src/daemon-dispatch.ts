/**
 * Minimal remote-daemon Execution World RPC dispatch seam for `@deepseek-ai/dsh-fs-exec-host`.
 *
 * Checks optional `ctx.daemonRegistry` when a caller targets a paired `dshd` `machineId`, routing
 * `fs.*`, `git.*`, and `worktree.*` calls over encrypted daemon RPC while leaving local/exec-host
 * paths untouched when `machineId` is omitted or `ctx.daemonRegistry` is absent.
 *
 * @module @deepseek-ai/dsh-fs-exec-host/daemon-dispatch
 */

import { posix } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

/** Least-privilege execution policy hints forwarded to `ctx.daemonRegistry.invoke`. */
export interface DaemonFsPolicyContext {
  /** Session identifier bound into the signed `ExecutionPolicyEnvelope`. */
  readonly sessionId?: string
  /** Optional turn identifier narrowing policy lifetime. */
  readonly turnId?: string
  /** Authoritative grant tier override (`read_only`, `workspace_write`, `edit_verify`, `full_access`). */
  readonly grantTier?: 'read_only' | 'workspace_write' | 'edit_verify' | 'full_access'
  /** Remote workspace root path bound into the signed policy envelope. */
  readonly workspaceRoot?: string
  /** Permitted write path roots inside `workspaceRoot`. */
  readonly writePaths?: readonly string[]
  /** Optional read-only path exclusions inside `workspaceRoot`. */
  readonly readOnlyPaths?: readonly string[]
  /** Optional Hub-authorized DSH-FS roots associated with this execution. */
  readonly dshFsRoots?: readonly string[]
  /** Optional verified `NMEM_AGENT_ID` to inject after scrubbing ambient keys. */
  readonly nmemAgentId?: string
  /** Whether child processes may access the network (default `false`). */
  readonly allowNetwork?: boolean
  /** Policy envelope TTL in milliseconds. */
  readonly ttlMs?: number
}

/** Minimal structural RPC invoker matching `ctx.daemonRegistry.invoke`. */
export interface DaemonFsRpcInvoker {
  /** Look up one registered machine snapshot. */
  getMachine(machineId: string): { readonly status: string } | undefined
  /** Invoke an Execution World RPC method on a paired daemon. */
  invoke(
    machineId: string,
    method: string,
    params: Readonly<Record<string, unknown>>,
    opts?: {
      readonly signal?: AbortSignal
      readonly timeoutMs?: number
      readonly policy?: DaemonFsPolicyContext
    },
  ): Promise<unknown>
}

/** Optional per-call RPC dispatch options. */
export interface DaemonFsRpcOptions {
  /** Cancellation signal forwarded to `ctx.daemonRegistry.invoke`. */
  readonly signal?: AbortSignal
  /** Optional RPC timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Optional execution policy overrides merged with least-privilege defaults. */
  readonly policy?: DaemonFsPolicyContext
}

/** Bound remote daemon dispatcher exposing `fs.*`, `git.*`, and `worktree.*` RPC helpers. */
export interface RemoteDaemonFsClient {
  /** Target paired machine identifier. */
  readonly machineId: string
  /** Read UTF-8 file text on the remote daemon (`fs.read`). */
  read(
    params: { readonly path: string; readonly offsetLine?: number; readonly limitLines?: number },
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown>
  /** Write UTF-8 file text on the remote daemon (`fs.write`). */
  write(
    params: { readonly path: string; readonly content: string; readonly expectedVersion?: unknown },
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown>
  /** Stat a path on the remote daemon (`fs.stat`). */
  stat(params: { readonly path: string }, opts?: DaemonFsRpcOptions): Promise<unknown>
  /** List directory entries on the remote daemon (`fs.listDir`). */
  listDir(params: { readonly path: string; readonly limit?: number }, opts?: DaemonFsRpcOptions): Promise<unknown>
  /** Search file contents on the remote daemon (`fs.search`). */
  search(
    params: { readonly rootPath: string; readonly pattern: string; readonly glob?: string; readonly maxMatches?: number },
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown>
  /** Apply a unified diff patch on the remote daemon (`fs.patch`). */
  patch(
    params: { readonly path: string; readonly unifiedDiff: string; readonly expectedVersion?: unknown },
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown>
  /** Query remote Git status (`git.status`). */
  gitStatus(params: { readonly repoPath: string; readonly priority?: 'high' | 'normal' | 'background' }, opts?: DaemonFsRpcOptions): Promise<unknown>
  /** Query remote Git diff (`git.diff`). */
  gitDiff(
    params: { readonly repoPath: string; readonly baseRef?: string; readonly staged?: boolean; readonly priority?: 'high' | 'normal' | 'background' },
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown>
  /** Probe authoritative Git receipt facts on the remote daemon (`git.probeFact`). */
  gitProbeFact(params: { readonly repoPath: string; readonly priority?: 'high' | 'normal' | 'background' }, opts?: DaemonFsRpcOptions): Promise<unknown>
  /** Create an isolated Git worktree on the remote daemon (`worktree.create`). */
  worktreeCreate(
    params: { readonly repoPath: string; readonly branch: string; readonly baseRef?: string; readonly targetDir: string },
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown>
  /** List Git worktrees on the remote daemon (`worktree.list`). */
  worktreeList(params: { readonly repoPath: string }, opts?: DaemonFsRpcOptions): Promise<unknown>
  /** Remove a Git worktree on the remote daemon (`worktree.remove`). */
  worktreeRemove(
    params: { readonly repoPath: string; readonly worktreePath: string; readonly force?: boolean },
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown>
}

function isDaemonFsRpcInvoker(value: unknown): value is DaemonFsRpcInvoker {
  return typeof value === 'object'
    && value !== null
    && 'getMachine' in value
    && typeof value.getMachine === 'function'
    && 'invoke' in value
    && typeof value.invoke === 'function'
}

/**
 * Look up optional `ctx.daemonRegistry` when mounted on `ctx`.
 * @param ctx - Cordis context to inspect.
 * @returns {@link DaemonFsRpcInvoker} when available, or `undefined` to fall through locally.
 */
export function getDaemonFsDispatcher(ctx: Context): DaemonFsRpcInvoker | undefined {
  const candidate: unknown = ctx.get('daemonRegistry')
  return isDaemonFsRpcInvoker(candidate) ? candidate : undefined
}

function normalizePosixRoot(rawPath: string | undefined, useParentDir = false): string | undefined {
  if (typeof rawPath !== 'string') return undefined
  const trimmed = rawPath.trim()
  if (trimmed.length === 0 || trimmed.startsWith('dshfs://')) return undefined
  const unified = trimmed.replaceAll('\\', '/')
  if (!unified.startsWith('/')) return undefined
  const normalized = posix.normalize(unified)
  const clean = normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
  if (useParentDir && clean !== '/') {
    return posix.dirname(clean)
  }
  return clean
}

function commonPosixRoot(paths: readonly (string | undefined)[]): string {
  const normalized = paths.filter((entry): entry is string => entry !== undefined && entry.startsWith('/'))
  const first = normalized[0]
  if (first === undefined) return '/'
  let common = first.split('/').filter(seg => seg.length > 0)
  for (let i = 1; i < normalized.length; i += 1) {
    const nextPath = normalized[i]
    if (nextPath === undefined) continue
    const parts = nextPath.split('/').filter(seg => seg.length > 0)
    let matched = 0
    while (matched < common.length && matched < parts.length && common[matched] === parts[matched]) {
      matched += 1
    }
    common = common.slice(0, matched)
  }
  return common.length === 0 ? '/' : `/${common.join('/')}`
}

/**
 * Create a bound remote daemon filesystem/Git/worktree dispatcher when `machineId` is remote
 * and `ctx.daemonRegistry` is mounted. Returns `undefined` when local so callers fall through untouched.
 * @param ctx - Cordis context to inspect.
 * @param machineId - Optional target remote machine identifier; omitted/empty yields `undefined`.
 * @param defaultPolicy - Optional base execution policy context applied to every dispatched RPC.
 * @returns Bound {@link RemoteDaemonFsClient}, or `undefined` when local.
 */
export function createDaemonFsDispatch(
  ctx: Context,
  machineId: string | undefined,
  defaultPolicy?: DaemonFsPolicyContext,
): RemoteDaemonFsClient | undefined {
  if (machineId === undefined || machineId.trim().length === 0) return undefined
  const registry = getDaemonFsDispatcher(ctx)
  if (registry === undefined) return undefined

  const call = (
    method: string,
    params: Readonly<Record<string, unknown>>,
    derivedPolicy: DaemonFsPolicyContext,
    opts?: DaemonFsRpcOptions,
  ): Promise<unknown> =>
    registry.invoke(machineId, method, params, {
      ...(opts?.signal !== undefined ? { signal: opts.signal } : {}),
      ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      policy: {
        ...derivedPolicy,
        ...defaultPolicy,
        ...opts?.policy,
      },
    })

  return {
    machineId,
    read: (params, opts) => call('fs.read', params, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.path, true) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    write: (params, opts) => call('fs.write', params, {
      grantTier: 'workspace_write',
      workspaceRoot: normalizePosixRoot(params.path, true) ?? '/',
      writePaths: [params.path],
      allowNetwork: false,
    }, opts),
    stat: (params, opts) => call('fs.stat', params, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.path) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    listDir: (params, opts) => call('fs.listDir', params, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.path) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    search: (params, opts) => call('fs.search', params, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.rootPath) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    patch: (params, opts) => call('fs.patch', params, {
      grantTier: 'workspace_write',
      workspaceRoot: normalizePosixRoot(params.path, true) ?? '/',
      writePaths: [params.path],
      allowNetwork: false,
    }, opts),
    gitStatus: (params, opts) => call('git.status', { priority: 'normal', ...params }, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.repoPath) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    gitDiff: (params, opts) => call('git.diff', { priority: 'normal', ...params }, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.repoPath) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    gitProbeFact: (params, opts) => call('git.probeFact', { priority: 'normal', ...params }, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.repoPath) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    worktreeCreate: (params, opts) => call('worktree.create', params, {
      grantTier: 'workspace_write',
      workspaceRoot: commonPosixRoot([normalizePosixRoot(params.repoPath), normalizePosixRoot(params.targetDir)]),
      writePaths: [...new Set([params.repoPath, params.targetDir])],
      allowNetwork: false,
    }, opts),
    worktreeList: (params, opts) => call('worktree.list', params, {
      grantTier: 'read_only',
      workspaceRoot: normalizePosixRoot(params.repoPath) ?? '/',
      writePaths: [],
      allowNetwork: false,
    }, opts),
    worktreeRemove: (params, opts) => call('worktree.remove', params, {
      grantTier: 'workspace_write',
      workspaceRoot: commonPosixRoot([normalizePosixRoot(params.repoPath), normalizePosixRoot(params.worktreePath)]),
      writePaths: [...new Set([params.repoPath, params.worktreePath])],
      allowNetwork: false,
    }, opts),
  }
}
