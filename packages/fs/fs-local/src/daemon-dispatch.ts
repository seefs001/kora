/**
 * Minimal remote-daemon filesystem routing hook for `@deepseek-ai/dsh-fs-local`.
 *
 * Allows callers with an active remote `machineId` to delegate `fs.*` calls to optional
 * `ctx.daemonRegistry`, falling through untouched to {@link LocalFileSystem} when local.
 *
 * @module @deepseek-ai/dsh-fs-local/daemon-dispatch
 */

import { posix } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

/** Least-privilege execution policy hints forwarded to `ctx.daemonRegistry.invoke`. */
export interface DaemonFsLocalPolicyContext {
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

/** Minimal structural interface matching optional `ctx.daemonRegistry`. */
export interface DaemonFsRegistryLookup {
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
      readonly policy?: DaemonFsLocalPolicyContext
    },
  ): Promise<unknown>
}

/** Remote filesystem router bound to one paired daemon machine. */
export interface RemoteDaemonFileRouter {
  /** Target paired machine identifier. */
  readonly machineId: string
  /** Invoke a remote `fs.*` method on `machineId`. */
  invokeFs(
    method: 'fs.read' | 'fs.write' | 'fs.stat' | 'fs.listDir' | 'fs.search' | 'fs.patch',
    params: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    policy?: DaemonFsLocalPolicyContext,
  ): Promise<unknown>
}

function isDaemonFsRegistryLookup(value: unknown): value is DaemonFsRegistryLookup {
  return typeof value === 'object'
    && value !== null
    && 'getMachine' in value
    && typeof value.getMachine === 'function'
    && 'invoke' in value
    && typeof value.invoke === 'function'
}

function deriveLocalFsPolicy(
  method: 'fs.read' | 'fs.write' | 'fs.stat' | 'fs.listDir' | 'fs.search' | 'fs.patch',
  params: Readonly<Record<string, unknown>>,
): DaemonFsLocalPolicyContext {
  const isWrite = method === 'fs.write' || method === 'fs.patch'
  const rawTarget = method === 'fs.search'
    ? (params['rootPath'] ?? params['path'])
    : params['path']
  let workspaceRoot = '/'
  const writePaths: string[] = []
  if (typeof rawTarget === 'string') {
    const trimmed = rawTarget.trim()
    if (trimmed.startsWith('/')) {
      const normalized = posix.normalize(trimmed.replaceAll('\\', '/'))
      const clean = normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
      const isFileOp = method === 'fs.read' || method === 'fs.write' || method === 'fs.patch'
      workspaceRoot = isFileOp && clean !== '/' ? posix.dirname(clean) : clean
      if (isWrite) writePaths.push(clean)
    }
  }
  return {
    grantTier: isWrite ? 'workspace_write' : 'read_only',
    workspaceRoot,
    writePaths,
    allowNetwork: false,
  }
}

/**
 * Resolve a remote daemon filesystem router when `machineId` is present and optional
 * `ctx.daemonRegistry` is mounted; returns `undefined` so local filesystem calls fall through untouched.
 * @param ctx - Cordis context to inspect.
 * @param machineId - Optional target remote machine identifier.
 * @param defaultPolicy - Optional base execution policy context applied to every routed call.
 * @returns Bound {@link RemoteDaemonFileRouter}, or `undefined` when local.
 */
export function tryResolveDaemonFsRouter(
  ctx: Context,
  machineId: string | undefined,
  defaultPolicy?: DaemonFsLocalPolicyContext,
): RemoteDaemonFileRouter | undefined {
  if (machineId === undefined || machineId.trim().length === 0) return undefined
  const candidate: unknown = ctx.get('daemonRegistry')
  if (!isDaemonFsRegistryLookup(candidate)) return undefined
  return {
    machineId,
    invokeFs(method, params, signal, policy) {
      const resolvedPolicy: DaemonFsLocalPolicyContext = {
        ...deriveLocalFsPolicy(method, params),
        ...defaultPolicy,
        ...policy,
      }
      return candidate.invoke(machineId, method, params, {
        ...(signal !== undefined ? { signal } : {}),
        policy: resolvedPolicy,
      })
    },
  }
}
