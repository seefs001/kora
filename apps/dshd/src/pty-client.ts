/**
 * Client for the detached `dshd-pty` v10 process pool (`<profileDir>/pty/pty-v10.sock`).
 * Auto-spawns detached `dshd-pty` ONLY when no live host is reachable, exposes
 * `pty.create`, `pty.list`, `pty.attach`, `pty.write`, `pty.resize`, `pty.kill`,
 * `pty.snapshot`, and seamlessly reconnects to surviving PTY sessions after `dshd-core` restarts.
 *
 * @module @deepseek-ai/dsh-dshd/pty-client
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createConnection, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  decodePtyV10Frame,
  encodeLengthPrefixed,
  encodePtyV10Frame,
  hashPtySessionId,
  LengthPrefixedFrameDecoder,
  PTY_V10_CREDIT_WINDOW_BYTES,
  PTY_V10_FRAME_KINDS,
  PTY_V10_PROTOCOL_VERSION,
} from '@deepseek-ai/dsh-daemon-protocol'
import {
  PTY_IPC_TAG_CONTROL,
  PTY_IPC_TAG_V10_FRAME,
  type PtyControlRequest,
  type PtyControlResponse,
  type PtySessionInfo,
} from './pty-host.ts'
import { resolveProfilePaths } from './storage.ts'

const CONNECT_TIMEOUT_MS = 5_000
const RPC_TIMEOUT_MS = 10_000
const CREDIT_REPLENISH_THRESHOLD = Math.floor(PTY_V10_CREDIT_WINDOW_BYTES / 2)

/** Live handle returned by {@link PtyClient.attach} for bidirectional PTY v10 streaming. */
export interface AttachedPtyHandle {
  /** Attached PTY session metadata. */
  readonly session: PtySessionInfo
  /** Register a listener receiving live + replayed terminal output bytes. */
  onData(listener: (chunk: Buffer) => void): () => void
  /** Register a listener receiving child process exit notifications. */
  onExit(listener: (info: { readonly exitCode: number | null; readonly signal: number | string | null }) => void): () => void
  /** Register a listener notified when the `dshd-pty` IPC socket disconnects. */
  onDisconnect(listener: (reason: string) => void): () => void
  /** Register a listener notified when the PTY subscription automatically re-attaches after reconnect. */
  onReattach(listener: (session: PtySessionInfo) => void): () => void
  /** Send terminal input bytes over PTY v10 `STDIN` binary framing. */
  write(data: Uint8Array | string): void
  /** Resize the attached terminal over PTY v10 `RESIZE` binary framing. */
  resize(cols: number, rows: number): void
  /** Explicitly grant additional flow-control credit bytes. */
  sendCredit(bytes: number): void
  /** Detach this client from the PTY session while leaving the child shell running. */
  detach(): Promise<void>
}

/** Options configuring {@link PtyClient}. */
export interface PtyClientOptions {
  /** Profile directory owning `<profileDir>/pty/pty-v10.sock`. */
  readonly profileDir: string
  /** Whether to auto-spawn detached `dshd-pty` when the socket is unreachable (defaults to `true`). */
  readonly autoSpawn?: boolean
  /** Optional explicit command + args used to launch detached `dshd-pty`. */
  readonly hostSpawnCommand?: { readonly command: string; readonly args: readonly string[] }
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly onResultSync?: (result: unknown) => void
}

interface AttachmentSubscription {
  readonly ptyId: string
  sessionIdHash: number
  readonly initialCreditBytes: number
  autoReplenishCredit: boolean
  consumedSinceGrant: number
  readonly dataListeners: Set<(chunk: Buffer) => void>
  readonly exitListeners: Set<(info: { readonly exitCode: number | null; readonly signal: number | string | null }) => void>
  readonly disconnectListeners: Set<(reason: string) => void>
  readonly reattachListeners: Set<(session: PtySessionInfo) => void>
}

function encodeControlRequest(req: PtyControlRequest): Buffer {
  const jsonBytes = Buffer.from(JSON.stringify(req), 'utf8')
  const tagged = Buffer.allocUnsafe(1 + jsonBytes.byteLength)
  tagged[0] = PTY_IPC_TAG_CONTROL
  jsonBytes.copy(tagged, 1)
  return encodeLengthPrefixed(tagged)
}

function encodeV10Packet(v10Bytes: Uint8Array): Buffer {
  const tagged = Buffer.allocUnsafe(1 + v10Bytes.byteLength)
  tagged[0] = PTY_IPC_TAG_V10_FRAME
  tagged.set(v10Bytes, 1)
  return encodeLengthPrefixed(tagged)
}

function extractLoaderExecArgv(execArgv: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < execArgv.length; i += 1) {
    const arg = execArgv[i] ?? ''
    if (arg === '--import' || arg === '--loader' || arg === '--conditions' || arg === '-C') {
      const next = execArgv[i + 1]
      if (next !== undefined) {
        out.push(arg, next)
        i += 1
      }
    } else if (
      arg.startsWith('--import=')
      || arg.startsWith('--loader=')
      || arg.startsWith('--conditions=')
      || arg.startsWith('--experimental-')
    ) {
      out.push(arg)
    }
  }
  return out
}

function resolveDefaultPtyHostSpawn(profileDir: string): { readonly command: string; readonly args: readonly string[] } {
  const hereUrl = import.meta.url
  const hereFile = fileURLToPath(hereUrl)
  const hereDir = dirname(hereFile)
  const isTsSource = hereFile.endsWith('.ts')
  const hostEntry = join(hereDir, isTsSource ? 'pty-host.ts' : 'pty-host.js')
  const loaderArgs = isTsSource ? extractLoaderExecArgv(process.execArgv) : []
  if (isTsSource && !loaderArgs.some(arg => arg.includes('tsx'))) {
    loaderArgs.push('--import', 'tsx/esm')
  }
  const execArgs = isTsSource
    ? [...loaderArgs, hostEntry, '--profile-dir', profileDir]
    : [hostEntry, '--profile-dir', profileDir]
  return {
    command: process.execPath,
    args: execArgs,
  }
}

/**
 * Client bridging `dshd-core` (or CLI `attach`) to the detached `dshd-pty` v10 process pool.
 */
export class PtyClient {
  readonly #profileDir: string
  readonly #socketPath: string
  readonly #autoSpawn: boolean
  readonly #hostSpawnCommand: { readonly command: string; readonly args: readonly string[] } | undefined
  #socket: Socket | null = null
  #connectPromise: Promise<Socket> | null = null
  #reattachTimer: ReturnType<typeof setTimeout> | null = null
  #reattachAttempt = 0
  #reattaching = false
  #closed = false
  readonly #pending = new Map<string, PendingRpc>()
  readonly #subscriptionsByPtyId = new Map<string, AttachmentSubscription>()
  readonly #ptyIdBySessionHash = new Map<number, string>()

  /**
   * Create a new {@link PtyClient}.
   * @param options - Profile directory and optional host spawn overrides.
   */
  constructor(options: PtyClientOptions) {
    const paths = resolveProfilePaths(options.profileDir)
    this.#profileDir = paths.profileDir
    this.#socketPath = paths.ptySocketPath
    this.#autoSpawn = options.autoSpawn ?? true
    this.#hostSpawnCommand = options.hostSpawnCommand
  }

  /** Resolved `dshd-pty` Unix domain socket path (`0600`). */
  get socketPath(): string {
    return this.#socketPath
  }

  /**
   * Ensure a live socket connection to `dshd-pty`, auto-spawning the detached host if needed.
   * @returns Promise resolving once connected.
   */
  async ensureConnected(): Promise<void> {
    await this.#getSocket()
  }

  /**
   * Probe `dshd-pty` liveness and protocol version.
   * @returns Host ping metadata (`pid`, `protocolVersion`, `sessions`).
   */
  async ping(): Promise<{ readonly pong: true; readonly pid: number; readonly protocolVersion: number; readonly sessions: number }> {
    const res = await this.#request({ op: 'ping' })
    return res as { readonly pong: true; readonly pid: number; readonly protocolVersion: number; readonly sessions: number }
  }

  /**
   * Create a new persistent PTY session inside `dshd-pty`.
   * @param params - Working directory, optional shell/args/env, and terminal dimensions.
   * @returns Metadata for the newly created {@link PtySessionInfo}.
   */
  async create(params: {
    readonly cwd?: string
    readonly shell?: string
    readonly args?: readonly string[]
    readonly cols?: number
    readonly rows?: number
    readonly env?: Readonly<Record<string, string>>
    readonly replaceEnv?: boolean
  } = {}): Promise<PtySessionInfo> {
    const res = await this.#request({
      op: 'create',
      ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
      ...(params.shell !== undefined ? { shell: params.shell } : {}),
      ...(params.args !== undefined ? { args: params.args } : {}),
      ...(params.cols !== undefined ? { cols: params.cols } : {}),
      ...(params.rows !== undefined ? { rows: params.rows } : {}),
      ...(params.env !== undefined ? { env: params.env } : {}),
      ...(params.replaceEnv !== undefined ? { replaceEnv: params.replaceEnv } : {}),
    }) as { readonly session: PtySessionInfo }
    return res.session
  }

  /**
   * List all PTY sessions currently hosted by `dshd-pty`.
   * @returns Array of {@link PtySessionInfo}.
   */
  async list(): Promise<readonly PtySessionInfo[]> {
    const res = await this.#request({ op: 'list' }) as { readonly sessions: readonly PtySessionInfo[] }
    return res.sessions
  }

  /**
   * Attach to a live or exited PTY session, receiving replayed scrollback + live PTY v10 frames.
   * @param ptyId - Target PTY session identifier.
   * @param options - Optional initial credit window and immediate listeners registered before scrollback replay.
   * @returns Live {@link AttachedPtyHandle}.
   */
  async attach(
    ptyId: string,
    options: {
      readonly initialCreditBytes?: number
      readonly autoReplenishCredit?: boolean
      readonly onData?: (chunk: Buffer) => void
      readonly onExit?: (info: { readonly exitCode: number | null; readonly signal: number | string | null }) => void
      readonly onDisconnect?: (reason: string) => void
      readonly onReattach?: (session: PtySessionInfo) => void
    } = {},
  ): Promise<AttachedPtyHandle> {
    this.#closed = false
    const initialCreditBytes = options.initialCreditBytes ?? PTY_V10_CREDIT_WINDOW_BYTES
    const provisionalHash = hashPtySessionId(ptyId)
    let sub = this.#subscriptionsByPtyId.get(ptyId)
    if (sub === undefined) {
      sub = {
        ptyId,
        sessionIdHash: provisionalHash,
        initialCreditBytes,
        autoReplenishCredit: options.autoReplenishCredit ?? true,
        consumedSinceGrant: 0,
        dataListeners: new Set(),
        exitListeners: new Set(),
        disconnectListeners: new Set(),
        reattachListeners: new Set(),
      }
      this.#subscriptionsByPtyId.set(ptyId, sub)
      if (!this.#ptyIdBySessionHash.has(provisionalHash)) {
        this.#ptyIdBySessionHash.set(provisionalHash, ptyId)
      }
    } else if (options.autoReplenishCredit !== undefined) {
      sub.autoReplenishCredit = options.autoReplenishCredit
    }
    if (options.onData !== undefined) sub.dataListeners.add(options.onData)
    if (options.onExit !== undefined) sub.exitListeners.add(options.onExit)
    if (options.onDisconnect !== undefined) sub.disconnectListeners.add(options.onDisconnect)
    if (options.onReattach !== undefined) sub.reattachListeners.add(options.onReattach)

    const activeSub = sub
    const bindAuthoritativeHash = (sessionHash: number): void => {
      if (this.#ptyIdBySessionHash.get(activeSub.sessionIdHash) === ptyId) {
        this.#ptyIdBySessionHash.delete(activeSub.sessionIdHash)
      }
      activeSub.sessionIdHash = sessionHash
      this.#ptyIdBySessionHash.set(sessionHash, ptyId)
    }

    let res: { readonly session: PtySessionInfo }
    try {
      res = await this.#request(
        {
          op: 'attach',
          ptyId,
          initialCreditBytes,
        },
        (rawResult) => {
          const maybeSession = (rawResult as { readonly session?: PtySessionInfo } | undefined)?.session
          if (maybeSession !== undefined && typeof maybeSession.sessionIdHash === 'number') {
            bindAuthoritativeHash(maybeSession.sessionIdHash)
          }
        },
      ) as { readonly session: PtySessionInfo }
    } catch (err) {
      if (options.onData !== undefined) activeSub.dataListeners.delete(options.onData)
      if (options.onExit !== undefined) activeSub.exitListeners.delete(options.onExit)
      if (options.onDisconnect !== undefined) activeSub.disconnectListeners.delete(options.onDisconnect)
      if (options.onReattach !== undefined) activeSub.reattachListeners.delete(options.onReattach)
      if (
        activeSub.dataListeners.size === 0
        && activeSub.exitListeners.size === 0
        && activeSub.disconnectListeners.size === 0
        && activeSub.reattachListeners.size === 0
      ) {
        this.#removeSubscription(ptyId)
      }
      throw err
    }

    bindAuthoritativeHash(res.session.sessionIdHash)

    return {
      session: res.session,
      onData: (listener) => {
        activeSub.dataListeners.add(listener)
        return () => {
          activeSub.dataListeners.delete(listener)
        }
      },
      onExit: (listener) => {
        activeSub.exitListeners.add(listener)
        return () => {
          activeSub.exitListeners.delete(listener)
        }
      },
      onDisconnect: (listener) => {
        activeSub.disconnectListeners.add(listener)
        return () => {
          activeSub.disconnectListeners.delete(listener)
        }
      },
      onReattach: (listener) => {
        activeSub.reattachListeners.add(listener)
        return () => {
          activeSub.reattachListeners.delete(listener)
        }
      },
      write: (data) => {
        const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
        this.#sendV10Frame(PTY_V10_FRAME_KINDS.STDIN, activeSub.sessionIdHash, payload)
      },
      resize: (cols, rows) => {
        const payload = Buffer.from(JSON.stringify({ cols, rows }), 'utf8')
        this.#sendV10Frame(PTY_V10_FRAME_KINDS.RESIZE, activeSub.sessionIdHash, payload)
      },
      sendCredit: (bytes) => {
        const buf = Buffer.allocUnsafe(4)
        buf.writeUInt32BE(Math.max(1, Math.floor(bytes)), 0)
        this.#sendV10Frame(PTY_V10_FRAME_KINDS.CREDIT_GRANT, activeSub.sessionIdHash, buf)
      },
      detach: async () => {
        this.#removeSubscription(ptyId)
        await this.detach(ptyId)
      },
    }
  }

  /**
   * Detach from a PTY session without terminating the child process.
   * @param ptyId - Target PTY session identifier.
   * @returns Promise resolving once detached.
   */
  async detach(ptyId: string): Promise<void> {
    this.#removeSubscription(ptyId)
    await this.#request({ op: 'detach', ptyId })
  }

  /**
   * Write input bytes to a PTY session over the control RPC channel.
   * @param ptyId - Target PTY session identifier.
   * @param data - Input text or raw bytes.
   * @returns Bytes written.
   */
  async write(ptyId: string, data: Uint8Array | string): Promise<{ readonly writtenBytes: number }> {
    const isString = typeof data === 'string'
    const res = await this.#request({
      op: 'write',
      ptyId,
      data: isString ? data : Buffer.from(data).toString('base64'),
      encoding: isString ? 'utf8' : 'base64',
    })
    return res as { readonly writtenBytes: number }
  }

  /**
   * Resize a PTY session.
   * @param ptyId - Target PTY session identifier.
   * @param cols - Column count.
   * @param rows - Row count.
   * @returns Updated {@link PtySessionInfo}.
   */
  async resize(ptyId: string, cols: number, rows: number): Promise<PtySessionInfo> {
    const res = await this.#request({ op: 'resize', ptyId, cols, rows }) as { readonly session: PtySessionInfo }
    return res.session
  }

  /**
   * Send a termination signal to a PTY session child process.
   * @param ptyId - Target PTY session identifier.
   * @param signal - POSIX signal (defaults to `SIGTERM`).
   * @returns Confirmation object.
   */
  async kill(
    ptyId: string,
    signal: 'SIGHUP' | 'SIGTERM' | 'SIGKILL' = 'SIGTERM',
  ): Promise<{ readonly killed: true; readonly ptyId: string }> {
    const res = await this.#request({ op: 'kill', ptyId, signal })
    return res as { readonly killed: true; readonly ptyId: string }
  }

  /**
   * Capture a point-in-time scrollback snapshot and metadata for a PTY session.
   * @param ptyId - Target PTY session identifier.
   * @returns Session metadata and UTF-8 scrollback snapshot.
   */
  async snapshot(ptyId: string): Promise<{ readonly session: PtySessionInfo; readonly scrollback: string }> {
    const res = await this.#request({ op: 'snapshot', ptyId })
    return res as { readonly session: PtySessionInfo; readonly scrollback: string }
  }

  /**
   * Request the detached `dshd-pty` host to terminate cleanly (for tests or full uninstall).
   * Normal `dshd-core` shutdown should call {@link close} instead so PTY sessions survive!
   * @returns Promise resolving once the host acknowledges shutdown.
   */
  async shutdownHost(): Promise<void> {
    try {
      await this.#request({ op: 'shutdown' })
    } finally {
      this.close()
    }
  }

  /**
   * Close this client's socket connection while leaving the detached `dshd-pty` host and all PTYs alive.
   */
  close(): void {
    this.#closed = true
    if (this.#reattachTimer !== null) {
      clearTimeout(this.#reattachTimer)
      this.#reattachTimer = null
    }
    const sock = this.#socket
    this.#socket = null
    this.#connectPromise = null
    if (sock !== null) {
      sock.destroy()
    }
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error('PTY client closed.'))
    }
    this.#pending.clear()
    this.#subscriptionsByPtyId.clear()
    this.#ptyIdBySessionHash.clear()
  }

  #removeSubscription(ptyId: string): void {
    const sub = this.#subscriptionsByPtyId.get(ptyId)
    if (sub === undefined) return
    this.#subscriptionsByPtyId.delete(ptyId)
    if (this.#ptyIdBySessionHash.get(sub.sessionIdHash) === ptyId) {
      this.#ptyIdBySessionHash.delete(sub.sessionIdHash)
    }
  }

  #sendV10Frame(
    kind: (typeof PTY_V10_FRAME_KINDS)[keyof typeof PTY_V10_FRAME_KINDS],
    sessionIdHash: number,
    payload: Uint8Array,
  ): void {
    const sock = this.#socket
    if (sock === null || sock.destroyed) {
      throw new Error('PTY client is not connected to dshd-pty.')
    }
    const frameBytes = encodePtyV10Frame({
      kind,
      sessionIdHash,
      payload,
    })
    sock.write(encodeV10Packet(frameBytes))
  }

  async #request(
    body: Omit<PtyControlRequest, 'id'>,
    onResultSync?: (result: unknown) => void,
  ): Promise<unknown> {
    const sock = await this.#getSocket()
    const id = `rpc_${randomBytes(6).toString('hex')}`
    const req: PtyControlRequest = { id, ...body }
    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        rejectPromise(new Error(`dshd-pty RPC "${body.op}" timed out after ${RPC_TIMEOUT_MS}ms.`))
      }, RPC_TIMEOUT_MS)
      timer.unref()

      this.#pending.set(id, {
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
        ...(onResultSync !== undefined ? { onResultSync } : {}),
      })
      sock.write(encodeControlRequest(req))
    })
  }

  async #getSocket(): Promise<Socket> {
    if (this.#socket !== null && !this.#socket.destroyed) {
      return this.#socket
    }
    if (this.#connectPromise !== null) {
      return this.#connectPromise
    }
    this.#connectPromise = this.#connectOrSpawn().finally(() => {
      this.#connectPromise = null
    })
    return this.#connectPromise
  }

  async #connectOrSpawn(): Promise<Socket> {
    const direct = await this.#tryConnectOnce()
    if (direct !== null) {
      this.#attachSocketListeners(direct)
      this.#socket = direct
      return direct
    }

    if (!this.#autoSpawn) {
      throw new Error(`dshd-pty socket is not reachable at ${this.#socketPath} (autoSpawn disabled).`)
    }

    const spawnSpec = this.#hostSpawnCommand ?? resolveDefaultPtyHostSpawn(this.#profileDir)
    const child = spawn(spawnSpec.command, [...spawnSpec.args], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    })
    child.unref()

    const deadline = Date.now() + CONNECT_TIMEOUT_MS
    while (Date.now() < deadline) {
      const sock = await this.#tryConnectOnce()
      if (sock !== null) {
        this.#attachSocketListeners(sock)
        this.#socket = sock
        return sock
      }
      await new Promise<void>((r) => {
        setTimeout(r, 50)
      })
    }
    throw new Error(`Timed out waiting for detached dshd-pty to listen on ${this.#socketPath} (protocol v${PTY_V10_PROTOCOL_VERSION}).`)
  }

  #tryConnectOnce(): Promise<Socket | null> {
    return new Promise<Socket | null>((resolvePromise) => {
      const sock = createConnection(this.#socketPath)
      const onConnect = (): void => {
        sock.off('error', onError)
        resolvePromise(sock)
      }
      const onError = (): void => {
        sock.off('connect', onConnect)
        sock.destroy()
        resolvePromise(null)
      }
      sock.once('connect', onConnect)
      sock.once('error', onError)
    })
  }

  #attachSocketListeners(sock: Socket): void {
    const decoder = new LengthPrefixedFrameDecoder()
    sock.on('data', (chunk: Buffer) => {
      let frames: Uint8Array[]
      try {
        frames = decoder.push(chunk)
      } catch (_decodeErr) {
        sock.destroy()
        return
      }
      for (const frame of frames) {
        this.#handleIncomingFrame(frame)
      }
    })

    let disconnected = false
    const onDisconnect = (): void => {
      if (disconnected) return
      disconnected = true
      if (this.#socket === sock) {
        this.#socket = null
      }
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('Disconnected from dshd-pty socket.'))
      }
      this.#pending.clear()
      const reason = 'Disconnected from dshd-pty socket.'
      for (const sub of [...this.#subscriptionsByPtyId.values()]) {
        for (const listener of [...sub.disconnectListeners]) {
          listener(reason)
        }
      }
      if (!this.#closed && this.#subscriptionsByPtyId.size > 0) {
        this.#scheduleReattach()
      }
    }

    sock.once('close', onDisconnect)
    sock.once('error', onDisconnect)
  }

  #scheduleReattach(): void {
    if (this.#closed || this.#reattachTimer !== null || this.#reattaching || this.#subscriptionsByPtyId.size === 0) {
      return
    }
    const delayMs = Math.min(5_000, 200 * (2 ** Math.min(this.#reattachAttempt, 5)))
    this.#reattachAttempt += 1
    this.#reattachTimer = setTimeout(() => {
      this.#reattachTimer = null
      void this.#reattachSubscriptions()
    }, delayMs)
    this.#reattachTimer.unref()
  }

  async #reattachSubscriptions(): Promise<void> {
    if (this.#closed || this.#reattaching || this.#subscriptionsByPtyId.size === 0) return
    this.#reattaching = true
    try {
      await this.#getSocket()
      this.#reattachAttempt = 0
      for (const sub of [...this.#subscriptionsByPtyId.values()]) {
        if (this.#closed || !this.#subscriptionsByPtyId.has(sub.ptyId)) continue
        try {
          const res = await this.#request(
            {
              op: 'attach',
              ptyId: sub.ptyId,
              initialCreditBytes: sub.initialCreditBytes,
            },
            (rawResult) => {
              const maybeSession = (rawResult as { readonly session?: PtySessionInfo } | undefined)?.session
              if (maybeSession !== undefined && typeof maybeSession.sessionIdHash === 'number') {
                if (this.#ptyIdBySessionHash.get(sub.sessionIdHash) === sub.ptyId) {
                  this.#ptyIdBySessionHash.delete(sub.sessionIdHash)
                }
                sub.sessionIdHash = maybeSession.sessionIdHash
                this.#ptyIdBySessionHash.set(maybeSession.sessionIdHash, sub.ptyId)
              }
            },
          ) as { readonly session: PtySessionInfo }
          sub.consumedSinceGrant = 0
          for (const listener of [...sub.reattachListeners]) {
            listener(res.session)
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg.includes('not found')) {
            this.#removeSubscription(sub.ptyId)
            for (const listener of [...sub.exitListeners]) {
              listener({ exitCode: null, signal: 'SIGHUP' })
            }
          }
        }
      }
    } catch (_reconnectErr) {
      if (!this.#closed && this.#subscriptionsByPtyId.size > 0) {
        this.#reattaching = false
        this.#scheduleReattach()
        return
      }
    } finally {
      this.#reattaching = false
    }
  }

  #handleIncomingFrame(rawFrame: Uint8Array): void {
    if (rawFrame.byteLength < 2) return
    const tag = rawFrame[0]
    const body = rawFrame.subarray(1)

    if (tag === PTY_IPC_TAG_CONTROL) {
      let res: PtyControlResponse
      try {
        res = JSON.parse(Buffer.from(body).toString('utf8')) as PtyControlResponse
      } catch (_err) {
        return
      }
      const pending = this.#pending.get(res.id)
      if (pending === undefined) return
      this.#pending.delete(res.id)
      clearTimeout(pending.timer)
      if (res.ok) {
        pending.onResultSync?.(res.result)
        pending.resolve(res.result)
      } else {
        pending.reject(new Error(res.error ?? 'dshd-pty control request failed.'))
      }
      return
    }

    if (tag === PTY_IPC_TAG_V10_FRAME) {
      let v10: ReturnType<typeof decodePtyV10Frame>
      try {
        v10 = decodePtyV10Frame(body)
      } catch (_err) {
        return
      }
      const ptyId = this.#ptyIdBySessionHash.get(v10.sessionIdHash)
      if (ptyId === undefined) return
      const sub = this.#subscriptionsByPtyId.get(ptyId)
      if (sub === undefined) return

      if (v10.kind === PTY_V10_FRAME_KINDS.DATA) {
        const buf = Buffer.from(v10.payload)
        for (const listener of [...sub.dataListeners]) listener(buf)
        if (sub.autoReplenishCredit) {
          sub.consumedSinceGrant += buf.byteLength
          if (sub.consumedSinceGrant >= CREDIT_REPLENISH_THRESHOLD) {
            const grant = sub.consumedSinceGrant
            sub.consumedSinceGrant = 0
            const creditPayload = Buffer.allocUnsafe(4)
            creditPayload.writeUInt32BE(grant, 0)
            try {
              this.#sendV10Frame(PTY_V10_FRAME_KINDS.CREDIT_GRANT, sub.sessionIdHash, creditPayload)
            } catch (_err) {
              // Socket already closed.
            }
          }
        }
        return
      }

      if (v10.kind === PTY_V10_FRAME_KINDS.EXIT) {
        let info: { readonly exitCode: number | null; readonly signal: number | string | null } = {
          exitCode: null,
          signal: null,
        }
        try {
          const parsed = JSON.parse(Buffer.from(v10.payload).toString('utf8')) as {
            readonly exitCode?: number | null
            readonly signal?: number | string | null
          }
          info = {
            exitCode: parsed.exitCode ?? null,
            signal: parsed.signal ?? null,
          }
        } catch (_err) {
          // Use default null info.
        }
        for (const listener of [...sub.exitListeners]) listener(info)
      }
    }
  }
}
