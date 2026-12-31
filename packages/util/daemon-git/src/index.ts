/**
 * Shared typed Git RPC utilities over paired `dshd` daemons via {@link DaemonRegistryService}.
 * Unifies safe Git ref validation, remote machine detection, and bounded `git.*`/`fs.stat` RPC
 * calls for workspace git panels, branch switching, and GitHub integration.
 *
 * @module @deepseek-ai/dsh-daemon-git
 */

import { randomUUID } from 'node:crypto'
import { posix as posixPath } from 'node:path'
import type {
  DaemonRegistryService,
  ExecutionWorldRpcCall,
  ExecutionWorldRpcRequest,
  GrantTier,
  MachineId,
} from '@deepseek-ai/dsh-daemon-protocol'
import { DEFAULT_SCRUBBED_MEMORY_ENV_KEYS } from '@deepseek-ai/dsh-daemon-protocol'

const DEFAULT_GIT_TIMEOUT_MS = 15_000
const UNSUPPORTED_RPC_CODES = new Set([
  'UNSUPPORTED_CAPABILITY',
  'METHOD_NOT_FOUND',
  'NOT_IMPLEMENTED',
])

/** Structured error thrown by {@link DaemonGitClient} when a remote Git operation fails. */
export class DaemonGitError extends Error {
  /** HTTP-aligned status code representing the failure category. */
  readonly status: number
  /** Optional protocol error code from the daemon RPC layer. */
  readonly code?: string

  /**
   * Create a typed daemon Git error.
   * @param status - HTTP-aligned status code (e.g. `400`, `409`, `504`).
   * @param message - Actionable error message.
   * @param code - Optional daemon protocol error code.
   */
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'DaemonGitError'
    this.status = status
    if (code !== undefined) this.code = code
  }
}

/** Result of a remote Git command executed through a paired daemon. */
export interface DaemonGitExecResult {
  /** Captured standard output text. */
  readonly stdout: string
  /** Captured standard error text. */
  readonly stderr: string
  /** Process exit status code. */
  readonly exitCode: number
}

/** Options controlling a single remote Git command invocation. */
export interface DaemonGitExecOptions {
  /** Timeout in milliseconds before aborting the RPC call. */
  readonly timeoutMs?: number
  /** Allowed non-zero exit codes that should resolve instead of throwing. */
  readonly allowedCodes?: readonly number[]
  /** Optional caller abort signal. */
  readonly signal?: AbortSignal
  /** Optional environment variable overrides forwarded to the daemon. */
  readonly env?: Readonly<Record<string, string>>
  /** Authorization tier for this command (defaults to `'read_only'`). */
  readonly grantTier?: GrantTier
  /** Allow network access for commands such as fetch/pull/push (defaults to `false`). */
  readonly allowNetwork?: boolean
}

/** Options controlling {@link DaemonGitClient.fetchDiff}. */
export interface DaemonGitDiffOptions {
  /** Optional base Git ref (validated with {@link isSafeGitRef}). */
  readonly baseRef?: string
  /** When true, request staged (`--cached`) diff. */
  readonly staged?: boolean
  /** Optional repo-relative file path to scope the diff. */
  readonly filePath?: string
  /** Optional caller abort signal. */
  readonly signal?: AbortSignal
}

/** Bound client executing Git queries and commands against one remote `dshd` machine. */
export interface DaemonGitClient {
  /** Target paired machine identifier. */
  readonly machineId: MachineId
  /** Execute an arbitrary Git subcommand in `repoRoot`. */
  runGit(repoRoot: string, args: readonly string[], options?: DaemonGitExecOptions): Promise<DaemonGitExecResult>
  /** Read unified diff output via `git.diff` RPC with `git diff` subprocess fallback. */
  fetchDiff(repoRoot: string, options?: DaemonGitDiffOptions): Promise<string>
  /** Query structured `git.status` RPC output, returning `null` if unsupported. */
  fetchStatus(repoRoot: string, signal?: AbortSignal): Promise<Record<string, unknown> | null>
  /** Check whether any merge/rebase marker exists under `gitDir`. */
  checkInProgressMarkers(
    repoRoot: string,
    gitDir: string,
    markers: readonly string[],
    signal?: AbortSignal,
  ): Promise<boolean>
  /** Stat a repo-relative path via `fs.stat` RPC, returning `null` when missing. */
  statFile(repoRoot: string, relPath: string, signal?: AbortSignal): Promise<Record<string, unknown> | null>
}

/**
 * Validate a candidate Git ref/branch/tag name against flag injection, traversal,
 * shell metacharacters, and control characters.
 * @param value - Candidate ref string.
 * @returns True when `value` is safe to pass as a Git ref argument.
 */
export function isSafeGitRef(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false
  if (value.startsWith('-') || value.startsWith('/')) return false
  if (value.includes('../') || value.includes('\\')) return false
  if (/[\s;|&$`]/u.test(value)) return false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

/**
 * Determine whether a machine identifier targets a remote paired daemon rather than local host.
 * @param value - Candidate machine identifier.
 * @returns True when `value` is a non-empty remote machine id.
 */
export function isRemoteMachineId(value: unknown): value is MachineId {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed !== 'local'
}

/**
 * Build a stable cache key separating identical workspace paths across different machines.
 * @param cwd - Workspace directory path.
 * @param machineId - Optional remote machine id.
 * @returns Composite cache key.
 */
export function gitWorkspaceCacheKey(cwd: string, machineId = ''): string {
  return machineId ? `${machineId}::${cwd}` : cwd
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function combineSignals(timeoutMs: number, callerSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (callerSignal === undefined) return timeoutSignal
  return AbortSignal.any([callerSignal, timeoutSignal])
}

/**
 * Create a {@link DaemonGitClient} bound to one remote `dshd` machine through {@link DaemonRegistryService}.
 * @param options - Registry handle, target machine id, and optional session id / default timeout.
 * @returns Bound daemon Git client.
 */
export function createDaemonGitClient(options: {
  readonly daemonRegistry: DaemonRegistryService
  readonly machineId: MachineId
  readonly sessionId?: string
  readonly defaultTimeoutMs?: number
}): DaemonGitClient {
  const { daemonRegistry, machineId, sessionId = '', defaultTimeoutMs = DEFAULT_GIT_TIMEOUT_MS } = options

  async function dispatch(
    repoRoot: string,
    call: ExecutionWorldRpcCall,
    options: {
      readonly timeoutMs: number
      readonly signal?: AbortSignal
      readonly grantTier?: GrantTier
      readonly allowNetwork?: boolean
    },
  ): Promise<unknown> {
    const combined = combineSignals(options.timeoutMs, options.signal)
    const grantTier: GrantTier = options.grantTier ?? 'read_only'
    const policyEnvelope = await daemonRegistry.issuePolicyEnvelope({
      machineId,
      sessionId: sessionId || 'daemon-git',
      grantTier,
      workspaceRoot: repoRoot,
      writePaths: grantTier === 'read_only' ? [] : [repoRoot],
      allowNetwork: options.allowNetwork === true,
      nmemEnvScrub: { scrubKeys: [...DEFAULT_SCRUBBED_MEMORY_ENV_KEYS] },
      ttlMs: Math.max(options.timeoutMs + 5_000, 30_000),
    })
    const request: ExecutionWorldRpcRequest = {
      ...call,
      requestId: randomUUID(),
      policyEnvelope,
    }
    const response = await daemonRegistry.dispatchRpc(machineId, request, combined)
    if (!response.ok) {
      const code = response.error.code
      const message = response.error.message || `Daemon RPC ${call.method} failed`
      throw new DaemonGitError(code === 'TIMEOUT' ? 504 : 409, message, code)
    }
    return response.result
  }

  async function runGit(
    repoRoot: string,
    args: readonly string[],
    execOptions: DaemonGitExecOptions = {},
  ): Promise<DaemonGitExecResult> {
    const verb = args[0] ?? 'command'
    const timeoutMs = execOptions.timeoutMs ?? defaultTimeoutMs
    const allowedCodes = execOptions.allowedCodes ?? [0]
    const combined = combineSignals(timeoutMs, execOptions.signal)
    try {
      const raw = asRecord(
        await dispatch(
          repoRoot,
          {
            domain: 'subprocess',
            method: 'subprocess.exec',
            params: {
              command: 'git',
              args: [...args],
              cwd: repoRoot,
              timeoutMs,
              streamOutput: false,
              ...(execOptions.env !== undefined ? { env: execOptions.env } : {}),
            },
          },
          {
            timeoutMs,
            signal: combined,
            ...(execOptions.grantTier !== undefined ? { grantTier: execOptions.grantTier } : {}),
            ...(execOptions.allowNetwork !== undefined ? { allowNetwork: execOptions.allowNetwork } : {}),
          },
        ),
      )
      const exitCode = typeof raw?.['exitCode'] === 'number' ? raw['exitCode'] : 0
      let stdout = ''
      if (typeof raw?.['stdout'] === 'string') {
        stdout = raw['stdout']
      } else if (typeof raw?.['text'] === 'string') {
        stdout = raw['text']
      }
      const stderr = typeof raw?.['stderr'] === 'string' ? raw['stderr'] : ''
      if (allowedCodes.includes(exitCode)) {
        return { stdout, stderr, exitCode }
      }
      const detail = stderr.trim() || stdout.trim() || `git ${verb} failed (${String(exitCode)})`
      throw new DaemonGitError(409, detail)
    } catch (error: unknown) {
      if (error instanceof DaemonGitError) throw error
      if (combined.aborted) {
        throw new DaemonGitError(504, `git ${verb} timed out or was cancelled`, 'TIMEOUT')
      }
      const msg = error instanceof Error ? error.message : String(error)
      throw new DaemonGitError(409, msg || `git ${verb} failed`)
    }
  }

  async function fetchDiff(repoRoot: string, diffOptions: DaemonGitDiffOptions = {}): Promise<string> {
    const { baseRef, staged = false, filePath, signal } = diffOptions
    if (baseRef !== undefined && baseRef !== '' && !isSafeGitRef(baseRef)) {
      throw new DaemonGitError(400, 'Invalid baseRef', 'INVALID_REF')
    }
    if (filePath === undefined || filePath === '') {
      try {
        const res = await dispatch(
          repoRoot,
          {
            domain: 'git',
            method: 'git.diff',
            params: {
              repoPath: repoRoot,
              ...(baseRef !== undefined && baseRef !== '' ? { baseRef } : {}),
              staged,
              priority: 'normal',
            },
          },
          { timeoutMs: defaultTimeoutMs, ...(signal !== undefined ? { signal } : {}) },
        )
        if (typeof res === 'string') return res
        const rec = asRecord(res)
        if (typeof rec?.['diff'] === 'string') return rec['diff']
        if (typeof rec?.['stdout'] === 'string') return rec['stdout']
      } catch (error: unknown) {
        const isFallbackCode = error instanceof DaemonGitError
          && error.code !== undefined
          && (UNSUPPORTED_RPC_CODES.has(error.code) || error.code === 'DAEMON_RPC_ERROR')
        if (!isFallbackCode) throw error
      }
    }
    const args: string[] = ['diff', '--no-color']
    if (staged) args.push('--cached')
    if (baseRef !== undefined && baseRef !== '') args.push(baseRef)
    if (filePath !== undefined && filePath !== '') args.push('--', filePath)
    const execResult = await runGit(repoRoot, args, signal !== undefined ? { signal } : {})
    return execResult.stdout
  }

  async function fetchStatus(repoRoot: string, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    try {
      const res = await dispatch(
        repoRoot,
        {
          domain: 'git',
          method: 'git.status',
          params: { repoPath: repoRoot, priority: 'normal' },
        },
        { timeoutMs: defaultTimeoutMs, ...(signal !== undefined ? { signal } : {}) },
      )
      return asRecord(res)
    } catch (_error: unknown) {
      return null
    }
  }

  async function checkInProgressMarkers(
    repoRoot: string,
    gitDir: string,
    markers: readonly string[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    let fact: Record<string, unknown> | null = null
    try {
      fact = asRecord(
        await dispatch(
          repoRoot,
          {
            domain: 'git',
            method: 'git.probeFact',
            params: { repoPath: repoRoot, priority: 'normal' },
          },
          { timeoutMs: defaultTimeoutMs, ...(signal !== undefined ? { signal } : {}) },
        ),
      )
    } catch (_error: unknown) {
      // Fall back to probing individual git metadata marker files.
    }
    if (typeof fact?.['mergeInProgress'] === 'boolean') {
      return fact['mergeInProgress']
    }
    const normalizedGitDir = gitDir.replaceAll('\\', '/')
    for (const marker of markers) {
      const target = posixPath.join(normalizedGitDir, marker.replaceAll('\\', '/'))
      let info: Record<string, unknown> | null = null
      try {
        info = asRecord(
          await dispatch(
            repoRoot,
            { domain: 'fs', method: 'fs.stat', params: { path: target } },
            { timeoutMs: defaultTimeoutMs, ...(signal !== undefined ? { signal } : {}) },
          ),
        )
      } catch (_error: unknown) {
        // Ignore missing marker errors and continue checking remaining markers.
      }
      if (info !== null && info['exists'] !== false) return true
    }
    return false
  }

  async function statFile(
    repoRoot: string,
    relPath: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    const target = posixPath.join(repoRoot.replaceAll('\\', '/'), relPath.replaceAll('\\', '/'))
    try {
      const info = asRecord(
        await dispatch(
          repoRoot,
          { domain: 'fs', method: 'fs.stat', params: { path: target } },
          { timeoutMs: defaultTimeoutMs, ...(signal !== undefined ? { signal } : {}) },
        ),
      )
      if (info === null || info['exists'] === false) return null
      return info
    } catch (_error: unknown) {
      return null
    }
  }

  return {
    machineId,
    runGit,
    fetchDiff,
    fetchStatus,
    checkInProgressMarkers,
    statFile,
  }
}
