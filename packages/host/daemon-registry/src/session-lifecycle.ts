/**
 * Core Seam #3 (`ctx.sessionLifecycle`): unified session lifecycle publisher, query surface,
 * and structured lifecycle event stream (`created`, `turn_started`, `turn_finished`, `idle`,
 * `disposed`, `machine_rebound`, `queued_machine_offline`).
 *
 * @module @deepseek-ai/dsh-daemon-registry/session-lifecycle
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type {
  CoreDisposer,
  CoreSessionLifecycleRecord,
  CoreSessionLifecycleService,
  CoreSessionLifecycleStatus,
  MachineId,
} from '@deepseek-ai/dsh-daemon-protocol'

/** Alias matching the Hub `SessionLifecycleService` seam contract. */
export type SessionLifecycleService = CoreSessionLifecycleService

/** Structured session lifecycle event categories emitted across Hub plugins. */
export type SessionLifecycleEventKind =
  | 'created'
  | 'turn_started'
  | 'turn_finished'
  | 'idle'
  | 'disposed'
  | 'machine_rebound'
  | 'queued_machine_offline'

/** Structured error summary preserved on `turn_finished` lifecycle events. */
export interface SessionLifecycleErrorDetail {
  /** Human-readable error message. */
  readonly message: string
  /** Optional machine-readable error code. */
  readonly code?: string
}

/** Structured lifecycle event payload delivered to {@link SessionLifecycleHostService.onEvent} listeners. */
export interface SessionLifecycleEvent {
  /** Lifecycle transition event category. */
  readonly kind: SessionLifecycleEventKind
  /** Session identifier associated with this event. */
  readonly sessionId: string
  /** Event timestamp in Unix milliseconds. */
  readonly tsMs: number
  /** Current bound remote machine identifier, if any. */
  readonly machineId?: MachineId
  /** Previous bound machine identifier when `kind === 'machine_rebound'`. */
  readonly previousMachineId?: MachineId
  /** Optional turn identifier for `turn_started` / `turn_finished`. */
  readonly turnId?: string
  /** Optional human- or machine-readable detail reason (e.g. `TurnEndReason.kind`). */
  readonly reason?: string
  /** Optional structured error detail when `kind === 'turn_finished'` and `reason === 'error'`. */
  readonly error?: SessionLifecycleErrorDetail
  /** Optional human-readable reason message (e.g. error or cancellation detail). */
  readonly reasonMessage?: string
  /** Optional raw structured `turn/end` reason snapshot preserving full diagnostic fields. */
  readonly turnEndReason?: Readonly<Record<string, unknown>>
}

/** Input accepted by {@link SessionLifecycleHostService.emitEvent} (`tsMs` defaults to current time). */
export type SessionLifecycleEventInput = Omit<SessionLifecycleEvent, 'tsMs'> & {
  /** Optional explicit Unix timestamp in milliseconds (defaults to `Date.now()`). */
  readonly tsMs?: number
}

const DEFAULT_MAX_HISTORY = 256

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function extractSessionId(session: unknown): string | undefined {
  if (!isRecord(session)) return undefined
  const header = session['header']
  if (isRecord(header)) {
    const headerId = nonEmptyString(header['id'])
    if (headerId !== undefined) return headerId
  }
  return nonEmptyString(session['id']) ?? nonEmptyString(session['sessionId'])
}

function extractTurnId(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined
  const rawTurn = data['turn'] ?? data['turnId']
  if (typeof rawTurn === 'number' && Number.isFinite(rawTurn)) return String(rawTurn)
  return nonEmptyString(rawTurn)
}

function extractTurnEndDetails(rawReason: unknown): {
  readonly reason: string
  readonly error?: SessionLifecycleErrorDetail
  readonly reasonMessage?: string
  readonly turnEndReason?: Readonly<Record<string, unknown>>
} {
  if (typeof rawReason === 'string') {
    const kind = nonEmptyString(rawReason) ?? 'completed'
    return { reason: kind }
  }
  if (!isRecord(rawReason)) {
    return { reason: 'completed' }
  }

  const kind = nonEmptyString(rawReason['kind']) ?? 'completed'
  const turnEndReason: Record<string, unknown> = { ...rawReason, kind }

  let error: SessionLifecycleErrorDetail | undefined
  const rawError = rawReason['error']
  if (isRecord(rawError)) {
    const message = nonEmptyString(rawError['message'])
    const code = nonEmptyString(rawError['code'])
    if (message !== undefined) {
      error = { message, ...(code !== undefined ? { code } : {}) }
    } else if (code !== undefined) {
      error = { message: code, code }
    }
  } else if (typeof rawError === 'string') {
    const message = nonEmptyString(rawError)
    if (message !== undefined) error = { message }
  }

  let reasonMessage = error?.message ?? nonEmptyString(rawReason['message'])
  if (reasonMessage === undefined) {
    const nestedReason = rawReason['reason']
    if (typeof nestedReason === 'string') {
      reasonMessage = nonEmptyString(nestedReason)
    } else if (isRecord(nestedReason)) {
      reasonMessage = nonEmptyString(nestedReason['reason'])
        ?? nonEmptyString(nestedReason['message'])
        ?? nonEmptyString(nestedReason['kind'])
    }
  }

  if (kind === 'error' && error === undefined && reasonMessage !== undefined) {
    error = { message: reasonMessage }
  }
  if (error !== undefined && !isRecord(turnEndReason['error'])) {
    turnEndReason['error'] = error
  }
  if (reasonMessage !== undefined && nonEmptyString(turnEndReason['message']) === undefined) {
    turnEndReason['message'] = reasonMessage
  }

  return {
    reason: kind,
    ...(error !== undefined ? { error } : {}),
    ...(reasonMessage !== undefined ? { reasonMessage } : {}),
    turnEndReason,
  }
}

interface CoreSessionEventEmitterLike {
  on?: (event: string, listener: (...args: readonly unknown[]) => void) => (() => void) | undefined
}

/**
 * Attach the single authoritative bridge translating core Cordis session events
 * (`session/created`, `session/event` `turn/start` & `turn/end`, and `session/disposed`)
 * into structured {@link SessionLifecycleHostService.emitEvent} calls.
 * @param ctx - Cordis context emitting core `session/*` events.
 * @param target - Lifecycle service receiving bridged events.
 * @returns Idempotent disposer detaching all listeners.
 */
export function attachCoreSessionLifecycleBridge(
  ctx: Context,
  target: Pick<SessionLifecycleHostService, 'emitEvent'>,
): CoreDisposer {
  const emitter = ctx as unknown as CoreSessionEventEmitterLike
  if (typeof emitter?.on !== 'function') {
    return () => {}
  }

  const disposers: Array<() => void> = []

  const register = (event: string, listener: (...args: readonly unknown[]) => void): void => {
    const off = emitter.on?.(event, listener)
    if (typeof off === 'function') disposers.push(off)
  }

  register('session/created', (session) => {
    const sessionId = extractSessionId(session)
    if (sessionId === undefined) return
    target.emitEvent({ kind: 'created', sessionId })
  })

  register('session/event', (session, event) => {
    const sessionId = extractSessionId(session)
    if (sessionId === undefined || !isRecord(event)) return
    const type = event['type']
    const rawTime = event['time']
    const tsMs = typeof rawTime === 'number' && Number.isFinite(rawTime) ? rawTime : undefined
    const data = event['data']
    const turnId = extractTurnId(data)

    if (type === 'turn/start') {
      target.emitEvent({
        kind: 'turn_started',
        sessionId,
        ...(turnId !== undefined ? { turnId } : {}),
        ...(tsMs !== undefined ? { tsMs } : {}),
      })
      return
    }

    if (type === 'turn/end') {
      const rawReason = isRecord(data) ? data['reason'] : undefined
      const details = extractTurnEndDetails(rawReason)
      target.emitEvent({
        kind: 'turn_finished',
        sessionId,
        ...(turnId !== undefined ? { turnId } : {}),
        ...(tsMs !== undefined ? { tsMs } : {}),
        reason: details.reason,
        ...(details.error !== undefined ? { error: details.error } : {}),
        ...(details.reasonMessage !== undefined ? { reasonMessage: details.reasonMessage } : {}),
        ...(details.turnEndReason !== undefined ? { turnEndReason: details.turnEndReason } : {}),
      })
    }
  })

  register('session/disposed', (session) => {
    const sessionId = extractSessionId(session)
    if (sessionId === undefined) return
    target.emitEvent({ kind: 'disposed', sessionId })
  })

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const off of disposers.splice(0, disposers.length)) {
      try {
        off()
      } catch {
        // Ignore teardown listener removal errors.
      }
    }
  }
}

/**
 * Standalone session lifecycle state store and structured event emitter backing `ctx.sessionLifecycle`.
 */
export class SessionLifecycleHostService implements CoreSessionLifecycleService {
  private readonly records = new Map<string, CoreSessionLifecycleRecord>()
  private readonly stateListeners = new Set<(record: CoreSessionLifecycleRecord) => void>()
  private readonly eventListeners = new Set<(event: SessionLifecycleEvent) => void>()
  private readonly history: SessionLifecycleEvent[] = []
  private readonly maxHistory: number
  private readonly now: () => number

  /**
   * Create a standalone {@link SessionLifecycleHostService}.
   * @param options - Optional clock and event history retention bound.
   */
  constructor(options: { readonly now?: () => number; readonly maxHistory?: number } = {}) {
    this.now = options.now ?? (() => Date.now())
    this.maxHistory = options.maxHistory ?? DEFAULT_MAX_HISTORY
  }

  /**
   * Read the current lifecycle status record for a session.
   * @param sessionId - Target session identifier.
   * @returns Current lifecycle record, or `undefined` if unknown/disposed.
   */
  getState(sessionId: string): CoreSessionLifecycleRecord | undefined {
    return this.records.get(sessionId)
  }

  /**
   * Publish a committed session lifecycle status transition and notify subscribers.
   * @param sessionId - Target session identifier.
   * @param status - Authoritative lifecycle status.
   * @param metadata - Optional bound `machineId` and transition reason.
   * @returns Newly committed {@link CoreSessionLifecycleRecord}.
   */
  publishTransition(
    sessionId: string,
    status: CoreSessionLifecycleStatus,
    metadata?: { readonly machineId?: MachineId; readonly reason?: string },
  ): CoreSessionLifecycleRecord {
    const previous = this.records.get(sessionId)
    const machineId = metadata?.machineId ?? previous?.machineId
    const record: CoreSessionLifecycleRecord = {
      sessionId,
      status,
      ...(machineId !== undefined ? { machineId } : {}),
      ...(metadata?.reason !== undefined ? { reason: metadata.reason } : {}),
      updatedAtMs: this.now(),
    }
    this.records.set(sessionId, record)
    for (const listener of [...this.stateListeners]) {
      listener(record)
    }
    return record
  }

  /**
   * List all tracked sessions currently in a specific lifecycle status.
   * @param status - Lifecycle status filter.
   * @returns Matching lifecycle records.
   */
  listByStatus(status: CoreSessionLifecycleStatus): readonly CoreSessionLifecycleRecord[] {
    const matched: CoreSessionLifecycleRecord[] = []
    for (const record of this.records.values()) {
      if (record.status === status) matched.push(record)
    }
    return matched
  }

  /**
   * Subscribe to committed {@link CoreSessionLifecycleRecord} transitions.
   * @param listener - Callback invoked on every status transition.
   * @returns Synchronous unsubscribe disposer.
   */
  subscribe(listener: (record: CoreSessionLifecycleRecord) => void): CoreDisposer {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  /**
   * Emit a structured {@link SessionLifecycleEvent}, updating the session's authoritative
   * status record when applicable and notifying all event listeners.
   * @param input - Structured lifecycle event fields.
   * @returns Emitted event snapshot with populated `tsMs`.
   */
  emitEvent(input: SessionLifecycleEventInput): SessionLifecycleEvent {
    const event: SessionLifecycleEvent = {
      ...input,
      tsMs: input.tsMs ?? this.now(),
    }

    if (event.kind === 'created' || event.kind === 'idle') {
      this.publishTransition(event.sessionId, 'idle', {
        ...(event.machineId !== undefined ? { machineId: event.machineId } : {}),
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
      })
    } else if (event.kind === 'turn_started') {
      this.publishTransition(event.sessionId, 'running', {
        ...(event.machineId !== undefined ? { machineId: event.machineId } : {}),
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
      })
    } else if (event.kind === 'turn_finished') {
      this.publishTransition(event.sessionId, 'ready', {
        ...(event.machineId !== undefined ? { machineId: event.machineId } : {}),
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
      })
    } else if (event.kind === 'queued_machine_offline') {
      this.publishTransition(event.sessionId, 'queued_machine_offline', {
        ...(event.machineId !== undefined ? { machineId: event.machineId } : {}),
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
      })
    } else if (event.kind === 'machine_rebound') {
      const current = this.records.get(event.sessionId)
      const nextStatus: CoreSessionLifecycleStatus = current?.status ?? 'idle'
      const record: CoreSessionLifecycleRecord = {
        sessionId: event.sessionId,
        status: nextStatus,
        ...(event.machineId !== undefined ? { machineId: event.machineId } : {}),
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
        updatedAtMs: event.tsMs,
      }
      this.records.set(event.sessionId, record)
      for (const listener of [...this.stateListeners]) {
        listener(record)
      }
    } else {
      // event.kind === 'disposed'
      this.records.delete(event.sessionId)
    }

    this.history.push(event)
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory)
    }
    for (const listener of [...this.eventListeners]) {
      listener(event)
    }
    return event
  }

  /**
   * Subscribe to structured {@link SessionLifecycleEvent} emissions.
   * @param listener - Callback receiving every emitted lifecycle event.
   * @returns Synchronous unsubscribe disposer.
   */
  onEvent(listener: (event: SessionLifecycleEvent) => void): CoreDisposer {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  /**
   * Read recent lifecycle events, optionally filtered to a single session.
   * @param sessionId - Optional session identifier filter.
   * @returns Bounded snapshot of matching lifecycle events in emission order.
   */
  getEvents(sessionId?: string): readonly SessionLifecycleEvent[] {
    if (sessionId === undefined) return [...this.history]
    return this.history.filter(event => event.sessionId === sessionId)
  }
}

/** Cordis service wrapper installing {@link SessionLifecycleHostService} as `ctx.sessionLifecycle`. */
export class CordisSessionLifecycleService extends Service implements CoreSessionLifecycleService {
  private readonly inner: SessionLifecycleHostService
  private detachCoreBridge: CoreDisposer | null = null

  /**
   * Create and register `ctx.sessionLifecycle` on a Cordis context and attach the
   * authoritative core session event bridge when `ctx.on` is available.
   * @param ctx - Cordis context owning the service lifecycle.
   */
  constructor(ctx: Context) {
    super(ctx, 'sessionLifecycle')
    this.inner = new SessionLifecycleHostService()
    this.attachSessionBridge(ctx)
  }

  /**
   * Whether this `ctx.sessionLifecycle` service is actively bridged to core
   * `session/event` (`turn/start`, `turn/end`) and `session/disposed` emissions.
   */
  get sessionBridgeActive(): boolean {
    return this.detachCoreBridge !== null
  }

  /**
   * Idempotently attach the single authoritative core `session/*` event bridge
   * writing real `created`, `turn_started`, `turn_finished` (with full error/reason details),
   * and `disposed` transitions into `emitEvent()`.
   * @param targetCtx - Cordis context emitting core session events (defaults to `this.ctx`).
   * @returns Synchronous disposer detaching the bridge.
   */
  attachSessionBridge(targetCtx: Context = this.ctx): CoreDisposer {
    if (this.detachCoreBridge !== null) return this.detachCoreBridge
    const emitter = targetCtx as unknown as CoreSessionEventEmitterLike
    if (typeof emitter?.on !== 'function') {
      return () => {}
    }
    const rawDispose = attachCoreSessionLifecycleBridge(targetCtx, this.inner)
    const detach: CoreDisposer = () => {
      if (this.detachCoreBridge === detach) {
        this.detachCoreBridge = null
      }
      rawDispose()
    }
    this.detachCoreBridge = detach
    if (typeof targetCtx.effect === 'function') {
      targetCtx.effect(() => detach, 'daemon-registry: sessionLifecycle core bridge')
    }
    return detach
  }

  /**
   * Access the underlying standalone {@link SessionLifecycleHostService}.
   * @returns Underlying lifecycle service instance.
   */
  get host(): SessionLifecycleHostService {
    return this.inner
  }

  /**
   * Read the latest lifecycle state record for one session.
   * @param sessionId - Target session identifier.
   * @returns Recorded lifecycle snapshot, or `undefined`.
   */
  getState(sessionId: string): CoreSessionLifecycleRecord | undefined {
    return this.inner.getState(sessionId)
  }

  /**
   * Record and broadcast a lifecycle status transition for one session.
   * @param sessionId - Target session identifier.
   * @param status - New lifecycle status.
   * @param metadata - Optional machine id and transition reason.
   * @returns Updated lifecycle record.
   */
  publishTransition(
    sessionId: string,
    status: CoreSessionLifecycleStatus,
    metadata?: { readonly machineId?: MachineId; readonly reason?: string },
  ): CoreSessionLifecycleRecord {
    return this.inner.publishTransition(sessionId, status, metadata)
  }

  /**
   * List all sessions currently in a given lifecycle status.
   * @param status - Lifecycle status filter.
   * @returns Matching lifecycle records.
   */
  listByStatus(status: CoreSessionLifecycleStatus): readonly CoreSessionLifecycleRecord[] {
    return this.inner.listByStatus(status)
  }

  /**
   * Subscribe to session lifecycle state transitions.
   * @param listener - Callback receiving updated lifecycle records.
   * @returns Disposer removing the listener.
   */
  subscribe(listener: (record: CoreSessionLifecycleRecord) => void): CoreDisposer {
    return this.inner.subscribe(listener)
  }

  /**
   * Emit a structured {@link SessionLifecycleEvent}.
   * @param input - Structured lifecycle event payload.
   * @returns Emitted event snapshot.
   */
  emitEvent(input: SessionLifecycleEventInput): SessionLifecycleEvent {
    return this.inner.emitEvent(input)
  }

  /**
   * Subscribe to structured {@link SessionLifecycleEvent} notifications.
   * @param listener - Callback receiving every emitted lifecycle event.
   * @returns Synchronous unsubscribe disposer.
   */
  onEvent(listener: (event: SessionLifecycleEvent) => void): CoreDisposer {
    return this.inner.onEvent(listener)
  }

  /**
   * Read recent lifecycle events, optionally filtered to one session.
   * @param sessionId - Optional session identifier filter.
   * @returns Snapshot of matching lifecycle events.
   */
  getEvents(sessionId?: string): readonly SessionLifecycleEvent[] {
    return this.inner.getEvents(sessionId)
  }
}
