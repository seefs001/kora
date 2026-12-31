/**
 * Unified Execution World RPC router dispatching `fs.*`, `subprocess.*`, `sandbox.*`,
 * `git.*`, `worktree.*`, `pty.*`, `jobs.*`, `spill.*`, `ptc.*`, and `lsp.*` requests
 * with Hub Ed25519 policy envelope verification and structured error mapping.
 *
 * @module @deepseek-ai/dsh-dshd/execution-world
 */

import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import {
  requiredPermissionForRpcMethod,
  type DaemonPermission,
  type ExecutionPolicyEnvelope,
  type ExecutionPolicyPayload,
  type GitLanePriority,
  type HubId,
  type MachineId,
  type SafeHubOriginOptions,
  type StepCredentialLease,
  type WireRpcError,
} from '@deepseek-ai/dsh-daemon-protocol'
import {
  assertPathAccess,
  buildSanitizedEnv,
  verifyRpcPolicyEnvelope,
  type PolicyGuardContext,
} from '../policy.ts'
import type { PtyClient } from '../pty-client.ts'
import {
  AcpRunnerManager,
  type AcpTurnWalRecord,
  type DaemonRuntimeProfile,
  type ReverseMcpHubHandler,
} from '../runner/index.ts'
import { resolveProfilePaths } from '../storage.ts'
import {
  ExecutionWorldError,
  toWireRpcError,
  type ExecutionCallContext,
} from './errors.ts'
import {
  handleFsMkdir,
  handleFsReaddir,
  handleFsReadFile,
  handleFsRename,
  handleFsRm,
  handleFsStat,
  handleFsWriteFile,
  type DaemonFsVersion,
  type ExpectedFsVersion,
} from './fs.ts'
import {
  GitLaneScheduler,
  handleGitBranches,
  handleGitCheckout,
  handleGitDiff,
  handleGitExec,
  handleGitProbeFact,
  handleGitStatus,
} from './git.ts'
import { DaemonJobManager } from './jobs.ts'
import { LspBridgeManager } from './lsp.ts'
import { handlePtcBatch, type PtcBatchParams } from './ptc.ts'
import { SpillStore } from './spill.ts'
import {
  handleSandboxExec,
  handleSubprocessExec,
  probeSandboxCapability,
  type SubprocessExecParams,
} from './subprocess.ts'
import {
  handleWorktreeCreate,
  handleWorktreeDiffPatch,
  handleWorktreeList,
  handleWorktreePrune,
  handleWorktreeRemove,
} from './worktree.ts'

export * from './errors.ts'
export * from './fs.ts'
export * from './subprocess.ts'
export * from './git.ts'
export * from './worktree.ts'
export * from './jobs.ts'
export * from './spill.ts'
export * from './lsp.ts'
export * from './ptc.ts'

/** Capabilities summary advertised by an {@link ExecutionWorldRouter}. */
export interface RouterCapabilitiesSummary {
  /** Active runtime profile (`worker` = exec only, `runner` = exec + ACP). */
  readonly profile: DaemonRuntimeProfile
  /** Whether `acp.*` execution methods are enabled (`true` when `profile === 'runner'`). */
  readonly acp: boolean
  /** Supported execution tiers advertised to Cloud Hub. */
  readonly executionTiers: readonly ('exec' | 'runner')[]
}

/** Options for constructing an {@link ExecutionWorldRouter}. */
export interface ExecutionWorldRouterOptions {
  /** Absolute profile directory for protected-path and spill storage bounds. */
  readonly profileDir: string
  /** Hosting daemon machine identifier. */
  readonly machineId: MachineId
  /** Optional pinned Cloud Hub identifier bound into verified policy envelopes. */
  readonly hubId?: HubId
  /** Optional pinned Cloud Hub origin URL used to constrain `acp.spawn` `llmProxyUrl`. */
  readonly hubUrl?: string
  /** Optional pinned Hub Ed25519 public key (64 hex chars) for policy verification. */
  readonly hubEd25519PubHex?: string
  /** Optional origin validation overrides passed to the ACP runner. */
  readonly originOptions?: SafeHubOriginOptions
  /** Optional explicit allowlist of extra LLM proxy origins for local test harnesses. */
  readonly allowedLlmProxyOrigins?: readonly string[]
  /** Optional static daemon permission ceiling enforced on every RPC dispatch. */
  readonly permissionCeiling?: readonly DaemonPermission[]
  /** Optional dynamic getter returning the active daemon permission ceiling. */
  readonly getPermissionCeiling?: () => readonly DaemonPermission[] | undefined
  /** Whether every incoming RPC must carry a valid Hub-signed `ExecutionPolicyEnvelope`. */
  readonly enforcePolicyEnvelope?: boolean
  /** Optional fallback workspace root when running locally without an envelope. */
  readonly defaultWorkspaceRoot?: string
  /** Detached PTY client shared with `dshd-core`. */
  readonly ptyClient?: PtyClient
  /** Runtime profile (`'worker'` default, `'runner'` activates `capabilities.acp = true`). */
  readonly profile?: DaemonRuntimeProfile
  /** Optional preconfigured {@link AcpRunnerManager} instance. */
  readonly acpRunner?: AcpRunnerManager
  /** Optional Turn WAL callback receiving `(sessionId, leaseEpoch, seq)` records from `acp.*`. */
  readonly onWalEntry?: (record: AcpTurnWalRecord) => Promise<void> | void
  /** Optional Hub bridge callback servicing loopback Reverse MCP Proxy JSON-RPC calls. */
  readonly onReverseMcpCall?: ReverseMcpHubHandler
}

/** Envelope accepted by {@link ExecutionWorldRouter.dispatchRpc}. */
export interface RpcDispatchEnvelope {
  /** RPC method name (`fs.readFile`, `git.probeFact`, `pty.create`, etc.). */
  readonly method: string
  /** JSON parameter map. */
  readonly params: Readonly<Record<string, unknown>>
  /** Optional Hub Ed25519-signed execution policy envelope. */
  readonly policyEnvelope?: ExecutionPolicyEnvelope
  /** Optional step-scoped in-memory credential lease. */
  readonly stepLease?: StepCredentialLease
  /** Optional ephemeral secret value for `stepLease`. */
  readonly stepSecretValue?: string
  /** Optional streaming callback receiving structured stream events during long-running RPCs. */
  readonly onStream?: (chunk: unknown) => void
}

/** Result returned by {@link ExecutionWorldRouter.dispatchRpc}. */
export type RpcDispatchOutcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: WireRpcError }

function requireString(params: Readonly<Record<string, unknown>>, key: string): string {
  const val = params[key]
  if (typeof val !== 'string') {
    throw new ExecutionWorldError('POLICY_DENIED', `Parameter "${key}" must be a string.`)
  }
  return val
}

function optionalString(params: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const val = params[key]
  return typeof val === 'string' ? val : undefined
}

function optionalNumber(params: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const val = params[key]
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined
}

function optionalBoolean(params: Readonly<Record<string, unknown>>, key: string): boolean | undefined {
  const val = params[key]
  return typeof val === 'boolean' ? val : undefined
}

function optionalStringArray(params: Readonly<Record<string, unknown>>, key: string): readonly string[] | undefined {
  const val = params[key]
  if (!Array.isArray(val)) return undefined
  return val.filter((entry: unknown): entry is string => typeof entry === 'string')
}

function optionalStringRecord(
  params: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, string>> | undefined {
  const val = params[key]
  if (typeof val !== 'object' || val === null || Array.isArray(val)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function optionalPriority(params: Readonly<Record<string, unknown>>): GitLanePriority | undefined {
  const val = params['priority']
  if (val === 'high' || val === 'normal' || val === 'background') return val
  return undefined
}

function assertNotReadOnly(ctx: ExecutionCallContext, method: string): void {
  if (ctx.policy !== undefined && ctx.policy.grantTier === 'read_only') {
    throw new ExecutionWorldError('POLICY_DENIED', `${method} is forbidden under read_only execution grant.`)
  }
}

const DEFAULT_FS_SEARCH_MAX_MATCHES = 200
const MAX_FS_SEARCH_MATCHES = 2_000
const MAX_FS_SEARCH_FILE_BYTES = 2 * 1024 * 1024

interface FsSearchMatch {
  readonly path: string
  readonly line: number
  readonly column: number
  readonly text: string
}

interface FsSearchResult {
  readonly rootPath: string
  readonly matches: readonly FsSearchMatch[]
  readonly truncated: boolean
}

function compileGlobMatcher(globPattern: string): RegExp {
  const normalized = globPattern.replaceAll('\\', '/').trim()
  const hasSlash = normalized.includes('/')
  let regexSrc = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charAt(i)
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexSrc += '(?:.*/)?'
          i += 2
        } else {
          regexSrc += '.*'
          i += 1
        }
      } else {
        regexSrc += '[^/]*'
      }
    } else if (ch === '?') {
      regexSrc += '[^/]'
    } else if ('^$.|+()[]{}\\'.includes(ch)) {
      regexSrc += `\\${ch}`
    } else {
      regexSrc += ch
    }
  }
  regexSrc += '$'
  return new RegExp(hasSlash ? regexSrc : `(?:^|/)${regexSrc.slice(1)}`, 'u')
}

async function handleFsSearch(
  params: {
    readonly rootPath: string
    readonly pattern: string
    readonly glob?: string
    readonly maxMatches?: number
  },
  ctx: ExecutionCallContext,
): Promise<FsSearchResult> {
  if (params.pattern.length === 0) {
    throw new ExecutionWorldError('POLICY_DENIED', 'fs.search pattern must not be empty.')
  }
  let matcher: RegExp
  try {
    matcher = new RegExp(params.pattern, 'u')
  } catch (error: unknown) {
    throw new ExecutionWorldError(
      'POLICY_DENIED',
      `Invalid fs.search regex pattern: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const rootAccess = await assertPathAccess(params.rootPath, 'read', {
    policy: ctx.policy,
    profileDir: ctx.profileDir,
    fallbackRoot: ctx.fallbackRoot,
  })
  const globMatcher = params.glob !== undefined && params.glob.trim().length > 0
    ? compileGlobMatcher(params.glob)
    : undefined
  const maxMatches = Math.min(
    MAX_FS_SEARCH_MATCHES,
    Math.max(1, Math.floor(params.maxMatches ?? DEFAULT_FS_SEARCH_MAX_MATCHES)),
  )

  const matches: FsSearchMatch[] = []

  const scanFile = async (filePath: string): Promise<void> => {
    if (matches.length >= maxMatches) return
    const relPosix = relative(rootAccess.realPath, filePath).split(sep).join('/')
    if (globMatcher !== undefined && !globMatcher.test(relPosix || filePath)) {
      return
    }
    let fileBuf: Buffer
    try {
      const info = await lstat(filePath)
      if (!info.isFile() || info.size > MAX_FS_SEARCH_FILE_BYTES) return
      fileBuf = await readFile(filePath)
    } catch (_error) {
      // Skip unreadable or vanished entries during recursive search.
      return
    }
    if (fileBuf.includes(0)) return
    const lines = fileBuf.toString('utf8').split(/\r?\n/u)
    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx]
      if (lineText === undefined) continue
      const found = matcher.exec(lineText)
      if (found !== null) {
        matches.push({
          path: filePath,
          line: idx + 1,
          column: found.index + 1,
          text: lineText,
        })
        if (matches.length >= maxMatches) {
          return
        }
      }
    }
  }

  const walk = async (dirPath: string): Promise<void> => {
    if (matches.length >= maxMatches) return
    let entries
    try {
      entries = await readdir(dirPath, { withFileTypes: true })
    } catch (_error) {
      // Skip directories that cannot be enumerated.
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (matches.length >= maxMatches) return
      if (entry.isSymbolicLink()) continue
      const childPath = join(dirPath, entry.name)
      try {
        await assertPathAccess(childPath, 'read', {
          policy: ctx.policy,
          profileDir: ctx.profileDir,
          fallbackRoot: ctx.fallbackRoot,
        })
      } catch (_denied) {
        // Respect policy exclusions and protected daemon subpaths while searching.
        continue
      }
      if (entry.isDirectory()) {
        await walk(childPath)
      } else if (entry.isFile()) {
        await scanFile(childPath)
      }
    }
  }

  const rootStat = await lstat(rootAccess.realPath)
  if (rootStat.isFile()) {
    await scanFile(rootAccess.realPath)
  } else if (rootStat.isDirectory()) {
    await walk(rootAccess.realPath)
  }

  return {
    rootPath: rootAccess.realPath,
    matches,
    truncated: matches.length >= maxMatches,
  }
}

interface UnifiedDiffHunk {
  readonly oldStart: number
  readonly lines: readonly string[]
}

function parseUnifiedDiffHunks(unifiedDiff: string): readonly UnifiedDiffHunk[] {
  const rawLines = unifiedDiff.replaceAll('\r\n', '\n').split('\n')
  const hunks: UnifiedDiffHunk[] = []
  let currentOldStart: number | undefined
  let currentLines: string[] = []

  const flush = (): void => {
    if (currentOldStart !== undefined) {
      hunks.push({ oldStart: currentOldStart, lines: currentLines })
      currentOldStart = undefined
      currentLines = []
    }
  }

  for (const rawLine of rawLines) {
    const headerMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(rawLine)
    if (headerMatch !== null && headerMatch[1] !== undefined) {
      flush()
      currentOldStart = Number.parseInt(headerMatch[1], 10)
      continue
    }
    if (currentOldStart === undefined) continue
    if (rawLine.startsWith(' ') || rawLine.startsWith('-') || rawLine.startsWith('+')) {
      currentLines.push(rawLine)
    } else if (rawLine.startsWith('\\ No newline at end of file')) {
      continue
    }
  }
  flush()
  return hunks
}

function applyUnifiedDiffText(originalContent: string, unifiedDiff: string): {
  readonly content: string
  readonly hunksApplied: number
} {
  const hunks = parseUnifiedDiffHunks(unifiedDiff)
  if (hunks.length === 0) {
    throw new ExecutionWorldError('VERSION_CONFLICT', 'Unified diff contains no valid @@ hunks.')
  }

  const hadTrailingNewline = originalContent.endsWith('\n')
  let originalLines: string[]
  if (originalContent.length === 0) {
    originalLines = []
  } else if (hadTrailingNewline) {
    originalLines = originalContent.slice(0, -1).split('\n')
  } else {
    originalLines = originalContent.split('\n')
  }

  const outputLines: string[] = []
  let cursor = 0

  for (const hunk of hunks) {
    const targetStartIdx = hunk.oldStart === 0 ? 0 : Math.max(0, hunk.oldStart - 1)
    if (targetStartIdx < cursor || targetStartIdx > originalLines.length) {
      throw new ExecutionWorldError(
        'VERSION_CONFLICT',
        `Patch hunk at line ${String(hunk.oldStart)} is out of bounds for file.`,
      )
    }
    while (cursor < targetStartIdx) {
      const existingLine = originalLines[cursor]
      if (existingLine !== undefined) outputLines.push(existingLine)
      cursor += 1
    }
    for (const diffLine of hunk.lines) {
      const prefix = diffLine[0]
      const body = diffLine.slice(1)
      if (prefix === ' ') {
        if (cursor >= originalLines.length || originalLines[cursor] !== body) {
          throw new ExecutionWorldError(
            'VERSION_CONFLICT',
            `Patch context mismatch at line ${String(cursor + 1)}.`,
          )
        }
        outputLines.push(body)
        cursor += 1
      } else if (prefix === '-') {
        if (cursor >= originalLines.length || originalLines[cursor] !== body) {
          throw new ExecutionWorldError(
            'VERSION_CONFLICT',
            `Patch deletion mismatch at line ${String(cursor + 1)}.`,
          )
        }
        cursor += 1
      } else if (prefix === '+') {
        outputLines.push(body)
      }
    }
  }

  while (cursor < originalLines.length) {
    const remainingLine = originalLines[cursor]
    if (remainingLine !== undefined) outputLines.push(remainingLine)
    cursor += 1
  }

  const joined = outputLines.join('\n')
  const content = outputLines.length > 0 && (hadTrailingNewline || unifiedDiff.endsWith('\n'))
    ? `${joined}\n`
    : joined
  return { content, hunksApplied: hunks.length }
}

async function handleFsPatch(
  params: {
    readonly path: string
    readonly unifiedDiff: string
    readonly expectedVersion?: ExpectedFsVersion
  },
  ctx: ExecutionCallContext,
): Promise<{
  readonly path: string
  readonly version: DaemonFsVersion
  readonly bytesWritten: number
  readonly hunksApplied: number
}> {
  assertNotReadOnly(ctx, 'fs.patch')
  await assertPathAccess(params.path, 'write', {
    policy: ctx.policy,
    profileDir: ctx.profileDir,
    fallbackRoot: ctx.fallbackRoot,
  })
  const current = await handleFsReadFile({ path: params.path, encoding: 'utf8' }, ctx)
  const expected = params.expectedVersion
  if (expected !== undefined) {
    const expectedHash = expected.sha256Hex ?? expected.sha256
    if (expectedHash !== undefined && expectedHash !== current.version.sha256Hex) {
      throw new ExecutionWorldError(
        'VERSION_CONFLICT',
        `fs.patch version conflict on "${current.path}": expected sha256 ${expectedHash}, found ${current.version.sha256Hex}.`,
      )
    }
    const expectedSize = expected.sizeBytes ?? expected.size
    if (expectedSize !== undefined && expectedSize !== current.version.sizeBytes) {
      throw new ExecutionWorldError(
        'VERSION_CONFLICT',
        `fs.patch size conflict on "${current.path}": expected ${String(expectedSize)}, found ${String(current.version.sizeBytes)}.`,
      )
    }
  }
  const applied = applyUnifiedDiffText(current.content, params.unifiedDiff)
  const written = await handleFsWriteFile(
    {
      path: params.path,
      content: applied.content,
      encoding: 'utf8',
      expectedVersion: expected ?? current.version,
    },
    ctx,
  )
  return {
    path: written.path,
    version: written.version,
    bytesWritten: written.bytesWritten,
    hunksApplied: applied.hunksApplied,
  }
}

/**
 * Central Execution World RPC dispatcher owning the Git 3-lane scheduler, background job manager,
 * spill store, stdio LSP bridge, and detached PTY v10 client integration.
 */
export class ExecutionWorldRouter {
  readonly #policyCtx: PolicyGuardContext
  readonly #profile: DaemonRuntimeProfile
  readonly #permissionCeiling: readonly DaemonPermission[] | undefined
  readonly #getPermissionCeiling: (() => readonly DaemonPermission[] | undefined) | undefined
  readonly #gitScheduler = new GitLaneScheduler()
  readonly #jobManager = new DaemonJobManager()
  readonly #spillStore: SpillStore
  readonly #lspManager = new LspBridgeManager()
  readonly #acpRunner: AcpRunnerManager
  readonly #ptyClient: PtyClient | undefined
  #inFlightRpcs = 0

  /**
   * Create a new {@link ExecutionWorldRouter}.
   * @param options - Profile, policy verification, permission ceiling, and PTY client configuration.
   */
  constructor(options: ExecutionWorldRouterOptions) {
    const paths = resolveProfilePaths(options.profileDir)
    this.#profile = options.profile ?? 'worker'
    this.#permissionCeiling = options.permissionCeiling
    this.#getPermissionCeiling = options.getPermissionCeiling
    this.#policyCtx = {
      profileDir: paths.profileDir,
      machineId: options.machineId,
      ...(options.hubId !== undefined ? { hubId: options.hubId } : {}),
      ...(options.hubEd25519PubHex !== undefined ? { hubEd25519PubHex: options.hubEd25519PubHex } : {}),
      ...(options.enforcePolicyEnvelope !== undefined ? { enforcePolicyEnvelope: options.enforcePolicyEnvelope } : {}),
      ...(options.defaultWorkspaceRoot !== undefined ? { defaultWorkspaceRoot: options.defaultWorkspaceRoot } : {}),
    }
    this.#spillStore = new SpillStore(paths.spillDir, options.machineId)
    this.#acpRunner = options.acpRunner ?? new AcpRunnerManager({
      profile: this.#profile,
      ...(options.hubUrl !== undefined ? { pinnedHubUrl: options.hubUrl } : {}),
      ...(options.originOptions !== undefined ? { originOptions: options.originOptions } : {}),
      ...(options.allowedLlmProxyOrigins !== undefined ? { allowedLlmProxyOrigins: options.allowedLlmProxyOrigins } : {}),
      ...(options.onWalEntry !== undefined ? { onWalEntry: options.onWalEntry } : {}),
      ...(options.onReverseMcpCall !== undefined ? { onReverseMcpCall: options.onReverseMcpCall } : {}),
    })
    this.#ptyClient = options.ptyClient
  }

  /** Configured daemon runtime profile (`worker` or `runner`). */
  get profile(): DaemonRuntimeProfile {
    return this.#profile
  }

  /** Capabilities summary reflecting `capabilities.acp = true` when profile is `'runner'`. */
  get capabilities(): RouterCapabilitiesSummary {
    return {
      profile: this.#profile,
      acp: this.#profile === 'runner',
      executionTiers: this.#profile === 'runner' ? ['exec', 'runner'] : ['exec'],
    }
  }

  /** Managed ACP runner subsystem (`acp.*`). */
  get acpRunner(): AcpRunnerManager {
    return this.#acpRunner
  }

  /** Configured fallback workspace root for this daemon host, if any. */
  get defaultWorkspaceRoot(): string | undefined {
    return this.#policyCtx.defaultWorkspaceRoot
  }

  /**
   * Wire or clear the Cloud Hub Reverse MCP bridge handler on the managed {@link AcpRunnerManager}.
   * @param handler - Authenticated reverse-RPC forwarder or `undefined` to clear.
   * @param options - Pass `onlyIfUnset: true` to preserve an explicit constructor callback.
   */
  setReverseMcpHandler(
    handler: ReverseMcpHubHandler | undefined,
    options?: { readonly onlyIfUnset?: boolean },
  ): void {
    this.#acpRunner.setReverseMcpHandler(handler, options)
  }

  /** Number of currently executing RPCs (used by graceful shutdown and `when-idle` drain). */
  get inFlightCount(): number {
    return this.#inFlightRpcs
  }

  /** Number of currently running background jobs. */
  get activeJobCount(): number {
    return this.#jobManager.activeCount
  }

  /** Shared 3-lane Git scheduler instance. */
  get gitScheduler(): GitLaneScheduler {
    return this.#gitScheduler
  }

  /** Managed background job manager instance. */
  get jobManager(): DaemonJobManager {
    return this.#jobManager
  }

  /** Spill store instance. */
  get spillStore(): SpillStore {
    return this.#spillStore
  }

  /** Managed stdio LSP bridge instance. */
  get lspManager(): LspBridgeManager {
    return this.#lspManager
  }

  /**
   * Verify policy envelope (when active) and dispatch an Execution World RPC call.
   * Never throws; all errors are converted into structured {@link WireRpcError} outcomes.
   * @param req - Incoming RPC dispatch envelope.
   * @returns Structured {@link RpcDispatchOutcome}.
   */
  async dispatchRpc(req: RpcDispatchEnvelope): Promise<RpcDispatchOutcome> {
    this.#inFlightRpcs += 1
    try {
      this.#assertPermissionCeiling(req.method)
      const verifiedPolicy = verifyRpcPolicyEnvelope(req.policyEnvelope, this.#policyCtx)
      const callCtx: ExecutionCallContext = {
        profileDir: this.#policyCtx.profileDir,
        ...(verifiedPolicy !== undefined ? { policy: verifiedPolicy } : {}),
        ...(this.#policyCtx.defaultWorkspaceRoot !== undefined ? { fallbackRoot: this.#policyCtx.defaultWorkspaceRoot } : {}),
        ...(req.stepLease !== undefined ? { stepLease: req.stepLease } : {}),
        ...(req.stepSecretValue !== undefined ? { stepSecretValue: req.stepSecretValue } : {}),
      }
      const result = await this.#dispatchVerified(req.method, req.params, callCtx, req.onStream)
      return { ok: true, result }
    } catch (error: unknown) {
      return { ok: false, error: toWireRpcError(error) }
    } finally {
      this.#inFlightRpcs = Math.max(0, this.#inFlightRpcs - 1)
    }
  }

  /**
   * Dispatch an Execution World RPC authorized by a Hub-verified local `DirectAttachTicket`
   * under an explicitly derived scoped {@link ExecutionPolicyPayload}.
   * Still enforces the daemon's persisted `permissionCeiling` and all path/policy guards.
   * @param req - Method, params, and ticket-derived scoped policy payload.
   * @returns Structured {@link RpcDispatchOutcome}.
   */
  async dispatchScopedRpc(req: {
    readonly method: string
    readonly params: Readonly<Record<string, unknown>>
    readonly verifiedPolicy: ExecutionPolicyPayload
  }): Promise<RpcDispatchOutcome> {
    this.#inFlightRpcs += 1
    try {
      this.#assertPermissionCeiling(req.method)
      const callCtx: ExecutionCallContext = {
        profileDir: this.#policyCtx.profileDir,
        policy: req.verifiedPolicy,
        fallbackRoot: req.verifiedPolicy.workspaceRoot,
      }
      const result = await this.#dispatchVerified(req.method, req.params, callCtx)
      return { ok: true, result }
    } catch (error: unknown) {
      return { ok: false, error: toWireRpcError(error) }
    } finally {
      this.#inFlightRpcs = Math.max(0, this.#inFlightRpcs - 1)
    }
  }

  #assertPermissionCeiling(method: string): void {
    const ceiling = this.#getPermissionCeiling?.() ?? this.#permissionCeiling
    const reqPerm = requiredPermissionForRpcMethod(method)
    if (ceiling !== undefined && reqPerm !== undefined && !ceiling.includes(reqPerm)) {
      throw new ExecutionWorldError(
        'POLICY_DENIED',
        `RPC method "${method}" requires permission "${reqPerm}" which is excluded by the daemon permission ceiling.`,
      )
    }
  }

  /**
   * Gracefully clean up daemon-owned background jobs and LSP servers (never kills detached `dshd-pty`).
   * @returns Promise resolving once cleanup finishes.
   */
  async shutdown(): Promise<void> {
    await this.#acpRunner.disposeAll()
    this.#lspManager.stopAll()
    await this.#jobManager.killAll()
    await this.#spillStore.pruneExpired().catch(() => 0)
  }

  async #dispatchVerified(
    method: string,
    params: Readonly<Record<string, unknown>>,
    ctx: ExecutionCallContext,
    onStream?: (chunk: unknown) => void,
  ): Promise<unknown> {
    switch (method) {
      // 1. Filesystem
      case 'fs.stat':
        return handleFsStat({ path: requireString(params, 'path') }, ctx)
      case 'fs.readFile':
      case 'fs.read': {
        const encoding = params['encoding'] === 'base64' ? 'base64' : 'utf8'
        const offsetLine = optionalNumber(params, 'offsetLine')
        const limitLines = optionalNumber(params, 'limitLines')
        return handleFsReadFile(
          {
            path: requireString(params, 'path'),
            encoding,
            ...(offsetLine !== undefined ? { offsetLine } : {}),
            ...(limitLines !== undefined ? { limitLines } : {}),
          },
          ctx,
        )
      }
      case 'fs.writeFile':
      case 'fs.write': {
        const encoding = params['encoding'] === 'base64' ? 'base64' : 'utf8'
        const expectedVersion = params['expectedVersion'] as ExpectedFsVersion | undefined
        const createParents = optionalBoolean(params, 'createParents')
        return handleFsWriteFile(
          {
            path: requireString(params, 'path'),
            content: requireString(params, 'content'),
            encoding,
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            ...(createParents !== undefined ? { createParents } : {}),
          },
          ctx,
        )
      }
      case 'fs.mkdir': {
        const recursive = optionalBoolean(params, 'recursive')
        return handleFsMkdir(
          {
            path: requireString(params, 'path'),
            ...(recursive !== undefined ? { recursive } : {}),
          },
          ctx,
        )
      }
      case 'fs.readdir':
      case 'fs.listDir': {
        const limit = optionalNumber(params, 'limit')
        return handleFsReaddir(
          {
            path: requireString(params, 'path'),
            ...(limit !== undefined ? { limit } : {}),
          },
          ctx,
        )
      }
      case 'fs.rm': {
        const recursive = optionalBoolean(params, 'recursive')
        const force = optionalBoolean(params, 'force')
        const expectedVersion = params['expectedVersion'] as ExpectedFsVersion | undefined
        return handleFsRm(
          {
            path: requireString(params, 'path'),
            ...(recursive !== undefined ? { recursive } : {}),
            ...(force !== undefined ? { force } : {}),
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          },
          ctx,
        )
      }
      case 'fs.rename':
        return handleFsRename(
          { from: requireString(params, 'from'), to: requireString(params, 'to') },
          ctx,
        )
      case 'fs.search': {
        const rootPath = optionalString(params, 'rootPath') ?? requireString(params, 'path')
        const glob = optionalString(params, 'glob')
        const maxMatches = optionalNumber(params, 'maxMatches')
        return handleFsSearch(
          {
            rootPath,
            pattern: requireString(params, 'pattern'),
            ...(glob !== undefined ? { glob } : {}),
            ...(maxMatches !== undefined ? { maxMatches } : {}),
          },
          ctx,
        )
      }
      case 'fs.patch': {
        const expectedVersion = params['expectedVersion'] as ExpectedFsVersion | undefined
        return handleFsPatch(
          {
            path: requireString(params, 'path'),
            unifiedDiff: requireString(params, 'unifiedDiff'),
            ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          },
          ctx,
        )
      }

      // 2. Subprocess & OS Sandbox
      case 'subprocess.exec':
        return handleSubprocessExec(this.#parseSubprocessParams(params), ctx)
      case 'sandbox.probeCapabilities':
        return { capability: await probeSandboxCapability() }
      case 'sandbox.exec':
      case 'sandbox.run':
        return handleSandboxExec(this.#parseSubprocessParams(params), ctx)

      // 3. Git (3-lane priority queue)
      case 'git.probeFact': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const priority = optionalPriority(params)
        return handleGitProbeFact(
          this.#gitScheduler,
          {
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(priority !== undefined ? { priority } : {}),
          },
          ctx,
        )
      }
      case 'git.status': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const priority = optionalPriority(params)
        return handleGitStatus(
          this.#gitScheduler,
          {
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(priority !== undefined ? { priority } : {}),
          },
          ctx,
        )
      }
      case 'git.diff': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const baseRef = optionalString(params, 'baseRef')
        const staged = optionalBoolean(params, 'staged')
        const priority = optionalPriority(params)
        return handleGitDiff(
          this.#gitScheduler,
          {
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(baseRef !== undefined ? { baseRef } : {}),
            ...(staged !== undefined ? { staged } : {}),
            ...(priority !== undefined ? { priority } : {}),
          },
          ctx,
        )
      }
      case 'git.branches': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const all = optionalBoolean(params, 'all')
        const priority = optionalPriority(params)
        return handleGitBranches(
          this.#gitScheduler,
          {
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(all !== undefined ? { all } : {}),
            ...(priority !== undefined ? { priority } : {}),
          },
          ctx,
        )
      }
      case 'git.checkout': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const create = optionalBoolean(params, 'create')
        const priority = optionalPriority(params)
        return handleGitCheckout(
          this.#gitScheduler,
          {
            ref: requireString(params, 'ref'),
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(create !== undefined ? { create } : {}),
            ...(priority !== undefined ? { priority } : {}),
          },
          ctx,
        )
      }
      case 'git.exec': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const write = optionalBoolean(params, 'write')
        const priority = optionalPriority(params)
        const timeoutMs = optionalNumber(params, 'timeoutMs')
        return handleGitExec(
          this.#gitScheduler,
          {
            args: optionalStringArray(params, 'args') ?? [],
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(write !== undefined ? { write } : {}),
            ...(priority !== undefined ? { priority } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          },
          ctx,
        )
      }

      // 4. Worktree
      case 'worktree.list': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        return handleWorktreeList(
          this.#gitScheduler,
          { ...(cwd !== undefined ? { cwd } : {}), ...(repoPath !== undefined ? { repoPath } : {}) },
          ctx,
        )
      }
      case 'worktree.create': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const baseRef = optionalString(params, 'baseRef')
        const createBranch = optionalBoolean(params, 'createBranch')
        return handleWorktreeCreate(
          this.#gitScheduler,
          {
            branch: requireString(params, 'branch'),
            targetDir: requireString(params, 'targetDir'),
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(baseRef !== undefined ? { baseRef } : {}),
            ...(createBranch !== undefined ? { createBranch } : {}),
          },
          ctx,
        )
      }
      case 'worktree.remove': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        const force = optionalBoolean(params, 'force')
        return handleWorktreeRemove(
          this.#gitScheduler,
          {
            worktreePath: requireString(params, 'worktreePath'),
            ...(cwd !== undefined ? { cwd } : {}),
            ...(repoPath !== undefined ? { repoPath } : {}),
            ...(force !== undefined ? { force } : {}),
          },
          ctx,
        )
      }
      case 'worktree.prune':
      case 'worktree.gc': {
        const cwd = optionalString(params, 'cwd')
        const repoPath = optionalString(params, 'repoPath')
        return handleWorktreePrune(
          this.#gitScheduler,
          { ...(cwd !== undefined ? { cwd } : {}), ...(repoPath !== undefined ? { repoPath } : {}) },
          ctx,
        )
      }
      case 'worktree.diffPatch':
      case 'git.patchExport': {
        const cwd = optionalString(params, 'cwd')
        const worktreePath = optionalString(params, 'worktreePath') ?? optionalString(params, 'repoPath')
        const baseRef = optionalString(params, 'baseRef')
        return handleWorktreeDiffPatch(
          this.#gitScheduler,
          {
            ...(cwd !== undefined ? { cwd } : {}),
            ...(worktreePath !== undefined ? { worktreePath } : {}),
            ...(baseRef !== undefined ? { baseRef } : {}),
          },
          ctx,
        )
      }

      // 5. Detached PTY v10 pool
      case 'pty.create':
      case 'pty.spawn': {
        const pty = this.#requirePtyClient()
        const requestedCwd = optionalString(params, 'cwd')
        const shell = optionalString(params, 'shell')
        const args = optionalStringArray(params, 'args')
        const cols = optionalNumber(params, 'cols')
        const rows = optionalNumber(params, 'rows')
        const requestedEnv = optionalStringRecord(params, 'env')

        let resolvedCwd: string | undefined
        if (ctx.policy !== undefined) {
          if (ctx.policy.grantTier === 'read_only') {
            throw new ExecutionWorldError('POLICY_DENIED', 'pty.create is forbidden under read_only execution grant.')
          }
          const targetCwd = requestedCwd ?? ctx.policy.workspaceRoot
          const cwdAccess = await assertPathAccess(targetCwd, 'write', {
            policy: ctx.policy,
            profileDir: ctx.profileDir,
            fallbackRoot: ctx.fallbackRoot,
          })
          resolvedCwd = cwdAccess.realPath
        } else if (requestedCwd !== undefined) {
          const cwdAccess = await assertPathAccess(requestedCwd, 'write', {
            profileDir: ctx.profileDir,
            fallbackRoot: ctx.fallbackRoot,
          })
          resolvedCwd = cwdAccess.realPath
        }

        const sanitizedEnv = buildSanitizedEnv(process.env, {
          policy: ctx.policy,
          extraEnv: requestedEnv,
          stepLease: ctx.stepLease,
          stepSecretValue: ctx.stepSecretValue,
        })

        return pty.create({
          ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
          ...(shell !== undefined ? { shell } : {}),
          ...(args !== undefined ? { args } : {}),
          ...(cols !== undefined ? { cols } : {}),
          ...(rows !== undefined ? { rows } : {}),
          env: sanitizedEnv,
          replaceEnv: true,
        })
      }
      case 'pty.ping':
        return this.#requirePtyClient().ping()
      case 'pty.list':
        return { sessions: await this.#requirePtyClient().list() }
      case 'pty.attach': {
        const ptyId = requireString(params, 'ptyId')
        const snap = await this.#requirePtyClient().snapshot(ptyId)
        return {
          ptyId,
          session: snap.session,
          protocolVersion: 10,
          attached: true,
          scrollbackBytes: snap.session.scrollbackBytes,
        }
      }
      case 'pty.detach': {
        const ptyId = requireString(params, 'ptyId')
        await this.#requirePtyClient().detach(ptyId)
        return { detached: true, ptyId }
      }
      case 'pty.credit': {
        const ptyId = requireString(params, 'ptyId')
        const rawBytes = optionalNumber(params, 'bytes')
        if (rawBytes === undefined || rawBytes <= 0) {
          throw new ExecutionWorldError('POLICY_DENIED', 'pty.credit requires a positive numeric "bytes" parameter.')
        }
        return { accepted: true, ptyId, bytes: Math.floor(rawBytes) }
      }
      case 'pty.write': {
        assertNotReadOnly(ctx, 'pty.write')
        const ptyId = requireString(params, 'ptyId')
        const data = requireString(params, 'data')
        const payload = params['encoding'] === 'base64' ? Buffer.from(data, 'base64') : data
        return this.#requirePtyClient().write(ptyId, payload)
      }
      case 'pty.resize':
        assertNotReadOnly(ctx, 'pty.resize')
        return this.#requirePtyClient().resize(
          requireString(params, 'ptyId'),
          optionalNumber(params, 'cols') ?? 80,
          optionalNumber(params, 'rows') ?? 24,
        )
      case 'pty.kill': {
        assertNotReadOnly(ctx, 'pty.kill')
        const sig = params['signal']
        const signal = sig === 'SIGHUP' || sig === 'SIGKILL' || sig === 'SIGTERM' ? sig : 'SIGTERM'
        return this.#requirePtyClient().kill(requireString(params, 'ptyId'), signal)
      }
      case 'pty.snapshot': {
        const ptyId = requireString(params, 'ptyId')
        const snap = await this.#requirePtyClient().snapshot(ptyId)
        const maxLines = optionalNumber(params, 'lines')
        if (maxLines !== undefined && maxLines > 0 && snap.scrollback.length > 0) {
          const allLines = snap.scrollback.split('\n')
          const tail = allLines.slice(-Math.floor(maxLines)).join('\n')
          return { session: snap.session, scrollback: tail }
        }
        return snap
      }

      // 6. Jobs
      case 'jobs.spawn':
      case 'jobs.start': {
        const jobId = optionalString(params, 'jobId')
        const args = optionalStringArray(params, 'args')
        const cwd = optionalString(params, 'cwd')
        const env = optionalStringRecord(params, 'env')
        return this.#jobManager.spawnJob(
          {
            command: requireString(params, 'command'),
            ...(jobId !== undefined ? { jobId } : {}),
            ...(args !== undefined ? { args } : {}),
            ...(cwd !== undefined ? { cwd } : {}),
            ...(env !== undefined ? { env } : {}),
          },
          ctx,
        )
      }
      case 'jobs.list':
        return { jobs: this.#jobManager.listJobs() }
      case 'jobs.output':
      case 'jobs.readOutput': {
        const cursorOffset = optionalNumber(params, 'cursorOffset')
        const maxBytes = optionalNumber(params, 'maxBytes')
        return this.#jobManager.readOutput({
          jobId: requireString(params, 'jobId'),
          ...(cursorOffset !== undefined ? { cursorOffset } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
        })
      }
      case 'jobs.kill': {
        assertNotReadOnly(ctx, 'jobs.kill')
        const sig = params['signal']
        const signal = sig === 'SIGKILL' || sig === 'SIGINT' || sig === 'SIGTERM' ? sig : 'SIGTERM'
        return this.#jobManager.killJob({ jobId: requireString(params, 'jobId'), signal })
      }

      // 7. Spill
      case 'spill.write': {
        assertNotReadOnly(ctx, 'spill.write')
        const encoding = params['encoding'] === 'base64' ? 'base64' : 'utf8'
        const ttlMs = optionalNumber(params, 'ttlMs')
        return this.#spillStore.write({
          data: requireString(params, 'data'),
          encoding,
          ...(ttlMs !== undefined ? { ttlMs } : {}),
        })
      }
      case 'spill.read':
      case 'spill.readChunk': {
        const byteOffset = optionalNumber(params, 'byteOffset')
        const maxBytes = optionalNumber(params, 'maxBytes')
        const encoding = params['encoding'] === 'base64' ? 'base64' : 'utf8'
        return this.#spillStore.read({
          spillId: requireString(params, 'spillId'),
          encoding,
          ...(byteOffset !== undefined ? { byteOffset } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
        })
      }
      case 'spill.stat':
        return this.#spillStore.stat(requireString(params, 'spillId'))
      case 'spill.delete':
      case 'spill.release':
        assertNotReadOnly(ctx, method)
        return this.#spillStore.delete(requireString(params, 'spillId'))

      // 8. PTC local batch
      case 'ptc.batch':
        return handlePtcBatch(
          params as unknown as PtcBatchParams,
          ctx,
          (subMethod, subParams, subCtx) => {
            this.#assertPermissionCeiling(subMethod)
            return this.#dispatchVerified(subMethod, subParams, subCtx)
          },
        )

      // 9. LSP bridge
      case 'lsp.status':
        return this.#lspManager.status(optionalString(params, 'serverId'))
      case 'lsp.start': {
        const command = optionalString(params, 'command')
        const args = optionalStringArray(params, 'args')
        return this.#lspManager.start(
          {
            serverId: requireString(params, 'serverId'),
            languageId: requireString(params, 'languageId'),
            workspaceRoot: requireString(params, 'workspaceRoot'),
            ...(command !== undefined ? { command } : {}),
            ...(args !== undefined ? { args } : {}),
          },
          ctx,
        )
      }
      case 'lsp.request': {
        const payloadJson = optionalString(params, 'payloadJson')
        const timeoutMs = optionalNumber(params, 'timeoutMs')
        return this.#lspManager.request({
          serverId: requireString(params, 'serverId'),
          lspMethod: requireString(params, 'lspMethod'),
          ...(payloadJson !== undefined ? { payloadJson } : {}),
          ...(params['params'] !== undefined ? { params: params['params'] } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        })
      }
      case 'lsp.notify': {
        assertNotReadOnly(ctx, 'lsp.notify')
        const payloadJson = optionalString(params, 'payloadJson')
        return this.#lspManager.notify({
          serverId: requireString(params, 'serverId'),
          lspMethod: requireString(params, 'lspMethod'),
          ...(payloadJson !== undefined ? { payloadJson } : {}),
          ...(params['params'] !== undefined ? { params: params['params'] } : {}),
        })
      }
      case 'lsp.stop':
        assertNotReadOnly(ctx, 'lsp.stop')
        return this.#lspManager.stop(requireString(params, 'serverId'))

      // 10. Runner profile ACP execution (`acp.*`) + Reverse MCP Proxy
      case 'acp.listEngines':
        return this.#acpRunner.listEngines()
      case 'acp.probe':
      case 'acp.probeEngines':
        return this.#acpRunner.probe(optionalString(params, 'engineId'))
      case 'acp.ensureReverseMcp': {
        const sessionId = optionalString(params, 'sessionId')
          ?? optionalString(params, 'dshSessionId')
          ?? ctx.policy?.sessionId
        if (sessionId === undefined || sessionId.trim().length === 0) {
          throw new ExecutionWorldError('POLICY_DENIED', 'acp.ensureReverseMcp requires a sessionId.')
        }
        const leaseEpoch = optionalNumber(params, 'leaseEpoch')
        const reverseMcpTools = optionalStringArray(params, 'reverseMcpTools')
        const expiresAtMs = optionalNumber(params, 'expiresAtMs')
        return this.#acpRunner.ensureReverseMcp(
          {
            sessionId,
            ...(leaseEpoch !== undefined ? { leaseEpoch } : {}),
            ...(reverseMcpTools !== undefined ? { reverseMcpTools } : {}),
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
          },
          ctx,
        )
      }
      case 'acp.spawn': {
        const agentInstanceId = optionalString(params, 'agentInstanceId')
        const sessionId = optionalString(params, 'sessionId')
        const engineId = optionalString(params, 'engineId')
        const cwd = optionalString(params, 'cwd')
        const leaseEpoch = optionalNumber(params, 'leaseEpoch')
        const prompt = optionalString(params, 'prompt')
        const llmProxyUrl = optionalString(params, 'llmProxyUrl')
        const llmLeaseToken = optionalString(params, 'llmLeaseToken')
        const command = optionalString(params, 'command')
        const args = optionalStringArray(params, 'args')
        const env = optionalStringRecord(params, 'env')
        const reverseMcpTools = optionalStringArray(params, 'reverseMcpTools')
        const enableReverseMcp = optionalBoolean(params, 'enableReverseMcp')
        return this.#acpRunner.spawn(
          {
            ...(agentInstanceId !== undefined ? { agentInstanceId } : {}),
            ...(sessionId !== undefined ? { sessionId } : {}),
            ...(engineId !== undefined ? { engineId } : {}),
            ...(cwd !== undefined ? { cwd } : {}),
            ...(leaseEpoch !== undefined ? { leaseEpoch } : {}),
            ...(prompt !== undefined ? { prompt } : {}),
            ...(llmProxyUrl !== undefined ? { llmProxyUrl } : {}),
            ...(llmLeaseToken !== undefined ? { llmLeaseToken } : {}),
            ...(command !== undefined ? { command } : {}),
            ...(args !== undefined ? { args } : {}),
            ...(env !== undefined ? { env } : {}),
            ...(reverseMcpTools !== undefined ? { reverseMcpTools } : {}),
            ...(enableReverseMcp !== undefined ? { enableReverseMcp } : {}),
          },
          ctx,
        )
      }
      case 'acp.prompt':
      case 'acp.sendMessage': {
        const promptText = optionalString(params, 'prompt') ?? requireString(params, 'message')
        const leaseEpoch = optionalNumber(params, 'leaseEpoch')
        const execCommand = optionalString(params, 'execCommand')
        const execArgs = optionalStringArray(params, 'execArgs')
        const timeoutMs = optionalNumber(params, 'timeoutMs')
        const maxOutputBytes = optionalNumber(params, 'maxOutputBytes')
        const rawMcp = params['reverseMcpCall']
        let reverseMcpCall: { readonly method: string; readonly params?: unknown } | undefined
        if (typeof rawMcp === 'object' && rawMcp !== null && !Array.isArray(rawMcp)) {
          const mcpObj = rawMcp as Record<string, unknown>
          if (typeof mcpObj['method'] === 'string') {
            reverseMcpCall = {
              method: mcpObj['method'],
              ...(mcpObj['params'] !== undefined ? { params: mcpObj['params'] } : {}),
            }
          }
        }
        return this.#acpRunner.prompt(
          {
            agentInstanceId: requireString(params, 'agentInstanceId'),
            prompt: promptText,
            ...(leaseEpoch !== undefined ? { leaseEpoch } : {}),
            ...(execCommand !== undefined ? { execCommand } : {}),
            ...(execArgs !== undefined ? { execArgs } : {}),
            ...(reverseMcpCall !== undefined ? { reverseMcpCall } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
            ...(onStream !== undefined ? { onEvent: onStream } : {}),
          },
          ctx,
        )
      }
      case 'acp.respond': {
        assertNotReadOnly(ctx, 'acp.respond')
        const rawWireId = params['wireId']
        const wireId = typeof rawWireId === 'string' || typeof rawWireId === 'number' ? rawWireId : ''
        if (wireId === '') {
          throw new ExecutionWorldError('POLICY_DENIED', 'acp.respond requires a string or numeric "wireId".')
        }
        return this.#acpRunner.respond({
          agentInstanceId: requireString(params, 'agentInstanceId'),
          wireId,
          ...(params['result'] !== undefined ? { result: params['result'] } : {}),
          ...(params['error'] !== undefined ? { error: params['error'] } : {}),
        })
      }
      case 'acp.rpc': {
        const subMethod = requireString(params, 'method')
        const rawSubParams = params['params']
        const subParams = typeof rawSubParams === 'object' && rawSubParams !== null && !Array.isArray(rawSubParams)
          ? rawSubParams as Readonly<Record<string, unknown>>
          : undefined
        return this.#acpRunner.rpc(
          {
            agentInstanceId: requireString(params, 'agentInstanceId'),
            method: subMethod,
            ...(subParams !== undefined ? { params: subParams } : {}),
          },
          ctx,
        )
      }
      case 'acp.listSessions': {
        const agentInstanceId = optionalString(params, 'agentInstanceId')
        const cwd = optionalString(params, 'cwd')
        return this.#acpRunner.listSessions({
          ...(agentInstanceId !== undefined ? { agentInstanceId } : {}),
          ...(cwd !== undefined ? { cwd } : {}),
        })
      }
      case 'acp.notify': {
        assertNotReadOnly(ctx, 'acp.notify')
        const subMethod = requireString(params, 'method')
        const rawSubParams = params['params']
        const subParams = typeof rawSubParams === 'object' && rawSubParams !== null && !Array.isArray(rawSubParams)
          ? rawSubParams as Readonly<Record<string, unknown>>
          : undefined
        return this.#acpRunner.notify({
          agentInstanceId: requireString(params, 'agentInstanceId'),
          method: subMethod,
          ...(subParams !== undefined ? { params: subParams } : {}),
        })
      }
      case 'acp.cancel':
      case 'acp.interrupt':
        assertNotReadOnly(ctx, method)
        return this.#acpRunner.cancel(requireString(params, 'agentInstanceId'))
      case 'acp.dispose':
      case 'acp.close':
        assertNotReadOnly(ctx, method)
        return this.#acpRunner.dispose(requireString(params, 'agentInstanceId'))
      case 'acp.status':
        return this.#acpRunner.status(optionalString(params, 'agentInstanceId'))
      case 'acp.usage':
        return this.#acpRunner.usage(optionalString(params, 'agentInstanceId'))

      default:
        throw new ExecutionWorldError('UNSUPPORTED_CAPABILITY', `Unknown Execution World RPC method "${method}".`)
    }
  }

  #parseSubprocessParams(params: Readonly<Record<string, unknown>>): SubprocessExecParams {
    const args = optionalStringArray(params, 'args')
    const cwd = optionalString(params, 'cwd')
    const env = optionalStringRecord(params, 'env')
    const stdin = optionalString(params, 'stdin')
    const timeoutMs = optionalNumber(params, 'timeoutMs')
    const maxOutputBytes = optionalNumber(params, 'maxOutputBytes')
    const rawBackend = params['backend']
    if (rawBackend === 'none') {
      throw new ExecutionWorldError('POLICY_DENIED', 'backend="none" is forbidden for sandbox execution.')
    }
    let backend: SubprocessExecParams['backend']
    if (rawBackend === 'seatbelt' || rawBackend === 'bwrap_landlock' || rawBackend === 'windows_acl') {
      backend = rawBackend
    } else if (rawBackend !== undefined) {
      const rendered = typeof rawBackend === 'string' ? rawBackend : JSON.stringify(rawBackend)
      throw new ExecutionWorldError('POLICY_DENIED', `Unsupported sandbox backend "${rendered}".`)
    }
    return {
      command: requireString(params, 'command'),
      ...(args !== undefined ? { args } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(stdin !== undefined ? { stdin } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
      ...(backend !== undefined ? { backend } : {}),
    }
  }

  #requirePtyClient(): PtyClient {
    if (this.#ptyClient === undefined) {
      throw new ExecutionWorldError('UNSUPPORTED_CAPABILITY', 'PTY v10 client is not attached to this router.')
    }
    return this.#ptyClient
  }
}
