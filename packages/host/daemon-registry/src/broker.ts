/**
 * Outbound WSS Broker, Noise_NK_25519_ChaChaPoly_SHA256 responder, single-active-carrier
 * monotonic epoch fencing + Make-Before-Break (MBB), unified heartbeat monitor,
 * Execution World RPC client, HTTP `/api/daemons/*` management routes, and standalone broker helper.
 *
 * Security invariants:
 * - Every WebSocket carrier completes Noise_NK before any application frame is processed.
 * - `auth_hello` verifies Ed25519 `proofSig` bound to the Noise handshake transcript hash.
 * - Pairing tokens enforce single-use atomic claim lock, anti-race `claimMac`, and verifier-only storage.
 * - Strictly monotonic `carrierEpoch` fencing prevents dual-active carriers; `mbb_abort`,
 *   `graceful_shutdown`, and `revoke` clear uncommitted `candidateEpoch` back to `0`.
 * - HTTP management routes live exclusively under `/api/daemons/*` and WS under `/api/daemon/ws`.
 *
 * @module @deepseek-ai/dsh-daemon-registry/broker
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { posix, relative, resolve, sep } from 'node:path'
import type { Duplex } from 'node:stream'
import { brandNumber, brandString } from '@deepseek-ai/dsh-brand'
import {
  createNoiseNKResponder,
  DAEMON_WS_CLOSE_CODES,
  decodePtyV10Frame,
  decodeWireFrame,
  DEFAULT_SCRUBBED_MEMORY_ENV_KEYS,
  derivePairingSas,
  ed25519PublicKeyHexToB64,
  encodeWireFrame,
  FRAME_MUX_CONFIG,
  isValidMachineId,
  parseCarrierEpoch,
  parseDshFsUri,
  PTY_V10_FRAME_KINDS,
  PTY_V10_PROTOCOL_VERSION,
  RELAY_PREIMAGE_PREFIX,
  requiredPermissionForRpcMethod,
  signAuthAckProof,
  signDirectAttachTicket,
  signExecutionPolicyEnvelope,
  UNIFIED_HEARTBEAT_CONFIG,
  verifyAuthHelloProof,
  x25519PublicKeyHexToB64,
  type AuthAckFrame,
  type AuthEpochSyncFrame,
  type AuthHelloFrame,
  type CarrierEpoch,
  type CoreDisposer,
  type DaemonPermission,
  type DaemonRegistryService,
  type DirectAttachTicket,
  type DirectAttachTicketId,
  type DirectAttachTicketPayload,
  type ExecutionPolicyEnvelope,
  type ExecutionPolicyPayload,
  type ExecutionWorldRpcErrorCode,
  type ExecutionWorldRpcRequest,
  type ExecutionWorldRpcResponse,
  type ExecutionWorldRpcStreamEvent,
  type GracefulShutdownFrame,
  type GrantTier,
  type IssuePolicyEnvelopeInput,
  type MachineId,
  type MachineNode,
  type MachineNodeChangeEvent,
  type MachineOnlineStatus,
  type MbbAbortFrame,
  type MbbPromoteFrame,
  type MbbStageFrame,
  type MintDirectAttachTicketInput,
  type NoiseTransportSession,
  type PairingRelayBootstrap,
  type PairingTokenId,
  type PingFrame,
  type PongFrame,
  type PtyV10FrameOpcode,
  type PtyWireFrame,
  type RemoteDshFsRequest,
  type RouteId,
  type RpcReqFrame,
  type RpcResFrame,
  type RpcStreamFrame,
  type SandboxProviderContract,
  type Sha256Hex,
  type StepCredentialLease,
  type TransportEndpoint,
  type WalAckFrame,
  type WalAppendFrame,
  type WireFrame,
} from '@deepseek-ai/dsh-daemon-protocol'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type { DshFsHostService } from './dsh-fs.ts'
import { DaemonRegistryError } from './errors.ts'
import {
  DaemonRegistryStore,
  type DaemonRegistryStoreOptions,
  type IssueStorePairingTokenInput,
  type PendingSasRecord,
  type StoredMachineRecord,
  type StoredPairingTokenRecord,
  type StoreIssuedPairingToken,
} from './store.ts'

/** Canonical WebSocket upgrade pathname for outbound `dshd` carriers. */
export const DAEMON_WS_PATH = '/api/daemon/ws' as const

/** Canonical HTTP API prefix for Cloud Hub daemon management endpoints. */
export const DAEMON_API_PREFIX = '/api/daemons' as const

/** WebSocket close code used to fence stale or superseded carrier epochs (`4001`). */
export const STALE_EPOCH_CLOSE_CODE = DAEMON_WS_CLOSE_CODES.REPLACED

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000
const DEFAULT_RPC_TIMEOUT_MS = 30_000
const MAX_HTTP_BODY_BYTES = 1024 * 1024
const MAX_PRE_AUTH_FRAME_BYTES = 65_536
const DEFAULT_MAX_PENDING_CONNECTIONS = 64
const DEFAULT_MAX_PENDING_PER_IP = 8
const DEFAULT_MAX_UPGRADES_PER_MINUTE_PER_IP = 60
const UPGRADE_RATE_WINDOW_MS = 60_000
const MAX_TRACKED_UPGRADE_IPS = 10_000
const MAX_DIRECT_ATTACH_TICKET_TTL_MS = 300_000

/** Configurable heartbeat timing overrides (defaults strictly to {@link UNIFIED_HEARTBEAT_CONFIG}). */
export interface HeartbeatOptions {
  /** Ping emission cadence in milliseconds (default `10_000`). */
  readonly pingIntervalMs?: number
  /** Single ping-pong wait timeout in milliseconds (default `15_000`). */
  readonly pingTimeoutMs?: number
  /** Consecutive missed pongs before declaring carrier dead (default `2`). */
  readonly maxConsecutiveMisses?: number
  /** Event-loop/sleep wake-drift grace window in milliseconds (default `2_000`). */
  readonly wakeDriftGraceMs?: number
  /** Graceful shutdown drain fence duration in milliseconds (default `1_000`). */
  readonly gracefulShutdownFenceMs?: number
}

interface ResolvedHeartbeatConfig {
  readonly pingIntervalMs: number
  readonly pingTimeoutMs: number
  readonly maxConsecutiveMisses: number
  readonly wakeDriftGraceMs: number
  readonly gracefulShutdownFenceMs: number
}

/** High-level policy constraint inputs automatically signed into an {@link ExecutionPolicyEnvelope}. */
export interface InvokeRpcPolicyOptions {
  /** Session identifier owning this RPC call (defaults to a per-invocation ephemeral ID). */
  readonly sessionId?: string
  /** Optional turn identifier narrowing policy lifetime. */
  readonly turnId?: string
  /** Authoritative grant tier (`read_only`, `workspace_write`, `edit_verify`, `full_access`). */
  readonly grantTier?: GrantTier
  /** Remote workspace root path (defaults to least-privilege path derived from RPC params). */
  readonly workspaceRoot?: string
  /** Permitted write path roots inside `workspaceRoot`. */
  readonly writePaths?: readonly string[]
  /** Optional read-only path exclusions inside `workspaceRoot`. */
  readonly readOnlyPaths?: readonly string[]
  /** Optional Hub-authorized DSH-FS roots associated with this execution. */
  readonly dshFsRoots?: readonly string[]
  /** Optional explicit `NMEM_AGENT_ID` to inject after scrubbing inherited memory env keys. */
  readonly nmemAgentId?: string
  /** Whether child processes may access the network (default `false`). */
  readonly allowNetwork?: boolean
  /** Policy validity duration in milliseconds (default `60_000`). */
  readonly ttlMs?: number
  /** Optional step-scoped in-memory credential leases. */
  readonly stepCredentialLeases?: readonly StepCredentialLease[]
}

/** Optional scope constraints attached when binding a session to a paired machine. */
export interface BindMachineSessionOptions {
  /** Explicitly authorized `dshfs://` URI roots (or physical paths inside Hub DSH-FS roots). */
  readonly dshFsRoots?: readonly string[]
  /** Authoritative grant tier active for this session (`read_only` blocks reverse `dshfs.write`). */
  readonly grantTier?: GrantTier
  /** Optional expiration timestamp in Unix ms after which the session authorization is revoked. */
  readonly expiresAtMs?: number
}

/** Minimal structural session-lifecycle event source used to automatically unbind ended sessions. */
export interface BrokerSessionLifecycleSource {
  /** Subscribe to structured lifecycle events (`disposed`, `machine_rebound`, etc.). */
  onEvent?(
    listener: (event: {
      readonly kind: string
      readonly sessionId: string
      readonly machineId?: MachineId
      readonly previousMachineId?: MachineId
    }) => void,
  ): CoreDisposer
  /** Subscribe to committed lifecycle status records (`disposed`, `closed`, etc.). */
  subscribe?(
    listener: (record: {
      readonly sessionId: string
      readonly status: string
      readonly machineId?: MachineId
    }) => void,
  ): CoreDisposer
}

/** Options accepted by {@link DaemonBroker.invoke}. */
export interface InvokeRpcOptions {
  /** Pre-signed Hub {@link ExecutionPolicyEnvelope} to attach verbatim. */
  readonly policyEnvelope?: ExecutionPolicyEnvelope
  /** Policy constraints to sign automatically using the Hub Ed25519 identity key. */
  readonly policy?: InvokeRpcPolicyOptions
  /** Optional step-scoped external credential lease attached to `rpc_req`. */
  readonly stepLease?: StepCredentialLease
  /** Optional ephemeral in-memory secret value for `stepLease` (encrypted in transit, never persisted). */
  readonly stepSecretValue?: string
  /** Per-call RPC timeout in milliseconds (default `30_000`). */
  readonly timeoutMs?: number
  /** Optional cancellation signal aborting the in-flight RPC wait. */
  readonly signal?: AbortSignal
  /** Optional callback receiving incremental {@link RpcStreamFrame} chunks before terminal response. */
  readonly onStream?: (frame: RpcStreamFrame) => void
}

/** Input parameters for opening an outbound Cloud Hub carrier leg to a stateless `dsh-relay` route. */
export interface DialRelayRouteInput {
  /** Relay base WebSocket or HTTP(S) URL (e.g. `wss://relay.example.com` or `ws://127.0.0.1:8443`). */
  readonly relayUrl: string
  /** Stateless `rt-<52 lower-base32>` route identifier. */
  readonly routeId: RouteId
  /** Unpadded 43-char base64url route preimage secret. */
  readonly routeSecretB64Url: string
  /** Optional monotonic hub relay connection epoch (`>= 1`; auto-incremented per route when omitted). */
  readonly epoch?: number
  /** Optional timeout in milliseconds for opening the relay WebSocket (default `10_000`). */
  readonly connectTimeoutMs?: number
  /** Optional remote address label stored on the carrier connection (default `'relay'`). */
  readonly remoteLabel?: string
}

/** Result returned by {@link DaemonBroker.dialRelayRoute}. */
export interface DialRelayRouteResult {
  /** Relay WebSocket URL dialed (`/relay/v1/:routeId`). */
  readonly url: string
  /** Route identifier dialed. */
  readonly routeId: RouteId
  /** Monotonic hub epoch sent in `x-dsh-relay-epoch`. */
  readonly epoch: number
  /** Close helper disconnecting this relay WebSocket leg. */
  readonly close: (code?: number, reason?: string) => void
}

/** Options constructing a {@link DaemonBroker}. */
export interface DaemonBrokerOptions {
  /** Optional existing {@link DaemonRegistryStore}; created automatically if omitted. */
  readonly store?: DaemonRegistryStore
  /** Shorthand persistent data directory passed to {@link DaemonRegistryStore} when `store` is omitted. */
  readonly dataDir?: string
  /** Store configuration used when `store` is omitted. */
  readonly storeOptions?: DaemonRegistryStoreOptions
  /** Optional Hub {@link DshFsHostService} serving reverse `dshfs.*` RPCs from daemons. */
  readonly dshFs?: DshFsHostService
  /** Optional session lifecycle publisher used to auto-unbind sessions when disposed or rebound. */
  readonly sessionLifecycle?: BrokerSessionLifecycleSource
  /** Authoritative public/reachable Hub URL advertised in endpoints and default token issuance. */
  readonly hubUrl?: string
  /** Optional heartbeat overrides (defaults strictly to {@link UNIFIED_HEARTBEAT_CONFIG}). */
  readonly heartbeat?: HeartbeatOptions
  /** Handshake completion deadline in milliseconds (default `15_000`). */
  readonly handshakeTimeoutMs?: number
  /** Drain window in milliseconds allowing in-flight RPCs on a previous MBB carrier to complete (default `5_000`). */
  readonly mbbDrainWindowMs?: number
  /** Maximum concurrent unauthenticated WebSocket carriers globally before rejecting with 503 (default `64`). */
  readonly maxPendingConnections?: number
  /** Maximum concurrent unauthenticated WebSocket carriers per remote IP before rejecting with 429 (default `8`). */
  readonly maxPendingPerIp?: number
  /** Maximum WebSocket upgrade attempts per minute per remote IP before rejecting with 429 (default `60`). */
  readonly maxUpgradesPerMinutePerIp?: number
  /** Optional clock provider (defaults to `Date.now`). */
  readonly now?: () => number
}

/** Options launching a standalone HTTP + WSS Hub broker via {@link startStandaloneBroker}. */
export interface StandaloneBrokerOptions extends DaemonBrokerOptions {
  /** Concrete interface bind host (default `'127.0.0.1'`). */
  readonly host?: string
  /** Bind port (`0` selects an OS-assigned ephemeral port; default `0`). */
  readonly port?: number
  /** Explicitly opt in to binding on wildcard interfaces (`0.0.0.0` or `::`). Default `false`. */
  readonly allowWildcardBind?: boolean
}

/** Running standalone broker handle returned by {@link startStandaloneBroker}. */
export interface StandaloneBrokerHandle {
  /** Bound host address. */
  readonly host: string
  /** Bound TCP port. */
  readonly port: number
  /** Base HTTP origin URL (e.g. `http://127.0.0.1:54321`). */
  readonly url: string
  /** Full daemon WebSocket endpoint URL (`ws://127.0.0.1:<port>/api/daemon/ws`). */
  readonly wsUrl: string
  /** Underlying {@link DaemonBroker} instance. */
  readonly broker: DaemonBroker
  /** Underlying {@link DaemonRegistryStore} instance. */
  readonly store: DaemonRegistryStore
  /** Underlying `node:http` server. */
  readonly server: Server
  /** Gracefully stop the broker, close all carriers, and close the HTTP listener. */
  close(): Promise<void>
}

/** Handler invoked for authenticated daemon -> Hub reverse RPC calls (e.g. Reverse MCP). */
export type ReverseRpcHandler = (
  machineId: MachineId,
  frame: RpcReqFrame,
) => Promise<unknown> | unknown

interface PendingRpcEntry {
  readonly id: string
  readonly resolve: (frame: RpcResFrame) => void
  readonly reject: (error: Error) => void
  readonly onStream?: (frame: RpcStreamFrame) => void
  readonly timer?: ReturnType<typeof setTimeout>
  readonly abortCleanup?: () => void
}

interface PendingHeartbeatPing {
  readonly seq: number
  readonly sentAtMs: number
  readonly deadlineMs: number
  missed: boolean
}

interface BoundMachineSessionState {
  readonly sessionId: string
  dshFsRoots?: readonly string[]
  grantTier?: GrantTier
  expiresAtMs?: number
  explicitPin: boolean
  inFlightCount: number
}

interface RpcSessionBindingLease {
  readonly machineId: MachineId
  readonly sessionId: string
}

interface CarrierConnection {
  readonly ws: WebSocket
  readonly remoteIp: string
  phase: 'noise_handshake' | 'awaiting_auth' | 'authenticated' | 'closed'
  session: NoiseTransportSession | undefined
  handshakeHashHex: Sha256Hex | undefined
  machineId: MachineId | undefined
  carrierId: string | undefined
  carrierEpoch: number
  handshakeTimer: ReturnType<typeof setTimeout> | undefined
  heartbeatInterval: ReturnType<typeof setInterval> | undefined
  pendingPingTimer: ReturnType<typeof setTimeout> | undefined
  readonly pendingPings: PendingHeartbeatPing[]
  lastPongAtMs: number
  oldestUnackedPingSentAtMs: number | undefined
  pingSeq: number
  consecutiveMisses: number
  lastHeartbeatTickMs: number
  readonly pendingRpcs: Map<string, PendingRpcEntry>
  gracefulTimer: ReturnType<typeof setTimeout> | undefined
  draining: boolean
  drainTimer: ReturnType<typeof setTimeout> | undefined
}

interface StagedCandidateState {
  readonly candidateCarrierId: string
  readonly candidateEpoch: number
  readonly endpointKind: TransportEndpoint['kind']
  carrier?: CarrierConnection
}

interface MachineCarrierSlot {
  active: CarrierConnection | undefined
  highestEpoch: number
  stagedCandidate: StagedCandidateState | undefined
  /** Uncommitted candidate epoch (`0` when no MBB candidate is staged). */
  candidateEpoch: number
  /** Previous carriers finishing in-flight RPCs during a bounded MBB drain window. */
  readonly drainingCarriers: Set<CarrierConnection>
}

const DEFAULT_MBB_DRAIN_WINDOW_MS = 5_000
const STEP_CREDENTIAL_SECRET_PARAM_KEY = '__dshStepCredentialSecret' as const

function buildHubRelayWsUrl(relayUrl: string, routeId: RouteId): string {
  const parsed = new URL(relayUrl)
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DaemonRegistryError('POLICY_INVALID', `Unsupported relay URL protocol "${parsed.protocol}".`)
  }
  const wsProtocol = parsed.protocol === 'http:' || parsed.protocol === 'ws:' ? 'ws:' : 'wss:'
  return `${wsProtocol}//${parsed.host}/relay/v1/${routeId}`
}

function attachStepCredentialSecret(
  params: Readonly<Record<string, unknown>>,
  stepLease?: StepCredentialLease,
  stepSecretValue?: string,
): Readonly<Record<string, unknown>> {
  const secret = stepSecretValue ?? stepLease?.secretValue
  if (stepLease === undefined || typeof secret !== 'string' || secret.length === 0) {
    return params
  }
  return {
    ...params,
    [STEP_CREDENTIAL_SECRET_PARAM_KEY]: secret,
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  if (Array.isArray(data)) {
    const merged = Buffer.concat(data)
    return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength)
  }
  return new Uint8Array(data)
}

function toWssEndpoint(hubUrl: string): TransportEndpoint {
  const normalized = hubUrl.startsWith('wss://')
    ? hubUrl
    : hubUrl.startsWith('https://')
      ? `wss://${hubUrl.slice('https://'.length)}`
      : hubUrl.startsWith('http://')
        ? `wss://${hubUrl.slice('http://'.length)}`
        : `wss://${hubUrl}`
  return {
    kind: 'hub_wss',
    tier: 1,
    priority: 'tier_1b',
    url: normalized as `wss://${string}`,
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(Buffer.byteLength(payload)),
  })
  res.end(payload)
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const rawChunk: unknown = chunk
    const buf = Buffer.isBuffer(rawChunk)
      ? rawChunk
      : typeof rawChunk === 'string'
        ? Buffer.from(rawChunk, 'utf8')
        : rawChunk instanceof Uint8Array
          ? Buffer.from(rawChunk)
          : Buffer.alloc(0)
    total += buf.byteLength
    if (total > MAX_HTTP_BODY_BYTES) {
      throw new DaemonRegistryError('POLICY_INVALID', 'Request body exceeds 1 MiB limit.')
    }
    chunks.push(buf)
  }
  if (total === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text.length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new DaemonRegistryError('POLICY_INVALID', `Malformed JSON request body: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isObjectRecord(parsed)) {
    throw new DaemonRegistryError('POLICY_INVALID', 'Request body must be a JSON object.')
  }
  return parsed
}

const READ_ONLY_RPC_METHODS: ReadonlySet<string> = new Set([
  'fs.stat',
  'fs.read',
  'fs.readFile',
  'fs.listDir',
  'fs.readdir',
  'fs.search',
  'git.probeFact',
  'git.status',
  'git.diff',
  'git.branches',
  'git.patchExport',
  'worktree.list',
  'worktree.diffPatch',
  'sandbox.probeCapabilities',
  'pty.ping',
  'pty.list',
  'pty.snapshot',
  'jobs.list',
  'jobs.output',
  'jobs.readOutput',
  'spill.read',
  'spill.readChunk',
  'spill.stat',
  'lsp.status',
  'lsp.request',
  'acp.listEngines',
  'acp.probe',
  'acp.probeEngines',
  'acp.status',
  'acp.usage',
])

const FILE_TARGETED_FS_METHODS: ReadonlySet<string> = new Set([
  'fs.read',
  'fs.readFile',
  'fs.write',
  'fs.writeFile',
  'fs.patch',
  'fs.rm',
  'fs.rename',
])

const NON_PATH_MUTATING_RPC_METHODS: ReadonlySet<string> = new Set([
  'jobs.kill',
  'pty.write',
  'pty.resize',
  'pty.kill',
  'spill.write',
  'spill.delete',
  'spill.release',
  'lsp.notify',
  'lsp.stop',
  'acp.prompt',
  'acp.sendMessage',
  'acp.cancel',
  'acp.interrupt',
  'acp.dispose',
  'acp.close',
])

function isReadOnlyRpcCall(method: string, params: Readonly<Record<string, unknown>>): boolean {
  if (READ_ONLY_RPC_METHODS.has(method)) return true
  if (method === 'git.exec') {
    return params['write'] === false
  }
  if (method === 'ptc.batch') {
    const calls = params['calls']
    if (!Array.isArray(calls) || calls.length === 0) return true
    return calls.every((entry) => {
      if (!isObjectRecord(entry) || typeof entry['method'] !== 'string') return false
      const subParams = isObjectRecord(entry['params']) ? entry['params'] : {}
      return isReadOnlyRpcCall(entry['method'], subParams)
    })
  }
  return requiredPermissionForRpcMethod(method) === undefined
}

function normalizeAbsolutePosixPath(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.startsWith('dshfs://')) return undefined
  const unified = trimmed.replaceAll('\\', '/')
  if (!unified.startsWith('/')) return undefined
  const normalized = posix.normalize(unified)
  if (!normalized.startsWith('/')) return undefined
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.slice(0, -1)
  }
  return normalized
}

function commonPosixAncestor(paths: readonly string[]): string {
  const first = paths[0]
  if (first === undefined) return '/'
  let commonParts = first.split('/').filter(seg => seg.length > 0)
  for (let i = 1; i < paths.length; i += 1) {
    const nextPath = paths[i]
    if (nextPath === undefined) continue
    const parts = nextPath.split('/').filter(seg => seg.length > 0)
    let matched = 0
    while (matched < commonParts.length && matched < parts.length && commonParts[matched] === parts[matched]) {
      matched += 1
    }
    commonParts = commonParts.slice(0, matched)
  }
  return commonParts.length === 0 ? '/' : `/${commonParts.join('/')}`
}

function collectRpcCandidatePaths(
  method: string,
  params: Readonly<Record<string, unknown>>,
): { readonly rootCandidates: string[]; readonly writeCandidates: string[] } {
  const rootCandidates: string[] = []
  const writeCandidates: string[] = []

  const addRoot = (raw: unknown, useParentDir = false): string | undefined => {
    if (typeof raw !== 'string') return undefined
    const norm = normalizeAbsolutePosixPath(raw)
    if (norm === undefined) return undefined
    const rootCandidate = useParentDir && norm !== '/' ? posix.dirname(norm) : norm
    rootCandidates.push(rootCandidate)
    return norm
  }

  if (method === 'ptc.batch' && Array.isArray(params['calls'])) {
    for (const entry of params['calls']) {
      if (!isObjectRecord(entry) || typeof entry['method'] !== 'string') continue
      const subMethod = entry['method']
      const subParams = isObjectRecord(entry['params']) ? entry['params'] : {}
      const sub = collectRpcCandidatePaths(subMethod, subParams)
      rootCandidates.push(...sub.rootCandidates)
      if (!isReadOnlyRpcCall(subMethod, subParams)) {
        writeCandidates.push(...sub.writeCandidates)
      }
    }
    return { rootCandidates, writeCandidates }
  }

  const isFileFs = FILE_TARGETED_FS_METHODS.has(method)
  if (method === 'fs.rename') {
    const fromNorm = addRoot(params['from'], true)
    const toNorm = addRoot(params['to'], true)
    if (fromNorm !== undefined) writeCandidates.push(fromNorm)
    if (toNorm !== undefined) writeCandidates.push(toNorm)
    return { rootCandidates, writeCandidates }
  }

  const pathNorm = addRoot(params['path'], isFileFs)
  if (
    pathNorm !== undefined
    && (method === 'fs.write' || method === 'fs.writeFile' || method === 'fs.patch' || method === 'fs.mkdir' || method === 'fs.rm')
  ) {
    writeCandidates.push(pathNorm)
  }

  addRoot(params['rootPath'])
  const cwdNorm = addRoot(params['cwd'])
  const repoNorm = addRoot(params['repoPath'])
  const targetDirNorm = addRoot(params['targetDir'])
  const worktreeNorm = addRoot(params['worktreePath'])
  const workspaceNorm = addRoot(params['workspaceRoot'])

  if (method === 'worktree.create') {
    if (repoNorm !== undefined) writeCandidates.push(repoNorm)
    if (cwdNorm !== undefined) writeCandidates.push(cwdNorm)
    if (targetDirNorm !== undefined) writeCandidates.push(targetDirNorm)
  } else if (method === 'worktree.remove') {
    if (repoNorm !== undefined) writeCandidates.push(repoNorm)
    if (cwdNorm !== undefined) writeCandidates.push(cwdNorm)
    if (worktreeNorm !== undefined) writeCandidates.push(worktreeNorm)
  } else if (!NON_PATH_MUTATING_RPC_METHODS.has(method)) {
    const dirTarget = cwdNorm ?? repoNorm ?? worktreeNorm ?? workspaceNorm
    if (dirTarget !== undefined) writeCandidates.push(dirTarget)
  }

  return { rootCandidates, writeCandidates }
}

function normalizeAuthorizedDshFsRoot(
  rawRoot: string,
  dshFsRoots?: { readonly fsRoot: string; readonly roRoot: string; readonly runRoot: string },
): string | undefined {
  const trimmed = rawRoot.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.startsWith('dshfs://')) {
    const parsed = parseDshFsUri(trimmed)
    return parsed.ok ? parsed.normalizedUri : undefined
  }
  if (dshFsRoots === undefined) return undefined
  const resolvedTarget = resolve(trimmed)
  const areas: readonly (readonly ['fs' | 'ro' | 'run', string])[] = [
    ['fs', resolve(dshFsRoots.fsRoot)],
    ['ro', resolve(dshFsRoots.roRoot)],
    ['run', resolve(dshFsRoots.runRoot)],
  ]
  for (const [area, physicalRoot] of areas) {
    const rel = relative(physicalRoot, resolvedTarget)
    if (rel === '') return `dshfs://${area}`
    if (rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('/')) {
      const posixRel = rel.split(sep).filter(seg => seg.length > 0).join('/')
      return `dshfs://${area}/${posixRel}`
    }
  }
  return undefined
}

function isDshFsUriWithinRoots(normalizedUri: string, authorizedRoots: readonly string[]): boolean {
  for (const root of authorizedRoots) {
    if (normalizedUri === root || normalizedUri.startsWith(`${root}/`)) {
      return true
    }
  }
  return false
}

function parseRemoteDshFsRequest(method: string, params: Readonly<Record<string, unknown>>): RemoteDshFsRequest | null {
  const uri = params['uri']
  if (typeof uri !== 'string') return null
  if (method === 'dshfs.read') {
    const offset = typeof params['offset'] === 'number' ? params['offset'] : undefined
    const limit = typeof params['limit'] === 'number' ? params['limit'] : undefined
    return {
      method: 'dshfs.read',
      uri: uri as RemoteDshFsRequest['uri'],
      ...(offset !== undefined ? { offset } : {}),
      ...(limit !== undefined ? { limit } : {}),
    }
  }
  if (method === 'dshfs.list') {
    return { method: 'dshfs.list', uri: uri as RemoteDshFsRequest['uri'] }
  }
  if (method === 'dshfs.stat') {
    return { method: 'dshfs.stat', uri: uri as RemoteDshFsRequest['uri'] }
  }
  if (method === 'dshfs.write') {
    const content = params['content']
    const mode = params['mode']
    if (typeof content !== 'string') return null
    const normalizedMode = mode === 'create' || mode === 'update' || mode === 'patch' ? mode : 'update'
    const expectedRev = typeof params['expectedRev'] === 'number' ? params['expectedRev'] : undefined
    return {
      method: 'dshfs.write',
      uri: uri as Extract<RemoteDshFsRequest, { readonly method: 'dshfs.write' }>['uri'],
      content,
      mode: normalizedMode,
      ...(expectedRev !== undefined ? { expectedRev } : {}),
    }
  }
  return null
}

function toPublicTokenRecord(
  record: StoredPairingTokenRecord,
): Omit<StoredPairingTokenRecord, 'credentialVerifier'> {
  const { credentialVerifier: _stripped, ...publicRecord } = record
  return publicRecord
}

function httpStatusForRegistryError(code: DaemonRegistryError['code']): number {
  switch (code) {
    case 'MACHINE_NOT_FOUND':
      return 404
    case 'MACHINE_REVOKED':
    case 'POLICY_DENIED':
      return 403
    case 'SAS_PENDING':
    case 'CARRIER_FENCED':
      return 409
    case 'MACHINE_OFFLINE':
      return 503
    case 'RPC_TIMEOUT':
      return 504
    default:
      return 400
  }
}

function rejectUpgradeHttp(socket: Duplex, statusLine: string, body: string): void {
  try {
    socket.write(
      `HTTP/1.1 ${statusLine}\r\n`
      + 'Content-Type: text/plain; charset=utf-8\r\n'
      + `Content-Length: ${String(Buffer.byteLength(body))}\r\n`
      + 'Connection: close\r\n\r\n'
      + body,
    )
  } catch (_err) {
    // Ignore write failures on already-closing sockets.
  }
  socket.destroy()
}

function isWildcardBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase()
  return normalized === '0.0.0.0'
    || normalized === '::'
    || normalized === '[::]'
    || normalized === '0:0:0:0:0:0:0:0'
    || normalized === '[0:0:0:0:0:0:0:0]'
}

function mapPtyV10KindToOpcode(kind: number): PtyV10FrameOpcode | null {
  switch (kind) {
    case PTY_V10_FRAME_KINDS.DATA:
      return 'data'
    case PTY_V10_FRAME_KINDS.RESIZE:
      return 'resize'
    case PTY_V10_FRAME_KINDS.CREDIT_GRANT:
      return 'credit_grant'
    case PTY_V10_FRAME_KINDS.EXIT:
      return 'exit'
    case PTY_V10_FRAME_KINDS.PING:
      return 'ping'
    case PTY_V10_FRAME_KINDS.PONG:
      return 'pong'
    default:
      return null
  }
}

function isTailscaleIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^::ffff:/iu, '')
  if (cleaned.toLowerCase().startsWith('fd7a:115c:a1e0:')) return true
  const parts = cleaned.split('.').map(part => Number.parseInt(part, 10))
  return parts.length === 4
    && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
    && parts[0] === 100
    && (parts[1] ?? -1) >= 64
    && (parts[1] ?? 999) <= 127
}

function deriveInitialCandidateEndpoints(remoteIp: string, hubUrl: string): TransportEndpoint[] {
  const endpoints: TransportEndpoint[] = [toWssEndpoint(hubUrl)]
  const normalizedIp = remoteIp.trim().replace(/^::ffff:/iu, '')
  if (normalizedIp.length > 0 && isTailscaleIp(normalizedIp)) {
    endpoints.unshift({
      kind: 'tailscale_direct',
      tier: 1,
      priority: 'tier_1a',
      ip: normalizedIp,
      port: 0,
    })
  }
  return endpoints
}

function sanitizeOptionalHostPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 1024 || trimmed.includes('\0')) return undefined
  return trimmed
}

function sanitizeCandidateEndpoints(raw: unknown): TransportEndpoint[] {
  if (!Array.isArray(raw)) return []
  const result: TransportEndpoint[] = []
  for (const item of raw) {
    if (!isObjectRecord(item)) continue
    const kind = item['kind']
    if (kind === 'local_ipc') {
      const transport = item['transport']
      const address = sanitizeOptionalHostPath(item['address'])
      if ((transport === 'unix_0600_socket' || transport === 'win_128bit_named_pipe') && address !== undefined) {
        result.push({
          kind: 'local_ipc',
          tier: 0,
          transport,
          address,
          ...(item['electronBridge'] === 'utility_process_message_port_main'
            ? { electronBridge: 'utility_process_message_port_main' as const }
            : {}),
          ...(item['maxSocketPathBytes'] === 103 ? { maxSocketPathBytes: 103 as const } : {}),
          neverDegradeToNetwork: true,
        })
      }
      continue
    }
    if (kind === 'tailscale_direct') {
      const ip = typeof item['ip'] === 'string' ? item['ip'].trim() : ''
      const port = typeof item['port'] === 'number' && Number.isInteger(item['port']) && item['port'] >= 0 && item['port'] <= 65535
        ? item['port']
        : 0
      if (ip.length > 0 && ip.length <= 128) {
        const magicDnsHost = typeof item['magicDnsHost'] === 'string' && item['magicDnsHost'].trim().length > 0
          ? item['magicDnsHost'].trim()
          : undefined
        const browserFastPathWssUrl = typeof item['browserFastPathWssUrl'] === 'string'
          && item['browserFastPathWssUrl'].startsWith('wss://')
          ? item['browserFastPathWssUrl'] as `wss://${string}`
          : undefined
        const interfaceName = typeof item['interfaceName'] === 'string' && item['interfaceName'].trim().length > 0
          ? item['interfaceName'].trim()
          : undefined
        result.push({
          kind: 'tailscale_direct',
          tier: 1,
          priority: 'tier_1a',
          ip,
          port,
          ...(magicDnsHost !== undefined ? { magicDnsHost } : {}),
          ...(browserFastPathWssUrl !== undefined ? { browserFastPathWssUrl } : {}),
          ...(interfaceName !== undefined ? { interfaceName } : {}),
        })
      }
      continue
    }
    if (kind === 'lan_direct') {
      const ip = typeof item['ip'] === 'string' ? item['ip'].trim() : ''
      const port = typeof item['port'] === 'number' && Number.isInteger(item['port']) && item['port'] >= 0 && item['port'] <= 65535
        ? item['port']
        : 0
      if (ip.length > 0 && ip.length <= 128) {
        result.push({
          kind: 'lan_direct',
          tier: 1,
          priority: 'tier_1a',
          ip,
          port,
        })
      }
      continue
    }
    if (kind === 'hub_wss') {
      const url = typeof item['url'] === 'string' ? item['url'].trim() : ''
      if (url.startsWith('wss://')) {
        result.push({
          kind: 'hub_wss',
          tier: 1,
          priority: 'tier_1b',
          url: url as `wss://${string}`,
        })
      }
    }
  }
  return result
}

function mapRpcErrorCode(code: string): ExecutionWorldRpcErrorCode {
  switch (code) {
    case 'POLICY_SIGNATURE_INVALID':
    case 'POLICY_EXPIRED':
    case 'POLICY_DENIED':
    case 'NOT_FOUND':
    case 'VERSION_CONFLICT':
    case 'TIMEOUT':
    case 'CANCELLED':
    case 'UNSUPPORTED_CAPABILITY':
    case 'INTERNAL_ERROR':
      return code
    default:
      return 'INTERNAL_ERROR'
  }
}

/**
 * Cloud Hub outbound WSS broker, Noise_NK responder, single-active-carrier epoch fencer,
 * HTTP `/api/daemons/*` handler, and Execution World RPC client implementing {@link DaemonRegistryService}.
 */
export class DaemonBroker implements DaemonRegistryService {
  /** Backing identity, pairing token, and machine store. */
  readonly store: DaemonRegistryStore
  private readonly dshFs: DshFsHostService | undefined
  private readonly heartbeat: ResolvedHeartbeatConfig
  private readonly handshakeTimeoutMs: number
  private readonly mbbDrainWindowMs: number
  private readonly maxPendingConnections: number
  private readonly maxPendingPerIp: number
  private readonly maxUpgradesPerMinutePerIp: number
  private readonly now: () => number
  private hubUrl: string
  private readonly wss: WebSocketServer
  private readonly slots = new Map<MachineId, MachineCarrierSlot>()
  private readonly connections = new Set<CarrierConnection>()
  private readonly relayRouteEpochs = new Map<RouteId, number>()
  private readonly upgradeAttemptsByIp = new Map<string, number[]>()
  private readonly machineSessions = new Map<MachineId, Map<string, BoundMachineSessionState>>()
  private readonly lifecycleDisposers = new Set<CoreDisposer>()
  private minAuthEpoch = 0
  private readonly sandboxProviders = new Map<string, SandboxProviderContract>()
  private readonly changeListeners = new Set<(event: MachineNodeChangeEvent) => void>()
  private readonly ptyListeners = new Set<(machineId: MachineId, frame: PtyWireFrame) => void>()
  private readonly walListeners = new Set<
    (machineId: MachineId, frame: WalAppendFrame) => WalAckFrame | void | Promise<WalAckFrame | void>
  >()
  private readonly reverseRpcHandlers = new Map<string, ReverseRpcHandler>()

  /**
   * Create a new {@link DaemonBroker}.
   * @param options - Store, DSH-FS host, Hub URL, and heartbeat configuration.
   */
  constructor(options: DaemonBrokerOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    const resolvedDataDir = options.storeOptions?.dataDir ?? options.dataDir
    this.store = options.store ?? new DaemonRegistryStore({
      ...options.storeOptions,
      ...(resolvedDataDir !== undefined ? { dataDir: resolvedDataDir } : {}),
      now: this.now,
    })
    this.dshFs = options.dshFs
    this.hubUrl = options.hubUrl ?? 'http://127.0.0.1:3080'
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
    this.mbbDrainWindowMs = options.mbbDrainWindowMs !== undefined
      ? Math.max(0, Math.floor(options.mbbDrainWindowMs))
      : DEFAULT_MBB_DRAIN_WINDOW_MS
    this.maxPendingConnections = Math.max(1, options.maxPendingConnections ?? DEFAULT_MAX_PENDING_CONNECTIONS)
    this.maxPendingPerIp = Math.max(1, options.maxPendingPerIp ?? DEFAULT_MAX_PENDING_PER_IP)
    this.maxUpgradesPerMinutePerIp = Math.max(
      1,
      options.maxUpgradesPerMinutePerIp ?? DEFAULT_MAX_UPGRADES_PER_MINUTE_PER_IP,
    )
    this.heartbeat = {
      pingIntervalMs: options.heartbeat?.pingIntervalMs ?? UNIFIED_HEARTBEAT_CONFIG.pingIntervalMs,
      pingTimeoutMs: options.heartbeat?.pingTimeoutMs ?? UNIFIED_HEARTBEAT_CONFIG.pingTimeoutMs,
      maxConsecutiveMisses: options.heartbeat?.maxConsecutiveMisses ?? UNIFIED_HEARTBEAT_CONFIG.maxConsecutiveMisses,
      wakeDriftGraceMs: options.heartbeat?.wakeDriftGraceMs ?? UNIFIED_HEARTBEAT_CONFIG.wakeDriftGraceMs,
      gracefulShutdownFenceMs: options.heartbeat?.gracefulShutdownFenceMs ?? UNIFIED_HEARTBEAT_CONFIG.gracefulShutdownFenceMs,
    }
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: FRAME_MUX_CONFIG.maxRelayMessageBytes,
    })

    // Hydrate highestCarrierEpoch slots from persisted records so stale epochs are fenced after restart.
    for (const record of this.store.listMachineRecords()) {
      this.slots.set(record.node.machineId, {
        active: undefined,
        highestEpoch: record.highestCarrierEpoch,
        stagedCandidate: undefined,
        candidateEpoch: 0,
        drainingCarriers: new Set(),
      })
    }
    if (options.sessionLifecycle !== undefined) {
      this.attachSessionLifecycle(options.sessionLifecycle)
    }
  }

  /**
   * Attach a session-lifecycle publisher so disposed or rebound sessions are automatically
   * unbound from paired machines via {@link unbindMachineSession}.
   * @param lifecycle - Session lifecycle event source.
   * @returns Synchronous disposer detaching the subscriptions.
   */
  attachSessionLifecycle(lifecycle: BrokerSessionLifecycleSource): CoreDisposer {
    const disposers: CoreDisposer[] = []
    if (lifecycle.onEvent !== undefined) {
      disposers.push(lifecycle.onEvent((event) => {
        if (event.kind === 'disposed' || event.kind === 'closed') {
          if (event.machineId !== undefined) {
            this.unbindMachineSession(event.machineId, event.sessionId)
          } else {
            this.unbindSessionAcrossAllMachines(event.sessionId)
          }
          return
        }
        if (event.kind === 'machine_rebound' && event.previousMachineId !== undefined) {
          this.unbindMachineSession(event.previousMachineId, event.sessionId)
        }
      }))
    }
    if (lifecycle.subscribe !== undefined) {
      disposers.push(lifecycle.subscribe((record) => {
        if (record.status === 'disposed' || record.status === 'closed') {
          if (record.machineId !== undefined) {
            this.unbindMachineSession(record.machineId, record.sessionId)
          } else {
            this.unbindSessionAcrossAllMachines(record.sessionId)
          }
        }
      }))
    }
    const disposeAll: CoreDisposer = () => {
      for (const dispose of disposers) {
        dispose()
      }
      this.lifecycleDisposers.delete(disposeAll)
    }
    this.lifecycleDisposers.add(disposeAll)
    return disposeAll
  }

  /**
   * Update the advertised Hub URL (for example once an ephemeral port finishes binding).
   * @param url - Reachable Hub origin URL.
   */
  setHubUrl(url: string): void {
    this.hubUrl = url
  }

  /**
   * Return the current advertised Hub URL.
   * @returns Hub origin URL string.
   */
  getHubUrl(): string {
    return this.hubUrl
  }

  /**
   * Issue a Hub-signed pairing token (`dsh_pair_v1_`, `dsh_ak_v1_`, or ephemeral 5m join token).
   * @param input - Token parameters (`hubUrl` defaults to the broker's configured URL).
   * @returns Issued signed token string and verifier-only store record.
   */
  issuePairingToken(
    input: Omit<Extract<IssueStorePairingTokenInput, { readonly kind: 'persistent' }>, 'hubUrl'> & { readonly hubUrl?: string }
      | Omit<Extract<IssueStorePairingTokenInput, { readonly kind: 'ephemeral' }>, 'hubUrl'> & { readonly hubUrl?: string }
      | Omit<Extract<IssueStorePairingTokenInput, { readonly kind: 'headless_ci' }>, 'hubUrl'> & { readonly hubUrl?: string },
  ): StoreIssuedPairingToken {
    return this.store.issueToken({
      ...input,
      hubUrl: input.hubUrl ?? this.hubUrl,
    })
  }

  /**
   * Inspect a machine's uncommitted Make-Before-Break `candidateEpoch` (`0` when idle/aborted/fenced).
   * @param machineId - Target machine identifier.
   * @returns Current uncommitted candidate epoch (`0` if none).
   */
  getCandidateEpoch(machineId: MachineId): number {
    return this.slots.get(machineId)?.candidateEpoch ?? 0
  }

  /**
   * Confirm a paired machine's pending terminal + Web UI SAS code, enabling Execution World RPCs.
   * @param machineId - Target machine identifier.
   * @param expectedShortCode - Optional 64-bit 4x4 uppercase hex SAS short code to assert.
   * @returns Updated {@link StoredMachineRecord}.
   */
  confirmMachineSas(machineId: MachineId, expectedShortCode?: string): StoredMachineRecord {
    const record = this.store.confirmSas(machineId, expectedShortCode)
    this.emitMachineChange({ kind: 'status_changed', machine: record.node })
    return record
  }

  /**
   * Read the broker's current monotonic minimum authentication epoch floor.
   * @returns Non-negative integer `minAuthEpoch`.
   */
  getMinAuthEpoch(): number {
    return this.minAuthEpoch
  }

  /**
   * Monotonically raise the broker's minimum authentication epoch floor and broadcast an
   * {@link AuthEpochSyncFrame} to all active authenticated daemon carriers so stale
   * `DirectAttachTicket`s are rejected immediately.
   * @param epoch - New non-negative integer authentication epoch floor.
   */
  setMinAuthEpoch(epoch: number): void {
    if (!Number.isSafeInteger(epoch) || epoch < 0) return
    const next = Math.max(this.minAuthEpoch, epoch)
    if (next === this.minAuthEpoch) return
    this.minAuthEpoch = next
    const updatedAtMs = this.now()
    for (const conn of this.connections) {
      if (conn.phase !== 'authenticated' || conn.session === undefined || conn.ws.readyState !== conn.ws.OPEN) {
        continue
      }
      const syncFrame: AuthEpochSyncFrame = {
        type: 'auth_epoch_sync',
        minAuthEpoch: this.minAuthEpoch,
        updatedAtMs,
        carrierEpoch: conn.carrierEpoch,
      }
      try {
        this.sendEncryptedFrame(conn, syncFrame)
      } catch (_error) {
        // Ignore send failure on closing carrier.
      }
    }
  }

  /**
   * Authorize `machineId` to access scoped `dshfs://` roots via reverse `dshfs.*` RPCs.
   * Automatically acquired for the duration of signed RPC calls and released on completion.
   * @param machineId - Paired daemon machine identifier.
   * @param sessionId - Authorized session identifier.
   * @param options - Optional active `dshFsRoots`, `grantTier`, and expiration metadata.
   */
  bindMachineSession(
    machineId: MachineId,
    sessionId: string,
    options?: BindMachineSessionOptions,
  ): void {
    const normalized = sessionId.trim()
    if (normalized.length === 0) return
    let bound = this.machineSessions.get(machineId)
    if (bound === undefined) {
      bound = new Map<string, BoundMachineSessionState>()
      this.machineSessions.set(machineId, bound)
    }
    const normalizedRoots = options?.dshFsRoots !== undefined
      ? this.normalizeDshFsRoots(options.dshFsRoots)
      : undefined
    const existing = bound.get(normalized)
    if (existing !== undefined) {
      existing.explicitPin = true
      if (normalizedRoots !== undefined) existing.dshFsRoots = normalizedRoots
      if (options?.grantTier !== undefined) existing.grantTier = options.grantTier
      if (options?.expiresAtMs !== undefined) existing.expiresAtMs = options.expiresAtMs
      return
    }
    bound.set(normalized, {
      sessionId: normalized,
      ...(normalizedRoots !== undefined ? { dshFsRoots: normalizedRoots } : {}),
      ...(options?.grantTier !== undefined ? { grantTier: options.grantTier } : {}),
      ...(options?.expiresAtMs !== undefined ? { expiresAtMs: options.expiresAtMs } : {}),
      explicitPin: true,
      inFlightCount: 0,
    })
  }

  /**
   * Remove a session authorization binding from `machineId`.
   * @param machineId - Paired daemon machine identifier.
   * @param sessionId - Session identifier to unbind.
   */
  unbindMachineSession(machineId: MachineId, sessionId: string): void {
    const normalized = sessionId.trim()
    const bound = this.machineSessions.get(machineId)
    if (bound === undefined) return
    bound.delete(normalized)
    if (bound.size === 0) {
      this.machineSessions.delete(machineId)
    }
  }

  private unbindSessionAcrossAllMachines(sessionId: string): void {
    const normalized = sessionId.trim()
    if (normalized.length === 0) return
    for (const machineId of [...this.machineSessions.keys()]) {
      this.unbindMachineSession(machineId, normalized)
    }
  }

  private unbindAllMachineSessions(machineId: MachineId): void {
    const bound = this.machineSessions.get(machineId)
    if (bound === undefined) return
    for (const sessionId of [...bound.keys()]) {
      this.unbindMachineSession(machineId, sessionId)
    }
  }

  private normalizeDshFsRoots(rawRoots: readonly string[]): readonly string[] {
    const out: string[] = []
    for (const raw of rawRoots) {
      const normalized = normalizeAuthorizedDshFsRoot(raw, this.dshFs?.roots)
      if (normalized !== undefined && !out.includes(normalized)) {
        out.push(normalized)
      }
    }
    return out
  }

  private acquireRpcSessionBinding(
    machineId: MachineId,
    sessionId: string,
    options?: BindMachineSessionOptions,
  ): RpcSessionBindingLease | undefined {
    const normalized = sessionId.trim()
    if (normalized.length === 0) return undefined
    let bound = this.machineSessions.get(machineId)
    if (bound === undefined) {
      bound = new Map<string, BoundMachineSessionState>()
      this.machineSessions.set(machineId, bound)
    }
    const normalizedRoots = options?.dshFsRoots !== undefined
      ? this.normalizeDshFsRoots(options.dshFsRoots)
      : undefined
    const existing = bound.get(normalized)
    if (existing !== undefined) {
      existing.inFlightCount += 1
      if (normalizedRoots !== undefined) existing.dshFsRoots = normalizedRoots
      if (options?.grantTier !== undefined) existing.grantTier = options.grantTier
      if (options?.expiresAtMs !== undefined) {
        existing.expiresAtMs = existing.expiresAtMs !== undefined
          ? Math.max(existing.expiresAtMs, options.expiresAtMs)
          : options.expiresAtMs
      }
    } else {
      bound.set(normalized, {
        sessionId: normalized,
        ...(normalizedRoots !== undefined ? { dshFsRoots: normalizedRoots } : {}),
        ...(options?.grantTier !== undefined ? { grantTier: options.grantTier } : {}),
        ...(options?.expiresAtMs !== undefined ? { expiresAtMs: options.expiresAtMs } : {}),
        explicitPin: false,
        inFlightCount: 1,
      })
    }
    return { machineId, sessionId: normalized }
  }

  private releaseRpcSessionBinding(lease: RpcSessionBindingLease | undefined): void {
    if (lease === undefined) return
    const bound = this.machineSessions.get(lease.machineId)
    const state = bound?.get(lease.sessionId)
    if (state === undefined) return
    state.inFlightCount = Math.max(0, state.inFlightCount - 1)
    if (!state.explicitPin && state.inFlightCount === 0) {
      this.unbindMachineSession(lease.machineId, lease.sessionId)
    }
  }

  private pruneExpiredMachineSessions(machineId: MachineId, nowMs: number): Map<string, BoundMachineSessionState> | undefined {
    const bound = this.machineSessions.get(machineId)
    if (bound === undefined) return undefined
    for (const [sid, state] of [...bound.entries()]) {
      if (state.expiresAtMs !== undefined && nowMs > state.expiresAtMs && state.inFlightCount === 0) {
        this.unbindMachineSession(machineId, sid)
      }
    }
    return this.machineSessions.get(machineId)
  }

  /**
   * Handle an incoming HTTP `Upgrade: websocket` request targeting `/api/daemon/ws`.
   * Enforces per-IP upgrade rate limits and global/per-IP pending unauthenticated carrier caps
   * before accepting the WebSocket upgrade.
   * @param req - Incoming Node HTTP upgrade request.
   * @param socket - Underlying network socket.
   * @param head - First packet of the upgraded stream.
   */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const rawRemote = req.socket.remoteAddress
    const remoteIp = typeof rawRemote === 'string' && rawRemote.length > 0 ? rawRemote : 'unknown'
    const nowMs = this.now()
    const cutoff = nowMs - UPGRADE_RATE_WINDOW_MS

    // Prune stale upgrade attempt windows periodically when tracking many distinct IPs.
    if (this.upgradeAttemptsByIp.size >= MAX_TRACKED_UPGRADE_IPS) {
      for (const [trackedIp, stamps] of this.upgradeAttemptsByIp) {
        const fresh = stamps.filter(ts => ts > cutoff)
        if (fresh.length === 0) {
          this.upgradeAttemptsByIp.delete(trackedIp)
        } else {
          this.upgradeAttemptsByIp.set(trackedIp, fresh)
        }
      }
      if (this.upgradeAttemptsByIp.size >= MAX_TRACKED_UPGRADE_IPS) {
        const oldestKey = this.upgradeAttemptsByIp.keys().next().value
        if (oldestKey !== undefined) this.upgradeAttemptsByIp.delete(oldestKey)
      }
    }

    const recentForIp = (this.upgradeAttemptsByIp.get(remoteIp) ?? []).filter(ts => ts > cutoff)
    if (recentForIp.length >= this.maxUpgradesPerMinutePerIp) {
      this.upgradeAttemptsByIp.set(remoteIp, recentForIp)
      rejectUpgradeHttp(socket, '429 Too Many Requests', 'Too many WebSocket upgrade attempts.\n')
      return
    }
    recentForIp.push(nowMs)
    this.upgradeAttemptsByIp.set(remoteIp, recentForIp)

    let pendingTotal = 0
    let pendingForIp = 0
    for (const conn of this.connections) {
      if (conn.phase === 'noise_handshake' || conn.phase === 'awaiting_auth') {
        pendingTotal += 1
        if (conn.remoteIp === remoteIp) {
          pendingForIp += 1
        }
      }
    }
    if (pendingForIp >= this.maxPendingPerIp) {
      rejectUpgradeHttp(socket, '429 Too Many Requests', 'Too many pending unauthenticated connections from this IP.\n')
      return
    }
    if (pendingTotal >= this.maxPendingConnections) {
      rejectUpgradeHttp(socket, '503 Service Unavailable', 'Broker pending connection capacity reached.\n')
      return
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.attachWebSocket(ws, remoteIp)
    })
  }

  /**
   * Handle Cloud Hub HTTP management requests under `/api/daemons/*`.
   * Returns `false` if the request path does not belong to `/api/daemons/*`.
   * @param req - Incoming HTTP request.
   * @param res - Outgoing HTTP response.
   * @returns `true` if handled, `false` otherwise.
   */
  async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const target = new URL(req.url ?? '/', 'http://localhost')
    const pathname = target.pathname
    if (pathname !== DAEMON_API_PREFIX && !pathname.startsWith(`${DAEMON_API_PREFIX}/`)) {
      return false
    }
    const method = (req.method ?? 'GET').toUpperCase()
    const subpath = pathname.slice(DAEMON_API_PREFIX.length)

    try {
      if (method === 'GET' && subpath === '/identity') {
        sendJson(res, 200, this.store.getPublicIdentity())
        return true
      }

      if (subpath === '/tokens') {
        if (method === 'GET') {
          sendJson(res, 200, { tokens: this.store.listTokens().map(toPublicTokenRecord) })
          return true
        }
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const kindRaw = body['kind']
          const kind = kindRaw === 'ephemeral' || kindRaw === 'headless_ci' ? kindRaw : 'persistent'
          const hubUrl = typeof body['hubUrl'] === 'string' ? body['hubUrl'] : this.hubUrl
          const ttlMs = typeof body['ttlMs'] === 'number' ? body['ttlMs'] : undefined
          const suggestedName = typeof body['suggestedName'] === 'string' ? body['suggestedName'] : undefined
          const defaultTags = Array.isArray(body['defaultTags'])
            ? body['defaultTags'].filter((tag): tag is string => typeof tag === 'string')
            : undefined

          let issued: StoreIssuedPairingToken
          if (kind === 'ephemeral') {
            const preallocatedMachineId = typeof body['preallocatedMachineId'] === 'string'
              ? body['preallocatedMachineId']
              : `mch_${randomBytes(8).toString('hex')}`
            const destroyEpoch = typeof body['destroyEpoch'] === 'number' ? body['destroyEpoch'] : 1
            issued = this.store.issueToken({
              kind: 'ephemeral',
              hubUrl,
              preallocatedMachineId,
              destroyEpoch,
              ...(ttlMs !== undefined ? { ttlMs } : {}),
              ...(suggestedName !== undefined ? { suggestedName } : {}),
              ...(defaultTags !== undefined ? { defaultTags } : {}),
            })
          } else if (kind === 'headless_ci') {
            const allowedTags = Array.isArray(body['allowedTags'])
              ? body['allowedTags'].filter((tag): tag is string => typeof tag === 'string')
              : undefined
            const replaceExisting = typeof body['replaceExisting'] === 'boolean' ? body['replaceExisting'] : undefined
            issued = this.store.issueToken({
              kind: 'headless_ci',
              hubUrl,
              ...(ttlMs !== undefined ? { ttlMs } : {}),
              ...(suggestedName !== undefined ? { suggestedName } : {}),
              ...(defaultTags !== undefined ? { defaultTags } : {}),
              ...(allowedTags !== undefined ? { allowedTags } : {}),
              ...(replaceExisting !== undefined ? { replaceExisting } : {}),
            })
          } else {
            const requireConfirm = typeof body['requireTerminalFingerprintConfirm'] === 'boolean'
              ? body['requireTerminalFingerprintConfirm']
              : true
            issued = this.store.issueToken({
              kind: 'persistent',
              hubUrl,
              requireTerminalFingerprintConfirm: requireConfirm,
              ...(ttlMs !== undefined ? { ttlMs } : {}),
              ...(suggestedName !== undefined ? { suggestedName } : {}),
              ...(defaultTags !== undefined ? { defaultTags } : {}),
            })
          }

          sendJson(res, 201, {
            token: issued.token,
            tokenId: issued.tokenId,
            kind: issued.payload.kind,
            expiresAtMs: issued.payload.expiresAtMs,
            record: toPublicTokenRecord(issued.record),
          })
          return true
        }
        sendJson(res, 405, { error: 'Method Not Allowed' })
        return true
      }

      if (subpath.startsWith('/tokens/') && method === 'DELETE') {
        const tokenId = decodeURIComponent(subpath.slice('/tokens/'.length))
        const revoked = this.store.revokeToken(tokenId)
        if (!revoked) {
          sendJson(res, 404, { error: `Unknown pairing token "${tokenId}".` })
          return true
        }
        sendJson(res, 200, { ok: true, tokenId })
        return true
      }

      if (subpath === '/machines' && method === 'GET') {
        const statusParam = target.searchParams.get('status')
        const tagParam = target.searchParams.get('tag')
        const filter: { status?: MachineOnlineStatus; tag?: string } = {}
        if (
          statusParam === 'online'
          || statusParam === 'offline'
          || statusParam === 'draining'
          || statusParam === 'pending_pairing'
          || statusParam === 'revoked'
          || statusParam === 'archived'
        ) {
          filter.status = statusParam
        }
        if (tagParam !== null && tagParam.length > 0) {
          filter.tag = tagParam
        }
        const machines = this.listMachines(filter)
        const pendingSas: Record<string, PendingSasRecord> = {}
        for (const machine of machines) {
          const pending = this.store.getPendingSas(machine.machineId)
          if (pending !== undefined) pendingSas[machine.machineId] = pending
        }
        sendJson(res, 200, { machines, pendingSas })
        return true
      }

      if (subpath.startsWith('/machines/')) {
        const rest = subpath.slice('/machines/'.length)
        const parts = rest.split('/')
        const rawMachineId = decodeURIComponent(parts[0] ?? '')
        if (!isValidMachineId(rawMachineId)) {
          sendJson(res, 400, { error: `Invalid machineId "${rawMachineId}".` })
          return true
        }
        const action = parts[1]

        if (action === undefined && method === 'GET') {
          const record = this.store.getMachineRecord(rawMachineId)
          if (record === undefined) {
            sendJson(res, 404, { error: `Machine "${rawMachineId}" not found.` })
            return true
          }
          sendJson(res, 200, {
            machine: record.node,
            sasState: record.sasState,
            pendingSas: this.store.getPendingSas(rawMachineId) ?? null,
            revocationEpoch: record.revocationEpoch,
            candidateEpoch: this.getCandidateEpoch(rawMachineId),
          })
          return true
        }

        if (action === 'confirm-sas' && method === 'POST') {
          const body = await readJsonBody(req)
          const shortCode = typeof body['sasShortCode'] === 'string' ? body['sasShortCode'] : undefined
          const record = this.confirmMachineSas(rawMachineId, shortCode)
          sendJson(res, 200, { ok: true, machine: record.node, sasState: record.sasState })
          return true
        }

        if (action === 'revoke' && method === 'POST') {
          const body = await readJsonBody(req)
          const reason = typeof body['reason'] === 'string' ? body['reason'] : undefined
          const destroyEpoch = typeof body['destroyEpoch'] === 'number' ? body['destroyEpoch'] : undefined
          await this.revokeMachine(rawMachineId, reason, destroyEpoch)
          sendJson(res, 200, { ok: true, machineId: rawMachineId, status: 'revoked' })
          return true
        }

        if (action === 'rpc' && method === 'POST') {
          const body = await readJsonBody(req)
          const rpcMethod = body['method']
          if (typeof rpcMethod !== 'string' || rpcMethod.length === 0) {
            sendJson(res, 400, { error: 'RPC "method" must be a non-empty string.' })
            return true
          }
          const params = isObjectRecord(body['params']) ? body['params'] : {}
          const timeoutMs = typeof body['timeoutMs'] === 'number' ? body['timeoutMs'] : undefined
          const policyRaw = isObjectRecord(body['policy']) ? body['policy'] : undefined
          const grantTierRaw = policyRaw?.['grantTier']
          const policy: InvokeRpcPolicyOptions | undefined = policyRaw !== undefined
            && (grantTierRaw === undefined
              || grantTierRaw === 'read_only'
              || grantTierRaw === 'workspace_write'
              || grantTierRaw === 'edit_verify'
              || grantTierRaw === 'full_access')
            ? {
              ...(grantTierRaw !== undefined ? { grantTier: grantTierRaw } : {}),
              ...(typeof policyRaw['sessionId'] === 'string' ? { sessionId: policyRaw['sessionId'] } : {}),
              ...(typeof policyRaw['workspaceRoot'] === 'string' ? { workspaceRoot: policyRaw['workspaceRoot'] } : {}),
              ...(Array.isArray(policyRaw['writePaths'])
                ? { writePaths: policyRaw['writePaths'].filter((item): item is string => typeof item === 'string') }
                : {}),
              ...(Array.isArray(policyRaw['readOnlyPaths'])
                ? { readOnlyPaths: policyRaw['readOnlyPaths'].filter((item): item is string => typeof item === 'string') }
                : {}),
              ...(Array.isArray(policyRaw['dshFsRoots'])
                ? { dshFsRoots: policyRaw['dshFsRoots'].filter((item): item is string => typeof item === 'string') }
                : {}),
              ...(typeof policyRaw['nmemAgentId'] === 'string' ? { nmemAgentId: policyRaw['nmemAgentId'] } : {}),
              ...(typeof policyRaw['allowNetwork'] === 'boolean' ? { allowNetwork: policyRaw['allowNetwork'] } : {}),
            }
            : undefined

          const result = await this.invoke(rawMachineId, rpcMethod, params, {
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            ...(policy !== undefined ? { policy } : {}),
          })
          sendJson(res, 200, { ok: true, result })
          return true
        }
      }

      sendJson(res, 404, { error: `Unknown daemon management route: ${method} ${pathname}` })
      return true
    } catch (error) {
      if (error instanceof DaemonRegistryError) {
        const status = httpStatusForRegistryError(error.code)
        sendJson(res, status, { ok: false, code: error.code, error: error.message })
        return true
      }
      sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      return true
    }
  }

  /**
   * Return a snapshot of all registered machines matching optional status and tag filters.
   * @param filter - Optional status and tag predicates.
   * @returns Matching {@link MachineNode} snapshots.
   */
  listMachines(filter?: {
    readonly status?: MachineOnlineStatus
    readonly tag?: string
  }): readonly MachineNode[] {
    const out: MachineNode[] = []
    for (const record of this.store.listMachineRecords()) {
      if (filter?.status !== undefined && record.node.status !== filter.status) continue
      if (filter?.tag !== undefined && !record.node.tags.includes(filter.tag)) continue
      out.push(record.node)
    }
    return out
  }

  /**
   * Look up a registered machine snapshot by `MachineId`.
   * @param machineId - Target machine identifier.
   * @returns Machine snapshot, or `undefined` when not registered.
   */
  getMachine(machineId: MachineId): MachineNode | undefined {
    return this.store.getMachineRecord(machineId)?.node
  }

  /**
   * Register an ephemeral {@link SandboxProviderContract} extension.
   * @param provider - Sandbox provider contract to register.
   * @returns Synchronous disposer removing the provider.
   */
  registerSandboxProvider(provider: SandboxProviderContract): CoreDisposer {
    this.sandboxProviders.set(provider.providerId, provider)
    return () => {
      if (this.sandboxProviders.get(provider.providerId) === provider) {
        this.sandboxProviders.delete(provider.providerId)
      }
    }
  }

  /**
   * Look up a registered {@link SandboxProviderContract} by provider ID.
   * @param providerId - Provider identifier.
   * @returns Registered provider contract, or `undefined` when absent.
   */
  getSandboxProvider(providerId: string): SandboxProviderContract | undefined {
    return this.sandboxProviders.get(providerId)
  }

  /**
   * Issue an Ed25519-signed {@link ExecutionPolicyEnvelope} using the Hub identity private key.
   * @param input - Policy bounds, workspace root, allowed write paths, and memory scrub policy.
   * @returns Signed {@link ExecutionPolicyEnvelope}.
   */
  async issuePolicyEnvelope(input: IssuePolicyEnvelopeInput): Promise<ExecutionPolicyEnvelope> {
    const record = this.store.getMachineRecord(input.machineId)
    if (record === undefined) {
      throw new DaemonRegistryError('MACHINE_NOT_FOUND', `Machine "${input.machineId}" is not registered.`)
    }
    if (record.node.status === 'revoked' || record.revocationEpoch > 0) {
      throw new DaemonRegistryError('MACHINE_REVOKED', `Machine "${input.machineId}" has been revoked.`)
    }
    if (input.grantTier !== 'read_only') {
      this.assertPermissionAllowed(record, 'fs.write', `grantTier "${input.grantTier}"`)
    }

    const identity = this.store.getIdentity()
    const issuedAtMs = this.now()
    const payload: ExecutionPolicyPayload = {
      v: 1,
      policyId: `pol_${randomBytes(12).toString('hex')}`,
      hubId: identity.hubId,
      machineId: input.machineId,
      sessionId: input.sessionId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      grantTier: input.grantTier,
      workspaceRoot: input.workspaceRoot,
      writePaths: [...input.writePaths],
      ...(input.readOnlyPaths !== undefined ? { readOnlyPaths: [...input.readOnlyPaths] } : {}),
      allowNetwork: input.allowNetwork,
      stepCredentialLeases: [...(input.stepCredentialLeases ?? [])],
      nmemEnvScrub: {
        scrubKeys: [...new Set([...DEFAULT_SCRUBBED_MEMORY_ENV_KEYS, ...input.nmemEnvScrub.scrubKeys])],
        ...(input.nmemEnvScrub.injectNmemAgentId !== undefined
          ? { injectNmemAgentId: input.nmemEnvScrub.injectNmemAgentId }
          : {}),
      },
      issuedAtMs,
      expiresAtMs: issuedAtMs + Math.max(1_000, input.ttlMs),
    }
    return Promise.resolve(signExecutionPolicyEnvelope(payload, identity.ed25519.privateKeyPem))
  }

  /**
   * Mint a short-lived Hub-signed {@link DirectAttachTicket} scoped strictly to one PTY or workspace root.
   * Enforces `permissionCeiling`, `minAuthEpoch` floor, and a hard 5-minute TTL cap.
   * @param input - Machine ID, client session ID, Hub auth epoch, scope, and TTL.
   * @returns Signed {@link DirectAttachTicket}.
   */
  async mintDirectAttachTicket(input: MintDirectAttachTicketInput): Promise<DirectAttachTicket> {
    const record = this.store.getMachineRecord(input.machineId)
    if (record === undefined) {
      throw new DaemonRegistryError('MACHINE_NOT_FOUND', `Machine "${input.machineId}" is not registered.`)
    }
    if (record.node.status === 'revoked' || record.revocationEpoch > 0) {
      throw new DaemonRegistryError('MACHINE_REVOKED', `Machine "${input.machineId}" has been revoked.`)
    }
    if (record.sasState !== 'confirmed') {
      throw new DaemonRegistryError('SAS_PENDING', `Machine "${input.machineId}" requires SAS confirmation before direct attach.`)
    }
    if (input.scope.kind === 'pty') {
      this.assertPermissionAllowed(record, 'pty.attach', 'DirectAttachTicket pty scope')
    } else {
      this.assertPermissionAllowed(record, 'fs.read', 'DirectAttachTicket workspace_files scope')
      if (!input.scope.readOnly) {
        this.assertPermissionAllowed(record, 'fs.write', 'DirectAttachTicket writable workspace_files scope')
      }
    }
    if (!Number.isSafeInteger(input.authEpoch) || input.authEpoch < this.minAuthEpoch) {
      throw new DaemonRegistryError(
        'POLICY_DENIED',
        `DirectAttachTicket authEpoch ${String(input.authEpoch)} is below Hub minAuthEpoch ${String(this.minAuthEpoch)}.`,
      )
    }

    const identity = this.store.getIdentity()
    const issuedAtMs = this.now()
    const clampedTtlMs = Math.min(MAX_DIRECT_ATTACH_TICKET_TTL_MS, Math.max(1_000, input.ttlMs))
    const payload: DirectAttachTicketPayload = {
      v: 1,
      ticketId: brandString<DirectAttachTicketId>(`dat_${randomBytes(12).toString('hex')}`),
      hubId: identity.hubId,
      machineId: input.machineId,
      authEpoch: input.authEpoch,
      clientSessionId: input.clientSessionId,
      scope: input.scope,
      allowedEndpoints: ['local_ipc', 'tailscale_direct', 'lan_direct'],
      issuedAtMs,
      expiresAtMs: issuedAtMs + clampedTtlMs,
    }
    return Promise.resolve(signDirectAttachTicket(payload, identity.ed25519.privateKeyPem))
  }

  /**
   * Invoke an arbitrary Execution World RPC method over a machine's active Noise_NK carrier.
   * Enforces revocation, SAS confirmation, permission ceiling, and online status checks, and automatically signs
   * an {@link ExecutionPolicyEnvelope} when policy constraints are supplied.
   * @param machineId - Target paired machine identifier.
   * @param method - Execution World RPC method name (e.g. `fs.read`, `subprocess.exec`, `git.probeFact`).
   * @param params - Structured JSON-serializable RPC parameters.
   * @param opts - Optional pre-signed or declarative policy, step lease, stream callback, timeout, and abort signal.
   * @returns Decoded `RpcResFrame.result` payload.
   * @throws {@link DaemonRegistryError} with `MACHINE_NOT_FOUND`, `MACHINE_REVOKED`, `SAS_PENDING`,
   *   `POLICY_DENIED`, `MACHINE_OFFLINE`, `CARRIER_FENCED`, `RPC_TIMEOUT`, or `RPC_REMOTE_ERROR`.
   */
  async invoke(
    machineId: MachineId,
    method: string,
    params: Readonly<Record<string, unknown>>,
    opts: InvokeRpcOptions = {},
  ): Promise<unknown> {
    const { carrier, record } = this.requireCallableCarrier(machineId)
    this.assertRpcPermissionAllowed(record, method)
    let policyEnvelope = opts.policyEnvelope
    if (policyEnvelope === undefined) {
      const p = opts.policy
      const inferredReadOnly = isReadOnlyRpcCall(method, params)
      const grantTier: GrantTier = p?.grantTier ?? (inferredReadOnly ? 'read_only' : 'workspace_write')
      const derived = collectRpcCandidatePaths(method, params)
      const explicitWorkspace = p?.workspaceRoot !== undefined
        ? normalizeAbsolutePosixPath(p.workspaceRoot) ?? p.workspaceRoot
        : undefined
      const workspaceRoot = explicitWorkspace ?? commonPosixAncestor(derived.rootCandidates)
      let writePaths: readonly string[]
      if (grantTier === 'read_only') {
        writePaths = []
      } else if (p?.writePaths !== undefined) {
        writePaths = p.writePaths
      } else {
        writePaths = [...new Set(derived.writeCandidates)]
      }
      const paramSessionId = typeof params['sessionId'] === 'string' && params['sessionId'].trim().length > 0
        ? params['sessionId'].trim()
        : undefined
      const sessionId = p?.sessionId?.trim() || paramSessionId || `rpc_${randomBytes(8).toString('hex')}`
      policyEnvelope = await this.issuePolicyEnvelope({
        machineId,
        sessionId,
        ...(p?.turnId !== undefined ? { turnId: p.turnId } : {}),
        grantTier,
        workspaceRoot,
        writePaths,
        ...(p?.readOnlyPaths !== undefined ? { readOnlyPaths: p.readOnlyPaths } : {}),
        allowNetwork: p?.allowNetwork ?? false,
        ...(p?.stepCredentialLeases !== undefined ? { stepCredentialLeases: p.stepCredentialLeases } : {}),
        nmemEnvScrub: {
          scrubKeys: [...DEFAULT_SCRUBBED_MEMORY_ENV_KEYS],
          ...(p?.nmemAgentId !== undefined ? { injectNmemAgentId: p.nmemAgentId } : {}),
        },
        ttlMs: p?.ttlMs ?? 60_000,
      })
    }
    const bindingLease = this.acquireRpcSessionBinding(machineId, policyEnvelope.payload.sessionId, {
      ...(opts.policy?.dshFsRoots !== undefined ? { dshFsRoots: opts.policy.dshFsRoots } : {}),
      grantTier: policyEnvelope.payload.grantTier,
      expiresAtMs: policyEnvelope.payload.expiresAtMs,
    })

    const requestId = `rpc_${randomUUID()}`
    const timeoutMs = opts.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    const deadlineMs = this.now() + timeoutMs
    const wireParams = attachStepCredentialSecret(params, opts.stepLease, opts.stepSecretValue)
    const frame: RpcReqFrame = {
      type: 'rpc_req',
      id: requestId,
      method,
      params: wireParams,
      policyEnvelope,
      ...(opts.stepLease !== undefined ? { stepLease: opts.stepLease } : {}),
      deadlineMs,
      carrierEpoch: carrier.carrierEpoch,
    }

    try {
      const response = await this.sendRpcFrame(carrier, frame, timeoutMs, opts.signal, opts.onStream)
      if (!response.ok) {
        throw new DaemonRegistryError(
          'RPC_REMOTE_ERROR',
          response.error?.message ?? `Remote RPC "${method}" failed on "${machineId}".`,
        )
      }
      return response.result
    } finally {
      this.releaseRpcSessionBinding(bindingLease)
      if (method === 'acp.dispose' || method === 'acp.close') {
        this.unbindMachineSession(machineId, policyEnvelope.payload.sessionId)
      }
    }
  }

  /**
   * Dispatch a typed {@link ExecutionWorldRpcRequest} implementing {@link DaemonRegistryService.dispatchRpc}.
   * @param machineId - Target paired machine identifier.
   * @param request - Typed Execution World RPC request with signed policy envelope.
   * @param signal - Optional cancellation signal.
   * @returns Typed {@link ExecutionWorldRpcResponse}.
   */
  async dispatchRpc(
    machineId: MachineId,
    request: ExecutionWorldRpcRequest,
    signal?: AbortSignal,
  ): Promise<ExecutionWorldRpcResponse> {
    const { carrier, record } = this.requireCallableCarrier(machineId)
    this.assertRpcPermissionAllowed(record, request.method)
    const bindingLease = this.acquireRpcSessionBinding(machineId, request.policyEnvelope.payload.sessionId, {
      grantTier: request.policyEnvelope.payload.grantTier,
      expiresAtMs: request.policyEnvelope.payload.expiresAtMs,
    })
    const stepLease = request.stepLease ?? request.policyEnvelope.payload.stepCredentialLeases[0]
    const wireParams = attachStepCredentialSecret(request.params, stepLease, request.stepSecretValue)
    const frame: RpcReqFrame = {
      type: 'rpc_req',
      id: request.requestId,
      method: request.method,
      params: wireParams,
      policyEnvelope: request.policyEnvelope,
      ...(stepLease !== undefined ? { stepLease } : {}),
      deadlineMs: this.now() + DEFAULT_RPC_TIMEOUT_MS,
      carrierEpoch: carrier.carrierEpoch,
    }
    try {
      const res = await this.sendRpcFrame(carrier, frame, DEFAULT_RPC_TIMEOUT_MS, signal)
      if (!res.ok) {
        return {
          ok: false,
          requestId: request.requestId,
          error: {
            code: mapRpcErrorCode(res.error?.code ?? 'INTERNAL_ERROR'),
            message: res.error?.message ?? 'Remote RPC failed.',
            retryable: false,
          },
        }
      }
      return {
        ok: true,
        requestId: request.requestId,
        result: {
          kind: 'json',
          payloadJson: JSON.stringify(res.result ?? null),
        },
      }
    } finally {
      this.releaseRpcSessionBinding(bindingLease)
      if (request.method === 'acp.close') {
        this.unbindMachineSession(machineId, request.policyEnvelope.payload.sessionId)
      }
    }
  }

  /**
   * Open a streaming Execution World RPC channel implementing {@link DaemonRegistryService.openRpcStream}.
   * @param machineId - Target paired machine identifier.
   * @param request - Typed Execution World RPC request with signed policy envelope.
   * @param onEvent - Callback invoked for each streamed event chunk.
   * @param signal - Optional cancellation signal.
   * @returns Terminal {@link ExecutionWorldRpcResponse}.
   */
  async openRpcStream(
    machineId: MachineId,
    request: ExecutionWorldRpcRequest,
    onEvent: (event: ExecutionWorldRpcStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<ExecutionWorldRpcResponse> {
    const { carrier, record } = this.requireCallableCarrier(machineId)
    this.assertRpcPermissionAllowed(record, request.method)
    const bindingLease = this.acquireRpcSessionBinding(machineId, request.policyEnvelope.payload.sessionId, {
      grantTier: request.policyEnvelope.payload.grantTier,
      expiresAtMs: request.policyEnvelope.payload.expiresAtMs,
    })
    const stepLease = request.stepLease ?? request.policyEnvelope.payload.stepCredentialLeases[0]
    const wireParams = attachStepCredentialSecret(request.params, stepLease, request.stepSecretValue)
    const frame: RpcReqFrame = {
      type: 'rpc_req',
      id: request.requestId,
      method: request.method,
      params: wireParams,
      policyEnvelope: request.policyEnvelope,
      ...(stepLease !== undefined ? { stepLease } : {}),
      carrierEpoch: carrier.carrierEpoch,
    }
    let offPtyListener: CoreDisposer | undefined
    if (request.method === 'pty.attach') {
      const targetPtyId = typeof request.params['ptyId'] === 'string' ? request.params['ptyId'] : ''
      if (targetPtyId.length > 0) {
        offPtyListener = this.onPtyFrame((srcMachineId, ptyFrame) => {
          if (srcMachineId !== machineId || ptyFrame.ptyId !== targetPtyId) return
          try {
            const decoded = decodePtyV10Frame(ptyFrame.frameBytes)
            const opcode = mapPtyV10KindToOpcode(decoded.kind)
            if (opcode === null) return
            onEvent({
              kind: 'pty_v10_frame',
              requestId: request.requestId,
              header: {
                version: PTY_V10_PROTOCOL_VERSION,
                opcode,
                streamId: decoded.sessionIdHash,
                payloadLength: decoded.payload.byteLength,
              },
              payload: decoded.payload,
            })
          } catch (_decodeErr) {
            // Ignore malformed PTY binary frames on stream dispatch.
          }
        })
      }
    }
    try {
      // Long-lived RPC streams (PTY attach, ACP turns, streaming jobs) are bounded by carrier
      // heartbeat liveness and caller AbortSignal rather than the 30s single-shot RPC timeout.
      const res = await this.sendRpcFrame(carrier, frame, null, signal, (streamFrame) => {
        if (streamFrame.done) {
          onEvent({ kind: 'stream_end', requestId: request.requestId, reason: 'completed' })
          return
        }
        if (streamFrame.binaryBase64 !== undefined) {
          onEvent({
            kind: 'subprocess_output',
            requestId: request.requestId,
            channel: 'stdout',
            chunk: Buffer.from(streamFrame.binaryBase64, 'base64'),
            seq: streamFrame.seq,
          })
          return
        }
        if (isObjectRecord(streamFrame.chunk) && typeof streamFrame.chunk['kind'] === 'string') {
          if (
            streamFrame.chunk['kind'] === 'pty_v10_frame'
            && isObjectRecord(streamFrame.chunk['header'])
            && typeof streamFrame.chunk['payloadBase64'] === 'string'
          ) {
            const payload = Buffer.from(streamFrame.chunk['payloadBase64'], 'base64')
            onEvent({
              kind: 'pty_v10_frame',
              requestId: request.requestId,
              header: streamFrame.chunk['header'] as unknown as {
                readonly version: typeof PTY_V10_PROTOCOL_VERSION
                readonly opcode: PtyV10FrameOpcode
                readonly streamId: number
                readonly payloadLength: number
              },
              payload,
            })
            return
          }
          onEvent(streamFrame.chunk as ExecutionWorldRpcStreamEvent)
        }
      })
      if (!res.ok) {
        return {
          ok: false,
          requestId: request.requestId,
          error: {
            code: mapRpcErrorCode(res.error?.code ?? 'INTERNAL_ERROR'),
            message: res.error?.message ?? 'Remote RPC stream failed.',
            retryable: false,
          },
        }
      }
      return {
        ok: true,
        requestId: request.requestId,
        result: {
          kind: 'json',
          payloadJson: JSON.stringify(res.result ?? null),
        },
      }
    } finally {
      offPtyListener?.()
      this.releaseRpcSessionBinding(bindingLease)
      if (request.method === 'acp.close') {
        this.unbindMachineSession(machineId, request.policyEnvelope.payload.sessionId)
      }
    }
  }

  /**
   * Revoke a paired machine, drop its active and staged carriers with close code `4403`,
   * reset any uncommitted `candidateEpoch` to `0`, and reject in-flight RPCs with `MACHINE_REVOKED`.
   * @param machineId - Target machine identifier.
   * @param reason - Optional revocation reason recorded in the store.
   * @param destroyEpoch - Optional ephemeral destroy fence epoch to tombstone.
   */
  async revokeMachine(machineId: MachineId, reason?: string, destroyEpoch?: number): Promise<void> {
    this.unbindAllMachineSessions(machineId)
    const updated = this.store.revokeMachine(machineId, reason, destroyEpoch)
    const slot = this.slots.get(machineId)
    if (slot !== undefined) {
      slot.candidateEpoch = 0
      const staged = slot.stagedCandidate?.carrier
      slot.stagedCandidate = undefined
      if (staged !== undefined) {
        this.closeCarrier(
          staged,
          DAEMON_WS_CLOSE_CODES.REVOKED,
          'Machine revoked',
          new DaemonRegistryError('MACHINE_REVOKED', `Machine "${machineId}" was revoked.`),
        )
      }
      for (const draining of [...slot.drainingCarriers]) {
        slot.drainingCarriers.delete(draining)
        this.closeCarrier(
          draining,
          DAEMON_WS_CLOSE_CODES.REVOKED,
          'Machine revoked',
          new DaemonRegistryError('MACHINE_REVOKED', `Machine "${machineId}" was revoked.`),
        )
      }
      const active = slot.active
      slot.active = undefined
      if (active !== undefined) {
        this.closeCarrier(
          active,
          DAEMON_WS_CLOSE_CODES.REVOKED,
          'Machine revoked',
          new DaemonRegistryError('MACHINE_REVOKED', `Machine "${machineId}" was revoked.`),
        )
      }
    }
    if (updated !== undefined) {
      this.emitMachineChange({ kind: 'revoked', machine: updated.node })
    }
    await Promise.resolve()
  }

  /**
   * Subscribe to machine lifecycle, status, endpoint, and revocation notifications.
   * @param listener - Callback invoked on machine state changes.
   * @returns Synchronous unsubscribe disposer.
   */
  onMachineChange(listener: (event: MachineNodeChangeEvent) => void): CoreDisposer {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  /**
   * Subscribe to inbound binary `pty_frame` payloads received over encrypted daemon carriers.
   * @param listener - Callback receiving `(machineId, frame)`.
   * @returns Synchronous unsubscribe disposer.
   */
  onPtyFrame(listener: (machineId: MachineId, frame: PtyWireFrame) => void): CoreDisposer {
    this.ptyListeners.add(listener)
    return () => {
      this.ptyListeners.delete(listener)
    }
  }

  /**
   * Send an outbound binary `pty_frame` (e.g. `CREDIT_GRANT`, `STDIN`, `RESIZE`, `PING`)
   * directly over the authenticated encrypted daemon carrier.
   * @param machineId - Target paired machine identifier.
   * @param ptyId - Target PTY session identifier.
   * @param frameBytes - Complete PTY v10 binary frame (`9-byte header + payload`).
   */
  sendPtyFrame(machineId: MachineId, ptyId: string, frameBytes: Uint8Array): void {
    const { carrier, record } = this.requireCallableCarrier(machineId)
    this.assertRpcPermissionAllowed(record, 'pty.attach')
    const wireFrame: PtyWireFrame = {
      type: 'pty_frame',
      ptyId,
      carrierEpoch: carrier.carrierEpoch,
      frameBytes,
    }
    this.sendEncryptedFrame(carrier, wireFrame)
  }

  /**
   * Register a handler for authenticated daemon -> Hub reverse RPC calls (e.g. `reverseMcp.call`
   * or a prefix ending in `.` such as `reverseMcp.`).
   * @param methodOrPrefix - Exact RPC method name or dot-terminated method prefix.
   * @param handler - Callback returning JSON-serializable result or throwing a structured error.
   * @returns Synchronous unsubscribe disposer.
   */
  registerReverseRpcHandler(methodOrPrefix: string, handler: ReverseRpcHandler): CoreDisposer {
    const key = methodOrPrefix.trim()
    if (key.length === 0) {
      throw new RangeError('Reverse RPC method or prefix must be non-empty.')
    }
    this.reverseRpcHandlers.set(key, handler)
    return () => {
      if (this.reverseRpcHandlers.get(key) === handler) {
        this.reverseRpcHandlers.delete(key)
      }
    }
  }

  /**
   * Subscribe to inbound `wal_append` frames received from `worker_leased` daemons.
   * Listeners may optionally return a {@link WalAckFrame} which the broker automatically
   * transmits back to the sender over its encrypted carrier.
   * @param listener - Callback receiving `(machineId, frame)`.
   * @returns Synchronous unsubscribe disposer.
   */
  onWalAppend(
    listener: (machineId: MachineId, frame: WalAppendFrame) => WalAckFrame | void | Promise<WalAckFrame | void>,
  ): CoreDisposer {
    this.walListeners.add(listener)
    return () => {
      this.walListeners.delete(listener)
    }
  }

  /**
   * Send a `wal_ack` durability acknowledgement frame back to a paired daemon over its active encrypted carrier.
   * @param machineId - Target paired machine identifier.
   * @param ack - {@link WalAckFrame} produced by the Cloud Hub Turn WAL store.
   * @returns `true` if transmitted onto an open authenticated carrier, `false` otherwise.
   */
  sendWalAck(machineId: MachineId, ack: WalAckFrame): boolean {
    const slot = this.slots.get(machineId)
    const active = slot?.active
    if (active === undefined || active.phase !== 'authenticated' || active.ws.readyState !== active.ws.OPEN) {
      return false
    }
    try {
      this.sendEncryptedFrame(active, ack)
      return true
    } catch (_err) {
      return false
    }
  }

  /**
   * Open an outbound Cloud Hub WebSocket carrier leg to a stateless zero-DB `dsh-relay`
   * route (`/relay/v1/:routeId`) as `role: 'hub'`, attaching it into the exact same
   * `Noise_NK` responder handshake and authenticated frame pipeline as direct `/api/daemon/ws` upgrades.
   * @param input - Relay URL, stateless `rt-*` route ID, preimage secret, and optional epoch.
   * @returns Connected relay handle with close disposer.
   */
  async dialRelayRoute(input: DialRelayRouteInput | PairingRelayBootstrap): Promise<DialRelayRouteResult> {
    const routeId = input.routeId
    const prevEpoch = this.relayRouteEpochs.get(routeId) ?? 0
    const requestedEpoch = 'epoch' in input && input.epoch !== undefined ? input.epoch : prevEpoch + 1
    if (!Number.isSafeInteger(requestedEpoch) || requestedEpoch < 1) {
      throw new DaemonRegistryError('POLICY_INVALID', `Invalid relay epoch "${String(requestedEpoch)}".`)
    }
    const epoch = Math.max(prevEpoch + 1, requestedEpoch)
    this.relayRouteEpochs.set(routeId, epoch)

    const url = buildHubRelayWsUrl(input.relayUrl, routeId)
    const connectTimeoutMs = 'connectTimeoutMs' in input && input.connectTimeoutMs !== undefined
      ? Math.max(500, Math.floor(input.connectTimeoutMs))
      : 10_000
    const remoteLabel = 'remoteLabel' in input && input.remoteLabel !== undefined && input.remoteLabel.length > 0
      ? input.remoteLabel
      : `relay:${routeId}`

    const headers: Record<string, string> = {
      Authorization: `Bearer ${RELAY_PREIMAGE_PREFIX}${input.routeSecretB64Url}`,
      'x-dsh-relay-role': 'hub',
      'x-dsh-relay-epoch': String(epoch),
    }

    const ws = await new Promise<WebSocket>((resolveWs, rejectWs) => {
      const socket = new WebSocket(url, { headers })
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        socket.terminate()
        rejectWs(new DaemonRegistryError('MACHINE_OFFLINE', `Timed out dialing dsh-relay route "${routeId}" (${connectTimeoutMs}ms).`))
      }, connectTimeoutMs)
      timer.unref()

      socket.once('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveWs(socket)
      })
      socket.once('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        rejectWs(new DaemonRegistryError('MACHINE_OFFLINE', `Failed dialing dsh-relay route "${routeId}": ${err.message}`))
      })
      socket.once('close', (code, reason) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        rejectWs(
          new DaemonRegistryError(
            'MACHINE_OFFLINE',
            `dsh-relay closed before open (code=${String(code)}${reason.length > 0 ? `: ${reason.toString('utf8')}` : ''}).`,
          ),
        )
      })
    })

    this.attachWebSocket(ws, remoteLabel)
    return {
      url,
      routeId,
      epoch,
      close: (code = 1000, reason = 'hub_relay_close') => {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          try {
            ws.close(code, reason)
          } catch (_err) {
            ws.terminate()
          }
        }
      },
    }
  }

  /**
   * Close all active/staged carriers, timers, and the underlying `WebSocketServer`.
   * @returns Promise resolving once the broker has drained cleanly.
   */
  async close(): Promise<void> {
    for (const conn of [...this.connections]) {
      this.closeCarrier(
        conn,
        1001,
        'Hub shutting down',
        new DaemonRegistryError('MACHINE_OFFLINE', 'Cloud Hub broker is shutting down.'),
      )
    }
    for (const slot of this.slots.values()) {
      slot.active = undefined
      slot.stagedCandidate = undefined
      slot.candidateEpoch = 0
      slot.drainingCarriers.clear()
    }
    for (const dispose of [...this.lifecycleDisposers]) {
      dispose()
    }
    this.lifecycleDisposers.clear()
    this.machineSessions.clear()
    this.reverseRpcHandlers.clear()
    this.upgradeAttemptsByIp.clear()
    await new Promise<void>((resolve) => {
      this.wss.close(() => { resolve() })
    })
  }

  private emitMachineChange(event: MachineNodeChangeEvent): void {
    for (const listener of [...this.changeListeners]) {
      listener(event)
    }
  }

  private getOrCreateSlot(machineId: MachineId, persistedHighestEpoch: number): MachineCarrierSlot {
    let slot = this.slots.get(machineId)
    if (slot === undefined) {
      slot = {
        active: undefined,
        highestEpoch: persistedHighestEpoch,
        stagedCandidate: undefined,
        candidateEpoch: 0,
        drainingCarriers: new Set(),
      }
      this.slots.set(machineId, slot)
    } else if (persistedHighestEpoch > slot.highestEpoch) {
      slot.highestEpoch = persistedHighestEpoch
    }
    return slot
  }

  private assertPermissionAllowed(
    record: StoredMachineRecord,
    permission: DaemonPermission,
    contextDesc: string,
  ): void {
    if (!record.permissionCeiling.includes(permission)) {
      throw new DaemonRegistryError(
        'POLICY_DENIED',
        `Machine "${record.node.machineId}" permissionCeiling denies "${permission}" for ${contextDesc}.`,
      )
    }
  }

  private assertRpcPermissionAllowed(record: StoredMachineRecord, method: string): void {
    const required = requiredPermissionForRpcMethod(method)
    if (required !== undefined) {
      this.assertPermissionAllowed(record, required, `RPC "${method}"`)
    }
  }

  private requireCallableCarrier(machineId: MachineId): {
    readonly carrier: CarrierConnection
    readonly record: StoredMachineRecord
  } {
    const record = this.store.getMachineRecord(machineId)
    if (record === undefined) {
      throw new DaemonRegistryError('MACHINE_NOT_FOUND', `Machine "${machineId}" is not registered.`)
    }
    if (record.node.status === 'revoked' || record.revocationEpoch > 0) {
      throw new DaemonRegistryError('MACHINE_REVOKED', `Machine "${machineId}" has been revoked.`)
    }
    if (record.sasState !== 'confirmed') {
      throw new DaemonRegistryError('SAS_PENDING', `Machine "${machineId}" is awaiting SAS confirmation.`)
    }
    const slot = this.slots.get(machineId)
    const active = slot?.active
    if (active === undefined || active.phase !== 'authenticated' || active.ws.readyState !== active.ws.OPEN) {
      throw new DaemonRegistryError('MACHINE_OFFLINE', `Machine "${machineId}" is currently offline.`)
    }
    return { carrier: active, record }
  }

  private sendEncryptedFrame(conn: CarrierConnection, frame: WireFrame): void {
    if (conn.session === undefined || conn.ws.readyState !== conn.ws.OPEN) {
      throw new DaemonRegistryError('MACHINE_OFFLINE', 'Cannot send frame on closed or unestablished carrier.')
    }
    const encoded = encodeWireFrame(frame)
    const ciphertext = conn.session.encrypt(encoded)
    conn.ws.send(ciphertext, { binary: true })
  }

  private sendRpcFrame(
    conn: CarrierConnection,
    frame: RpcReqFrame,
    timeoutMs: number | null,
    signal?: AbortSignal,
    onStream?: (frame: RpcStreamFrame) => void,
  ): Promise<RpcResFrame> {
    if (signal?.aborted) {
      return Promise.reject(new DaemonRegistryError('CARRIER_FENCED', 'RPC aborted before dispatch.'))
    }
    return new Promise<RpcResFrame>((resolve, reject) => {
      const cleanup = (): void => {
        const entry = conn.pendingRpcs.get(frame.id)
        if (entry !== undefined) {
          if (entry.timer !== undefined) clearTimeout(entry.timer)
          entry.abortCleanup?.()
          conn.pendingRpcs.delete(frame.id)
        }
        if (conn.draining && conn.pendingRpcs.size === 0) {
          this.finishDrainingCarrier(conn, 1000, 'MBB drained')
        }
      }
      const timer = timeoutMs !== null && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
          cleanup()
          reject(new DaemonRegistryError('RPC_TIMEOUT', `RPC "${frame.method}" timed out after ${String(timeoutMs)}ms.`))
        }, timeoutMs)
        : undefined

      let abortCleanup: (() => void) | undefined
      if (signal !== undefined) {
        const onAbort = (): void => {
          cleanup()
          reject(new DaemonRegistryError('CARRIER_FENCED', `RPC "${frame.method}" aborted by caller signal.`))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        abortCleanup = () => {
          signal.removeEventListener('abort', onAbort)
        }
      }

      conn.pendingRpcs.set(frame.id, {
        id: frame.id,
        resolve: (resFrame) => {
          cleanup()
          resolve(resFrame)
        },
        reject: (err) => {
          cleanup()
          reject(err)
        },
        ...(onStream !== undefined ? { onStream } : {}),
        ...(timer !== undefined ? { timer } : {}),
        ...(abortCleanup !== undefined ? { abortCleanup } : {}),
      })

      try {
        this.sendEncryptedFrame(conn, frame)
      } catch (error) {
        cleanup()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private attachWebSocket(ws: WebSocket, remoteIp: string): void {
    const conn: CarrierConnection = {
      ws,
      remoteIp,
      phase: 'noise_handshake',
      session: undefined,
      handshakeHashHex: undefined,
      machineId: undefined,
      carrierId: undefined,
      carrierEpoch: 0,
      handshakeTimer: undefined,
      heartbeatInterval: undefined,
      pendingPingTimer: undefined,
      pendingPings: [],
      lastPongAtMs: this.now(),
      oldestUnackedPingSentAtMs: undefined,
      pingSeq: 0,
      consecutiveMisses: 0,
      lastHeartbeatTickMs: this.now(),
      pendingRpcs: new Map(),
      gracefulTimer: undefined,
      draining: false,
      drainTimer: undefined,
    }
    this.connections.add(conn)

    conn.handshakeTimer = setTimeout(() => {
      if (conn.phase !== 'authenticated') {
        this.closeCarrier(conn, 1008, 'Noise/auth handshake timed out')
      }
    }, this.handshakeTimeoutMs)

    ws.on('message', (data: RawData) => {
      void this.onCarrierMessage(conn, rawDataToUint8Array(data))
    })

    ws.on('close', () => {
      this.onCarrierClosed(conn)
    })

    ws.on('error', () => {
      this.onCarrierClosed(conn)
    })
  }

  private async onCarrierMessage(conn: CarrierConnection, bytes: Uint8Array): Promise<void> {
    if (conn.phase === 'closed') return

    // Enforce strict pre-auth frame size cap BEFORE invoking Noise_NK or AEAD decryption.
    if (
      (conn.phase === 'noise_handshake' || conn.phase === 'awaiting_auth')
      && bytes.byteLength > MAX_PRE_AUTH_FRAME_BYTES
    ) {
      this.closeCarrier(conn, 1009, 'Pre-auth frame exceeds maximum allowed size')
      return
    }

    if (conn.phase === 'noise_handshake') {
      try {
        const identity = this.store.getIdentity()
        const responder = createNoiseNKResponder({
          staticPrivateKeyDer: identity.x25519.privateKeyDer,
          staticPublicKeyHex: identity.x25519.publicKeyHex,
        })
        responder.readMessage1(bytes)
        const msg2 = responder.writeMessage2()
        conn.session = msg2.session
        conn.handshakeHashHex = msg2.handshakeHashHex
        conn.phase = 'awaiting_auth'
        conn.ws.send(msg2.message, { binary: true })
      } catch (_error) {
        this.closeCarrier(conn, DAEMON_WS_CLOSE_CODES.KEY_PIN_MISMATCH, 'Noise_NK handshake failed')
      }
      return
    }

    if (conn.session === undefined) {
      this.closeCarrier(conn, 1002, 'Missing Noise_NK session')
      return
    }

    let frame: WireFrame
    try {
      const plaintext = conn.session.decrypt(bytes)
      frame = decodeWireFrame(plaintext)
    } catch (_error) {
      this.closeCarrier(conn, 1002, 'Invalid encrypted WireFrame')
      return
    }

    if (conn.phase === 'awaiting_auth') {
      if (frame.type !== 'auth_hello') {
        this.closeCarrier(conn, 1002, 'Expected auth_hello as first encrypted frame')
        return
      }
      this.handleAuthHello(conn, frame)
      return
    }

    await this.handleAuthenticatedFrame(conn, frame)
  }

  private sendAuthAckAndClose(
    conn: CarrierConnection,
    machineId: string,
    carrierEpoch: number,
    activeCarrierId: string,
    errorCode: string,
    errorMessage: string,
    closeCode: number,
  ): void {
    try {
      const identity = this.store.getIdentity()
      // Never sign hubProofSig on failed auth_ack so unvalidated attacker inputs are never signed by Hub Ed25519.
      const ack: AuthAckFrame = {
        type: 'auth_ack',
        ok: false,
        machineId,
        hubId: identity.hubId,
        hubEd25519PubHex: identity.ed25519.publicKeyHex,
        carrierEpoch,
        activeCarrierId,
        errorCode,
        errorMessage,
      }
      this.sendEncryptedFrame(conn, ack)
    } catch (_error) {
      // Ignore send error on closing socket.
    }
    this.closeCarrier(conn, closeCode, errorMessage)
  }

  private handleAuthHello(conn: CarrierConnection, frame: AuthHelloFrame): void {
    const handshakeHashHex = conn.handshakeHashHex
    if (handshakeHashHex === undefined) {
      this.closeCarrier(conn, 1002, 'Missing Noise_NK transcript hash')
      return
    }

    if (!isValidMachineId(frame.machineId)) {
      this.sendAuthAckAndClose(
        conn,
        frame.machineId,
        frame.carrierEpoch,
        frame.carrierId,
        'KEY_PIN_MISMATCH',
        `Invalid machineId "${frame.machineId}".`,
        DAEMON_WS_CLOSE_CODES.KEY_PIN_MISMATCH,
      )
      return
    }
    const machineId: MachineId = frame.machineId

    const parsedEpoch = parseCarrierEpoch(frame.carrierEpoch)
    if (parsedEpoch === null) {
      this.sendAuthAckAndClose(
        conn,
        machineId,
        frame.carrierEpoch,
        frame.carrierId,
        'CARRIER_FENCED',
        'carrierEpoch must be a positive safe integer.',
        STALE_EPOCH_CLOSE_CODE,
      )
      return
    }

    // Verify daemon Ed25519 proof signature bound to the Noise_NK handshake transcript hash.
    const proofValid = verifyAuthHelloProof(
      frame.daemonEd25519PubHex,
      {
        handshakeHashHex,
        machineId,
        carrierEpoch: parsedEpoch,
      },
      frame.proofSig,
    )
    if (!proofValid) {
      this.sendAuthAckAndClose(
        conn,
        machineId,
        parsedEpoch,
        frame.carrierId,
        'KEY_PIN_MISMATCH',
        'Daemon Ed25519 auth_hello proof signature verification failed.',
        DAEMON_WS_CLOSE_CODES.KEY_PIN_MISMATCH,
      )
      return
    }

    if (frame.mode === 'pair') {
      this.handlePairAuthHello(conn, frame, machineId, parsedEpoch, handshakeHashHex)
      return
    }

    this.handleReconnectAuthHello(conn, frame, machineId, parsedEpoch, handshakeHashHex)
  }

  private handlePairAuthHello(
    conn: CarrierConnection,
    frame: AuthHelloFrame,
    machineId: MachineId,
    carrierEpoch: CarrierEpoch,
    handshakeHashHex: Sha256Hex,
  ): void {
    const identity = this.store.getIdentity()
    if (frame.tokenId === undefined || frame.claimMac === undefined || frame.claimNonce === undefined) {
      this.sendAuthAckAndClose(
        conn,
        machineId,
        carrierEpoch,
        frame.carrierId,
        'PAIRING_TOKEN_INVALID',
        'Pairing auth_hello requires tokenId, claimMac, and claimNonce.',
        DAEMON_WS_CLOSE_CODES.KEY_PIN_MISMATCH,
      )
      return
    }

    // Validate carrierEpoch monotonicity BEFORE claiming the one-time pairing token
    // so stale-epoch races do not burn single-use pairing tokens.
    const existingRecord = this.store.getMachineRecord(machineId)
    const slot = this.getOrCreateSlot(machineId, existingRecord?.highestCarrierEpoch ?? 0)
    if (carrierEpoch <= slot.highestEpoch) {
      this.sendAuthAckAndClose(
        conn,
        machineId,
        carrierEpoch,
        slot.active?.carrierId ?? frame.carrierId,
        'CARRIER_FENCED',
        `Stale carrierEpoch ${String(carrierEpoch)} <= active epoch ${String(slot.highestEpoch)}.`,
        STALE_EPOCH_CLOSE_CODE,
      )
      return
    }

    const claim = this.store.claimPairingToken({
      tokenId: frame.tokenId,
      machineId,
      daemonPubHex: frame.daemonEd25519PubHex,
      claimMac: frame.claimMac,
      claimNonce: frame.claimNonce,
      handshakeHashHex,
      ...(frame.credentialSecret !== undefined ? { credentialSecret: frame.credentialSecret } : {}),
      ...(frame.destroyEpoch !== undefined ? { destroyEpoch: frame.destroyEpoch } : {}),
    })
    if (!claim.ok) {
      let closeCode: number = DAEMON_WS_CLOSE_CODES.KEY_PIN_MISMATCH
      if (claim.errorCode === 'DESTROY_EPOCH_STALE') {
        closeCode = DAEMON_WS_CLOSE_CODES.DESTROY_EPOCH_STALE
      } else if (claim.errorCode === 'MACHINE_REVOKED') {
        closeCode = DAEMON_WS_CLOSE_CODES.REVOKED
      }
      this.sendAuthAckAndClose(conn, machineId, carrierEpoch, frame.carrierId, claim.errorCode, claim.message, closeCode)
      return
    }

    const sas = derivePairingSas({
      hubId: identity.hubId,
      tokenId: frame.tokenId,
      machineId,
      daemonPubHex: frame.daemonEd25519PubHex,
      noiseHandshakeHashHex: handshakeHashHex,
    })

    const nowMs = this.now()
    const noiseStaticPubHex = frame.daemonNoiseStaticPubHex ?? frame.daemonEd25519PubHex
    let requestedTags: readonly string[] = frame.profile.tags ?? []
    if (claim.record.kind === 'headless_ci') {
      // Enforce allowedTags + defaultTags on headless_ci enrollments to prevent arbitrary tag spoofing.
      const allowedTagSet = new Set<string>([
        ...claim.record.defaultTags,
        ...(claim.record.allowedTags ?? []),
      ])
      requestedTags = requestedTags.filter(tag => allowedTagSet.has(tag))
    }
    const tags = [...new Set([...claim.record.defaultTags, ...requestedTags])]
    const node: MachineNode = {
      machineId,
      label: frame.profile.label ?? claim.record.suggestedName ?? frame.profile.hostname,
      lifecycle: claim.record.kind === 'ephemeral' ? 'ephemeral' : 'persistent',
      status: 'online',
      carrierEpoch,
      daemonEd25519PubB64: ed25519PublicKeyHexToB64(frame.daemonEd25519PubHex),
      daemonNoiseStaticPubB64: x25519PublicKeyHexToB64(noiseStaticPubHex),
      platform: frame.profile.platform,
      arch: frame.profile.arch,
      daemonVersion: frame.profile.daemonVersion,
      protocolVersion: frame.profile.protocolVersion,
      tags,
      capabilities: frame.capabilities,
      activeEndpoint: toWssEndpoint(this.hubUrl),
      candidateEndpoints: deriveInitialCandidateEndpoints(conn.remoteIp, this.hubUrl),
      pairedAtMs: nowMs,
      lastSeenAtMs: nowMs,
      ...(frame.destroyEpoch !== undefined ? { destroyEpoch: frame.destroyEpoch } : {}),
    }

    const requiresSas = claim.record.requireTerminalFingerprintConfirm
    const stored: StoredMachineRecord = {
      node,
      daemonEd25519PubHex: frame.daemonEd25519PubHex.toLowerCase(),
      daemonNoiseStaticPubHex: noiseStaticPubHex.toLowerCase(),
      credentialVerifier: claim.machineCredentialVerifier,
      sasState: requiresSas ? 'pending' : 'confirmed',
      revocationEpoch: 0,
      highestCarrierEpoch: carrierEpoch,
      permissionCeiling: [...claim.record.permissionCeiling],
      ...(claim.record.kind === 'headless_ci' && claim.record.keyId !== undefined
        ? { issuedByKeyId: claim.record.keyId }
        : {}),
    }
    this.store.saveMachine(stored)

    if (requiresSas) {
      this.store.recordPendingSas({
        machineId,
        tokenId: brandString<PairingTokenId>(frame.tokenId),
        daemonEd25519PubHex: stored.daemonEd25519PubHex,
        noiseHandshakeHashHex: handshakeHashHex,
        sasShortCode: sas.shortCode,
        sasSha256: sas.fullSha256,
        createdAtMs: nowMs,
      })
    }

    this.promoteActiveCarrier(slot, conn, machineId, frame.carrierId, carrierEpoch)

    const hubProofSig = signAuthAckProof(identity.ed25519.privateKeyPem, {
      handshakeHashHex,
      machineId,
      hubId: identity.hubId,
      carrierEpoch,
    })
    const ack: AuthAckFrame = {
      type: 'auth_ack',
      ok: true,
      machineId,
      hubId: identity.hubId,
      hubEd25519PubHex: identity.ed25519.publicKeyHex,
      carrierEpoch,
      minAuthEpoch: this.minAuthEpoch,
      sasShortCode: sas.shortCode,
      sasSha256: sas.fullSha256,
      activeCarrierId: frame.carrierId,
      hubProofSig,
    }
    this.sendEncryptedFrame(conn, ack)
    this.emitMachineChange({ kind: 'paired', machine: stored.node })
  }

  private handleReconnectAuthHello(
    conn: CarrierConnection,
    frame: AuthHelloFrame,
    machineId: MachineId,
    carrierEpoch: CarrierEpoch,
    handshakeHashHex: Sha256Hex,
  ): void {
    const identity = this.store.getIdentity()
    const verified = this.store.verifyReconnect(
      machineId,
      frame.daemonEd25519PubHex,
      frame.credentialSecret,
      frame.destroyEpoch,
    )
    if (!verified.ok) {
      let closeCode: number = DAEMON_WS_CLOSE_CODES.KEY_PIN_MISMATCH
      if (verified.errorCode === 'MACHINE_REVOKED') {
        closeCode = DAEMON_WS_CLOSE_CODES.REVOKED
      } else if (verified.errorCode === 'DESTROY_EPOCH_STALE') {
        closeCode = DAEMON_WS_CLOSE_CODES.DESTROY_EPOCH_STALE
      }
      this.sendAuthAckAndClose(conn, machineId, carrierEpoch, frame.carrierId, verified.errorCode, verified.message, closeCode)
      return
    }

    const slot = this.getOrCreateSlot(machineId, verified.record.highestCarrierEpoch)

    // Strict Single-Active-Carrier Epoch Fencing: reject any epoch <= highest committed epoch.
    if (carrierEpoch <= slot.highestEpoch) {
      this.sendAuthAckAndClose(
        conn,
        machineId,
        carrierEpoch,
        slot.active?.carrierId ?? frame.carrierId,
        'CARRIER_FENCED',
        `Stale carrierEpoch ${String(carrierEpoch)} rejected (active epoch ${String(slot.highestEpoch)}).`,
        STALE_EPOCH_CLOSE_CODE,
      )
      return
    }

    // Check whether this reconnect opens a staged Make-Before-Break candidate carrier.
    const staged = slot.stagedCandidate
    if (
      staged !== undefined
      && staged.candidateCarrierId === frame.carrierId
      && staged.candidateEpoch === carrierEpoch
    ) {
      this.clearHandshakeTimer(conn)
      conn.phase = 'authenticated'
      conn.machineId = machineId
      conn.carrierId = frame.carrierId
      conn.carrierEpoch = carrierEpoch
      staged.carrier = conn
      const hubProofSig = signAuthAckProof(identity.ed25519.privateKeyPem, {
        handshakeHashHex,
        machineId,
        hubId: identity.hubId,
        carrierEpoch,
      })
      const ack: AuthAckFrame = {
        type: 'auth_ack',
        ok: true,
        machineId,
        hubId: identity.hubId,
        hubEd25519PubHex: identity.ed25519.publicKeyHex,
        carrierEpoch,
        minAuthEpoch: this.minAuthEpoch,
        activeCarrierId: slot.active?.carrierId ?? frame.carrierId,
        hubProofSig,
      }
      this.sendEncryptedFrame(conn, ack)
      return
    }

    const previousStatus = verified.record.node.status
    this.promoteActiveCarrier(slot, conn, machineId, frame.carrierId, carrierEpoch)
    const updated = this.store.updateMachineStatus(machineId, 'online', {
      carrierEpoch,
      lastSeenAtMs: this.now(),
      activeEndpoint: toWssEndpoint(this.hubUrl),
    })

    const hubProofSig = signAuthAckProof(identity.ed25519.privateKeyPem, {
      handshakeHashHex,
      machineId,
      hubId: identity.hubId,
      carrierEpoch,
    })
    const ack: AuthAckFrame = {
      type: 'auth_ack',
      ok: true,
      machineId,
      hubId: identity.hubId,
      hubEd25519PubHex: identity.ed25519.publicKeyHex,
      carrierEpoch,
      minAuthEpoch: this.minAuthEpoch,
      activeCarrierId: frame.carrierId,
      hubProofSig,
    }
    this.sendEncryptedFrame(conn, ack)
    if (updated !== undefined) {
      this.emitMachineChange({ kind: 'status_changed', machine: updated.node, previousStatus })
    }
  }

  private finishDrainingCarrier(conn: CarrierConnection, code: number, reason: string, rpcError?: Error): void {
    if (conn.drainTimer !== undefined) {
      clearTimeout(conn.drainTimer)
      conn.drainTimer = undefined
    }
    conn.draining = false
    if (conn.machineId !== undefined) {
      this.slots.get(conn.machineId)?.drainingCarriers.delete(conn)
    }
    this.closeCarrier(conn, code, reason, rpcError)
  }

  private promoteActiveCarrier(
    slot: MachineCarrierSlot,
    nextConn: CarrierConnection,
    machineId: MachineId,
    carrierId: string,
    carrierEpoch: CarrierEpoch,
    options: { readonly allowMbbDrain?: boolean } = {},
  ): void {
    this.clearHandshakeTimer(nextConn)
    const previous = slot.active

    // Clear any uncommitted staged candidate when superseding directly.
    if (slot.stagedCandidate !== undefined && slot.stagedCandidate.carrier !== nextConn) {
      const oldStaged = slot.stagedCandidate.carrier
      slot.stagedCandidate = undefined
      slot.candidateEpoch = 0
      if (oldStaged !== undefined) {
        this.closeCarrier(oldStaged, STALE_EPOCH_CLOSE_CODE, 'Staged candidate superseded')
      }
    } else {
      slot.stagedCandidate = undefined
      slot.candidateEpoch = 0
    }

    nextConn.phase = 'authenticated'
    nextConn.machineId = machineId
    nextConn.carrierId = carrierId
    nextConn.carrierEpoch = carrierEpoch
    nextConn.draining = false
    slot.active = nextConn
    slot.highestEpoch = carrierEpoch
    this.startHeartbeat(nextConn)

    if (previous !== undefined && previous !== nextConn) {
      if (options.allowMbbDrain === true && previous.pendingRpcs.size > 0 && this.mbbDrainWindowMs > 0) {
        // Bounded MBB drain window: let already in-flight RPCs complete cleanly on the superseded carrier
        // while all new RPCs and business frames route exclusively over `slot.active`.
        this.stopHeartbeat(previous)
        previous.draining = true
        slot.drainingCarriers.add(previous)
        if (previous.drainTimer !== undefined) clearTimeout(previous.drainTimer)
        previous.drainTimer = setTimeout(() => {
          this.finishDrainingCarrier(
            previous,
            STALE_EPOCH_CLOSE_CODE,
            'MBB drain window expired',
            new DaemonRegistryError(
              'CARRIER_FENCED',
              `Superseded MBB carrier for "${machineId}" drain window expired after ${String(this.mbbDrainWindowMs)}ms.`,
            ),
          )
        }, this.mbbDrainWindowMs)
        previous.drainTimer.unref()
      } else {
        this.closeCarrier(
          previous,
          STALE_EPOCH_CLOSE_CODE,
          'Superseded by higher carrierEpoch',
          new DaemonRegistryError('CARRIER_FENCED', `Carrier for "${machineId}" was replaced by epoch ${String(carrierEpoch)}.`),
        )
      }
    }
  }

  private async handleAuthenticatedFrame(conn: CarrierConnection, frame: WireFrame): Promise<void> {
    const machineId = conn.machineId
    if (machineId === undefined) return
    const slot = this.slots.get(machineId)

    switch (frame.type) {
      case 'ping':
        this.handlePing(conn, machineId, frame)
        return
      case 'pong':
        this.handlePong(conn, machineId, frame)
        return
      case 'mbb_stage':
        this.handleMbbStage(conn, machineId, frame)
        return
      case 'mbb_promote':
        this.handleMbbPromote(conn, machineId, frame)
        return
      case 'mbb_abort':
        this.handleMbbAbort(machineId, frame)
        return
      case 'graceful_shutdown':
        this.handleGracefulShutdown(conn, machineId, frame)
        return
      case 'rpc_res': {
        if (slot === undefined || (slot.active !== conn && !slot.drainingCarriers.has(conn))) {
          return
        }
        const pending = conn.pendingRpcs.get(frame.id)
        if (pending !== undefined) {
          pending.resolve(frame)
        }
        return
      }
      case 'rpc_stream': {
        if (slot === undefined || (slot.active !== conn && !slot.drainingCarriers.has(conn))) {
          return
        }
        const pending = conn.pendingRpcs.get(frame.id)
        if (pending?.onStream !== undefined) {
          pending.onStream(frame)
        }
        return
      }
      case 'rpc_req': {
        if (slot === undefined || slot.active !== conn) {
          this.sendReverseRpcError(
            conn,
            frame.id,
            'CARRIER_FENCED',
            `Carrier "${conn.carrierId ?? 'unknown'}" is not the active promoted carrier for "${machineId}".`,
          )
          return
        }
        const record = this.store.getMachineRecord(machineId)
        if (record === undefined || record.node.status === 'revoked' || record.revocationEpoch > 0) {
          this.sendReverseRpcError(conn, frame.id, 'MACHINE_REVOKED', `Machine "${machineId}" is revoked.`)
          return
        }
        if (record.sasState !== 'confirmed') {
          this.sendReverseRpcError(
            conn,
            frame.id,
            'SAS_PENDING',
            `Machine "${machineId}" must complete SAS confirmation before invoking Hub RPCs.`,
          )
          return
        }
        await this.handleInboundReverseRpc(conn, machineId, frame)
        return
      }
      case 'pty_frame': {
        if (slot === undefined || slot.active !== conn) {
          return
        }
        const record = this.store.getMachineRecord(machineId)
        if (
          record === undefined
          || record.node.status === 'revoked'
          || record.revocationEpoch > 0
          || record.sasState !== 'confirmed'
        ) {
          return
        }
        for (const listener of [...this.ptyListeners]) {
          listener(machineId, frame)
        }
        return
      }
      case 'wal_append': {
        if (slot === undefined || slot.active !== conn) {
          return
        }
        const record = this.store.getMachineRecord(machineId)
        if (
          record === undefined
          || record.node.status === 'revoked'
          || record.revocationEpoch > 0
          || record.sasState !== 'confirmed'
        ) {
          return
        }
        for (const listener of [...this.walListeners]) {
          const maybeAck = await listener(machineId, frame)
          if (maybeAck !== undefined && maybeAck.type === 'wal_ack') {
            try {
              this.sendEncryptedFrame(conn, maybeAck)
            } catch (_err) {
              // Ignore send error on closing carrier.
            }
          }
        }
        return
      }
      default:
        return
    }
  }

  private handlePing(conn: CarrierConnection, machineId: MachineId, frame: PingFrame): void {
    const nowMs = this.now()
    this.store.updateMachineStatus(machineId, 'online', { lastSeenAtMs: nowMs })
    const pong: PongFrame = {
      type: 'pong',
      seq: frame.seq,
      sentAtMs: frame.sentAtMs,
      echoedAtMs: nowMs,
      carrierEpoch: conn.carrierEpoch,
    }
    try {
      this.sendEncryptedFrame(conn, pong)
    } catch (_error) {
      // Ignore send failure on closing carrier.
    }
  }

  private handlePong(conn: CarrierConnection, machineId: MachineId, frame: PongFrame): void {
    const nowMs = this.now()
    conn.lastPongAtMs = nowMs
    conn.consecutiveMisses = 0

    let writeIdx = 0
    for (const entry of conn.pendingPings) {
      if (entry.seq > frame.seq) {
        conn.pendingPings[writeIdx] = entry
        writeIdx += 1
      }
    }
    conn.pendingPings.length = writeIdx
    const oldest = conn.pendingPings.find(entry => !entry.missed)
    conn.oldestUnackedPingSentAtMs = oldest?.sentAtMs
    this.scheduleNextHeartbeatTimeout(conn)

    const rttMs = Math.max(0, nowMs - frame.sentAtMs)
    this.store.updateMachineStatus(machineId, 'online', { rttMs, lastSeenAtMs: nowMs })
  }

  private handleMbbStage(conn: CarrierConnection, machineId: MachineId, frame: MbbStageFrame): void {
    const slot = this.slots.get(machineId)
    if (slot === undefined || slot.active !== conn) return
    if (frame.currentCarrierEpoch !== conn.carrierEpoch) return
    if (!Number.isSafeInteger(frame.nextCarrierEpoch) || frame.nextCarrierEpoch <= slot.highestEpoch) return

    if (slot.stagedCandidate?.carrier !== undefined) {
      this.closeCarrier(slot.stagedCandidate.carrier, STALE_EPOCH_CLOSE_CODE, 'Previous MBB candidate replaced')
    }
    slot.stagedCandidate = {
      candidateCarrierId: frame.candidateCarrierId,
      candidateEpoch: frame.nextCarrierEpoch,
      endpointKind: frame.endpointKind,
    }
    slot.candidateEpoch = frame.nextCarrierEpoch
  }

  private handleMbbPromote(conn: CarrierConnection, machineId: MachineId, frame: MbbPromoteFrame): void {
    const slot = this.slots.get(machineId)
    if (slot === undefined) return
    const staged = slot.stagedCandidate
    if (
      staged === undefined
      || staged.candidateCarrierId !== frame.promotedCarrierId
      || staged.candidateEpoch !== frame.carrierEpoch
    ) {
      return
    }
    const candidateConn = staged.carrier ?? (conn.carrierId === frame.promotedCarrierId ? conn : undefined)
    if (candidateConn === undefined || candidateConn.phase !== 'authenticated') return

    const promotedEpoch = brandNumber<CarrierEpoch>(frame.carrierEpoch)
    this.promoteActiveCarrier(slot, candidateConn, machineId, frame.promotedCarrierId, promotedEpoch, {
      allowMbbDrain: true,
    })
    const updated = this.store.updateMachineStatus(machineId, 'online', {
      carrierEpoch: promotedEpoch,
      lastSeenAtMs: this.now(),
    })
    if (updated !== undefined) {
      this.emitMachineChange({ kind: 'endpoint_switched', machine: updated.node })
    }
  }

  private handleMbbAbort(machineId: MachineId, frame: MbbAbortFrame): void {
    const slot = this.slots.get(machineId)
    if (slot === undefined) return
    const staged = slot.stagedCandidate
    if (staged !== undefined && staged.candidateCarrierId === frame.candidateCarrierId) {
      const stagedConn = staged.carrier
      slot.stagedCandidate = undefined
      slot.candidateEpoch = 0
      if (stagedConn !== undefined) {
        this.closeCarrier(stagedConn, 1000, `MBB aborted: ${frame.reason}`)
      }
    } else {
      slot.stagedCandidate = undefined
      slot.candidateEpoch = 0
    }
  }

  private handleGracefulShutdown(conn: CarrierConnection, machineId: MachineId, frame: GracefulShutdownFrame): void {
    const slot = this.slots.get(machineId)
    if (slot === undefined) return
    // Always clear uncommitted candidate epoch back to 0 on graceful shutdown.
    if (slot.stagedCandidate?.carrier !== undefined) {
      this.closeCarrier(slot.stagedCandidate.carrier, 1000, 'Graceful shutdown')
    }
    slot.stagedCandidate = undefined
    slot.candidateEpoch = 0

    if (slot.active !== conn) return
    const previousStatus = this.store.getMachineRecord(machineId)?.node.status
    const draining = this.store.updateMachineStatus(machineId, 'draining', { lastSeenAtMs: this.now() })
    if (draining !== undefined) {
      this.emitMachineChange({
        kind: 'status_changed',
        machine: draining.node,
        ...(previousStatus !== undefined ? { previousStatus } : {}),
      })
    }

    const fenceMs = Math.max(0, Math.min(frame.fenceMs, this.heartbeat.gracefulShutdownFenceMs))
    if (conn.gracefulTimer !== undefined) clearTimeout(conn.gracefulTimer)
    conn.gracefulTimer = setTimeout(() => {
      this.closeCarrier(
        conn,
        1000,
        `Graceful shutdown: ${frame.reason}`,
        new DaemonRegistryError('MACHINE_OFFLINE', `Machine "${machineId}" shut down gracefully (${frame.reason}).`),
      )
    }, fenceMs)
  }

  private async handleInboundReverseRpc(conn: CarrierConnection, machineId: MachineId, frame: RpcReqFrame): Promise<void> {
    if (frame.method.startsWith('dshfs.')) {
      if (this.dshFs === undefined) {
        this.sendReverseRpcError(conn, frame.id, 'UNSUPPORTED_CAPABILITY', 'Hub DSH-FS service is not mounted.')
        return
      }
      const record = this.store.getMachineRecord(machineId)
      if (record === undefined) {
        this.sendReverseRpcError(conn, frame.id, 'MACHINE_NOT_FOUND', `Machine "${machineId}" is not registered.`)
        return
      }
      const parsed = parseRemoteDshFsRequest(frame.method, frame.params)
      if (parsed === null) {
        this.sendReverseRpcError(conn, frame.id, 'POLICY_DENIED', `Invalid remote DSH-FS request payload for "${frame.method}".`)
        return
      }
      const requiredPerm: DaemonPermission = parsed.method === 'dshfs.write' ? 'fs.write' : 'fs.read'
      try {
        this.assertPermissionAllowed(record, requiredPerm, `reverse RPC "${parsed.method}"`)
      } catch (error) {
        this.sendReverseRpcError(
          conn,
          frame.id,
          'POLICY_DENIED',
          error instanceof Error ? error.message : String(error),
        )
        return
      }

      const parsedUri = parseDshFsUri(parsed.uri)
      if (!parsedUri.ok) {
        this.sendReverseRpcError(conn, frame.id, 'DSH_FS_INVALID_URI', parsedUri.message)
        return
      }

      const nowMs = this.now()
      const activeSessions = this.pruneExpiredMachineSessions(machineId, nowMs)
      const requestedSessionId = typeof frame.params['sessionId'] === 'string' ? frame.params['sessionId'].trim() : ''
      let matchedBinding: BoundMachineSessionState | undefined

      if (requestedSessionId.length > 0) {
        const candidate = activeSessions?.get(requestedSessionId)
        if (candidate === undefined) {
          this.sendReverseRpcError(
            conn,
            frame.id,
            'POLICY_DENIED',
            `Session "${requestedSessionId}" is not bound to machine "${machineId}" for "${parsedUri.normalizedUri}".`,
          )
          return
        }
        matchedBinding = candidate
      } else {
        if (parsedUri.area === 'run') {
          this.sendReverseRpcError(
            conn,
            frame.id,
            'POLICY_DENIED',
            `Session ID is required on machine "${machineId}" to access "${parsedUri.normalizedUri}".`,
          )
          return
        }
        if (activeSessions !== undefined) {
          for (const candidate of activeSessions.values()) {
            const candidateRoots = candidate.dshFsRoots ?? [`dshfs://run/${candidate.sessionId}`]
            if (
              isDshFsUriWithinRoots(parsedUri.normalizedUri, candidateRoots)
              && !(parsed.method === 'dshfs.write' && candidate.grantTier === 'read_only')
            ) {
              matchedBinding = candidate
              break
            }
          }
        }
        if (matchedBinding === undefined) {
          this.sendReverseRpcError(
            conn,
            frame.id,
            'POLICY_DENIED',
            `Machine "${machineId}" has no active session authorization for "${parsedUri.normalizedUri}".`,
          )
          return
        }
      }

      if (parsed.method === 'dshfs.write' && matchedBinding.grantTier === 'read_only') {
        this.sendReverseRpcError(
          conn,
          frame.id,
          'POLICY_DENIED',
          `Remote write to "${parsedUri.normalizedUri}" rejected under read_only grant for session "${matchedBinding.sessionId}".`,
        )
        return
      }

      const authorizedRoots = matchedBinding.dshFsRoots ?? [`dshfs://run/${matchedBinding.sessionId}`]
      if (!isDshFsUriWithinRoots(parsedUri.normalizedUri, authorizedRoots)) {
        this.sendReverseRpcError(
          conn,
          frame.id,
          'POLICY_DENIED',
          `Remote DSH-FS access to "${parsedUri.normalizedUri}" is outside active dshFsRoots for session "${matchedBinding.sessionId}".`,
        )
        return
      }

      const dshFsRes = await this.dshFs.handleRemoteRequest(machineId, matchedBinding.sessionId, parsed)
      const resFrame: RpcResFrame = dshFsRes.ok
        ? { type: 'rpc_res', id: frame.id, ok: true, result: dshFsRes }
        : {
          type: 'rpc_res',
          id: frame.id,
          ok: false,
          error: {
            code: dshFsRes.code,
            message: dshFsRes.message,
            details: dshFsRes,
          },
        }
      try {
        this.sendEncryptedFrame(conn, resFrame)
      } catch (_error) {
        // Carrier closed before reverse response could be written.
      }
      return
    }

    if (frame.method === 'daemon.reportNodeMetadata' || frame.method === 'daemon.reportEndpoints') {
      const record = this.store.getMachineRecord(machineId)
      if (record === undefined) {
        this.sendReverseRpcError(conn, frame.id, 'MACHINE_NOT_FOUND', `Machine "${machineId}" is not registered.`)
        return
      }
      const reportedEndpoints = sanitizeCandidateEndpoints(frame.params['candidateEndpoints'])
      const defaultCwd = sanitizeOptionalHostPath(frame.params['defaultCwd'])
      const workspaceRoot = sanitizeOptionalHostPath(frame.params['workspaceRoot'])
      const homeDir = sanitizeOptionalHostPath(frame.params['homeDir'])
      const nextNode: MachineNode = {
        ...record.node,
        ...(reportedEndpoints.length > 0 ? { candidateEndpoints: reportedEndpoints } : {}),
        ...(defaultCwd !== undefined ? { defaultCwd } : {}),
        ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
        ...(homeDir !== undefined ? { homeDir } : {}),
        lastSeenAtMs: this.now(),
      }
      record.node = nextNode
      this.store.saveMachine(record)
      this.emitMachineChange({ kind: 'endpoint_switched', machine: nextNode })
      const resFrame: RpcResFrame = {
        type: 'rpc_res',
        id: frame.id,
        ok: true,
        result: {
          updated: true,
          candidateEndpointCount: nextNode.candidateEndpoints.length,
        },
      }
      try {
        this.sendEncryptedFrame(conn, resFrame)
      } catch (_error) {
        // Carrier closed before reverse response could be written.
      }
      return
    }

    let matchedHandler = this.reverseRpcHandlers.get(frame.method)
    if (matchedHandler === undefined) {
      let bestPrefixLen = 0
      for (const [key, candidate] of this.reverseRpcHandlers.entries()) {
        if (key.endsWith('.') && frame.method.startsWith(key) && key.length > bestPrefixLen) {
          matchedHandler = candidate
          bestPrefixLen = key.length
        }
      }
    }
    if (matchedHandler !== undefined) {
      try {
        const result = await matchedHandler(machineId, frame)
        const resFrame: RpcResFrame = {
          type: 'rpc_res',
          id: frame.id,
          ok: true,
          result,
        }
        try {
          this.sendEncryptedFrame(conn, resFrame)
        } catch (_error) {
          // Carrier closed before reverse response could be written.
        }
      } catch (error) {
        const code = (
          typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        )
          ? error.code
          : 'INTERNAL_ERROR'
        const message = error instanceof Error ? error.message : String(error)
        this.sendReverseRpcError(conn, frame.id, code, message)
      }
      return
    }

    this.sendReverseRpcError(conn, frame.id, 'UNSUPPORTED_CAPABILITY', `Unsupported reverse RPC method "${frame.method}".`)
  }

  private sendReverseRpcError(conn: CarrierConnection, id: string, code: string, message: string): void {
    const resFrame: RpcResFrame = {
      type: 'rpc_res',
      id,
      ok: false,
      error: { code, message },
    }
    try {
      this.sendEncryptedFrame(conn, resFrame)
    } catch (_error) {
      // Carrier closed before response could be written.
    }
  }

  private evaluateHeartbeatTimeouts(conn: CarrierConnection, nowMs: number): boolean {
    if (conn.phase !== 'authenticated' || conn.ws.readyState !== conn.ws.OPEN) {
      return false
    }
    let oldestUnmissedSentAt: number | undefined
    for (const pending of conn.pendingPings) {
      if (pending.missed) continue
      if (nowMs >= pending.deadlineMs) {
        pending.missed = true
        conn.consecutiveMisses += 1
        if (conn.consecutiveMisses >= this.heartbeat.maxConsecutiveMisses) {
          this.closeCarrier(
            conn,
            1001,
            'Heartbeat timeout',
            new DaemonRegistryError('MACHINE_OFFLINE', 'Daemon carrier missed consecutive heartbeats.'),
          )
          return true
        }
      } else if (oldestUnmissedSentAt === undefined) {
        oldestUnmissedSentAt = pending.sentAtMs
      }
    }
    conn.oldestUnackedPingSentAtMs = oldestUnmissedSentAt
    return false
  }

  private scheduleNextHeartbeatTimeout(conn: CarrierConnection): void {
    if (conn.pendingPingTimer !== undefined) {
      clearTimeout(conn.pendingPingTimer)
      conn.pendingPingTimer = undefined
    }
    if (conn.phase !== 'authenticated' || conn.ws.readyState !== conn.ws.OPEN) return
    const nextPending = conn.pendingPings.find(entry => !entry.missed)
    if (nextPending === undefined) {
      conn.oldestUnackedPingSentAtMs = undefined
      return
    }
    conn.oldestUnackedPingSentAtMs = nextPending.sentAtMs
    const delayMs = Math.max(0, nextPending.deadlineMs - this.now())
    conn.pendingPingTimer = setTimeout(() => {
      conn.pendingPingTimer = undefined
      const closed = this.evaluateHeartbeatTimeouts(conn, this.now())
      if (!closed) {
        this.scheduleNextHeartbeatTimeout(conn)
      }
    }, delayMs)
  }

  private startHeartbeat(conn: CarrierConnection): void {
    this.stopHeartbeat(conn)
    const startedAtMs = this.now()
    conn.lastHeartbeatTickMs = startedAtMs
    conn.lastPongAtMs = startedAtMs
    conn.oldestUnackedPingSentAtMs = undefined
    conn.pendingPings.length = 0
    conn.consecutiveMisses = 0

    conn.heartbeatInterval = setInterval(() => {
      if (conn.phase !== 'authenticated' || conn.ws.readyState !== conn.ws.OPEN) {
        this.stopHeartbeat(conn)
        return
      }
      const nowMs = this.now()
      const elapsed = nowMs - conn.lastHeartbeatTickMs
      conn.lastHeartbeatTickMs = nowMs
      const wakeDriftDetected = elapsed > this.heartbeat.pingIntervalMs + this.heartbeat.wakeDriftGraceMs
      if (wakeDriftDetected) {
        conn.consecutiveMisses = 0
        conn.pendingPings.length = 0
        conn.oldestUnackedPingSentAtMs = undefined
        if (conn.pendingPingTimer !== undefined) {
          clearTimeout(conn.pendingPingTimer)
          conn.pendingPingTimer = undefined
        }
      } else {
        const closed = this.evaluateHeartbeatTimeouts(conn, nowMs)
        if (closed) return
      }

      const timeoutMs = wakeDriftDetected
        ? this.heartbeat.pingTimeoutMs + this.heartbeat.wakeDriftGraceMs
        : this.heartbeat.pingTimeoutMs

      conn.pingSeq += 1
      const seq = conn.pingSeq
      const ping: PingFrame = {
        type: 'ping',
        seq,
        sentAtMs: nowMs,
        carrierEpoch: conn.carrierEpoch,
      }
      try {
        this.sendEncryptedFrame(conn, ping)
      } catch (_error) {
        this.closeCarrier(conn, 1001, 'Failed sending heartbeat ping')
        return
      }

      conn.pendingPings.push({
        seq,
        sentAtMs: nowMs,
        deadlineMs: nowMs + timeoutMs,
        missed: false,
      })
      if (conn.oldestUnackedPingSentAtMs === undefined) {
        conn.oldestUnackedPingSentAtMs = nowMs
      }
      if (conn.pendingPingTimer === undefined) {
        this.scheduleNextHeartbeatTimeout(conn)
      }
    }, this.heartbeat.pingIntervalMs)
  }

  private stopHeartbeat(conn: CarrierConnection): void {
    if (conn.heartbeatInterval !== undefined) {
      clearInterval(conn.heartbeatInterval)
      conn.heartbeatInterval = undefined
    }
    if (conn.pendingPingTimer !== undefined) {
      clearTimeout(conn.pendingPingTimer)
      conn.pendingPingTimer = undefined
    }
    conn.pendingPings.length = 0
    conn.oldestUnackedPingSentAtMs = undefined
    if (conn.gracefulTimer !== undefined) {
      clearTimeout(conn.gracefulTimer)
      conn.gracefulTimer = undefined
    }
  }

  private clearHandshakeTimer(conn: CarrierConnection): void {
    if (conn.handshakeTimer !== undefined) {
      clearTimeout(conn.handshakeTimer)
      conn.handshakeTimer = undefined
    }
  }

  private rejectAllPendingRpcs(conn: CarrierConnection, error: Error): void {
    for (const pending of [...conn.pendingRpcs.values()]) {
      pending.reject(error)
    }
    conn.pendingRpcs.clear()
  }

  private closeCarrier(conn: CarrierConnection, code: number, reason: string, rpcError?: Error): void {
    this.clearHandshakeTimer(conn)
    this.stopHeartbeat(conn)
    if (conn.drainTimer !== undefined) {
      clearTimeout(conn.drainTimer)
      conn.drainTimer = undefined
    }
    conn.draining = false
    conn.phase = 'closed'
    this.rejectAllPendingRpcs(
      conn,
      rpcError ?? new DaemonRegistryError('MACHINE_OFFLINE', `Daemon carrier closed (${String(code)}: ${reason}).`),
    )
    if (conn.ws.readyState === conn.ws.OPEN || conn.ws.readyState === conn.ws.CONNECTING) {
      try {
        conn.ws.close(code, reason)
      } catch (_error) {
        conn.ws.terminate()
      }
    }
    this.onCarrierClosed(conn)
  }

  private onCarrierClosed(conn: CarrierConnection): void {
    this.clearHandshakeTimer(conn)
    this.stopHeartbeat(conn)
    if (conn.drainTimer !== undefined) {
      clearTimeout(conn.drainTimer)
      conn.drainTimer = undefined
    }
    conn.draining = false
    conn.phase = 'closed'
    this.connections.delete(conn)
    this.rejectAllPendingRpcs(conn, new DaemonRegistryError('MACHINE_OFFLINE', 'Daemon carrier disconnected.'))

    const machineId = conn.machineId
    if (machineId === undefined) return
    const slot = this.slots.get(machineId)
    if (slot === undefined) return

    slot.drainingCarriers.delete(conn)
    if (slot.stagedCandidate?.carrier === conn) {
      slot.stagedCandidate = undefined
      slot.candidateEpoch = 0
    }
    if (slot.active === conn) {
      slot.active = undefined
      this.unbindAllMachineSessions(machineId)
      const record = this.store.getMachineRecord(machineId)
      if (record !== undefined && record.node.status !== 'revoked' && record.node.status !== 'archived') {
        const previousStatus = record.node.status
        const updated = this.store.updateMachineStatus(machineId, 'offline', { lastSeenAtMs: this.now() })
        if (updated !== undefined && previousStatus !== 'offline') {
          this.emitMachineChange({ kind: 'status_changed', machine: updated.node, previousStatus })
        }
      }
    }
  }
}

/**
 * Boot a lightweight standalone Cloud Hub HTTP + WSS broker using the exact production
 * {@link DaemonBroker} implementation (zero mocks) for local E2E verification or isolated hosting.
 * @param options - Bind host/port, store directory, DSH-FS host, and heartbeat overrides.
 * @returns Running {@link StandaloneBrokerHandle} with bound URLs and `close()`.
 */
export async function startStandaloneBroker(options: StandaloneBrokerOptions = {}): Promise<StandaloneBrokerHandle> {
  const host = options.host ?? '127.0.0.1'
  if (isWildcardBindHost(host) && options.allowWildcardBind !== true) {
    throw new DaemonRegistryError(
      'POLICY_DENIED',
      `Refusing to bind standalone broker on wildcard host "${host}" without allowWildcardBind: true.`,
    )
  }
  const port = options.port ?? 0
  const broker = new DaemonBroker(options)

  const server = createServer((req, res) => {
    void broker.handleHttpRequest(req, res).then((handled) => {
      if (!handled && !res.writableEnded) {
        sendJson(res, 404, { error: 'Not Found' })
      }
    }).catch((error: unknown) => {
      if (!res.writableEnded) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
      }
    })
  })

  server.on('upgrade', (req, socket, head) => {
    const target = new URL(req.url ?? '/', 'http://localhost')
    if (target.pathname !== DAEMON_WS_PATH) {
      socket.destroy()
      return
    }
    broker.handleUpgrade(req, socket, head)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo
  const urlHost = host.includes(':') ? `[${host}]` : host
  const url = `http://${urlHost}:${String(address.port)}`
  const wsUrl = `ws://${urlHost}:${String(address.port)}${DAEMON_WS_PATH}`
  if (options.hubUrl === undefined) {
    broker.setHubUrl(url)
  }

  return {
    host,
    port: address.port,
    url,
    wsUrl,
    broker,
    store: broker.store,
    server,
    async close(): Promise<void> {
      await broker.close()
      await new Promise<void>((resolve) => {
        server.close(() => { resolve() })
        server.closeAllConnections()
      })
    },
  }
}
