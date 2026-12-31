/**
 * Minimal remote-daemon spill dispatch seam for `@deepseek-ai/dsh-spill`.
 *
 * Routes `spill.readChunk`, `spill.stat`, and `spill.release` to optional `ctx.daemonRegistry`
 * when a spill artifact belongs to a remote paired `dshd` node, returning `undefined` when local
 * so existing `SpillStore` backends execute untouched.
 *
 * @module @deepseek-ai/dsh-spill/daemon-dispatch
 */

import type { Context } from '@deepseek-ai/cordis'

/** Least-privilege execution policy hints forwarded to `ctx.daemonRegistry.invoke`. */
export interface DaemonSpillPolicyContext {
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
export interface DaemonSpillRegistryLookup {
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
      readonly policy?: DaemonSpillPolicyContext
    },
  ): Promise<unknown>
}

/** Bound remote daemon spill artifact RPC dispatcher. */
export interface RemoteDaemonSpillDispatcher {
  /** Target paired machine identifier. */
  readonly machineId: string
  /** Read a bounded byte window of a remote spill artifact (`spill.readChunk`). */
  readChunk(
    params: { readonly spillId: string; readonly byteOffset: number; readonly maxBytes: number },
    signal?: AbortSignal,
  ): Promise<unknown>
  /** Stat a remote spill artifact (`spill.stat`). */
  stat(params: { readonly spillId: string }, signal?: AbortSignal): Promise<unknown>
  /** Release a remote spill artifact (`spill.release`). */
  release(params: { readonly spillId: string }, signal?: AbortSignal): Promise<unknown>
}

function isDaemonSpillRegistryLookup(value: unknown): value is DaemonSpillRegistryLookup {
  return typeof value === 'object'
    && value !== null
    && 'getMachine' in value
    && typeof value.getMachine === 'function'
    && 'invoke' in value
    && typeof value.invoke === 'function'
}

/**
 * Resolve a remote daemon spill dispatcher when `machineId` is set and optional
 * `ctx.daemonRegistry` is mounted; returns `undefined` when local so local spill stores run untouched.
 * @param ctx - Cordis context to inspect.
 * @param machineId - Optional target paired machine identifier.
 * @param defaultPolicy - Optional base execution policy context applied to every dispatched RPC.
 * @returns Bound {@link RemoteDaemonSpillDispatcher}, or `undefined` when local.
 */
export function tryGetDaemonSpillDispatcher(
  ctx: Context,
  machineId: string | undefined,
  defaultPolicy?: DaemonSpillPolicyContext,
): RemoteDaemonSpillDispatcher | undefined {
  if (machineId === undefined || machineId.trim().length === 0) return undefined
  const candidate: unknown = ctx.get('daemonRegistry')
  if (!isDaemonSpillRegistryLookup(candidate)) return undefined

  const call = (
    method: string,
    params: Readonly<Record<string, unknown>>,
    derivedPolicy: DaemonSpillPolicyContext,
    signal?: AbortSignal,
  ): Promise<unknown> =>
    candidate.invoke(machineId, method, params, {
      ...(signal !== undefined ? { signal } : {}),
      policy: {
        ...derivedPolicy,
        ...defaultPolicy,
      },
    })

  return {
    machineId,
    readChunk: (params, signal) => call('spill.readChunk', params, {
      grantTier: 'read_only',
      workspaceRoot: '/',
      writePaths: [],
      allowNetwork: false,
    }, signal),
    stat: (params, signal) => call('spill.stat', params, {
      grantTier: 'read_only',
      workspaceRoot: '/',
      writePaths: [],
      allowNetwork: false,
    }, signal),
    release: (params, signal) => call('spill.release', params, {
      grantTier: 'workspace_write',
      workspaceRoot: '/',
      writePaths: [],
      allowNetwork: false,
    }, signal),
  }
}
