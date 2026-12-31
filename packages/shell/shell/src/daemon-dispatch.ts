/**
 * Minimal remote-daemon dispatch seam for `@deepseek-ai/dsh-shell`.
 *
 * Checks optional `ctx.daemonRegistry` when the active workspace/environment targets a remote
 * `machineId` and invokes `subprocess.*`, `git.*`, or `worktree.*` on the paired daemon.
 * When `machineId` is omitted or `ctx.daemonRegistry` is absent, returns `{ dispatched: false }`
 * so local shell executors run completely untouched.
 *
 * @module @deepseek-ai/dsh-shell/daemon-dispatch
 */

import { posix } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

/** Least-privilege execution policy hints forwarded to `ctx.daemonRegistry.invoke`. */
export interface DaemonShellPolicyContext {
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

/** Minimal structural RPC invoker matching optional `ctx.daemonRegistry`. */
export interface DaemonShellRegistryLookup {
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
      readonly policy?: DaemonShellPolicyContext
    },
  ): Promise<unknown>
}

/** Parameters for remote `subprocess.exec` dispatch over `ctx.daemonRegistry`. */
export interface DaemonSubprocessExecParams {
  /** Executable or shell binary to run on the remote daemon. */
  readonly command: string
  /** Argument vector passed to `command`. */
  readonly args: readonly string[]
  /** Remote working directory on the paired daemon. */
  readonly cwd: string
  /** Optional sanitized environment overlay (never mutates Hub `process.env`). */
  readonly env?: Readonly<Record<string, string>>
  /** Optional timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Whether to stream stdout/stderr chunks incrementally. */
  readonly streamOutput?: boolean
  /** Optional execution policy context merged with least-privilege defaults. */
  readonly policy?: DaemonShellPolicyContext
}

/** Parameters for remote `git.*` dispatch over `ctx.daemonRegistry`. */
export interface DaemonGitRpcParams {
  /** Remote `git.*` method name. */
  readonly method: 'git.status' | 'git.diff' | 'git.patchExport' | 'git.probeFact'
  /** Remote repository path. */
  readonly repoPath: string
  /** Optional base ref for diff/patch export. */
  readonly baseRef?: string
  /** Optional staged diff toggle. */
  readonly staged?: boolean
  /** Git lane priority (defaults to `'normal'`). */
  readonly priority?: 'high' | 'normal' | 'background'
  /** Optional execution policy context merged with least-privilege defaults. */
  readonly policy?: DaemonShellPolicyContext
}

/** Parameters for remote `worktree.*` dispatch over `ctx.daemonRegistry`. */
export interface DaemonWorktreeRpcParams {
  /** Remote `worktree.*` method name. */
  readonly method: 'worktree.create' | 'worktree.list' | 'worktree.remove' | 'worktree.gc'
  /** Remote repository path. */
  readonly repoPath: string
  /** Optional branch name for `worktree.create`. */
  readonly branch?: string
  /** Optional base ref for `worktree.create`. */
  readonly baseRef?: string
  /** Optional target directory for `worktree.create`. */
  readonly targetDir?: string
  /** Optional worktree path for `worktree.remove`. */
  readonly worktreePath?: string
  /** Optional force removal flag for `worktree.remove`. */
  readonly force?: boolean
  /** Optional age threshold for `worktree.gc`. */
  readonly olderThanMs?: number
  /** Optional execution policy context merged with least-privilege defaults. */
  readonly policy?: DaemonShellPolicyContext
}

/** Discriminated result of a remote-daemon dispatch attempt. */
export type DaemonDispatchOutcome =
  | { readonly dispatched: false }
  | { readonly dispatched: true; readonly machineId: string; readonly result: unknown }

function getOptionalDaemonRegistry(ctx: Context): DaemonShellRegistryLookup | undefined {
  const candidate: unknown = ctx.get('daemonRegistry')
  if (
    typeof candidate !== 'object'
    || candidate === null
    || !('getMachine' in candidate)
    || typeof candidate.getMachine !== 'function'
    || !('invoke' in candidate)
    || typeof candidate.invoke !== 'function'
  ) {
    return undefined
  }
  return candidate as DaemonShellRegistryLookup
}

function commonPosixRoot(paths: readonly (string | undefined)[]): string {
  const normalized = paths
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().startsWith('/'))
    .map((entry) => {
      const clean = posix.normalize(entry.replaceAll('\\', '/'))
      return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean
    })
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
 * Dispatch a `subprocess.exec` call to a paired daemon when `machineId` is set and
 * `ctx.daemonRegistry` is mounted; otherwise returns `{ dispatched: false }` for local fallthrough.
 * @param ctx - Cordis context to inspect.
 * @param machineId - Optional target paired machine identifier.
 * @param params - Remote subprocess execution parameters.
 * @param signal - Optional cancellation signal.
 * @returns Discriminated {@link DaemonDispatchOutcome}.
 */
export async function tryDispatchDaemonSubprocess(
  ctx: Context,
  machineId: string | undefined,
  params: DaemonSubprocessExecParams,
  signal?: AbortSignal,
): Promise<DaemonDispatchOutcome> {
  if (machineId === undefined || machineId.trim().length === 0) return { dispatched: false }
  const registry = getOptionalDaemonRegistry(ctx)
  if (registry === undefined) return { dispatched: false }
  const policy: DaemonShellPolicyContext = {
    grantTier: 'workspace_write',
    workspaceRoot: params.cwd,
    writePaths: [params.cwd],
    allowNetwork: false,
    ...params.policy,
  }
  const result = await registry.invoke(
    machineId,
    'subprocess.exec',
    {
      command: params.command,
      args: [...params.args],
      cwd: params.cwd,
      ...(params.env !== undefined ? { env: params.env } : {}),
      ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      streamOutput: params.streamOutput ?? false,
    },
    {
      ...(signal !== undefined ? { signal } : {}),
      ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      policy,
    },
  )
  return { dispatched: true, machineId, result }
}

/**
 * Dispatch a `git.*` RPC call to a paired daemon when `machineId` is set and `ctx.daemonRegistry`
 * is mounted; otherwise returns `{ dispatched: false }`.
 * @param ctx - Cordis context to inspect.
 * @param machineId - Optional target paired machine identifier.
 * @param params - Remote Git RPC parameters.
 * @param signal - Optional cancellation signal.
 * @returns Discriminated {@link DaemonDispatchOutcome}.
 */
export async function tryDispatchDaemonGit(
  ctx: Context,
  machineId: string | undefined,
  params: DaemonGitRpcParams,
  signal?: AbortSignal,
): Promise<DaemonDispatchOutcome> {
  if (machineId === undefined || machineId.trim().length === 0) return { dispatched: false }
  const registry = getOptionalDaemonRegistry(ctx)
  if (registry === undefined) return { dispatched: false }
  const policy: DaemonShellPolicyContext = {
    grantTier: 'read_only',
    workspaceRoot: params.repoPath,
    writePaths: [],
    allowNetwork: false,
    ...params.policy,
  }
  const result = await registry.invoke(
    machineId,
    params.method,
    {
      repoPath: params.repoPath,
      priority: params.priority ?? 'normal',
      ...(params.baseRef !== undefined ? { baseRef: params.baseRef } : {}),
      ...(params.staged !== undefined ? { staged: params.staged } : {}),
    },
    {
      ...(signal !== undefined ? { signal } : {}),
      policy,
    },
  )
  return { dispatched: true, machineId, result }
}

/**
 * Dispatch a `worktree.*` RPC call to a paired daemon when `machineId` is set and
 * `ctx.daemonRegistry` is mounted; otherwise returns `{ dispatched: false }`.
 * @param ctx - Cordis context to inspect.
 * @param machineId - Optional target paired machine identifier.
 * @param params - Remote worktree RPC parameters.
 * @param signal - Optional cancellation signal.
 * @returns Discriminated {@link DaemonDispatchOutcome}.
 */
export async function tryDispatchDaemonWorktree(
  ctx: Context,
  machineId: string | undefined,
  params: DaemonWorktreeRpcParams,
  signal?: AbortSignal,
): Promise<DaemonDispatchOutcome> {
  if (machineId === undefined || machineId.trim().length === 0) return { dispatched: false }
  const registry = getOptionalDaemonRegistry(ctx)
  if (registry === undefined) return { dispatched: false }
  const { method, policy: callerPolicy, ...rest } = params
  const isReadOnly = method === 'worktree.list'
  const writeTargets = [params.repoPath, params.targetDir, params.worktreePath]
    .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  const policy: DaemonShellPolicyContext = {
    grantTier: isReadOnly ? 'read_only' : 'workspace_write',
    workspaceRoot: commonPosixRoot([params.repoPath, params.targetDir, params.worktreePath]),
    writePaths: isReadOnly ? [] : [...new Set(writeTargets)],
    allowNetwork: false,
    ...callerPolicy,
  }
  const result = await registry.invoke(
    machineId,
    method,
    rest,
    {
      ...(signal !== undefined ? { signal } : {}),
      policy,
    },
  )
  return { dispatched: true, machineId, result }
}
