import { randomUUID } from 'node:crypto'
import { resolveAdapter } from './adapters.js'
import { formatErrorMessage } from './activity.js'
import {
  assertNoHubLoopbackLeak,
  assertRunnerMachine,
  callDaemonMethod,
  ensureRemoteReverseMcp,
  isRemoteLoopbackUrl,
  isUnsupportedMethodError,
  openDaemonMethodStream,
  resolveSessionLease,
} from './daemon-acp.js'
import { DSH_FS_MASTER_SERVER_NAME } from './reverse-mcp.js'
import { RpcError } from './transport.js'

const DEFAULT_LEASE_TTL_MS = 15 * 60_000
const NON_EXECUTION_MODES = new Set(['plan', 'ask'])
const REVERSE_MCP_DISPATCHERS = new WeakMap()

function inferReverseMcpServerName(params) {
  if (typeof params?.serverName === 'string' && params.serverName.trim()) {
    return params.serverName.trim()
  }
  const toolName = typeof params?.toolName === 'string'
    ? params.toolName.trim()
    : (typeof params?.params?.name === 'string' ? params.params.name.trim() : '')
  if (toolName.startsWith('dshfs_')) return DSH_FS_MASTER_SERVER_NAME
  return 'dsh_agents'
}

function registerReverseMcpRoute(daemonRegistry, machineId, sessionIds, handler) {
  if (!daemonRegistry || typeof daemonRegistry.registerReverseRpcHandler !== 'function') {
    return null
  }
  const keys = [...new Set(
    (Array.isArray(sessionIds) ? sessionIds : [sessionIds])
      .filter(id => typeof id === 'string' && id.trim().length > 0)
      .map(id => `${machineId}:${id.trim()}`),
  )]
  if (keys.length === 0) return null

  let entry = REVERSE_MCP_DISPATCHERS.get(daemonRegistry)
  if (!entry) {
    const routes = new Map()
    const disposeBrokerHandler = daemonRegistry.registerReverseRpcHandler('reverseMcp.call', async (srcMachineId, frame) => {
      const params = frame?.params && typeof frame.params === 'object' ? frame.params : {}
      const sid = typeof params.sessionId === 'string' ? params.sessionId.trim() : ''
      const route = sid ? routes.get(`${srcMachineId}:${sid}`) : undefined
      if (!route) {
        const err = new Error(`No active Reverse MCP session route for machine "${srcMachineId}" session "${sid}".`)
        err.code = 'NOT_FOUND'
        throw err
      }
      return route(srcMachineId, frame)
    })
    entry = { routes, disposeBrokerHandler }
    REVERSE_MCP_DISPATCHERS.set(daemonRegistry, entry)
  }

  for (const key of keys) {
    entry.routes.set(key, handler)
  }

  return () => {
    for (const key of keys) {
      if (entry.routes.get(key) === handler) {
        entry.routes.delete(key)
      }
    }
    if (entry.routes.size === 0) {
      try { entry.disposeBrokerHandler?.() } catch {}
      REVERSE_MCP_DISPATCHERS.delete(daemonRegistry)
    }
  }
}

function isNonExecutionMode(modeId) {
  return typeof modeId === 'string' && NON_EXECUTION_MODES.has(modeId.trim().toLowerCase())
}

function extractModeFromConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return null
  const modeOpt = configOptions.find(item => item?.category === 'mode' && item?.type === 'select')
  if (typeof modeOpt?.currentValue === 'string' && modeOpt.currentValue.trim()) return modeOpt.currentValue.trim()
  const initialOpt = configOptions.find(item => item?.configId === 'mode')
  if (typeof initialOpt?.value === 'string' && initialOpt.value.trim()) return initialOpt.value.trim()
  return null
}
const DEFAULT_REVERSE_MCP_TOOLS = [
  'list_providers',
  'spawn_agent',
  'list_agents',
  'send_message',
  'read_agent_result',
  'interrupt_agent',
  'dshfs_read',
  'dshfs_list',
  'dshfs_stat',
]

function hasModeRpcArgs(args) {
  if (!Array.isArray(args)) return false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--mode' && args[i + 1] === 'rpc') return true
    if (args[i] === '--mode=rpc') return true
  }
  return false
}

export function stripHubLocalArgs(args) {
  if (!Array.isArray(args)) return []
  const cleaned = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (typeof arg !== 'string') continue
    if ((arg === '-e' || arg === '--extension') && typeof args[i + 1] === 'string' && args[i + 1].includes('pi-bridge-extension')) {
      i += 1
      continue
    }
    if ((arg.startsWith('-e=') || arg.startsWith('--extension=')) && arg.includes('pi-bridge-extension')) {
      continue
    }
    if ((arg === '--log-file' || arg === '--cli_log_file') && typeof args[i + 1] === 'string') {
      i += 1
      continue
    }
    if (arg.startsWith('--log-file=') || arg.startsWith('--cli_log_file=')) {
      continue
    }
    cleaned.push(arg)
  }
  return cleaned
}

function mapFenceReason(reason) {
  if (reason === 'heartbeat_timeout' || reason === 'machine_revoked' || reason === 'operator_reclaim' || reason === 'normal_return') {
    return reason
  }
  if (typeof reason === 'string' && reason.includes('timeout')) return 'heartbeat_timeout'
  if (typeof reason === 'string' && reason.includes('revoke')) return 'machine_revoked'
  if (typeof reason === 'string' && (reason.includes('disconnect') || reason.includes('cancel') || reason.includes('stop'))) {
    return 'operator_reclaim'
  }
  return 'normal_return'
}

function extractPromptText(prompt) {
  if (typeof prompt === 'string') return prompt
  if (!Array.isArray(prompt)) return ''
  return prompt
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

export class SessionLeaseController {
  constructor(source) {
    this.sessionLease = resolveSessionLease(source)
    this.active = false
    this.fenced = false
    this.fenceReason = null
    this.sessionId = null
    this.machineId = null
    this.leaseId = null
    this.leaseEpoch = 0
    this.tokenId = null
    this.token = null
    this.expiresAtMs = null
    this.lastSeq = 0
    this.pendingWal = []
  }

  get available() {
    return Boolean(this.sessionLease)
  }

  async acquire({ sessionId, machineId, engineId = '', ttlMs = DEFAULT_LEASE_TTL_MS, signal } = {}) {
    if (!this.sessionLease) return null
    const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : `acp_${randomUUID().slice(0, 12)}`
    const safeTtl = typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0 ? Math.floor(ttlMs) : DEFAULT_LEASE_TTL_MS
    let raw = null
    if (typeof this.sessionLease.acquireLease === 'function') {
      raw = await this.sessionLease.acquireLease({
        sessionId: sid,
        machineId,
        engineId,
        ttlMs: safeTtl,
        ...(signal ? { signal } : {}),
      })
    } else if (typeof this.sessionLease.beginHandoff === 'function') {
      const handoff = await this.sessionLease.beginHandoff(sid, machineId, Date.now() + safeTtl)
      const epoch = typeof handoff?.pendingLeaseEpoch === 'number' && Number.isSafeInteger(handoff.pendingLeaseEpoch)
        ? handoff.pendingLeaseEpoch
        : (typeof handoff?.leaseEpoch === 'number' && Number.isSafeInteger(handoff.leaseEpoch)
          ? handoff.leaseEpoch
          : 1)
      if (typeof this.sessionLease.activateLease === 'function') {
        const activated = await this.sessionLease.activateLease(sid, machineId, epoch)
        raw = {
          ...handoff,
          ...activated,
          leaseEpoch: activated?.state?.leaseEpoch ?? epoch,
          leaseId: activated?.llmProxyLease?.leaseId ?? activated?.leaseId,
          tokenId: activated?.llmProxyLease?.tokenId ?? activated?.tokenId,
          token: activated?.llmLeaseToken ?? activated?.token,
          expiresAtMs: activated?.llmProxyLease?.expiresAtMs ?? activated?.expiresAtMs,
        }
      } else if (typeof this.sessionLease.activateWorkerLease === 'function') {
        const proxyLease = await this.sessionLease.activateWorkerLease(sid, machineId, epoch)
        raw = { ...handoff, ...proxyLease, leaseEpoch: epoch }
      } else {
        raw = { ...handoff, leaseEpoch: epoch }
      }
    }
    this.active = true
    this.fenced = false
    this.fenceReason = null
    this.sessionId = sid
    this.machineId = machineId
    this.leaseId = typeof raw?.leaseId === 'string' && raw.leaseId
      ? raw.leaseId
      : (typeof raw?.id === 'string' && raw.id ? raw.id : `lease_${randomUUID().slice(0, 10)}`)
    this.leaseEpoch = typeof raw?.leaseEpoch === 'number' && Number.isSafeInteger(raw.leaseEpoch)
      ? raw.leaseEpoch
      : (typeof raw?.epoch === 'number' && Number.isSafeInteger(raw.epoch) ? raw.epoch : 1)
    this.tokenId = typeof raw?.tokenId === 'string' && raw.tokenId
      ? raw.tokenId
      : (typeof raw?.llmProxyLease?.tokenId === 'string' && raw.llmProxyLease.tokenId ? raw.llmProxyLease.tokenId : null)
    this.token = typeof raw?.token === 'string' && raw.token
      ? raw.token
      : (typeof raw?.stepToken === 'string' && raw.stepToken
        ? raw.stepToken
        : (typeof raw?.bearerToken === 'string' && raw.bearerToken ? raw.bearerToken : null))
    this.expiresAtMs = typeof raw?.expiresAtMs === 'number' && Number.isFinite(raw.expiresAtMs)
      ? raw.expiresAtMs
      : Date.now() + safeTtl
    this.lastSeq = 0
    this.pendingWal = []
    return this.snapshot()
  }

  recordWalEvent(payload) {
    if (!this.sessionLease || !this.active || this.fenced) return null
    const seq = ++this.lastSeq
    const entry = {
      seq,
      leaseEpoch: this.leaseEpoch,
      tsMs: Date.now(),
      eventJson: typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}),
    }
    this.pendingWal.push(entry)
    return entry
  }

  async drainWal(explicitEntries = null, { signal } = {}) {
    if (!this.sessionLease || !this.active || this.fenced) return { ok: true, skipped: true, ackedUpToSeq: this.lastSeq }
    const rawList = Array.isArray(explicitEntries) ? explicitEntries : this.pendingWal.splice(0, this.pendingWal.length)
    if (!rawList.length) return { ok: true, ackedUpToSeq: this.lastSeq }
    const entries = rawList.map(item => {
      if (item && typeof item === 'object' && typeof item.seq === 'number' && typeof item.eventJson === 'string') {
        if (item.seq > this.lastSeq) this.lastSeq = item.seq
        return {
          seq: item.seq,
          leaseEpoch: typeof item.leaseEpoch === 'number' ? item.leaseEpoch : this.leaseEpoch,
          tsMs: typeof item.tsMs === 'number' ? item.tsMs : Date.now(),
          eventJson: item.eventJson,
        }
      }
      const seq = ++this.lastSeq
      return {
        seq,
        leaseEpoch: this.leaseEpoch,
        tsMs: Date.now(),
        eventJson: typeof item === 'string' ? item : JSON.stringify(item ?? {}),
      }
    })
    if (typeof this.sessionLease.drainWal === 'function') {
      return this.sessionLease.drainWal({
        sessionId: this.sessionId,
        machineId: this.machineId,
        leaseId: this.leaseId,
        leaseEpoch: this.leaseEpoch,
        entries,
        ...(signal ? { signal } : {}),
      })
    }
    if (typeof this.sessionLease.drainWalEntries === 'function') {
      return this.sessionLease.drainWalEntries(this.sessionId, this.machineId, entries)
    }
    return { ok: true, ackedUpToSeq: this.lastSeq }
  }

  async renew({ ttlMs = DEFAULT_LEASE_TTL_MS, signal } = {}) {
    if (!this.sessionLease || !this.active || this.fenced) return null
    const safeTtl = typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0 ? Math.floor(ttlMs) : DEFAULT_LEASE_TTL_MS
    if (typeof this.sessionLease.getLeaseState === 'function') {
      const state = this.sessionLease.getLeaseState(this.sessionId)
      if (
        state
        && (
          state.state === 'master_owned'
          || (state.workerMachineId && state.workerMachineId !== this.machineId)
          || (typeof state.leaseEpoch === 'number' && this.leaseEpoch > 0 && state.leaseEpoch !== this.leaseEpoch)
        )
      ) {
        this.fenced = true
        this.active = false
        this.fenceReason = 'operator_reclaim'
        return null
      }
    }
    if (typeof this.sessionLease.renewLease === 'function') {
      const renewed = await this.sessionLease.renewLease({
        sessionId: this.sessionId,
        machineId: this.machineId,
        leaseId: this.leaseId,
        leaseEpoch: this.leaseEpoch,
        ttlMs: safeTtl,
        ...(signal ? { signal } : {}),
      })
      if (!renewed) return null
      if (typeof renewed.leaseId === 'string' && renewed.leaseId) this.leaseId = renewed.leaseId
      if (typeof renewed.tokenId === 'string' && renewed.tokenId) this.tokenId = renewed.tokenId
      if (typeof renewed.token === 'string' && renewed.token) this.token = renewed.token
      if (typeof renewed.leaseEpoch === 'number' && Number.isSafeInteger(renewed.leaseEpoch)) {
        this.leaseEpoch = renewed.leaseEpoch
      }
      this.expiresAtMs = typeof renewed.expiresAtMs === 'number' && Number.isFinite(renewed.expiresAtMs)
        ? renewed.expiresAtMs
        : Date.now() + safeTtl
      return this.snapshot()
    }
    const llmProxy = this.sessionLease.llmProxy ?? this.sessionLease.manager?.llmProxy ?? null
    if (llmProxy && typeof llmProxy.issueLease === 'function' && this.leaseEpoch > 0) {
      const previousLeaseId = this.leaseId
      const issued = llmProxy.issueLease({
        sessionId: this.sessionId,
        machineId: this.machineId,
        leaseEpoch: this.leaseEpoch,
        ttlMs: safeTtl,
      })
      if (issued?.lease) {
        if (previousLeaseId && previousLeaseId !== issued.lease.leaseId && typeof llmProxy.revokeLease === 'function') {
          try { llmProxy.revokeLease(previousLeaseId) } catch {}
        }
        this.leaseId = issued.lease.leaseId
        this.tokenId = issued.lease.tokenId ?? this.tokenId
        this.token = issued.rawToken ?? this.token
        this.expiresAtMs = issued.lease.expiresAtMs ?? (Date.now() + safeTtl)
        return this.snapshot()
      }
    }
    this.expiresAtMs = Date.now() + safeTtl
    return this.snapshot()
  }

  async fence(reason = 'normal_return', { signal } = {}) {
    if (!this.sessionLease || !this.active || this.fenced) return { ok: true, skipped: true }
    const mapped = mapFenceReason(reason)
    this.fenced = true
    this.active = false
    this.fenceReason = mapped
    if (typeof this.sessionLease.fenceLease === 'function') {
      if (this.sessionLease.fenceLease.length >= 2) {
        return this.sessionLease.fenceLease(this.sessionId, mapped)
      }
      return this.sessionLease.fenceLease({
        sessionId: this.sessionId,
        machineId: this.machineId,
        leaseId: this.leaseId,
        leaseEpoch: this.leaseEpoch,
        reason: mapped,
        ...(signal ? { signal } : {}),
      })
    }
    if (typeof this.sessionLease.fenceAndReclaim === 'function') {
      return this.sessionLease.fenceAndReclaim(this.sessionId, mapped)
    }
    return { ok: true, fenced: true, reason: mapped }
  }

  snapshot() {
    return {
      active: this.active,
      fenced: this.fenced,
      fenceReason: this.fenceReason,
      sessionId: this.sessionId,
      machineId: this.machineId,
      leaseId: this.leaseId,
      leaseEpoch: this.leaseEpoch,
      tokenId: this.tokenId,
      hasToken: Boolean(this.token),
      expiresAtMs: this.expiresAtMs,
      lastSeq: this.lastSeq,
    }
  }
}

export class RemoteAcpConnection {
  constructor({
    daemonRegistry,
    sessionLease = null,
    machineId,
    provider,
    cwd,
    handlers = {},
    options = {},
    reverseMcpHub = null,
  }) {
    const resolved = assertRunnerMachine(daemonRegistry, machineId)
    this.daemonRegistry = resolved.registry
    this.machineId = resolved.machineId
    this.machineSummary = resolved.summary
    this.provider = provider
    this.cwd = cwd
    this.handlers = handlers
    this.options = options
    this.reverseMcpHub = reverseMcpHub
    this.isRemote = true
    this.closed = false
    this.stopping = false
    this.agentInstanceId = `acp_${randomUUID().slice(0, 12)}`
    this.remoteSessionId = options.session?.remoteId ?? null
    this.sessionId = options.session?.native?.sessionId ?? options.session?.id ?? this.agentInstanceId
    this.agentInfo = null
    this.agentCapabilities = null
    this.authMethods = []
    this.spawnModels = null
    this.spawnModes = null
    this.spawnConfigOptions = null
    this.currentMode = extractModeFromConfigOptions(options.session?.configOptions)
      ?? (typeof options.session?.modes?.currentModeId === 'string' && options.session.modes.currentModeId.trim() ? options.session.modes.currentModeId.trim() : null)
      ?? extractModeFromConfigOptions(options.initialConfigOptions)
      ?? (typeof options.modeId === 'string' && options.modeId.trim() ? options.modeId.trim() : null)
      ?? (typeof options.mode === 'string' && options.mode.trim() ? options.mode.trim() : null)
      ?? (typeof options.session?.native?.preferences?.mode === 'string' && options.session.native.preferences.mode.trim() ? options.session.native.preferences.mode.trim() : null)
    this.reverseMcp = null
    this.issuedReverseToken = null
    this.disposeReverseMcpRoute = null
    this.unsubscribeEvents = null
    this.unsubscribeMachineChange = null
    this.renewalTimer = null
    this.leaseController = new SessionLeaseController(sessionLease)
    this.activeAbort = null
    this.exitNotified = false
    this._resolveDone = null
    this.done = new Promise(resolve => {
      this._resolveDone = resolve
    })
  }

  resolveDone(outcome) {
    if (!this._resolveDone) return
    const resolve = this._resolveDone
    this._resolveDone = null
    resolve(outcome)
  }

  stopRenewalTimer() {
    if (this.renewalTimer !== null) {
      clearInterval(this.renewalTimer)
      this.renewalTimer = null
    }
  }

  startRenewalTimer() {
    this.stopRenewalTimer()
    if (this.closed || this.stopping || this.options?.ephemeral) return
    const leaseTtlMs = typeof this.options?.leaseTtlMs === 'number' && Number.isFinite(this.options.leaseTtlMs) && this.options.leaseTtlMs > 0
      ? Math.floor(this.options.leaseTtlMs)
      : DEFAULT_LEASE_TTL_MS
    const configuredInterval = typeof this.options?.renewalIntervalMs === 'number'
      && Number.isFinite(this.options.renewalIntervalMs)
      && this.options.renewalIntervalMs > 0
      ? Math.floor(this.options.renewalIntervalMs)
      : Math.max(1_000, Math.floor(leaseTtlMs / 2))
    this.renewalTimer = setInterval(() => {
      void this.renewCredentials(leaseTtlMs)
    }, configuredInterval)
    this.renewalTimer.unref?.()
  }

  async renewCredentials(ttlMs = DEFAULT_LEASE_TTL_MS) {
    if (this.closed || this.stopping || this.options?.ephemeral) return false
    try {
      if (this.leaseController.available && this.leaseController.active) {
        const renewedLease = await this.leaseController.renew({ ttlMs })
        if (!renewedLease) {
          await this.fail(
            new Error(`Session lease for "${this.sessionId}" on "${this.machineId}" could not be renewed (fenced or expired).`),
            'operator_reclaim',
          )
          return false
        }
      }
      if (this.issuedReverseToken) {
        const currentEpoch = this.leaseController.available && this.leaseController.leaseEpoch > 0
          ? this.leaseController.leaseEpoch
          : undefined
        const renewFn = typeof this.reverseMcpHub?.renewReverseMcpToken === 'function'
          ? this.reverseMcpHub.renewReverseMcpToken.bind(this.reverseMcpHub)
          : (typeof this.reverseMcpHub?.reverseTokens?.renew === 'function'
            ? this.reverseMcpHub.reverseTokens.renew.bind(this.reverseMcpHub.reverseTokens)
            : null)
        if (renewFn) {
          const renewedToken = renewFn(this.issuedReverseToken, {
            ttlMs,
            ...(currentEpoch !== undefined ? { leaseEpoch: currentEpoch } : {}),
          })
          if (!renewedToken) {
            await this.fail(
              new Error(`Reverse MCP token for "${this.sessionId}" on "${this.machineId}" is expired, revoked, or epoch-mismatched.`),
              'operator_reclaim',
            )
            return false
          }
          if (this.reverseMcp && typeof renewedToken.expiresAtMs === 'number') {
            this.reverseMcp = { ...this.reverseMcp, expiresAtMs: renewedToken.expiresAtMs }
          }
        }
      }
      return true
    } catch (error) {
      await this.fail(error instanceof Error ? error : new Error(String(error)), 'operator_reclaim')
      return false
    }
  }

  async fail(error, reason = 'operator_reclaim') {
    if (this.closed && this.exitNotified) return
    const err = error instanceof Error ? error : new Error(String(error ?? 'Remote ACP connection failed'))
    const wasClosed = this.closed
    this.closed = true
    this.stopping = true
    this.stopRenewalTimer()
    if (this.unsubscribeEvents) {
      try { this.unsubscribeEvents() } catch {}
      this.unsubscribeEvents = null
    }
    if (this.unsubscribeMachineChange) {
      try { this.unsubscribeMachineChange() } catch {}
      this.unsubscribeMachineChange = null
    }
    try { this.activeAbort?.abort(err) } catch {}
    this.activeAbort = null
    if (this.disposeReverseMcpRoute) {
      try { this.disposeReverseMcpRoute() } catch {}
      this.disposeReverseMcpRoute = null
    }
    if (this.issuedReverseToken) {
      this.reverseMcpHub?.revokeReverseMcpToken?.(this.issuedReverseToken)
      this.issuedReverseToken = null
    }
    await this.leaseController.fence(reason).catch(() => {})
    this.resolveDone({ exitCode: 1, signal: null, error: err })
    if (!wasClosed && !this.exitNotified) {
      this.exitNotified = true
      try {
        this.handlers.onExit?.(err)
      } catch {}
    }
  }

  resolveModeId() {
    const session = this.options?.session
    const liveConfigMode = extractModeFromConfigOptions(session?.configOptions)
    if (liveConfigMode) return liveConfigMode
    if (typeof session?.modes?.currentModeId === 'string' && session.modes.currentModeId.trim()) {
      return session.modes.currentModeId.trim()
    }
    if (typeof this.currentMode === 'string' && this.currentMode.trim()) return this.currentMode.trim()
    const initialConfigMode = extractModeFromConfigOptions(this.options?.initialConfigOptions)
    if (initialConfigMode) return initialConfigMode
    if (typeof this.options?.modeId === 'string' && this.options.modeId.trim()) return this.options.modeId.trim()
    if (typeof this.options?.mode === 'string' && this.options.mode.trim()) return this.options.mode.trim()
    if (typeof session?.native?.preferences?.mode === 'string' && session.native.preferences.mode.trim()) {
      return session.native.preferences.mode.trim()
    }
    return null
  }

  isReadOnlyMode() {
    if (this.options?.ephemeral) return true
    return isNonExecutionMode(this.resolveModeId())
  }

  policyGrant({ includeWritePaths = false } = {}) {
    if (this.isReadOnlyMode()) {
      return {
        grantTier: 'read_only',
        ...(includeWritePaths ? { writePaths: [] } : {}),
      }
    }
    return {
      grantTier: 'workspace_write',
      ...(includeWritePaths ? { writePaths: [this.cwd] } : {}),
    }
  }

  trackModeFromPayload(payload) {
    if (!payload || typeof payload !== 'object') return
    const fromConfig = extractModeFromConfigOptions(payload.configOptions)
    if (fromConfig) {
      this.currentMode = fromConfig
      return
    }
    if (typeof payload.modes?.currentModeId === 'string' && payload.modes.currentModeId.trim()) {
      this.currentMode = payload.modes.currentModeId.trim()
      return
    }
    if (typeof payload.currentModeId === 'string' && payload.currentModeId.trim()) {
      this.currentMode = payload.currentModeId.trim()
    }
  }

  async start() {
    const adapter = resolveAdapter({ providerId: this.provider.id, command: this.provider.command })
    const isPiRpc = adapter.protocol === 'pi-rpc' || hasModeRpcArgs(this.provider.args)
    const ephemeral = Boolean(this.options.ephemeral)
    const hubBaseUrl = typeof this.reverseMcpHub?.resolveBaseEndpointUrl === 'function'
      ? (this.reverseMcpHub.resolveBaseEndpointUrl() ?? '')
      : ''
    try {
      let lease = null
      if (!ephemeral && this.leaseController.available) {
        lease = await this.leaseController.acquire({
          sessionId: this.sessionId,
          machineId: this.machineId,
          engineId: this.provider.id,
        })
      }
      if (!ephemeral) {
        const servers = Array.isArray(this.options.reverseMcpServers) && this.options.reverseMcpServers.length
          ? this.options.reverseMcpServers
          : ['dsh_agents', 'dsh_mcp', DSH_FS_MASTER_SERVER_NAME]
        const issued = typeof this.reverseMcpHub?.issueReverseMcpToken === 'function'
          ? this.reverseMcpHub.issueReverseMcpToken({
            sessionId: this.options.session?.id ?? this.agentInstanceId,
            dshSessionId: this.options.session?.native?.sessionId ?? null,
            machineId: this.machineId,
            providerId: this.provider.id,
            leaseEpoch: lease?.leaseEpoch ?? null,
            leaseId: lease?.leaseId ?? null,
            servers,
          })
          : null
        this.issuedReverseToken = issued?.token ?? null
        if (typeof this.reverseMcpHub?.handleReverseMcpTunnel === 'function') {
          this.disposeReverseMcpRoute = registerReverseMcpRoute(
            this.daemonRegistry,
            this.machineId,
            [this.sessionId, this.options.session?.id, this.agentInstanceId],
            async (srcMachineId, frame) => {
              const params = frame?.params && typeof frame.params === 'object' ? frame.params : {}
              const method = typeof params.method === 'string' ? params.method : ''
              if (!method) {
                const err = new Error('Reverse MCP call requires a JSON-RPC method.')
                err.code = 'POLICY_DENIED'
                throw err
              }
              const message = {
                jsonrpc: '2.0',
                id: params.id ?? null,
                method,
                ...(params.params !== undefined ? { params: params.params } : {}),
              }
              const serverName = inferReverseMcpServerName(params)
              const currentLeaseEpoch = this.leaseController.available && this.leaseController.leaseEpoch > 0
                ? this.leaseController.leaseEpoch
                : undefined
              const outcome = await this.reverseMcpHub.handleReverseMcpTunnel(message, {
                token: this.issuedReverseToken ?? '',
                machineId: srcMachineId,
                serverName,
                ...(currentLeaseEpoch !== undefined ? { leaseEpoch: currentLeaseEpoch } : {}),
                signal: this.activeAbort?.signal,
              })
              if (outcome?.body?.error) {
                const err = new Error(outcome.body.error.message || 'Reverse MCP Hub call failed')
                err.code = 'POLICY_DENIED'
                throw err
              }
              if (typeof outcome?.status === 'number' && outcome.status >= 400) {
                const err = new Error(`Reverse MCP Hub rejected call with status ${outcome.status}`)
                err.code = outcome.status === 401 || outcome.status === 403 ? 'POLICY_DENIED' : 'INTERNAL_ERROR'
                throw err
              }
              return outcome?.body && 'result' in outcome.body ? outcome.body.result : (outcome?.body ?? null)
            },
          )
        }
        this.reverseMcp = await ensureRemoteReverseMcp(this.daemonRegistry, this.machineId, {
          sessionId: this.sessionId,
          dshSessionId: this.options.session?.native?.sessionId ?? null,
          providerId: this.provider.id,
          serverNames: servers,
          reverseMcpTools: DEFAULT_REVERSE_MCP_TOOLS,
          lease,
          token: issued?.token ?? '',
          cwd: this.cwd,
          hubBaseUrl,
        })
      }
      const cleanArgs = stripHubLocalArgs(this.provider.args)
      if (isPiRpc && !hasModeRpcArgs(cleanArgs)) cleanArgs.push('--mode', 'rpc')
      if (isPiRpc && ephemeral && !cleanArgs.includes('--no-session')) cleanArgs.push('--no-session')
      const spawnParams = {
        agentInstanceId: this.agentInstanceId,
        engineId: this.provider.id,
        providerId: this.provider.id,
        command: this.provider.command,
        args: cleanArgs,
        cwd: this.cwd,
        prompt: typeof this.options.initialPrompt === 'string' ? this.options.initialPrompt : '',
        sessionId: this.sessionId,
        ...(this.remoteSessionId ? { remoteId: this.remoteSessionId } : {}),
        protocol: isPiRpc ? 'pi-rpc' : 'acp',
        ephemeral,
        useBundledPiBridge: isPiRpc && !ephemeral,
        reverseMcpTools: this.reverseMcp?.reverseMcpTools ?? [],
        ...(this.reverseMcp
          ? {
            reverseMcp: {
              mode: this.reverseMcp.mode,
              url: this.reverseMcp.url,
              baseUrl: this.reverseMcp.baseUrl,
              token: this.reverseMcp.token,
              tokenScope: this.reverseMcp.tokenScope,
              expiresAtMs: this.reverseMcp.expiresAtMs,
              servers: this.reverseMcp.servers,
              tunneledOverNoiseNk: true,
            },
          }
          : {}),
        ...(this.options.env ? { env: this.options.env } : {}),
        ...(lease ? { leaseId: lease.leaseId, leaseEpoch: lease.leaseEpoch } : {}),
      }
      const spawned = await callDaemonMethod(
        this.daemonRegistry,
        this.machineId,
        'acp',
        ['acp.spawn'],
        spawnParams,
        {
          sessionId: this.sessionId,
          workspaceRoot: this.cwd,
          ...this.policyGrant({ includeWritePaths: true }),
        },
      )
      const spawnedStatus = spawned?.status && typeof spawned.status === 'object' ? spawned.status : null
      const spawnedAgentId = typeof spawned?.agentInstanceId === 'string' && spawned.agentInstanceId.trim()
        ? spawned.agentInstanceId.trim()
        : (typeof spawnedStatus?.agentInstanceId === 'string' && spawnedStatus.agentInstanceId.trim()
          ? spawnedStatus.agentInstanceId.trim()
          : '')
      if (spawnedAgentId) {
        this.agentInstanceId = spawnedAgentId
      }
      const spawnedSessionId = typeof spawned?.sessionId === 'string' && spawned.sessionId.trim()
        ? spawned.sessionId.trim()
        : (typeof spawnedStatus?.sessionId === 'string' && spawnedStatus.sessionId.trim()
          ? spawnedStatus.sessionId.trim()
          : '')
      if (spawnedSessionId) {
        this.remoteSessionId = spawnedSessionId
      } else if (!this.remoteSessionId) {
        this.remoteSessionId = `remote_${this.agentInstanceId}`
      }
      const rawReverseMcpEndpoint = typeof spawned?.reverseMcpEndpoint === 'string' && spawned.reverseMcpEndpoint.trim()
        ? spawned.reverseMcpEndpoint.trim()
        : (typeof spawnedStatus?.reverseMcpUrl === 'string' && spawnedStatus.reverseMcpUrl.trim()
          ? spawnedStatus.reverseMcpUrl.trim()
          : (typeof spawned?.reverseMcpUrl === 'string' && spawned.reverseMcpUrl.trim()
            ? spawned.reverseMcpUrl.trim()
            : ''))
      if (rawReverseMcpEndpoint) {
        const endpoint = rawReverseMcpEndpoint
        if (!isRemoteLoopbackUrl(endpoint)) {
          throw new Error(`Remote acp.spawn returned non-loopback reverseMcpEndpoint "${endpoint}"`)
        }
        if (hubBaseUrl) assertNoHubLoopbackLeak(endpoint, hubBaseUrl)
        this.reverseMcp = {
          ...(this.reverseMcp ?? {
            token: this.issuedReverseToken ?? '',
            tokenScope: lease ? 'session_lease' : 'step_scoped',
            expiresAtMs: Date.now() + DEFAULT_LEASE_TTL_MS,
            servers: ['dsh_agents', 'dsh_mcp', DSH_FS_MASTER_SERVER_NAME],
            reverseMcpTools: DEFAULT_REVERSE_MCP_TOOLS,
            tunneledOverNoiseNk: true,
          }),
          mode: 'loopback_proxy',
          machineId: this.machineId,
          url: endpoint,
          baseUrl: endpoint.replace(/\/+$/u, ''),
        }
      }
      this.agentInfo = spawned?.agentInfo ?? {
        name: this.provider.label || this.provider.id,
        ...(typeof spawned?.version === 'string' ? { version: spawned.version } : {}),
      }
      this.agentCapabilities = spawned?.agentCapabilities ?? spawned?.capabilities ?? {
        loadSession: true,
        mcpCapabilities: { http: true },
        sessionCapabilities: { resume: {}, additionalDirectories: {} },
      }
      this.authMethods = Array.isArray(spawned?.authMethods) ? spawned.authMethods : []
      this.spawnModels = spawned?.models ?? null
      this.spawnModes = spawned?.modes ?? null
      this.spawnConfigOptions = Array.isArray(spawned?.configOptions) ? spawned.configOptions : null
      this.attachDaemonEventSubscription()
      this.attachMachineChangeSubscription()
      this.startRenewalTimer()
      if (Array.isArray(spawned?.events)) {
        for (const ev of spawned.events) await this.dispatchInboundEvent(ev)
      }
      return this
    } catch (error) {
      this.stopRenewalTimer()
      if (this.unsubscribeEvents) {
        try { this.unsubscribeEvents() } catch {}
        this.unsubscribeEvents = null
      }
      if (this.unsubscribeMachineChange) {
        try { this.unsubscribeMachineChange() } catch {}
        this.unsubscribeMachineChange = null
      }
      await this.leaseController.fence('operator_reclaim').catch(() => {})
      if (this.disposeReverseMcpRoute) {
        try { this.disposeReverseMcpRoute() } catch {}
        this.disposeReverseMcpRoute = null
      }
      if (this.issuedReverseToken) {
        this.reverseMcpHub?.revokeReverseMcpToken?.(this.issuedReverseToken)
        this.issuedReverseToken = null
      }
      this.closed = true
      this.resolveDone({ exitCode: 1, signal: null, error })
      throw error
    }
  }

  attachDaemonEventSubscription() {
    const subscribe = typeof this.daemonRegistry.subscribeAcpEvents === 'function'
      ? this.daemonRegistry.subscribeAcpEvents.bind(this.daemonRegistry)
      : (typeof this.daemonRegistry.onAcpEvent === 'function' ? this.daemonRegistry.onAcpEvent.bind(this.daemonRegistry) : null)
    if (!subscribe) return
    try {
      const off = subscribe(this.machineId, this.agentInstanceId, event => {
        void this.dispatchInboundEvent(event)
      })
      if (typeof off === 'function') this.unsubscribeEvents = off
    } catch {}
  }

  attachMachineChangeSubscription() {
    if (typeof this.daemonRegistry.onMachineChange !== 'function') return
    try {
      const off = this.daemonRegistry.onMachineChange(event => {
        if (this.closed || this.stopping) return
        const evMachineId = event?.machine?.machineId ?? event?.machineId
        if (evMachineId !== this.machineId) return
        const status = event?.machine?.status ?? event?.status
        if (event?.kind === 'revoked' || status === 'revoked') {
          void this.fail(new Error(`Remote machine "${this.machineId}" was revoked`), 'machine_revoked')
        } else if (status === 'offline' || status === 'error') {
          void this.fail(new Error(`Remote machine "${this.machineId}" went ${status}`), 'heartbeat_timeout')
        }
      })
      if (typeof off === 'function') this.unsubscribeMachineChange = off
    } catch {}
  }

  async dispatchInboundEvent(rawEvent, { fromPromptStream = false } = {}) {
    if (this.closed || !rawEvent) return false
    let event = rawEvent
    if (rawEvent.kind === 'acp_event') {
      if (typeof rawEvent.eventJson === 'string') {
        try { event = JSON.parse(rawEvent.eventJson) } catch { return false }
      } else if (rawEvent.event && typeof rawEvent.event === 'object') {
        event = rawEvent.event
      } else {
        return false
      }
    } else if (rawEvent.kind === 'subprocess_output') {
      const text = rawEvent.chunk !== undefined
        ? (typeof rawEvent.chunk === 'string' ? rawEvent.chunk : Buffer.from(rawEvent.chunk).toString('utf8'))
        : ''
      if (!text) return false
      if (rawEvent.channel === 'stderr') {
        this.handlers.onStderr?.(text)
        return false
      }
      event = {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      }
    } else if (rawEvent.kind === 'stream_end') {
      if (fromPromptStream && rawEvent.reason === 'completed') {
        return false
      }
      const errMsg = rawEvent.error?.message
        ?? (rawEvent.reason === 'error'
          ? 'Remote stream error'
          : `Remote ACP stream ended (${rawEvent.reason ?? 'closed'})`)
      if (rawEvent.reason === 'error' && rawEvent.error) {
        this.handlers.onStderr?.(`${errMsg}\n`)
      }
      const err = new Error(errMsg)
      if (rawEvent.error?.code) err.code = rawEvent.error.code
      const fenceReason = rawEvent.error?.code === 'MACHINE_REVOKED'
        ? 'machine_revoked'
        : (rawEvent.reason === 'timeout' || rawEvent.error?.code === 'MACHINE_OFFLINE' ? 'heartbeat_timeout' : 'operator_reclaim')
      await this.fail(err, fenceReason)
      return false
    }
    if (!event || typeof event !== 'object') return false
    if (typeof event.stderr === 'string' && event.stderr) {
      this.handlers.onStderr?.(event.stderr)
      return false
    }
    if (event.jsonrpc === '2.0' && typeof event.method === 'string' && event.id !== undefined) {
      try {
        const result = await this.handlers.onRequest?.(event.method, event.params ?? {}, event.id)
        await callDaemonMethod(
          this.daemonRegistry,
          this.machineId,
          'acp',
          ['acp.respond'],
          { agentInstanceId: this.agentInstanceId, wireId: event.id, result },
          { sessionId: this.sessionId, workspaceRoot: this.cwd, ...this.policyGrant() },
        ).catch(() => {})
      } catch (error) {
        await callDaemonMethod(
          this.daemonRegistry,
          this.machineId,
          'acp',
          ['acp.respond'],
          {
            agentInstanceId: this.agentInstanceId,
            wireId: event.id,
            error: { code: -32603, message: formatErrorMessage(error, 'Remote request handler failed') },
          },
          { sessionId: this.sessionId, workspaceRoot: this.cwd, ...this.policyGrant() },
        ).catch(() => {})
      }
      return
    }
    if (typeof event.method === 'string') {
      const params = event.params && typeof event.params === 'object' ? event.params : {}
      this.leaseController.recordWalEvent({ method: event.method, params })
      this.handlers.onNotification?.(event.method, params)
      return
    }
    if (typeof event.sessionUpdate === 'string') {
      this.trackModeFromPayload(event)
      const params = { sessionId: this.remoteSessionId, update: event }
      this.leaseController.recordWalEvent({ method: 'session/update', params })
      this.handlers.onNotification?.('session/update', params)
      return event.sessionUpdate === 'agent_message_chunk'
    }
    if (event.update && typeof event.update === 'object') {
      this.trackModeFromPayload(event.update)
      const params = { sessionId: event.sessionId ?? this.remoteSessionId, update: event.update }
      this.leaseController.recordWalEvent({ method: 'session/update', params })
      this.handlers.onNotification?.('session/update', params)
      return event.update.sessionUpdate === 'agent_message_chunk'
    }
    return false
  }

  async dispatchPrompt(params = {}, timeoutMs = 0) {
    const promptBlocks = Array.isArray(params.prompt) ? params.prompt : [{ type: 'text', text: extractPromptText(params.prompt) }]
    const message = extractPromptText(promptBlocks)
    const rpcParams = {
      agentInstanceId: this.agentInstanceId,
      sessionId: params.sessionId ?? this.remoteSessionId,
      prompt: promptBlocks,
      message,
    }
    const controller = new AbortController()
    this.activeAbort = controller
    let streamedMessageChunks = false
    const onStreamEvent = event => {
      void this.dispatchInboundEvent(event, { fromPromptStream: true }).then(wasChunk => {
        if (wasChunk) streamedMessageChunks = true
      })
    }
    let response
    try {
      if (typeof this.daemonRegistry.openRpcStream === 'function') {
        try {
          response = await openDaemonMethodStream(
            this.daemonRegistry,
            this.machineId,
            'acp',
            ['acp.prompt', 'acp.sendMessage'],
            rpcParams,
            onStreamEvent,
            {
              signal: controller.signal,
              timeoutMs,
              sessionId: this.sessionId,
              workspaceRoot: this.cwd,
              ...this.policyGrant({ includeWritePaths: true }),
            },
          )
        } catch (error) {
          if (!isUnsupportedMethodError(error)) throw error
          response = await callDaemonMethod(
            this.daemonRegistry,
            this.machineId,
            'acp',
            ['acp.prompt', 'acp.sendMessage'],
            rpcParams,
            {
              signal: controller.signal,
              timeoutMs,
              sessionId: this.sessionId,
              workspaceRoot: this.cwd,
              ...this.policyGrant({ includeWritePaths: true }),
            },
          )
        }
      } else {
        response = await callDaemonMethod(
          this.daemonRegistry,
          this.machineId,
          'acp',
          ['acp.prompt', 'acp.sendMessage'],
          rpcParams,
          {
            signal: controller.signal,
            timeoutMs,
            sessionId: this.sessionId,
            workspaceRoot: this.cwd,
            ...this.policyGrant({ includeWritePaths: true }),
          },
        )
      }
    } finally {
      if (this.activeAbort === controller) this.activeAbort = null
    }
    if (Array.isArray(response?.events)) {
      for (const ev of response.events) await this.dispatchInboundEvent(ev)
    }
    if (Array.isArray(response?.updates)) {
      for (const update of response.updates) await this.dispatchInboundEvent({ update })
    }
    const replyText = typeof response?.text === 'string' && response.text
      ? response.text
      : (typeof response?.output === 'string' && response.output ? response.output : '')
    if (replyText && !streamedMessageChunks && !Array.isArray(response?.events) && !Array.isArray(response?.updates)) {
      await this.dispatchInboundEvent({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: replyText },
      })
    }
    const walBatch = Array.isArray(response?.walEntries) && response.walEntries.length > 0
      ? response.walEntries
      : (Array.isArray(response?.walRecords) && response.walRecords.length > 0 ? response.walRecords : null)
    if (walBatch) {
      await this.leaseController.drainWal(walBatch).catch(() => {})
    } else {
      await this.leaseController.drainWal().catch(() => {})
    }
    return {
      stopReason: typeof response?.stopReason === 'string' ? response.stopReason : 'end_turn',
      ...(response?.usage && typeof response.usage === 'object' ? { usage: response.usage } : {}),
      ...(response?._meta && typeof response._meta === 'object' ? { _meta: response._meta } : {}),
    }
  }

  async dispatchCancel(params = {}) {
    if (this.closed) return { ok: true }
    try {
      return await callDaemonMethod(
        this.daemonRegistry,
        this.machineId,
        'acp',
        ['acp.cancel', 'acp.interrupt'],
        {
          agentInstanceId: this.agentInstanceId,
          sessionId: params?.sessionId ?? this.remoteSessionId,
        },
        {
          sessionId: this.sessionId,
          workspaceRoot: this.cwd,
          ...this.policyGrant(),
        },
      )
    } catch (error) {
      if (isUnsupportedMethodError(error)) return { ok: false }
      throw error
    }
  }

  async getStatus() {
    if (this.closed) {
      return {
        agentInstanceId: this.agentInstanceId,
        sessionId: this.remoteSessionId,
        machineId: this.machineId,
        state: 'closed',
        lease: this.leaseController.snapshot(),
      }
    }
    try {
      const raw = await callDaemonMethod(
        this.daemonRegistry,
        this.machineId,
        'acp',
        ['acp.status'],
        {
          agentInstanceId: this.agentInstanceId,
          sessionId: this.remoteSessionId,
        },
        {
          sessionId: this.sessionId,
          workspaceRoot: this.cwd,
          grantTier: 'read_only',
        },
      )
      return {
        agentInstanceId: this.agentInstanceId,
        sessionId: this.remoteSessionId,
        machineId: this.machineId,
        ...(raw && typeof raw === 'object' ? raw : {}),
        lease: this.leaseController.snapshot(),
      }
    } catch (error) {
      if (isUnsupportedMethodError(error)) {
        return {
          agentInstanceId: this.agentInstanceId,
          sessionId: this.remoteSessionId,
          machineId: this.machineId,
          state: 'connected',
          lease: this.leaseController.snapshot(),
        }
      }
      throw error
    }
  }

  async request(method, params = {}, timeoutMs = 60_000) {
    if (this.closed) throw new RpcError('Remote ACP connection is closed')
    if (method === 'initialize') {
      return {
        protocolVersion: 1,
        agentInfo: this.agentInfo,
        agentCapabilities: this.agentCapabilities ?? {},
        authMethods: this.authMethods,
      }
    }
    if (method === 'session/new' || method === 'session/resume' || method === 'session/load') {
      try {
        const res = await callDaemonMethod(
          this.daemonRegistry,
          this.machineId,
          'acp',
          ['acp.rpc'],
          { agentInstanceId: this.agentInstanceId, method, params },
          { timeoutMs, sessionId: this.sessionId, workspaceRoot: this.cwd, ...this.policyGrant({ includeWritePaths: true }) },
        )
        if (typeof res?.sessionId === 'string' && res.sessionId) this.remoteSessionId = res.sessionId
        this.trackModeFromPayload(res)
        return res
      } catch (error) {
        if (!isUnsupportedMethodError(error)) throw new RpcError(error?.message ?? 'Remote session open failed')
        if (typeof params?.sessionId === 'string' && params.sessionId) this.remoteSessionId = params.sessionId
        return {
          sessionId: this.remoteSessionId ?? `remote_${this.agentInstanceId}`,
          ...(this.spawnModels ? { models: this.spawnModels } : {}),
          ...(this.spawnModes ? { modes: this.spawnModes } : {}),
          ...(this.spawnConfigOptions ? { configOptions: this.spawnConfigOptions } : {}),
        }
      }
    }
    if (method === 'session/prompt') {
      return this.dispatchPrompt(params, timeoutMs)
    }
    if (method === 'session/cancel') {
      return this.dispatchCancel(params)
    }
    if (method === 'session/list') {
      try {
        return await callDaemonMethod(
          this.daemonRegistry,
          this.machineId,
          'acp',
          ['acp.listSessions', 'acp.rpc'],
          { agentInstanceId: this.agentInstanceId, method, params, cwd: params?.cwd ?? this.cwd },
          { timeoutMs, sessionId: this.sessionId, workspaceRoot: this.cwd, grantTier: 'read_only' },
        )
      } catch (error) {
        if (isUnsupportedMethodError(error)) return { sessions: [] }
        throw new RpcError(error?.message ?? 'Remote session list failed')
      }
    }
    if (method === 'session/close' || method === 'session/delete') {
      return { ok: true }
    }
    if (method === 'session/set_mode' && typeof params?.modeId === 'string' && params.modeId.trim()) {
      this.currentMode = params.modeId.trim()
    } else if (method === 'session/set_config_option' && params?.configId === 'mode' && typeof params?.value === 'string' && params.value.trim()) {
      this.currentMode = params.value.trim()
    }
    try {
      const res = await callDaemonMethod(
        this.daemonRegistry,
        this.machineId,
        'acp',
        ['acp.rpc'],
        { agentInstanceId: this.agentInstanceId, method, params },
        { timeoutMs, sessionId: this.sessionId, workspaceRoot: this.cwd, ...this.policyGrant({ includeWritePaths: true }) },
      )
      this.trackModeFromPayload(res)
      return res
    } catch (error) {
      if (isUnsupportedMethodError(error)) {
        throw new RpcError(`Method not supported on remote ACP daemon: ${method}`, -32601)
      }
      throw new RpcError(error?.message ?? `Remote ACP method "${method}" failed`)
    }
  }

  notify(method, params = {}) {
    if (this.closed) return
    if (method === 'session/cancel') {
      void this.dispatchCancel(params).catch(() => {})
      return
    }
    void callDaemonMethod(
      this.daemonRegistry,
      this.machineId,
      'acp',
      ['acp.notify', 'acp.rpc'],
      { agentInstanceId: this.agentInstanceId, method, params },
      { sessionId: this.sessionId, workspaceRoot: this.cwd, ...this.policyGrant() },
    ).catch(() => {})
  }

  async stop(reason = 'normal_return') {
    if (this.closed || this.stopping) return
    this.stopping = true
    this.stopRenewalTimer()
    try {
      if (this.unsubscribeEvents) {
        try { this.unsubscribeEvents() } catch {}
        this.unsubscribeEvents = null
      }
      if (this.unsubscribeMachineChange) {
        try { this.unsubscribeMachineChange() } catch {}
        this.unsubscribeMachineChange = null
      }
      try { this.activeAbort?.abort() } catch {}
      this.activeAbort = null
      await this.leaseController.drainWal().catch(() => {})
      await callDaemonMethod(
        this.daemonRegistry,
        this.machineId,
        'acp',
        ['acp.dispose', 'acp.close'],
        {
          agentInstanceId: this.agentInstanceId,
          sessionId: this.remoteSessionId,
          reason,
        },
        {
          sessionId: this.sessionId,
          workspaceRoot: this.cwd,
          ...this.policyGrant(),
          timeoutMs: 10_000,
        },
      ).catch(() => {})
      await this.leaseController.fence(reason).catch(() => {})
    } finally {
      if (this.disposeReverseMcpRoute) {
        try { this.disposeReverseMcpRoute() } catch {}
        this.disposeReverseMcpRoute = null
      }
      if (this.issuedReverseToken) {
        this.reverseMcpHub?.revokeReverseMcpToken?.(this.issuedReverseToken)
        this.issuedReverseToken = null
      }
      this.closed = true
      this.resolveDone({ exitCode: 0, signal: null })
    }
  }
}

export async function createRemoteAcpConnection(options) {
  const conn = new RemoteAcpConnection(options)
  await conn.start()
  return conn
}
