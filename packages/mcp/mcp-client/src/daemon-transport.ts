/**
 * First-class MCP transport backed by a paired remote daemon (`ctx.daemonRegistry`).
 * Runs `mcp.stdioStart`, `mcp.listTools`, `mcp.stdioCall` (with `mcp.call` fallback), and `mcp.stdioStop`
 * over Execution World RPC using already template-expanded config values.
 * Each connection generation constructs a fresh transport instance so disconnect/reconnect always
 * resets remote startup state cleanly.
 *
 * @module
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {
  JSONRPCErrorResponse,
  JSONRPCMessage,
  JSONRPCRequest,
  JSONRPCResultResponse,
  Transport,
  TransportSendOptions,
} from '@modelcontextprotocol/client'
import type { DaemonConfig } from './index.ts'

interface DaemonMachineView {
  readonly machineId?: string
  readonly id?: string
  readonly hostId?: string
  readonly label?: string
  readonly name?: string
  readonly status?: string
  readonly online?: boolean
  readonly connected?: boolean
  readonly tags?: readonly string[]
}

interface DaemonRpcRequest {
  readonly requestId: string
  readonly domain: string
  readonly method: string
  readonly params: Record<string, unknown>
  readonly policyEnvelope?: unknown
}

interface DaemonPolicySignInput {
  readonly machineId: string
  readonly sessionId: string
  readonly grantTier: 'read_only' | 'workspace_write'
  readonly workspaceRoot: string
  readonly writePaths: readonly string[]
  readonly allowNetwork: boolean
  readonly nmemEnvScrub: { readonly scrubKeys: readonly string[] }
  readonly ttlMs: number
  readonly expiresAtMs: number
}

interface DaemonRegistryLike {
  dispatchRpc?(machineId: string, request: DaemonRpcRequest, signal?: AbortSignal): Promise<unknown>
  rpc?(machineId: string, method: string, params: Record<string, unknown>, opts?: Record<string, unknown>): Promise<unknown>
  call?(machineId: string, method: string, params: Record<string, unknown>, opts?: Record<string, unknown>): Promise<unknown>
  invoke?(machineId: string, method: string, params: Record<string, unknown>, opts?: Record<string, unknown>): Promise<unknown>
  listMachines?(): readonly DaemonMachineView[]
  getMachine?(machineId: string): DaemonMachineView | undefined
  readonly machines?: readonly DaemonMachineView[] | ReadonlyMap<string, DaemonMachineView>
  signPolicyEnvelope?(input: DaemonPolicySignInput): Promise<unknown>
  issuePolicyEnvelope?(input: DaemonPolicySignInput): Promise<unknown>
  readonly mcp?: Record<string, (machineId: string, params: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>>
}

const DISCONNECT_ERROR_CODES = new Set([
  'MACHINE_OFFLINE',
  'DAEMON_DISCONNECTED',
  'DAEMON_OFFLINE',
  'CONNECTION_CLOSED',
  'TRANSPORT_CLOSED',
  'NOT_CONNECTED',
  'ECONNRESET',
  'EPIPE',
])

function cleanStr(value: unknown, maxLen = 128): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : ''
}

function cleanTags(value: readonly string[] | undefined): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const tag = cleanStr(item, 48)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length >= 16) break
  }
  return out
}

function isDaemonRegistryLike(value: unknown): value is DaemonRegistryLike {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.dispatchRpc === 'function'
    || typeof record.listMachines === 'function'
    || typeof record.getMachine === 'function'
    || typeof record.rpc === 'function'
    || typeof record.call === 'function'
    || typeof record.invoke === 'function'
    || (typeof record.mcp === 'object' && record.mcp !== null)
}

function resolveDaemonRegistry(ctx: Context | undefined): DaemonRegistryLike | undefined {
  if (ctx === undefined) return undefined
  try {
    const svc = (ctx as unknown as { get(key: string): unknown }).get('daemonRegistry')
    return isDaemonRegistryLike(svc) ? svc : undefined
  } catch {
    return undefined
  }
}

function isMachineOnline(node: DaemonMachineView | undefined): boolean {
  if (node === undefined) return false
  if (typeof node.status === 'string') return node.status.toLowerCase() === 'online'
  if (typeof node.online === 'boolean') return node.online
  if (typeof node.connected === 'boolean') return node.connected
  return false
}

function machineIdOf(node: DaemonMachineView | undefined): string {
  return cleanStr(node?.machineId ?? node?.id ?? node?.hostId, 128)
}

function listMachines(registry: DaemonRegistryLike): readonly DaemonMachineView[] {
  try {
    if (typeof registry.listMachines === 'function') {
      const rows = registry.listMachines()
      return Array.isArray(rows) ? rows : []
    }
    if (Array.isArray(registry.machines)) return registry.machines
    if (registry.machines instanceof Map) return [...registry.machines.values()]
  } catch {
    return []
  }
  return []
}

function errorWithCode(message: string, code: string, cause?: unknown): Error & { code: string } {
  const err = new Error(message, cause === undefined ? undefined : { cause }) as Error & { code: string }
  err.code = code
  return err
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return ''
}

function resolveTargetMachine(registry: DaemonRegistryLike, config: DaemonConfig): { machineId: string } {
  const explicitId = cleanStr(config.machineId, 128)
  const machines = listMachines(registry)
  if (explicitId) {
    let hit: DaemonMachineView | undefined
    if (typeof registry.getMachine === 'function') {
      try { hit = registry.getMachine(explicitId) } catch { hit = undefined }
    }
    hit ??= machines.find(m => machineIdOf(m) === explicitId || cleanStr(m.label ?? m.name, 128) === explicitId)
    if (hit !== undefined && !isMachineOnline(hit)) {
      throw errorWithCode(`Target daemon machine "${explicitId}" is offline`, 'MACHINE_OFFLINE')
    }
    return { machineId: hit === undefined ? explicitId : machineIdOf(hit) }
  }
  const requiredTags = cleanTags(config.machineTags)
  const candidates = requiredTags.length > 0
    ? machines.filter((machine) => {
      const have = new Set(cleanTags(machine.tags).map(tag => tag.toLowerCase()))
      return requiredTags.every(tag => have.has(tag.toLowerCase()))
    })
    : machines
  const online = candidates.find(isMachineOnline)
  if (online === undefined) {
    throw errorWithCode(
      requiredTags.length > 0
        ? `No online daemon machine matches tags [${requiredTags.join(', ')}]`
        : 'No online daemon machine available for daemon MCP server',
      'MACHINE_OFFLINE',
    )
  }
  return { machineId: machineIdOf(online) }
}

function unwrapRpc(response: unknown): unknown {
  if (typeof response !== 'object' || response === null) return response
  const record = response as Record<string, unknown>
  if (record.ok === false) {
    const nested = typeof record.error === 'object' && record.error !== null ? record.error as Record<string, unknown> : undefined
    const message = typeof nested?.message === 'string'
      ? nested.message
      : (typeof record.message === 'string' ? record.message : 'Daemon MCP RPC failed')
    const code = typeof nested?.code === 'string'
      ? nested.code
      : (typeof record.code === 'string' ? record.code : 'DAEMON_MCP_ERROR')
    throw errorWithCode(message, code)
  }
  const inner = record.ok === true && 'result' in record ? record.result : response
  if (typeof inner === 'object' && inner !== null) {
    const payload = inner as Record<string, unknown>
    if (payload.kind === 'json' && typeof payload.payloadJson === 'string') {
      try { return JSON.parse(payload.payloadJson) } catch { return payload.payloadJson }
    }
  }
  return inner
}

async function signPolicyEnvelope(
  registry: DaemonRegistryLike,
  machineId: string,
  serverId: string,
  workspaceRoot: string,
  grantTier: 'read_only' | 'workspace_write',
): Promise<unknown> {
  const signer = typeof registry.signPolicyEnvelope === 'function'
    ? registry.signPolicyEnvelope.bind(registry)
    : (typeof registry.issuePolicyEnvelope === 'function' ? registry.issuePolicyEnvelope.bind(registry) : undefined)
  if (signer === undefined) return undefined
  if (!workspaceRoot || workspaceRoot === '/') {
    throw errorWithCode('Concrete workspaceRoot is required for daemon MCP RPC', 'MISSING_WORKSPACE_ROOT')
  }
  try {
    return await signer({
      machineId,
      sessionId: `mcp-daemon-${serverId}`,
      grantTier,
      workspaceRoot,
      writePaths: grantTier === 'read_only' ? [] : [workspaceRoot],
      allowNetwork: false,
      nmemEnvScrub: { scrubKeys: ['NMEM_AGENT_ID'] },
      ttlMs: 300_000,
      expiresAtMs: Date.now() + 300_000,
    })
  } catch (error) {
    if (error instanceof Error && errorCodeOf(error) === '') {
      (error as Error & { code?: string }).code = 'POLICY_SIGN_FAILED'
    }
    throw error
  }
}

async function callDaemonRpc(
  registry: DaemonRegistryLike,
  machineId: string,
  serverId: string,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal | undefined,
  workspaceRoot: string,
  grantTier: 'read_only' | 'workspace_write',
): Promise<unknown> {
  const policyEnvelope = await signPolicyEnvelope(registry, machineId, serverId, workspaceRoot, grantTier)
  if (typeof registry.dispatchRpc === 'function') {
    const res = await registry.dispatchRpc(machineId, {
      requestId: `mcp_${randomUUID()}`,
      domain: 'mcp',
      method,
      params,
      ...policyEnvelope === undefined ? {} : { policyEnvelope },
    }, signal)
    return unwrapRpc(res)
  }
  const opts = {
    ...signal === undefined ? {} : { signal },
    ...policyEnvelope === undefined ? {} : { policyEnvelope },
  }
  if (typeof registry.rpc === 'function') return unwrapRpc(await registry.rpc(machineId, method, params, opts))
  if (typeof registry.call === 'function') return unwrapRpc(await registry.call(machineId, method, params, opts))
  if (typeof registry.invoke === 'function') return unwrapRpc(await registry.invoke(machineId, method, params, opts))
  const dot = method.indexOf('.')
  const fnName = dot > 0 ? method.slice(dot + 1) : method
  const fn = registry.mcp?.[fnName]
  if (typeof fn === 'function') return unwrapRpc(await fn(machineId, params, opts))
  throw errorWithCode(`Daemon registry does not support "${method}"`, 'UNSUPPORTED_CAPABILITY')
}

function normalizeListedTools(raw: unknown): Array<Record<string, unknown>> {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'object' && raw !== null && Array.isArray((raw as { tools?: unknown }).tools)
      ? (raw as { tools: unknown[] }).tools
      : [])
  const out: Array<Record<string, unknown>> = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const tool = item as Record<string, unknown>
    if (typeof tool.name !== 'string' || !tool.name) continue
    const rawSchema = tool.inputSchema ?? tool.parameters
    const inputSchema = typeof rawSchema === 'object' && rawSchema !== null && !Array.isArray(rawSchema)
      ? rawSchema
      : { type: 'object', properties: {} }
    out.push({
      ...tool,
      name: tool.name,
      ...typeof tool.description === 'string' ? { description: tool.description } : {},
      inputSchema,
    })
  }
  return out
}

function normalizeToolCallResult(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>
    if (Array.isArray(record.content)) {
      return {
        content: record.content,
        ...typeof record.isError === 'boolean' ? { isError: record.isError } : {},
        ...record.structuredContent !== undefined ? { structuredContent: record.structuredContent } : {},
      }
    }
    if (record.result !== undefined && typeof record.result === 'object' && record.result !== null
      && Array.isArray((record.result as { content?: unknown }).content)) {
      return normalizeToolCallResult(record.result)
    }
  }
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? null)
  return { content: [{ type: 'text', text }] }
}

/**
 * MCP SDK {@link Transport} bridging a single connection generation to a remote daemon's `mcp.*` RPC surface.
 */
export class DaemonMcpTransport implements Transport {
  readonly supportsPerRequestCancellation = true
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  private readonly lifecycle = new AbortController()
  private registry: DaemonRegistryLike | undefined
  private machineId: string | undefined
  private workspaceRoot = ''
  private startedOnMachine: string | undefined
  private closed = false
  private closing: Promise<void> | undefined

  constructor(
    private readonly ctx: Context | undefined,
    private readonly config: DaemonConfig,
  ) {}

  async start(): Promise<void> {
    if (this.closed) throw errorWithCode('Daemon MCP transport is closed', 'TRANSPORT_CLOSED')
    const registry = resolveDaemonRegistry(this.ctx)
    if (registry === undefined) {
      throw errorWithCode(
        `Daemon registry unavailable for daemon MCP server "${this.config.serverName}"`,
        'DAEMON_REGISTRY_UNAVAILABLE',
      )
    }
    const workspaceRoot = cleanStr(this.config.cwd, 512)
    if (!workspaceRoot || workspaceRoot === '/') {
      throw errorWithCode(
        `Concrete cwd/workspaceRoot is required for daemon MCP server "${this.config.serverName}"`,
        'MISSING_WORKSPACE_ROOT',
      )
    }
    const { machineId } = resolveTargetMachine(registry, this.config)
    this.registry = registry
    this.machineId = machineId
    this.workspaceRoot = workspaceRoot
    try {
      await callDaemonRpc(
        registry,
        machineId,
        this.config.serverName,
        'mcp.stdioStart',
        {
          serverId: this.config.serverName,
          command: this.config.command,
          args: [...this.config.args],
          cwd: workspaceRoot,
          ...Object.keys(this.config.env).length > 0 ? { env: { ...this.config.env } } : {},
        },
        this.lifecycle.signal,
        workspaceRoot,
        'workspace_write',
      )
      this.startedOnMachine = machineId
    } catch (error) {
      if (errorCodeOf(error) !== 'UNSUPPORTED_CAPABILITY') throw error
    }
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    if (this.closed) throw errorWithCode('Daemon MCP transport is closed', 'TRANSPORT_CLOSED')
    // Notifications (no `id`) require no response over the daemon RPC bridge.
    if (!('id' in message) || !('method' in message)) return
    const request = message as JSONRPCRequest
    const signal = options?.requestSignal === undefined
      ? this.lifecycle.signal
      : AbortSignal.any([this.lifecycle.signal, options.requestSignal])
    void this.handleRequest(request, signal)
  }

  private emit(message: JSONRPCResultResponse | JSONRPCErrorResponse): void {
    if (this.closed) return
    queueMicrotask(() => {
      if (!this.closed) this.onmessage?.(message)
    })
  }

  private async handleRequest(request: JSONRPCRequest, signal: AbortSignal): Promise<void> {
    try {
      const result = await this.dispatchMethod(request.method, request.params, signal)
      this.emit({ jsonrpc: '2.0', id: request.id, result })
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      const code = errorCodeOf(error)
      if (DISCONNECT_ERROR_CODES.has(code)) {
        this.onerror?.(err)
        void this.close()
        return
      }
      this.emit({
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: code === 'METHOD_NOT_FOUND' ? -32601 : -32000,
          message: err.message,
        },
      })
    }
  }

  private async dispatchMethod(
    method: string,
    params: Record<string, unknown> | undefined,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const registry = this.registry
    const machineId = this.machineId
    if (registry === undefined || machineId === undefined) {
      throw errorWithCode('Daemon MCP transport is not started', 'NOT_CONNECTED')
    }
    switch (method) {
      case 'initialize': {
        const requestedVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26'
        return {
          protocolVersion: requestedVersion,
          capabilities: { tools: {} },
          serverInfo: { name: `daemon:${machineId}:${this.config.serverName}`, version: '1.0.0' },
        }
      }
      case 'ping': {
        const resolved = resolveTargetMachine(registry, { ...this.config, machineId })
        if (!resolved.machineId) throw errorWithCode(`Target daemon machine "${machineId}" is offline`, 'MACHINE_OFFLINE')
        return {}
      }
      case 'tools/list': {
        const raw = await callDaemonRpc(
          registry,
          machineId,
          this.config.serverName,
          'mcp.listTools',
          { serverId: this.config.serverName },
          signal,
          this.workspaceRoot,
          'read_only',
        )
        return { tools: normalizeListedTools(raw) }
      }
      case 'tools/call': {
        const toolName = cleanStr(params?.name, 160)
        if (!toolName) throw new Error('tools/call requires tool name')
        const rawArgs = typeof params?.arguments === 'object' && params.arguments !== null && !Array.isArray(params.arguments)
          ? params.arguments as Record<string, unknown>
          : {}
        const argsJson = JSON.stringify(rawArgs)
        const attempts: Array<[string, Record<string, unknown>]> = [
          ['mcp.stdioCall', { serverId: this.config.serverName, toolName, argsJson }],
          ['mcp.call', { serverId: this.config.serverName, toolName, args: rawArgs, argsJson }],
        ]
        let lastError: unknown
        for (const [rpcMethod, rpcParams] of attempts) {
          try {
            const raw = await callDaemonRpc(
              registry,
              machineId,
              this.config.serverName,
              rpcMethod,
              rpcParams,
              signal,
              this.workspaceRoot,
              'workspace_write',
            )
            return normalizeToolCallResult(raw)
          } catch (error) {
            lastError = error
            const code = errorCodeOf(error)
            if (code !== 'UNSUPPORTED_CAPABILITY' && code !== 'NOT_FOUND') throw error
          }
        }
        throw lastError instanceof Error
          ? lastError
          : errorWithCode(
            `Daemon machine "${machineId}" does not support remote MCP tool execution for "${this.config.serverName}.${toolName}"`,
            'UNSUPPORTED_CAPABILITY',
          )
      }
      default:
        throw errorWithCode(`Unsupported daemon MCP method "${method}"`, 'METHOD_NOT_FOUND')
    }
  }

  close(): Promise<void> {
    return this.closing ??= this.finishClose()
  }

  private async finishClose(): Promise<void> {
    this.closed = true
    this.lifecycle.abort(errorWithCode('Daemon MCP transport closed', 'TRANSPORT_CLOSED'))
    const registry = this.registry
    const machineId = this.startedOnMachine
    const workspaceRoot = this.workspaceRoot
    this.startedOnMachine = undefined
    if (registry !== undefined && machineId !== undefined && workspaceRoot && workspaceRoot !== '/') {
      try {
        await callDaemonRpc(
          registry,
          machineId,
          this.config.serverName,
          'mcp.stdioStop',
          { serverId: this.config.serverName },
          undefined,
          workspaceRoot,
          'read_only',
        )
      } catch {
        // Best-effort remote cleanup on transport close.
      }
    }
    this.onclose?.()
  }
}
