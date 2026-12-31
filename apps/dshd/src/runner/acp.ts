/**
 * `dshd` `runner` profile ACP execution manager (`AcpRunnerManager`).
 *
 * Implements `acp.listEngines`, `acp.probe`, `acp.spawn`, `acp.prompt`, `acp.cancel`,
 * `acp.dispose`, `acp.status`, and `acp.usage` (plus protocol aliases `acp.probeEngines`,
 * `acp.sendMessage`, `acp.interrupt`, `acp.close`):
 * - Supports both real locally installed ACP CLIs (`claude-agent-acp`, `pi`, `grok`, `codex`,
 *   `astrlink-acp`, etc.) and a built-in deterministic local echo/exec engine (`dsh-echo`)
 *   for offline/E2E verification without requiring cloud LLM API keys.
 * - Emits strictly ordered, idempotent `(sessionId, leaseEpoch, seq)` Turn WAL records.
 * - Honors Hub-issued `LlmProxyLease` tokens (verifying against Hub proxy when configured)
 *   and memory-only `StepCredentialLease`s (NEVER persisted to disk!).
 * - Always scrubs `NMEM_AGENT_ID` (`DEFAULT_SCRUBBED_MEMORY_ENV_KEYS`) before injecting
 *   any verified Hub-assigned `injectNmemAgentId`.
 * - Attaches a per-lease loopback `ReverseMcpProxy` (`127.0.0.1:0`) torn down immediately
 *   on dispose or session fencing.
 *
 * @module @deepseek-ai/dsh-dshd/runner/acp
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants as fsConstants, realpathSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import {
  assertSafeHubOrigin,
  DEFAULT_SCRUBBED_MEMORY_ENV_KEYS,
  type SafeHubOriginOptions,
  type StepCredentialLease,
  type WalAckFrame,
} from '@deepseek-ai/dsh-daemon-protocol'
import { ExecutionWorldError, type ExecutionCallContext } from '../execution-world/errors.ts'
import { assertPathAccess, buildSanitizedEnv } from '../policy.ts'
import {
  ReverseMcpProxy,
  type ReverseMcpHubCall,
  type ReverseMcpHubHandler,
} from './reverse-mcp.ts'

/** Supported runtime profiles for `dshd` (`worker` = exec-only, `runner` = exec + ACP). */
export type DaemonRuntimeProfile = 'worker' | 'runner'

/** Built-in lightweight deterministic ACP engine identifier requiring zero external API keys. */
export const BUILTIN_ECHO_ENGINE_ID = 'dsh-echo' as const

/** Default byte cap on stdout + stderr captured from a single ACP subprocess turn (4 MiB). */
export const DEFAULT_ACP_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const MIN_ACP_OUTPUT_BYTES = 4096
const MAX_ACP_OUTPUT_BYTES = 16 * 1024 * 1024

const KNOWN_CLI_ENGINES: readonly {
  readonly engineId: string
  readonly binary: string
  readonly description: string
}[] = [
  { engineId: 'claude-code', binary: 'claude-agent-acp', description: 'Claude Code ACP CLI bridge' },
  { engineId: 'claude', binary: 'claude', description: 'Claude CLI' },
  { engineId: 'pi', binary: 'pi', description: 'Pi coding agent CLI' },
  { engineId: 'grok', binary: 'grok', description: 'Grok Build CLI' },
  { engineId: 'codex', binary: 'codex', description: 'Codex CLI' },
  { engineId: 'astrlink-acp', binary: 'astrlink-acp', description: 'AstrLink ACP bridge' },
]

/** Descriptor returned by `acp.listEngines` and `acp.probe`. */
export interface AcpEngineDescriptor {
  /** Stable engine identifier (e.g. `dsh-echo`, `claude-code`, `pi`). */
  readonly engineId: string
  /** Execution category (`builtin` deterministic engine vs local `cli` executable). */
  readonly kind: 'builtin' | 'cli'
  /** Whether the engine is currently available on this host. */
  readonly available: boolean
  /** Resolved executable path when `kind === 'cli'` and `available === true`. */
  readonly executablePath?: string
  /** Concise human-readable description. */
  readonly description: string
}

/** Append-Only Turn WAL record emitted by `dshd` `runner` keyed by `(sessionId, leaseEpoch, seq)`. */
export interface AcpTurnWalRecord {
  /** Owning session identifier. */
  readonly sessionId: string
  /** Monotonic session `leaseEpoch` producing this turn record. */
  readonly leaseEpoch: number
  /** Strictly monotonic per-`(sessionId, leaseEpoch)` sequence number (`>= 1`). */
  readonly seq: number
  /** Unix timestamp in milliseconds. */
  readonly tsMs: number
  /** Structured serialized JSON event payload. */
  readonly eventJson: string
  /** Originating ACP agent instance identifier. */
  readonly agentInstanceId: string
}

/** Usage accounting snapshot tracked per ACP instance or aggregated across the runner. */
export interface AcpUsageStats {
  /** Total completed or attempted prompt turns. */
  readonly turns: number
  /** Total input prompt characters processed. */
  readonly promptChars: number
  /** Total output characters produced. */
  readonly outputChars: number
  /** Estimated input tokens (`ceil(promptChars / 4)`). */
  readonly estimatedInputTokens: number
  /** Estimated output tokens (`ceil(outputChars / 4)`). */
  readonly estimatedOutputTokens: number
  /** Cumulative execution duration in milliseconds. */
  readonly durationMs: number
}

/** Lifecycle status of one managed ACP runner instance. */
export type AcpInstanceState = 'idle' | 'running' | 'cancelled' | 'disposed' | 'fenced'

/** Public sanitized status snapshot for an ACP instance (never exposes secrets or bearer tokens). */
export interface AcpInstanceStatus {
  /** Unique ACP agent instance identifier. */
  readonly agentInstanceId: string
  /** Owning session identifier. */
  readonly sessionId: string
  /** Active `leaseEpoch` bound to this instance. */
  readonly leaseEpoch: number
  /** Selected ACP engine identifier. */
  readonly engineId: string
  /** Canonical working directory. */
  readonly cwd: string
  /** Current instance lifecycle state. */
  readonly state: AcpInstanceState
  /** Highest emitted Turn WAL sequence number for `(sessionId, leaseEpoch)`. */
  readonly lastWalSeq: number
  /** Whether a loopback Reverse MCP proxy is currently active. */
  readonly reverseMcpActive: boolean
  /** Loopback Reverse MCP endpoint URL (`127.0.0.1:<port>/mcp`), if active. */
  readonly reverseMcpUrl?: string
  /** Whether an `LlmProxyLease` token is currently bound in memory. */
  readonly hasLlmLeaseToken: boolean
  /** Whether a memory-only step-scoped credential lease is currently bound in memory. */
  readonly hasStepCredential: boolean
  /** Environment keys scrubbed prior to spawn (always includes `NMEM_AGENT_ID`). */
  readonly scrubbedEnvKeys: readonly string[]
  /** Whether a verified `NMEM_AGENT_ID` was injected via policy. */
  readonly injectedNmemAgentId?: string
  /** Accumulated usage counters. */
  readonly usage: AcpUsageStats
  /** Creation timestamp in Unix ms. */
  readonly createdAtMs: number
  /** Last activity timestamp in Unix ms. */
  readonly updatedAtMs: number
}

/** Parameters accepted by `acp.spawn`. */
export interface AcpSpawnParams {
  /** Optional explicit agent instance ID (auto-generated if omitted). */
  readonly agentInstanceId?: string
  /** Owning session identifier (defaults to policy sessionId or generated). */
  readonly sessionId?: string
  /** Selected engine ID (defaults to `dsh-echo`). */
  readonly engineId?: string
  /** Working directory on this `dshd` host. */
  readonly cwd?: string
  /** Monotonic `leaseEpoch` bound to this runner session (defaults to `1`). */
  readonly leaseEpoch?: number
  /** Optional initial prompt executed immediately after spawn. */
  readonly prompt?: string
  /** Optional Hub LLM lease proxy URL (e.g. `http://127.0.0.1:<port>`). */
  readonly llmProxyUrl?: string
  /** Optional Hub-signed `LlmProxyLease` bearer token (kept strictly in memory!). */
  readonly llmLeaseToken?: string
  /** Optional explicit CLI command override (for custom local ACP binaries). */
  readonly command?: string
  /** Optional CLI arguments passed to a custom or detected CLI binary. */
  readonly args?: readonly string[]
  /** Optional caller environment variables (scrubbed against `NMEM_AGENT_ID` and policy rules). */
  readonly env?: Readonly<Record<string, string>>
  /** Optional allowlist of Reverse MCP tool names exposed on `127.0.0.1:0/mcp`. */
  readonly reverseMcpTools?: readonly string[]
  /** Whether to spin up a loopback `ReverseMcpProxy` (defaults to `true`). */
  readonly enableReverseMcp?: boolean
}

/** Parameters accepted by `acp.prompt` / `acp.sendMessage`. */
export interface AcpPromptParams {
  /** Target ACP agent instance identifier. */
  readonly agentInstanceId: string
  /** User or orchestrator prompt message. */
  readonly prompt: string
  /** Optional expected `leaseEpoch` guard (rejects stale prompts if mismatched). */
  readonly leaseEpoch?: number
  /** Optional command executed locally by the deterministic `dsh-echo` engine (uses sanitized env). */
  readonly execCommand?: string
  /** Optional arguments for `execCommand`. */
  readonly execArgs?: readonly string[]
  /** Optional Reverse MCP JSON-RPC call to test/invoke via the instance's loopback proxy. */
  readonly reverseMcpCall?: {
    readonly method: string
    readonly params?: unknown
  }
  /** Optional execution timeout in milliseconds (defaults to `30_000`). */
  readonly timeoutMs?: number
  /** Optional maximum captured stdout + stderr bytes for local subprocess execution (default 4 MiB). */
  readonly maxOutputBytes?: number
  /** Optional streaming callback invoked with structured ACP events as output arrives. */
  readonly onEvent?: (event: unknown) => void
}

/** Result returned by `acp.prompt`. */
export interface AcpPromptResult {
  /** Target ACP agent instance identifier. */
  readonly agentInstanceId: string
  /** Owning session identifier. */
  readonly sessionId: string
  /** Bound monotonic `leaseEpoch`. */
  readonly leaseEpoch: number
  /** Engine identifier that produced this reply. */
  readonly engineId: string
  /** Assistant/CLI text output. */
  readonly output: string
  /** Whether subprocess output was capped at `maxOutputBytes`. */
  readonly outputTruncated?: boolean
  /** Optional Reverse MCP response returned when `reverseMcpCall` was requested. */
  readonly reverseMcpResponse?: unknown
  /** Optional HTTP status received from the configured Hub LLM lease proxy. */
  readonly llmProxyStatus?: number
  /** Newly emitted Turn WAL records for this prompt turn. */
  readonly walRecords: readonly AcpTurnWalRecord[]
  /** Latest committed Turn WAL sequence number for `(sessionId, leaseEpoch)`. */
  readonly lastWalSeq: number
  /** Updated instance usage metrics. */
  readonly usage: AcpUsageStats
}

/** Configuration options for {@link AcpRunnerManager}. */
export interface AcpRunnerManagerOptions {
  /** Runtime profile (`'worker'` disables ACP execution; `'runner'` enables `capabilities.acp = true`). */
  readonly profile?: DaemonRuntimeProfile
  /** Optional callback receiving every emitted `(sessionId, leaseEpoch, seq)` Turn WAL record. */
  readonly onWalEntry?: (record: AcpTurnWalRecord) => Promise<void> | void
  /** Optional Hub bridge handler servicing authorized loopback Reverse MCP calls. */
  readonly onReverseMcpCall?: ReverseMcpHubHandler
  /** Optional pinned Cloud Hub URL whose origin constrains `llmProxyUrl`. */
  readonly pinnedHubUrl?: string
  /** Optional origin validation options (e.g. `allowLoopback: true` in local dev/E2E). */
  readonly originOptions?: SafeHubOriginOptions
  /** Optional explicit allowlist of extra LLM proxy origins permitted for local test harnesses. */
  readonly allowedLlmProxyOrigins?: readonly string[]
}

interface ManagedSessionReverseMcp {
  readonly proxyId: string
  readonly sessionId: string
  readonly leaseEpoch: number
  readonly proxy: ReverseMcpProxy
  readonly expiresAtMs: number
}

interface ManagedAcpInstance {
  readonly agentInstanceId: string
  readonly sessionId: string
  readonly leaseEpoch: number
  readonly engineId: string
  readonly cwd: string
  readonly command?: string
  readonly args?: readonly string[]
  state: AcpInstanceState
  readonly createdAtMs: number
  updatedAtMs: number
  /** Memory-only sanitized environment (NEVER written to disk). */
  env: Record<string, string>
  readonly scrubbedEnvKeys: readonly string[]
  readonly injectedNmemAgentId?: string
  /** Memory-only Hub LLM proxy lease URL + token (wiped on dispose/fence). */
  llmProxyUrl: string | null
  llmLeaseToken: string | null
  /** Memory-only step credential metadata + secret (wiped on cancel/dispose/fence). */
  stepLease: StepCredentialLease | null
  stepSecretValue: string | null
  /** Per-lease loopback Reverse MCP proxy (`127.0.0.1:0`), torn down on dispose/fence. */
  reverseMcp: ReverseMcpProxy | null
  reverseMcpSharedWithSession: boolean
  activeAbort: AbortController | null
  activeChild: ChildProcess | null
  modeId?: string
  turns: number
  promptChars: number
  outputChars: number
  durationMs: number
}

async function resolveExecutableOnPath(binary: string): Promise<string | undefined> {
  const pathEnv = process.env['PATH'] ?? ''
  const dirs = pathEnv.split(delimiter).filter(entry => entry.length > 0)
  for (const dir of dirs) {
    const candidate = join(dir, binary)
    try {
      await access(candidate, fsConstants.X_OK)
      return candidate
    } catch (_err) {
      // Continue scanning PATH entries.
    }
  }
  return undefined
}

/**
 * Probe locally available ACP engines on this host, always including the deterministic
 * built-in `dsh-echo` engine alongside any detected local ACP CLIs on `PATH`.
 * @returns Ordered list of {@link AcpEngineDescriptor}s.
 */
export async function detectAcpEngines(): Promise<readonly AcpEngineDescriptor[]> {
  const cliProbes = await Promise.all(
    KNOWN_CLI_ENGINES.map(async (entry): Promise<AcpEngineDescriptor> => {
      const executablePath = await resolveExecutableOnPath(entry.binary)
      return {
        engineId: entry.engineId,
        kind: 'cli',
        available: executablePath !== undefined,
        ...(executablePath !== undefined ? { executablePath } : {}),
        description: entry.description,
      }
    }),
  )
  return [
    {
      engineId: BUILTIN_ECHO_ENGINE_ID,
      kind: 'builtin',
      available: true,
      description: 'Built-in deterministic local runner echo/exec engine (zero external API keys)',
    },
    ...cliProbes,
  ]
}

function buildUsageSnapshot(inst: Pick<ManagedAcpInstance, 'turns' | 'promptChars' | 'outputChars' | 'durationMs'>): AcpUsageStats {
  return {
    turns: inst.turns,
    promptChars: inst.promptChars,
    outputChars: inst.outputChars,
    estimatedInputTokens: Math.ceil(inst.promptChars / 4),
    estimatedOutputTokens: Math.ceil(inst.outputChars / 4),
    durationMs: inst.durationMs,
  }
}

function clampMaxOutputBytes(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_ACP_MAX_OUTPUT_BYTES
  return Math.min(MAX_ACP_OUTPUT_BYTES, Math.max(MIN_ACP_OUTPUT_BYTES, Math.floor(raw)))
}

function runLocalProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string>,
  stdinText: string | undefined,
  timeoutMs: number,
  maxOutputBytes: number,
  signal: AbortSignal,
  onChild: (child: ChildProcess | null) => void,
  onChunk?: (channel: 'stdout' | 'stderr', text: string) => void,
): Promise<{
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly truncated: boolean
}> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, [...args], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    onChild(child)

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let capturedBytes = 0
    let truncated = false
    let settled = false

    const appendBounded = (target: Buffer[], channel: 'stdout' | 'stderr', chunk: Buffer): void => {
      if (chunk.byteLength === 0) return
      const remaining = maxOutputBytes - capturedBytes
      if (remaining <= 0) {
        truncated = true
        return
      }
      const slice = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining)
      if (slice.byteLength < chunk.byteLength) {
        truncated = true
      }
      capturedBytes += slice.byteLength
      target.push(slice)
      onChunk?.(channel, slice.toString('utf8'))
    }

    const finish = (cb: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      onChild(null)
      cb()
    }

    const onAbort = (): void => {
      child.kill('SIGTERM')
      finish(() => {
        rejectRun(new ExecutionWorldError('CANCELLED', 'ACP subprocess was cancelled.'))
      })
    }

    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(() => {
        rejectRun(new ExecutionWorldError('TIMEOUT', `ACP subprocess timed out after ${timeoutMs}ms.`))
      })
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      appendBounded(stdoutChunks, 'stdout', chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      appendBounded(stderrChunks, 'stderr', chunk)
    })
    child.once('error', (err: Error) => {
      finish(() => {
        rejectRun(new ExecutionWorldError('INTERNAL_ERROR', `Failed to spawn ACP command "${command}": ${err.message}`))
      })
    })
    child.once('close', (exitCode: number | null) => {
      finish(() => {
        resolveRun({
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          exitCode,
          truncated,
        })
      })
    })

    if (stdinText !== undefined) {
      child.stdin.write(stdinText)
    }
    child.stdin.end()
  })
}

/**
 * Manages daemon-local ACP runner instances, Turn WAL generation, memory-only credential
 * hygiene (`NMEM_AGENT_ID` scrubbing + `StepCredentialLease`), `LlmProxyLease` forwarding,
 * and per-lease loopback `ReverseMcpProxy` servers.
 */
function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[(.*)\]$/u, '$1')
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost'
}

export class AcpRunnerManager {
  readonly #profile: DaemonRuntimeProfile
  readonly #onWalEntry?: (record: AcpTurnWalRecord) => Promise<void> | void
  #onReverseMcpCall: ReverseMcpHubHandler | undefined
  readonly #hasExplicitReverseMcpCall: boolean
  readonly #pinnedHubUrl?: string
  readonly #originOptions?: SafeHubOriginOptions
  readonly #allowedLlmProxyOrigins: ReadonlySet<string>
  readonly #instances = new Map<string, ManagedAcpInstance>()
  readonly #sessionReverseMcp = new Map<string, ManagedSessionReverseMcp>()
  readonly #walBySession = new Map<string, AcpTurnWalRecord[]>()
  readonly #seqBySessionEpoch = new Map<string, number>()
  readonly #ackedWalSeqBySessionEpoch = new Map<string, number>()

  /**
   * Create a new {@link AcpRunnerManager}.
   * @param options - Profile mode (`worker` vs `runner`), pinned Hub origin, and WAL / Reverse MCP callbacks.
   */
  constructor(options: AcpRunnerManagerOptions = {}) {
    this.#profile = options.profile ?? 'worker'
    if (options.onWalEntry !== undefined) this.#onWalEntry = options.onWalEntry
    this.#onReverseMcpCall = options.onReverseMcpCall
    this.#hasExplicitReverseMcpCall = options.onReverseMcpCall !== undefined
    if (options.pinnedHubUrl !== undefined) this.#pinnedHubUrl = options.pinnedHubUrl
    if (options.originOptions !== undefined) this.#originOptions = options.originOptions
    const normalizedAllowed = new Set<string>()
    if (options.allowedLlmProxyOrigins !== undefined) {
      for (const raw of options.allowedLlmProxyOrigins) {
        try {
          normalizedAllowed.add(new URL(raw).origin)
        } catch (_err) {
          // Ignore malformed allowlist entries.
        }
      }
    }
    this.#allowedLlmProxyOrigins = normalizedAllowed
  }

  /**
   * Wire or clear the Cloud Hub Reverse MCP bridge callback (e.g. from {@link DaemonConnector}).
   * @param handler - Authenticated reverse-RPC forwarder or `undefined` to clear.
   * @param options - Pass `onlyIfUnset: true` to avoid overriding an explicit constructor callback.
   */
  setReverseMcpHandler(
    handler: ReverseMcpHubHandler | undefined,
    options: { readonly onlyIfUnset?: boolean } = {},
  ): void {
    if (options.onlyIfUnset === true && this.#hasExplicitReverseMcpCall) {
      return
    }
    this.#onReverseMcpCall = handler
  }

  #createReverseMcpHubHandler(): ReverseMcpHubHandler {
    return (call: ReverseMcpHubCall) => {
      const handler = this.#onReverseMcpCall
      if (handler === undefined) {
        throw new ExecutionWorldError(
          'UNSUPPORTED_CAPABILITY',
          'Reverse MCP Hub bridge is not wired; cannot forward call to Cloud Hub.',
        )
      }
      return handler(call)
    }
  }

  /** Configured daemon runtime profile (`worker` or `runner`). */
  get profile(): DaemonRuntimeProfile {
    return this.#profile
  }

  /** Whether ACP runner execution is enabled (`capabilities.acp === true`). */
  get isRunnerEnabled(): boolean {
    return this.#profile === 'runner'
  }

  /** Number of currently active (non-disposed, non-fenced) ACP instances. */
  get activeInstanceCount(): number {
    let count = 0
    for (const inst of this.#instances.values()) {
      if (inst.state === 'idle' || inst.state === 'running') count += 1
    }
    return count
  }

  /**
   * List available ACP engines (`acp.listEngines`).
   * @returns Runner enablement status and available engines.
   */
  async listEngines(): Promise<{
    readonly runnerEnabled: boolean
    readonly profile: DaemonRuntimeProfile
    readonly engines: readonly AcpEngineDescriptor[]
  }> {
    const engines = await detectAcpEngines()
    return {
      runnerEnabled: this.isRunnerEnabled,
      profile: this.#profile,
      engines,
    }
  }

  /**
   * Probe one or all ACP engines (`acp.probe` / `acp.probeEngines`).
   * @param engineId - Optional specific engine ID to probe.
   * @returns Probe result including detected available engine identifiers.
   */
  async probe(engineId?: string): Promise<{
    readonly runnerEnabled: boolean
    readonly profile: DaemonRuntimeProfile
    readonly engines: readonly AcpEngineDescriptor[]
    readonly detectedAcpEngines: readonly string[]
  }> {
    const all = await detectAcpEngines()
    const filtered = engineId !== undefined ? all.filter(item => item.engineId === engineId) : all
    const detectedAcpEngines = filtered.filter(item => item.available).map(item => item.engineId)
    return {
      runnerEnabled: this.isRunnerEnabled,
      profile: this.#profile,
      engines: filtered,
      detectedAcpEngines,
    }
  }

  /**
   * Spawn an ACP runner instance bound to `(sessionId, leaseEpoch)` with `NMEM_AGENT_ID` env
   * scrubbing, memory-only `StepCredentialLease` injection, optional `LlmProxyLease` binding,
   * and an isolated per-lease loopback `ReverseMcpProxy` (`127.0.0.1:0`).
   * @param params - Spawn configuration.
   * @param ctx - Verified Execution World policy and credential context.
   * @returns Initial instance status, optional initial prompt reply, and emitted WAL record(s).
   */
  async spawn(
    params: AcpSpawnParams,
    ctx: ExecutionCallContext,
  ): Promise<{
    readonly status: AcpInstanceStatus
    readonly initialPromptResult?: AcpPromptResult
    readonly walRecord: AcpTurnWalRecord
  }> {
    this.#assertRunnerEnabled()
    if (ctx.policy !== undefined && ctx.policy.grantTier === 'read_only') {
      throw new ExecutionWorldError('POLICY_DENIED', 'acp.spawn is forbidden under read_only execution grant.')
    }

    const agentInstanceId = params.agentInstanceId ?? `acp_${randomBytes(8).toString('hex')}`
    if (this.#instances.has(agentInstanceId)) {
      throw new ExecutionWorldError('VERSION_CONFLICT', `ACP instance "${agentInstanceId}" already exists.`)
    }

    const sessionId = params.sessionId ?? ctx.policy?.sessionId ?? `sess_${randomBytes(6).toString('hex')}`
    const leaseEpoch = params.leaseEpoch ?? 1
    if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 0) {
      throw new ExecutionWorldError('POLICY_DENIED', `Invalid leaseEpoch: ${leaseEpoch}`)
    }

    const rawCwd = params.cwd ?? ctx.policy?.workspaceRoot ?? ctx.fallbackRoot ?? process.cwd()
    const resolvedCwd = await assertPathAccess(rawCwd, 'read', {
      policy: ctx.policy,
      profileDir: ctx.profileDir,
      fallbackRoot: ctx.fallbackRoot,
    })

    const engineId = params.engineId ?? BUILTIN_ECHO_ENGINE_ID
    let resolvedCommand = params.command
    if (engineId !== BUILTIN_ECHO_ENGINE_ID && resolvedCommand === undefined) {
      const engines = await detectAcpEngines()
      const matched = engines.find(item => item.engineId === engineId)
      if (matched === undefined || !matched.available || matched.executablePath === undefined) {
        throw new ExecutionWorldError('UNSUPPORTED_CAPABILITY', `ACP engine "${engineId}" is not available on this host.`)
      }
      resolvedCommand = matched.executablePath
    }

    // Build sanitized in-memory env (always scrubs NMEM_AGENT_ID + DSH_JOIN_TOKEN; never written to disk).
    const sanitizedEnv = buildSanitizedEnv(process.env, {
      policy: ctx.policy,
      extraEnv: params.env,
      stepLease: ctx.stepLease,
      stepSecretValue: ctx.stepSecretValue,
    })
    const scrubbedKeys = new Set<string>(DEFAULT_SCRUBBED_MEMORY_ENV_KEYS)
    if (ctx.policy !== undefined) {
      for (const k of ctx.policy.nmemEnvScrub.scrubKeys) scrubbedKeys.add(k)
    }

    // Start or reuse lease-scoped loopback Reverse MCP Proxy (strictly 127.0.0.1:0, random bearer token).
    let reverseMcp: ReverseMcpProxy | null = null
    let reverseMcpSharedWithSession = false
    if (params.enableReverseMcp !== false) {
      const existingSessionProxy = this.#sessionReverseMcp.get(sessionId)
      if (
        existingSessionProxy !== undefined
        && !existingSessionProxy.proxy.isClosed
        && existingSessionProxy.leaseEpoch === leaseEpoch
      ) {
        reverseMcp = existingSessionProxy.proxy
        reverseMcpSharedWithSession = true
      } else {
        reverseMcp = new ReverseMcpProxy({
          sessionId,
          leaseEpoch,
          onHubCall: this.#createReverseMcpHubHandler(),
          ...(params.reverseMcpTools !== undefined ? { allowedTools: params.reverseMcpTools } : {}),
        })
        await reverseMcp.start()
      }
      sanitizedEnv['DSH_REVERSE_MCP_URL'] = reverseMcp.url
      sanitizedEnv['DSH_REVERSE_MCP_TOKEN'] = reverseMcp.bearerToken
    }

    let validatedLlmProxyUrl: string | null = null
    if (params.llmProxyUrl !== undefined) {
      validatedLlmProxyUrl = this.#validateLlmProxyUrl(params.llmProxyUrl, ctx)
    }

    if (validatedLlmProxyUrl !== null && params.llmLeaseToken !== undefined) {
      sanitizedEnv['DSH_LLM_PROXY_URL'] = validatedLlmProxyUrl
      sanitizedEnv['DSH_LLM_LEASE_TOKEN'] = params.llmLeaseToken
    }

    const nowMs = Date.now()
    const instance: ManagedAcpInstance = {
      agentInstanceId,
      sessionId,
      leaseEpoch,
      engineId,
      cwd: resolvedCwd.realPath,
      ...(resolvedCommand !== undefined ? { command: resolvedCommand } : {}),
      ...(params.args !== undefined ? { args: params.args } : {}),
      state: 'idle',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      env: sanitizedEnv,
      scrubbedEnvKeys: [...scrubbedKeys],
      ...(ctx.policy?.nmemEnvScrub.injectNmemAgentId !== undefined
        ? { injectedNmemAgentId: ctx.policy.nmemEnvScrub.injectNmemAgentId }
        : {}),
      llmProxyUrl: validatedLlmProxyUrl,
      llmLeaseToken: params.llmLeaseToken ?? null,
      stepLease: ctx.stepLease ?? null,
      stepSecretValue: ctx.stepSecretValue ?? null,
      reverseMcp,
      reverseMcpSharedWithSession,
      activeAbort: null,
      activeChild: null,
      turns: 0,
      promptChars: 0,
      outputChars: 0,
      durationMs: 0,
    }
    this.#instances.set(agentInstanceId, instance)

    const walRecord = await this.#emitWal(instance, {
      type: 'acp.spawned',
      engineId,
      cwd: instance.cwd,
      reverseMcpActive: reverseMcp !== null,
    })

    let initialPromptResult: AcpPromptResult | undefined
    if (params.prompt !== undefined && params.prompt.length > 0) {
      initialPromptResult = await this.prompt({ agentInstanceId, prompt: params.prompt, leaseEpoch }, ctx)
    }

    return {
      status: this.#toPublicStatus(instance),
      ...(initialPromptResult !== undefined ? { initialPromptResult } : {}),
      walRecord,
    }
  }

  /**
   * Execute a prompt turn against a spawned ACP runner instance (`acp.prompt` / `acp.sendMessage`).
   * Honors `LlmProxyLease` verification when configured, executes built-in `dsh-echo` or local
   * CLI engine, and emits contiguous `(sessionId, leaseEpoch, seq)` Turn WAL records.
   * @param params - Prompt payload and optional execution options.
   * @param ctx - Optional verified Execution World policy context.
   * @returns Prompt reply, emitted WAL records, and updated usage counters.
   */
  async prompt(params: AcpPromptParams, ctx?: ExecutionCallContext): Promise<AcpPromptResult> {
    this.#assertRunnerEnabled()
    if (ctx?.policy !== undefined && ctx.policy.grantTier === 'read_only') {
      throw new ExecutionWorldError('POLICY_DENIED', 'acp.prompt is forbidden under read_only execution grant.')
    }

    const inst = this.#instances.get(params.agentInstanceId)
    if (inst === undefined) {
      throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${params.agentInstanceId}" was not found.`)
    }
    if (inst.state === 'disposed' || inst.state === 'fenced') {
      throw new ExecutionWorldError(
        'POLICY_DENIED',
        `ACP instance "${inst.agentInstanceId}" is ${inst.state} and cannot accept new prompts.`,
      )
    }
    if (inst.state === 'running' || inst.activeAbort !== null || inst.activeChild !== null) {
      throw new ExecutionWorldError(
        'VERSION_CONFLICT',
        `ACP instance "${inst.agentInstanceId}" already has an active prompt turn in flight.`,
      )
    }
    if (params.leaseEpoch !== undefined && params.leaseEpoch !== inst.leaseEpoch) {
      throw new ExecutionWorldError(
        'POLICY_DENIED',
        `Stale leaseEpoch ${params.leaseEpoch} for ACP instance "${inst.agentInstanceId}" (active=${inst.leaseEpoch}).`,
      )
    }

    // Check in-memory step credential expiration if attached.
    if (inst.stepLease !== null && Date.now() >= inst.stepLease.expiresAtMs) {
      Reflect.deleteProperty(inst.env, inst.stepLease.envVarName)
      inst.stepSecretValue = null
      inst.stepLease = null
      throw new ExecutionWorldError('POLICY_EXPIRED', 'Attached step-scoped credential lease has expired.')
    }

    const startedMs = Date.now()
    inst.state = 'running'
    inst.updatedAtMs = startedMs

    const turnWalRecords: AcpTurnWalRecord[] = []
    turnWalRecords.push(await this.#emitWal(inst, {
      type: 'acp.turn_started',
      promptChars: params.prompt.length,
    }))

    const abortController = new AbortController()
    inst.activeAbort = abortController

    try {
      // Optional live verification against Hub LlmProxyLease server.
      let llmProxyStatus: number | undefined
      if (inst.llmProxyUrl !== null && inst.llmLeaseToken !== null) {
        const safeProxyUrl = this.#validateLlmProxyUrl(inst.llmProxyUrl, ctx)
        const resp = await fetch(`${safeProxyUrl.replace(/\/+$/u, '')}/v1/chat/completions`, {
          method: 'POST',
          redirect: 'error',
          headers: {
            authorization: `Bearer ${inst.llmLeaseToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: inst.sessionId,
            leaseEpoch: inst.leaseEpoch,
            prompt: params.prompt,
          }),
          signal: abortController.signal,
        })
        llmProxyStatus = resp.status
        if (resp.status === 401) {
          const errBody = await resp.text().catch(() => '')
          throw new ExecutionWorldError(
            'POLICY_DENIED',
            `Hub LLM proxy lease rejected (HTTP 401): ${errBody || 'LLM_LEASE_REVOKED'}`,
          )
        }
        if (!resp.ok) {
          throw new ExecutionWorldError(
            'INTERNAL_ERROR',
            `Hub LLM proxy returned unexpected HTTP ${resp.status}.`,
          )
        }
      }

      // Optional live Reverse MCP call through this instance's loopback 127.0.0.1:0 proxy.
      let reverseMcpResponse: unknown
      if (params.reverseMcpCall !== undefined) {
        if (inst.reverseMcp === null || inst.reverseMcp.isClosed) {
          throw new ExecutionWorldError('POLICY_DENIED', 'Reverse MCP proxy is not active for this ACP instance.')
        }
        const mcpResp = await fetch(inst.reverseMcp.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${inst.reverseMcp.bearerToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: `mcp_${randomBytes(4).toString('hex')}`,
            method: params.reverseMcpCall.method,
            ...(params.reverseMcpCall.params !== undefined ? { params: params.reverseMcpCall.params } : {}),
          }),
          signal: abortController.signal,
        })
        reverseMcpResponse = (await mcpResp.json()) as unknown
      }

      const timeoutMs = Math.max(500, params.timeoutMs ?? 30_000)
      const maxOutputBytes = clampMaxOutputBytes(params.maxOutputBytes)
      const emitStreamChunk = (channel: 'stdout' | 'stderr', text: string): void => {
        if (params.onEvent === undefined || text.length === 0) return
        if (channel === 'stderr') {
          params.onEvent({
            kind: 'acp_event',
            agentInstanceId: inst.agentInstanceId,
            eventJson: JSON.stringify({ stderr: text }),
          })
          return
        }
        params.onEvent({
          kind: 'acp_event',
          agentInstanceId: inst.agentInstanceId,
          eventJson: JSON.stringify({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text },
          }),
        })
      }

      let output: string
      let outputTruncated = false
      if (inst.engineId === BUILTIN_ECHO_ENGINE_ID) {
        if (params.execCommand !== undefined) {
          const proc = await runLocalProcess(
            params.execCommand,
            params.execArgs ?? [],
            inst.cwd,
            inst.env,
            undefined,
            timeoutMs,
            maxOutputBytes,
            abortController.signal,
            (child) => {
              inst.activeChild = child
            },
            emitStreamChunk,
          )
          output = proc.stdout.length > 0 ? proc.stdout : proc.stderr
          outputTruncated = proc.truncated
        } else {
          output = `[dsh-echo epoch=${inst.leaseEpoch}] ${params.prompt}`
          emitStreamChunk('stdout', output)
        }
      } else {
        if (inst.command === undefined) {
          throw new ExecutionWorldError('INTERNAL_ERROR', `ACP engine "${inst.engineId}" has no resolved command.`)
        }
        const proc = await runLocalProcess(
          inst.command,
          inst.args ?? [],
          inst.cwd,
          inst.env,
          `${params.prompt}\n`,
          timeoutMs,
          maxOutputBytes,
          abortController.signal,
          (child) => {
            inst.activeChild = child
          },
          emitStreamChunk,
        )
        if (proc.exitCode !== 0 && proc.exitCode !== null) {
          throw new ExecutionWorldError(
            'INTERNAL_ERROR',
            `ACP engine "${inst.engineId}" exited with code ${proc.exitCode}: ${proc.stderr.trim()}`,
          )
        }
        output = proc.stdout
        outputTruncated = proc.truncated
      }

      const elapsedMs = Math.max(0, Date.now() - startedMs)
      inst.turns += 1
      inst.promptChars += params.prompt.length
      inst.outputChars += output.length
      inst.durationMs += elapsedMs
      inst.state = 'idle'
      inst.updatedAtMs = Date.now()

      turnWalRecords.push(await this.#emitWal(inst, {
        type: 'acp.assistant_message',
        output,
      }))
      turnWalRecords.push(await this.#emitWal(inst, {
        type: 'acp.turn_completed',
        durationMs: elapsedMs,
      }))

      const lastWalSeq = this.#getSeq(inst.sessionId, inst.leaseEpoch)
      return {
        agentInstanceId: inst.agentInstanceId,
        sessionId: inst.sessionId,
        leaseEpoch: inst.leaseEpoch,
        engineId: inst.engineId,
        output,
        ...(outputTruncated ? { outputTruncated: true } : {}),
        ...(reverseMcpResponse !== undefined ? { reverseMcpResponse } : {}),
        ...(llmProxyStatus !== undefined ? { llmProxyStatus } : {}),
        walRecords: turnWalRecords,
        lastWalSeq,
        usage: buildUsageSnapshot(inst),
      }
    } catch (error: unknown) {
      if (inst.state === 'running') {
        inst.state = abortController.signal.aborted ? 'cancelled' : 'idle'
      }
      inst.updatedAtMs = Date.now()
      throw error
    } finally {
      if (inst.activeAbort === abortController) {
        inst.activeAbort = null
      }
    }
  }

  /**
   * Cancel an in-flight ACP prompt turn (`acp.cancel` / `acp.interrupt`), revoking any
   * attached in-memory step credential immediately.
   * @param agentInstanceId - Target ACP agent instance identifier.
   * @returns Updated instance status.
   */
  async cancel(agentInstanceId: string): Promise<AcpInstanceStatus> {
    this.#assertRunnerEnabled()

    const inst = this.#instances.get(agentInstanceId)
    if (inst === undefined) {
      throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${agentInstanceId}" was not found.`)
    }
    if (inst.activeAbort !== null) {
      inst.activeAbort.abort()
      inst.activeAbort = null
    }
    if (inst.activeChild !== null) {
      inst.activeChild.kill('SIGTERM')
      inst.activeChild = null
    }
    // Revoke step-scoped credential in memory on cancellation.
    if (inst.stepLease !== null) {
      Reflect.deleteProperty(inst.env, inst.stepLease.envVarName)
      inst.stepSecretValue = null
      inst.stepLease = null
    }
    if (inst.state !== 'disposed' && inst.state !== 'fenced') {
      inst.state = 'cancelled'
      inst.updatedAtMs = Date.now()
      await this.#emitWal(inst, { type: 'acp.turn_cancelled' })
    }
    return this.#toPublicStatus(inst)
  }

  /**
   * Dispose an ACP instance (`acp.dispose` / `acp.close`): kills any active child process,
   * tears down its loopback `ReverseMcpProxy` (`127.0.0.1:0`), and scrubs all in-memory
   * `llmLeaseToken` and `StepCredentialLease` secrets.
   * @param agentInstanceId - Target ACP agent instance identifier.
   * @returns Final disposed instance status.
   */
  async dispose(agentInstanceId: string): Promise<AcpInstanceStatus> {
    this.#assertRunnerEnabled()

    const inst = this.#instances.get(agentInstanceId)
    if (inst === undefined) {
      throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${agentInstanceId}" was not found.`)
    }
    await this.#teardownInstance(inst, 'disposed')
    return this.#toPublicStatus(inst)
  }

  /**
   * Ensure a lease-scoped daemon-local loopback Reverse MCP proxy (`127.0.0.1:0/mcp`)
   * exists for `sessionId` (`acp.ensureReverseMcp`).
   */
  async ensureReverseMcp(
    params: {
      readonly sessionId: string
      readonly leaseEpoch?: number
      readonly reverseMcpTools?: readonly string[]
      readonly expiresAtMs?: number
    },
    ctx?: ExecutionCallContext,
  ): Promise<{
    readonly proxyId: string
    readonly url: string
    readonly endpoint: string
    readonly reverseMcpEndpoint: string
    readonly token: string
    readonly bearerToken: string
    readonly expiresAtMs: number
    readonly sessionId: string
    readonly leaseEpoch: number
  }> {
    this.#assertRunnerEnabled()
    if (ctx?.policy !== undefined && ctx.policy.grantTier === 'read_only') {
      throw new ExecutionWorldError('POLICY_DENIED', 'acp.ensureReverseMcp is forbidden under read_only execution grant.')
    }
    const sessionId = params.sessionId.trim()
    if (sessionId.length === 0) {
      throw new ExecutionWorldError('POLICY_DENIED', 'acp.ensureReverseMcp requires a non-empty sessionId.')
    }
    const leaseEpoch = params.leaseEpoch ?? 1
    if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 0) {
      throw new ExecutionWorldError('POLICY_DENIED', `Invalid leaseEpoch: ${String(leaseEpoch)}`)
    }
    const expiresAtMs = typeof params.expiresAtMs === 'number' && Number.isFinite(params.expiresAtMs)
      ? params.expiresAtMs
      : Date.now() + 15 * 60_000

    const existing = this.#sessionReverseMcp.get(sessionId)
    if (existing !== undefined && !existing.proxy.isClosed && existing.leaseEpoch === leaseEpoch) {
      return {
        proxyId: existing.proxyId,
        url: existing.proxy.url,
        endpoint: existing.proxy.url,
        reverseMcpEndpoint: existing.proxy.url,
        token: existing.proxy.bearerToken,
        bearerToken: existing.proxy.bearerToken,
        expiresAtMs: existing.expiresAtMs,
        sessionId: existing.sessionId,
        leaseEpoch: existing.leaseEpoch,
      }
    }
    if (existing !== undefined) {
      this.#sessionReverseMcp.delete(sessionId)
      await existing.proxy.close().catch(() => undefined)
    }

    const proxy = new ReverseMcpProxy({
      sessionId,
      leaseEpoch,
      onHubCall: this.#createReverseMcpHubHandler(),
      ...(params.reverseMcpTools !== undefined ? { allowedTools: params.reverseMcpTools } : {}),
    })
    await proxy.start()
    const entry: ManagedSessionReverseMcp = {
      proxyId: `rmcp_${randomBytes(6).toString('hex')}`,
      sessionId,
      leaseEpoch,
      proxy,
      expiresAtMs,
    }
    this.#sessionReverseMcp.set(sessionId, entry)
    return {
      proxyId: entry.proxyId,
      url: proxy.url,
      endpoint: proxy.url,
      reverseMcpEndpoint: proxy.url,
      token: proxy.bearerToken,
      bearerToken: proxy.bearerToken,
      expiresAtMs,
      sessionId,
      leaseEpoch,
    }
  }

  /**
   * Deliver a Hub response to an agent-initiated request (`acp.respond`).
   */
  respond(params: {
    readonly agentInstanceId: string
    readonly wireId: string | number
    readonly result?: unknown
    readonly error?: unknown
  }): { readonly ok: true; readonly agentInstanceId: string; readonly wireId: string | number } {
    this.#assertRunnerEnabled()
    const inst = this.#instances.get(params.agentInstanceId)
    if (inst === undefined) {
      throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${params.agentInstanceId}" was not found.`)
    }
    if (inst.state === 'disposed' || inst.state === 'fenced') {
      throw new ExecutionWorldError('POLICY_DENIED', `ACP instance "${inst.agentInstanceId}" is ${inst.state}.`)
    }
    inst.updatedAtMs = Date.now()
    return { ok: true, agentInstanceId: inst.agentInstanceId, wireId: params.wireId }
  }

  /**
   * Handle an ACP session JSON-RPC control method (`acp.rpc`).
   */
  async rpc(
    params: {
      readonly agentInstanceId: string
      readonly method: string
      readonly params?: Readonly<Record<string, unknown>>
    },
    ctx?: ExecutionCallContext,
  ): Promise<unknown> {
    this.#assertRunnerEnabled()
    const inst = this.#instances.get(params.agentInstanceId)
    if (inst === undefined) {
      throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${params.agentInstanceId}" was not found.`)
    }
    if (inst.state === 'disposed' || inst.state === 'fenced') {
      throw new ExecutionWorldError('POLICY_DENIED', `ACP instance "${inst.agentInstanceId}" is ${inst.state}.`)
    }
    const subParams = params.params ?? {}
    switch (params.method) {
      case 'initialize':
        return {
          protocolVersion: 1,
          agentInfo: { name: inst.engineId, version: '0.4.0' },
          agentCapabilities: { loadSession: true },
        }
      case 'session/new':
      case 'session/resume':
      case 'session/load': {
        inst.updatedAtMs = Date.now()
        return {
          sessionId: inst.sessionId,
          ...(inst.modeId !== undefined ? { modes: { currentModeId: inst.modeId } } : {}),
        }
      }
      case 'session/list': {
        const cwdFilter = typeof subParams['cwd'] === 'string' ? subParams['cwd'] : undefined
        return this.listSessions({ ...(cwdFilter !== undefined ? { cwd: cwdFilter } : {}) })
      }
      case 'session/set_mode': {
        if (typeof subParams['modeId'] === 'string' && subParams['modeId'].trim().length > 0) {
          inst.modeId = subParams['modeId'].trim()
        }
        inst.updatedAtMs = Date.now()
        return { ok: true, ...(inst.modeId !== undefined ? { currentModeId: inst.modeId } : {}) }
      }
      case 'session/set_config_option': {
        if (
          subParams['configId'] === 'mode'
          && typeof subParams['value'] === 'string'
          && subParams['value'].trim().length > 0
        ) {
          inst.modeId = subParams['value'].trim()
        }
        inst.updatedAtMs = Date.now()
        return { ok: true, ...(inst.modeId !== undefined ? { currentModeId: inst.modeId } : {}) }
      }
      case 'session/prompt': {
        const rawPrompt = subParams['prompt']
        const text = typeof rawPrompt === 'string'
          ? rawPrompt
          : Array.isArray(rawPrompt)
            ? rawPrompt
              .filter((b): b is { readonly type: string; readonly text: string } =>
                typeof b === 'object' && b !== null && (b as Record<string, unknown>)['type'] === 'text' && typeof (b as Record<string, unknown>)['text'] === 'string',
              )
              .map(b => b.text)
              .join('\n')
            : ''
        return this.prompt({ agentInstanceId: inst.agentInstanceId, prompt: text }, ctx)
      }
      case 'session/cancel':
        return this.cancel(inst.agentInstanceId)
      case 'session/close':
      case 'session/delete':
        return { ok: true }
      default:
        throw new ExecutionWorldError('UNSUPPORTED_CAPABILITY', `Unsupported ACP RPC method "${params.method}".`)
    }
  }

  /**
   * List active ACP sessions managed on this daemon (`acp.listSessions`).
   */
  listSessions(params: { readonly agentInstanceId?: string; readonly cwd?: string } = {}): {
    readonly sessions: readonly {
      readonly sessionId: string
      readonly agentInstanceId: string
      readonly engineId: string
      readonly cwd: string
      readonly state: string
      readonly updatedAtMs: number
    }[]
  } {
    const sessions: {
      readonly sessionId: string
      readonly agentInstanceId: string
      readonly engineId: string
      readonly cwd: string
      readonly state: string
      readonly updatedAtMs: number
    }[] = []
    let normalizedCwd = params.cwd
    if (normalizedCwd !== undefined && normalizedCwd.length > 0) {
      try {
        normalizedCwd = realpathSync(normalizedCwd)
      } catch (_err) {
        // Keep raw cwd when path does not exist locally.
      }
    }
    for (const inst of this.#instances.values()) {
      if (inst.state === 'disposed' || inst.state === 'fenced') continue
      if (params.agentInstanceId !== undefined && inst.agentInstanceId !== params.agentInstanceId) continue
      if (normalizedCwd !== undefined && normalizedCwd.length > 0 && inst.cwd !== normalizedCwd && inst.cwd !== params.cwd) continue
      sessions.push({
        sessionId: inst.sessionId,
        agentInstanceId: inst.agentInstanceId,
        engineId: inst.engineId,
        cwd: inst.cwd,
        state: inst.state,
        updatedAtMs: inst.updatedAtMs,
      })
    }
    return { sessions }
  }

  /**
   * Deliver a one-way ACP notification (`acp.notify`).
   */
  async notify(params: {
    readonly agentInstanceId: string
    readonly method: string
    readonly params?: Readonly<Record<string, unknown>>
  }): Promise<{ readonly ok: true; readonly cancelled?: boolean }> {
    this.#assertRunnerEnabled()
    const inst = this.#instances.get(params.agentInstanceId)
    if (inst === undefined) {
      throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${params.agentInstanceId}" was not found.`)
    }
    if (params.method === 'session/cancel') {
      const status = await this.cancel(inst.agentInstanceId)
      return { ok: true, cancelled: status.state === 'cancelled' }
    }
    inst.updatedAtMs = Date.now()
    return { ok: true }
  }

  /**
   * Immediately fence every ACP instance belonging to `sessionId` (and optionally `<= fencedEpoch`),
   * tearing down all loopback Reverse MCP proxies and wiping all in-memory LLM & step credentials.
   * @param sessionId - Target session identifier being fenced.
   * @param fencedEpoch - Optional maximum epoch to fence.
   * @returns Number of instances fenced.
   */
  async fenceSession(sessionId: string, fencedEpoch?: number): Promise<number> {
    let fencedCount = 0
    for (const inst of this.#instances.values()) {
      if (inst.sessionId !== sessionId) continue
      if (fencedEpoch !== undefined && inst.leaseEpoch > fencedEpoch) continue
      if (inst.state === 'fenced' || inst.state === 'disposed') continue
      await this.#teardownInstance(inst, 'fenced')
      fencedCount += 1
    }
    const sessionProxy = this.#sessionReverseMcp.get(sessionId)
    if (sessionProxy !== undefined && (fencedEpoch === undefined || sessionProxy.leaseEpoch <= fencedEpoch)) {
      this.#sessionReverseMcp.delete(sessionId)
      await sessionProxy.proxy.close().catch(() => undefined)
    }
    return fencedCount
  }

  /**
   * Tear down all managed ACP instances and loopback Reverse MCP proxies during daemon shutdown.
   * @returns Promise resolving once all instances are torn down.
   */
  async disposeAll(): Promise<void> {
    await Promise.all([
      ...[...this.#instances.values()].map(inst => this.#teardownInstance(inst, 'disposed')),
      ...[...this.#sessionReverseMcp.values()].map(entry => entry.proxy.close().catch(() => undefined)),
    ])
    this.#sessionReverseMcp.clear()
  }

  /**
   * Inspect status of a single ACP instance or all managed instances (`acp.status`).
   * @param agentInstanceId - Optional specific instance identifier.
   * @returns Single instance status or summary list.
   */
  status(agentInstanceId?: string): AcpInstanceStatus | {
    readonly runnerEnabled: boolean
    readonly profile: DaemonRuntimeProfile
    readonly instances: readonly AcpInstanceStatus[]
  } {
    if (agentInstanceId !== undefined) {
      const inst = this.#instances.get(agentInstanceId)
      if (inst === undefined) {
        throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${agentInstanceId}" was not found.`)
      }
      return this.#toPublicStatus(inst)
    }
    return {
      runnerEnabled: this.isRunnerEnabled,
      profile: this.#profile,
      instances: [...this.#instances.values()].map(inst => this.#toPublicStatus(inst)),
    }
  }

  /**
   * Retrieve usage accounting for one ACP instance or aggregated across all instances (`acp.usage`).
   * @param agentInstanceId - Optional specific instance identifier.
   * @returns Structured usage snapshot.
   */
  usage(agentInstanceId?: string): {
    readonly agentInstanceId?: string
    readonly instanceCount: number
    readonly usage: AcpUsageStats
  } {
    if (agentInstanceId !== undefined) {
      const inst = this.#instances.get(agentInstanceId)
      if (inst === undefined) {
        throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${agentInstanceId}" was not found.`)
      }
      return {
        agentInstanceId: inst.agentInstanceId,
        instanceCount: 1,
        usage: buildUsageSnapshot(inst),
      }
    }

    let turns = 0
    let promptChars = 0
    let outputChars = 0
    let durationMs = 0
    for (const inst of this.#instances.values()) {
      turns += inst.turns
      promptChars += inst.promptChars
      outputChars += inst.outputChars
      durationMs += inst.durationMs
    }
    return {
      instanceCount: this.#instances.size,
      usage: buildUsageSnapshot({ turns, promptChars, outputChars, durationMs }),
    }
  }

  /**
   * Return all emitted `(sessionId, leaseEpoch, seq)` Turn WAL records buffered for `sessionId`.
   * @param sessionId - Target session identifier.
   * @returns Ordered Turn WAL records emitted by this runner.
   */
  getWalRecords(sessionId: string): readonly AcpTurnWalRecord[] {
    return [...(this.#walBySession.get(sessionId) ?? [])]
  }

  /**
   * Return the highest durably acknowledged Turn WAL sequence number for `(sessionId, leaseEpoch)`.
   * @param sessionId - Target session identifier.
   * @param leaseEpoch - Target session lease epoch.
   * @returns Highest acknowledged sequence number (`0` if none acknowledged yet).
   */
  getAckedWalSeq(sessionId: string, leaseEpoch: number): number {
    return this.#ackedWalSeqBySessionEpoch.get(`${sessionId}:${leaseEpoch}`) ?? 0
  }

  /**
   * Return emitted Turn WAL records for `sessionId` not yet acknowledged by Cloud Hub.
   * @param sessionId - Target session identifier.
   * @returns Unacknowledged Turn WAL records in emission order.
   */
  getUnackedWalRecords(sessionId: string): readonly AcpTurnWalRecord[] {
    const records = this.#walBySession.get(sessionId) ?? []
    return records.filter(record => record.seq > this.getAckedWalSeq(record.sessionId, record.leaseEpoch))
  }

  /**
   * Consume a Cloud Hub `wal_ack` frame, advancing durable sequence watermarks on success
   * or immediately fencing the local ACP session when Hub reports `EPOCH_FENCED` / `MACHINE_MISMATCH`.
   * @param ack - Inbound {@link WalAckFrame}.
   */
  handleWalAck(ack: WalAckFrame): void {
    const key = `${ack.sessionId}:${ack.leaseEpoch}`
    if (ack.ok) {
      const prev = this.#ackedWalSeqBySessionEpoch.get(key) ?? 0
      if (ack.seq > prev) {
        this.#ackedWalSeqBySessionEpoch.set(key, ack.seq)
      }
      return
    }
    if (ack.reason === 'stale_lease_epoch' || ack.reason === 'session_not_leased') {
      void this.fenceSession(ack.sessionId, ack.leaseEpoch).catch(() => undefined)
    }
  }

  /**
   * Read the active sanitized environment map for a live instance (diagnostic/test helper
   * excluding raw bearer credentials unless explicitly needed by process spawn).
   * @param agentInstanceId - Target ACP instance identifier.
   * @returns Shallow copy of non-secret env keys present on the instance.
   */
  getInstanceEnvSnapshot(agentInstanceId: string): Readonly<Record<string, string>> {
    const inst = this.#instances.get(agentInstanceId)
    if (inst === undefined) {
      throw new ExecutionWorldError('NOT_FOUND', `ACP instance "${agentInstanceId}" was not found.`)
    }
    const copy: Record<string, string> = {}
    for (const [k, v] of Object.entries(inst.env)) {
      if (k === 'DSH_LLM_LEASE_TOKEN' || k === 'DSH_REVERSE_MCP_TOKEN') continue
      copy[k] = v
    }
    return copy
  }

  #validateLlmProxyUrl(rawUrl: string, ctx?: ExecutionCallContext): string {
    let parsed: URL
    try {
      parsed = assertSafeHubOrigin(rawUrl, this.#originOptions)
    } catch (error: unknown) {
      throw new ExecutionWorldError(
        'POLICY_DENIED',
        `Unsafe llmProxyUrl rejected: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    const proxyIsLoopback = isLoopbackHostname(parsed.hostname)
    if (ctx?.policy !== undefined && !ctx.policy.allowNetwork && !proxyIsLoopback) {
      throw new ExecutionWorldError(
        'POLICY_DENIED',
        'External llmProxyUrl is forbidden when execution policy disables network access.',
      )
    }

    if (this.#allowedLlmProxyOrigins.has(parsed.origin)) {
      return rawUrl.replace(/\/+$/u, '')
    }

    if (this.#pinnedHubUrl !== undefined) {
      let pinned: URL
      try {
        pinned = new URL(this.#pinnedHubUrl)
      } catch (_err) {
        throw new ExecutionWorldError('POLICY_DENIED', 'Pinned Hub URL is malformed; cannot validate llmProxyUrl.')
      }
      if (parsed.origin === pinned.origin) {
        return rawUrl.replace(/\/+$/u, '')
      }
      const sameLoopbackHarness = this.#originOptions?.allowLoopback === true
        && isLoopbackHostname(pinned.hostname)
        && parsed.hostname === pinned.hostname
        && parsed.protocol === pinned.protocol
      if (sameLoopbackHarness) {
        return rawUrl.replace(/\/+$/u, '')
      }
      throw new ExecutionWorldError(
        'POLICY_DENIED',
        `llmProxyUrl origin ("${parsed.origin}") does not match pinned Hub origin ("${pinned.origin}").`,
      )
    }

    if (this.#originOptions?.allowLoopback === true && proxyIsLoopback) {
      return rawUrl.replace(/\/+$/u, '')
    }
    throw new ExecutionWorldError(
      'POLICY_DENIED',
      `llmProxyUrl origin ("${parsed.origin}") is not pinned to a paired Hub or explicitly allowlisted.`,
    )
  }

  #assertRunnerEnabled(): void {
    if (!this.isRunnerEnabled) {
      throw new ExecutionWorldError(
        'UNSUPPORTED_CAPABILITY',
        'ACP execution requires dshd runner profile (capabilities.acp = true).',
      )
    }
  }

  #getSeq(sessionId: string, leaseEpoch: number): number {
    return this.#seqBySessionEpoch.get(`${sessionId}:${leaseEpoch}`) ?? 0
  }

  async #emitWal(inst: ManagedAcpInstance, payload: Record<string, unknown>): Promise<AcpTurnWalRecord> {
    const key = `${inst.sessionId}:${inst.leaseEpoch}`
    const nextSeq = (this.#seqBySessionEpoch.get(key) ?? 0) + 1
    this.#seqBySessionEpoch.set(key, nextSeq)

    const record: AcpTurnWalRecord = {
      sessionId: inst.sessionId,
      leaseEpoch: inst.leaseEpoch,
      seq: nextSeq,
      tsMs: Date.now(),
      eventJson: JSON.stringify(payload),
      agentInstanceId: inst.agentInstanceId,
    }

    let list = this.#walBySession.get(inst.sessionId)
    if (list === undefined) {
      list = []
      this.#walBySession.set(inst.sessionId, list)
    }
    list.push(record)

    if (this.#onWalEntry !== undefined) {
      await this.#onWalEntry(record)
    }
    return record
  }

  async #teardownInstance(inst: ManagedAcpInstance, terminalState: 'disposed' | 'fenced'): Promise<void> {
    if (inst.state === 'disposed' || inst.state === 'fenced') return
    inst.state = terminalState
    inst.updatedAtMs = Date.now()

    if (inst.activeAbort !== null) {
      inst.activeAbort.abort()
      inst.activeAbort = null
    }
    if (inst.activeChild !== null) {
      inst.activeChild.kill('SIGTERM')
      inst.activeChild = null
    }

    // Immediately scrub in-memory LLM proxy lease token and step credential secrets.
    inst.llmLeaseToken = null
    inst.llmProxyUrl = null
    if (inst.stepLease !== null) {
      Reflect.deleteProperty(inst.env, inst.stepLease.envVarName)
      inst.stepSecretValue = null
      inst.stepLease = null
    }
    Reflect.deleteProperty(inst.env, 'DSH_LLM_LEASE_TOKEN')
    Reflect.deleteProperty(inst.env, 'DSH_REVERSE_MCP_TOKEN')
    inst.env = {}

    if (inst.reverseMcp !== null) {
      const proxy = inst.reverseMcp
      inst.reverseMcp = null
      if (!inst.reverseMcpSharedWithSession) {
        await proxy.close()
      } else {
        const anotherActiveUsesProxy = [...this.#instances.values()].some(
          other => other !== inst
            && other.reverseMcp === proxy
            && other.state !== 'disposed'
            && other.state !== 'fenced',
        )
        if (!anotherActiveUsesProxy) {
          const entry = this.#sessionReverseMcp.get(inst.sessionId)
          if (entry?.proxy === proxy) {
            this.#sessionReverseMcp.delete(inst.sessionId)
          }
          await proxy.close()
        }
      }
    }

    await this.#emitWal(inst, { type: terminalState === 'fenced' ? 'acp.fenced' : 'acp.disposed' })
  }

  #toPublicStatus(inst: ManagedAcpInstance): AcpInstanceStatus {
    const reverseMcpActive = inst.reverseMcp !== null && !inst.reverseMcp.isClosed
    return {
      agentInstanceId: inst.agentInstanceId,
      sessionId: inst.sessionId,
      leaseEpoch: inst.leaseEpoch,
      engineId: inst.engineId,
      cwd: inst.cwd,
      state: inst.state,
      lastWalSeq: this.#getSeq(inst.sessionId, inst.leaseEpoch),
      reverseMcpActive,
      ...(reverseMcpActive && inst.reverseMcp !== null ? { reverseMcpUrl: inst.reverseMcp.url } : {}),
      hasLlmLeaseToken: inst.llmLeaseToken !== null,
      hasStepCredential: inst.stepLease !== null && inst.stepSecretValue !== null,
      scrubbedEnvKeys: inst.scrubbedEnvKeys,
      ...(inst.injectedNmemAgentId !== undefined ? { injectedNmemAgentId: inst.injectedNmemAgentId } : {}),
      usage: buildUsageSnapshot(inst),
      createdAtMs: inst.createdAtMs,
      updatedAtMs: inst.updatedAtMs,
    }
  }
}
