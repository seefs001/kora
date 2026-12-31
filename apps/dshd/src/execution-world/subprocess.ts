/**
 * Execution World subprocess (`subprocess.exec`) and OS-sandboxed execution (`sandbox.exec` / `sandbox.run`)
 * handlers with timeout enforcement, strict cwd policy checks, `NMEM_AGENT_ID` scrubbing,
 * ephemeral in-memory step credentials, and native Seatbelt / bubblewrap+Landlock sandboxing when available.
 *
 * @module @deepseek-ai/dsh-dshd/execution-world/subprocess
 */

import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { constants, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DaemonSandboxCapability, ExecutionPolicyPayload } from '@deepseek-ai/dsh-daemon-protocol'
import { assertPathAccess, buildSanitizedEnv } from '../policy.ts'
import { ExecutionWorldError, type ExecutionCallContext } from './errors.ts'

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024
const KILL_GRACE_MS = 1_500

/** Input parameters for `subprocess.exec` and `sandbox.exec`. */
export interface SubprocessExecParams {
  /** Executable command or path. */
  readonly command: string
  /** Argument vector passed verbatim (no shell interpolation). */
  readonly args?: readonly string[]
  /** Working directory (validated against active policy). */
  readonly cwd?: string
  /** Optional caller-supplied environment overrides (filtered by policy scrub rules). */
  readonly env?: Readonly<Record<string, string>>
  /** Optional stdin text to pipe into the subprocess. */
  readonly stdin?: string
  /** Hard execution timeout in milliseconds (defaults to 60s). */
  readonly timeoutMs?: number
  /** Maximum bytes to capture per stream (defaults to 4 MiB). */
  readonly maxOutputBytes?: number
  /** Optional sandbox backend override for `sandbox.exec` / `sandbox.run` (`'none'` is rejected). */
  readonly backend?: Exclude<DaemonSandboxCapability, 'none'>
}

/** Captured output and exit metadata from `subprocess.exec` or `sandbox.exec`. */
export interface SubprocessExecResult {
  /** Captured UTF-8 stdout. */
  readonly stdout: string
  /** Captured UTF-8 stderr. */
  readonly stderr: string
  /** Process exit code, or `null` if terminated by signal. */
  readonly exitCode: number | null
  /** Terminating signal name, or `null` on normal exit. */
  readonly signal: NodeJS.Signals | null
  /** Whether the subprocess hit `timeoutMs`. */
  readonly timedOut: boolean
  /** Elapsed wall-clock execution duration in milliseconds. */
  readonly durationMs: number
  /** Whether stdout or stderr exceeded `maxOutputBytes`. */
  readonly truncated: boolean
  /** Effective sandbox backend applied (`none` for plain `subprocess.exec`). */
  readonly sandboxBackend: DaemonSandboxCapability
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK)
    return true
  } catch (_err) {
    return false
  }
}

/**
 * Probe the local OS for native sandboxing capabilities (`seatbelt`, `bwrap_landlock`, `windows_acl`, or `none`).
 * @returns Detected {@link DaemonSandboxCapability}.
 */
export async function probeSandboxCapability(): Promise<DaemonSandboxCapability> {
  if (process.platform === 'darwin') {
    return (await isExecutable('/usr/bin/sandbox-exec')) ? 'seatbelt' : 'none'
  }
  if (process.platform === 'linux') {
    const bwrapCandidates = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap']
    for (const candidate of bwrapCandidates) {
      if (await isExecutable(candidate)) return 'bwrap_landlock'
    }
    return 'none'
  }
  if (process.platform === 'win32') {
    return 'windows_acl'
  }
  return 'none'
}

function escapeSbplString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

function canonicalizeSandboxPath(targetPath: string, baseDir?: string): string {
  const abs = baseDir !== undefined ? resolve(baseDir, targetPath) : resolve(targetPath)
  try {
    return realpathSync(abs)
  } catch (_err) {
    return abs
  }
}

function buildSeatbeltProfile(
  workspaceRoot: string,
  writePaths: readonly string[],
  readOnlyPaths: readonly string[],
  allowNetwork: boolean,
  profileDir: string,
): string {
  const realWorkspaceRoot = canonicalizeSandboxPath(workspaceRoot)
  const absProfileDir = resolve(profileDir)
  const realProfileDir = canonicalizeSandboxPath(absProfileDir)

  const lines: string[] = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write* (subpath "/dev"))',
    '(allow file-write* (subpath "/tmp"))',
    '(allow file-write* (subpath "/private/tmp"))',
  ]
  for (const writeRoot of writePaths) {
    const resolvedRoot = canonicalizeSandboxPath(writeRoot, realWorkspaceRoot)
    lines.push(`(allow file-write* (subpath "${escapeSbplString(resolvedRoot)}"))`)
  }
  for (const roPath of readOnlyPaths) {
    const resolvedRo = canonicalizeSandboxPath(roPath, realWorkspaceRoot)
    lines.push(`(deny file-write* (subpath "${escapeSbplString(resolvedRo)}"))`)
  }
  // Place daemon profile deny rules LAST because Seatbelt SBPL evaluates last-match-wins.
  lines.push(`(deny file-read* file-write* (subpath "${escapeSbplString(realProfileDir)}"))`)
  if (absProfileDir !== realProfileDir) {
    lines.push(`(deny file-read* file-write* (subpath "${escapeSbplString(absProfileDir)}"))`)
  }
  if (!allowNetwork) {
    lines.push('(deny network*)')
  }
  return lines.join('\n')
}

function runChildProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
  maxOutputBytes: number,
  sandboxBackend: DaemonSandboxCapability,
  stdinText?: string,
): Promise<SubprocessExecResult> {
  return new Promise<SubprocessExecResult>((resolvePromise, rejectPromise) => {
    const startedAt = Date.now()
    const child = spawn(command, [...args], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let truncated = false
    let timedOut = false
    let settled = false

    let killTimer: ReturnType<typeof setTimeout> | undefined
    const timeoutTimer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      killTimer = setTimeout(() => {
        child.kill('SIGKILL')
      }, KILL_GRACE_MS)
      killTimer.unref()
    }, timeoutMs)
    timeoutTimer.unref()

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxOutputBytes) {
        truncated = true
        return
      }
      const remaining = maxOutputBytes - stdoutBytes
      if (chunk.byteLength > remaining) {
        stdoutChunks.push(chunk.subarray(0, remaining))
        stdoutBytes += remaining
        truncated = true
      } else {
        stdoutChunks.push(chunk)
        stdoutBytes += chunk.byteLength
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxOutputBytes) {
        truncated = true
        return
      }
      const remaining = maxOutputBytes - stderrBytes
      if (chunk.byteLength > remaining) {
        stderrChunks.push(chunk.subarray(0, remaining))
        stderrBytes += remaining
        truncated = true
      } else {
        stderrChunks.push(chunk)
        stderrBytes += chunk.byteLength
      }
    })

    child.on('error', (err: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      rejectPromise(new ExecutionWorldError('INTERNAL_ERROR', `Failed to spawn "${command}": ${err.message}`))
    })

    child.on('close', (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      resolvePromise({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode,
        signal,
        timedOut,
        durationMs: Date.now() - startedAt,
        truncated,
        sandboxBackend,
      })
    })

    if (stdinText !== undefined) {
      child.stdin.end(stdinText, 'utf8')
    } else {
      child.stdin.end()
    }
  })
}

/**
 * Execute an internal daemon-vetted subprocess (such as a policy-checked Git command)
 * under cwd validation, env scrubbing, step-scoped in-memory credentials, and timeouts.
 * @param params - Command, args, cwd, env, and timeout configuration.
 * @param ctx - Active execution call context.
 * @returns Captured {@link SubprocessExecResult}.
 */
export async function runSanitizedSubprocess(
  params: SubprocessExecParams,
  ctx: ExecutionCallContext,
): Promise<SubprocessExecResult> {
  if (params.command.trim().length === 0) {
    throw new ExecutionWorldError('POLICY_DENIED', 'subprocess.exec command must not be empty.')
  }
  const targetCwd = params.cwd ?? ctx.policy?.workspaceRoot ?? ctx.fallbackRoot ?? process.cwd()
  const cwdAccess = await assertPathAccess(targetCwd, 'read', {
    policy: ctx.policy,
    profileDir: ctx.profileDir,
    fallbackRoot: ctx.fallbackRoot,
  })
  const env = buildSanitizedEnv(process.env, {
    policy: ctx.policy,
    extraEnv: params.env,
    stepLease: ctx.stepLease,
    stepSecretValue: ctx.stepSecretValue,
  })
  const timeoutMs = Math.max(100, params.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = Math.max(1024, params.maxOutputBytes ?? MAX_CAPTURE_BYTES)
  return runChildProcess(
    params.command,
    params.args ?? [],
    cwdAccess.realPath,
    env,
    timeoutMs,
    maxOutputBytes,
    'none',
    params.stdin,
  )
}

function policyRequiresSandbox(policy: ExecutionPolicyPayload | undefined): boolean {
  if (policy === undefined) return false
  if (!policy.allowNetwork) return true
  if (policy.grantTier !== 'full_access') return true
  if (policy.readOnlyPaths !== undefined && policy.readOnlyPaths.length > 0) return true
  const hasUnrestrictedWrite = policy.writePaths.some(entry => entry.trim() === '/')
  return !hasUnrestrictedWrite
}

/**
 * Execute a subprocess under policy cwd validation, `NMEM_AGENT_ID` env scrubbing,
 * step-scoped in-memory credential injection, and timeout enforcement.
 * Rejects calls under `read_only` execution grants, and routes any policy with network
 * restrictions, read-only path exclusions, or scoped write roots through the OS sandbox
 * backend (failing closed with `POLICY_DENIED` when no OS sandbox is available).
 * @param params - Command, args, cwd, env, and timeout configuration.
 * @param ctx - Active execution call context.
 * @returns Captured {@link SubprocessExecResult}.
 */
export async function handleSubprocessExec(
  params: SubprocessExecParams,
  ctx: ExecutionCallContext,
): Promise<SubprocessExecResult> {
  if (ctx.policy !== undefined && ctx.policy.grantTier === 'read_only') {
    throw new ExecutionWorldError('POLICY_DENIED', 'subprocess.exec is forbidden under read_only execution grant.')
  }
  if (policyRequiresSandbox(ctx.policy)) {
    return handleSandboxExec(params, ctx)
  }
  return runSanitizedSubprocess(params, ctx)
}

/**
 * Execute a command inside a mandatory OS sandbox (`sandbox-exec` on macOS or `bwrap` on Linux).
 * Fails closed with `POLICY_DENIED` if no OS sandbox backend is available or if `backend: 'none'` is requested.
 * @param params - Command, args, cwd, optional backend override, and timeout configuration.
 * @param ctx - Active execution call context.
 * @returns Captured {@link SubprocessExecResult} tagged with the active `sandboxBackend`.
 */
export async function handleSandboxExec(
  params: SubprocessExecParams,
  ctx: ExecutionCallContext,
): Promise<SubprocessExecResult> {
  if (params.command.trim().length === 0) {
    throw new ExecutionWorldError('POLICY_DENIED', 'sandbox.exec command must not be empty.')
  }
  if ((params.backend as string | undefined) === 'none') {
    throw new ExecutionWorldError('POLICY_DENIED', 'sandbox.exec forbids disabling OS sandboxing via backend="none".')
  }
  const targetCwd = params.cwd ?? ctx.policy?.workspaceRoot ?? ctx.fallbackRoot ?? process.cwd()
  const cwdAccess = await assertPathAccess(targetCwd, 'read', {
    policy: ctx.policy,
    profileDir: ctx.profileDir,
    fallbackRoot: ctx.fallbackRoot,
  })
  const env = buildSanitizedEnv(process.env, {
    policy: ctx.policy,
    extraEnv: params.env,
    stepLease: ctx.stepLease,
    stepSecretValue: ctx.stepSecretValue,
  })
  const timeoutMs = Math.max(100, params.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = Math.max(1024, params.maxOutputBytes ?? MAX_CAPTURE_BYTES)
  const detected = await probeSandboxCapability()
  if (detected === 'none') {
    throw new ExecutionWorldError(
      'POLICY_DENIED',
      'No supported OS sandbox backend is available on this host; refusing unsandboxed execution.',
    )
  }
  const backend = params.backend ?? detected
  if (backend !== detected) {
    throw new ExecutionWorldError(
      'POLICY_DENIED',
      `Requested sandbox backend "${backend}" does not match available host backend "${detected}".`,
    )
  }
  const allowNetwork = ctx.policy?.allowNetwork ?? false
  let writePaths: readonly string[]
  if (ctx.policy === undefined) {
    writePaths = [cwdAccess.realPath]
  } else if (ctx.policy.grantTier === 'read_only') {
    writePaths = []
  } else {
    writePaths = ctx.policy.writePaths
  }
  const readOnlyPaths = ctx.policy?.readOnlyPaths ?? []
  const workspaceRoot = ctx.policy?.workspaceRoot ?? cwdAccess.realPath

  if (backend === 'seatbelt' && process.platform === 'darwin') {
    const profile = buildSeatbeltProfile(
      workspaceRoot,
      writePaths,
      readOnlyPaths,
      allowNetwork,
      ctx.profileDir,
    )
    return runChildProcess(
      '/usr/bin/sandbox-exec',
      ['-p', profile, params.command, ...(params.args ?? [])],
      cwdAccess.realPath,
      env,
      timeoutMs,
      maxOutputBytes,
      'seatbelt',
      params.stdin,
    )
  }

  if (backend === 'bwrap_landlock' && process.platform === 'linux') {
    const realWorkspaceRoot = canonicalizeSandboxPath(workspaceRoot)
    const realProfileDir = canonicalizeSandboxPath(ctx.profileDir)
    const bwrapArgs: string[] = [
      '--ro-bind', '/', '/',
      '--dev', '/dev',
      '--proc', '/proc',
      '--tmpfs', '/tmp',
    ]
    for (const writeRoot of writePaths) {
      const resolvedRoot = canonicalizeSandboxPath(writeRoot, realWorkspaceRoot)
      bwrapArgs.push('--bind', resolvedRoot, resolvedRoot)
    }
    for (const roPath of readOnlyPaths) {
      const resolvedRo = canonicalizeSandboxPath(roPath, realWorkspaceRoot)
      bwrapArgs.push('--ro-bind', resolvedRo, resolvedRo)
    }
    // Mount empty tmpfs over daemon profileDir AFTER --ro-bind / / and --bind writePaths to hide all daemon secrets/sockets.
    bwrapArgs.push('--tmpfs', realProfileDir)
    if (!allowNetwork) {
      bwrapArgs.push('--unshare-net')
    }
    bwrapArgs.push('--chdir', cwdAccess.realPath, '--', params.command, ...(params.args ?? []))
    return runChildProcess(
      'bwrap',
      bwrapArgs,
      cwdAccess.realPath,
      env,
      timeoutMs,
      maxOutputBytes,
      'bwrap_landlock',
      params.stdin,
    )
  }

  throw new ExecutionWorldError(
    'POLICY_DENIED',
    `OS sandbox backend "${backend}" is not supported on platform "${process.platform}"; refusing unsandboxed execution.`,
  )
}
