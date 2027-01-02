import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import { COS_ALL_TOOL_NAMES, COS_SEAT_HIDDEN_TOOLS } from '../../../_shared/cos-action-contract.js'
import { GITHUB_PANEL_BRIDGE_KEY } from '../pr-watch.js'
import { setBoundedMap } from '../session-lifecycle.js'
import {
  collectOverviewBucketsForDesk,
  DEFAULT_DESK_ID,
  DEFAULT_PROJECT_ID,
  findDeskByActiveSession,
  findDeskById,
  projectDeskChainsView,
  relayTimings,
  resolveBoardProjectByRef,
  resolveDeskForProject,
  resolveEffectiveGrantTier,
  sanitizeDispatchGrant,
  shortHash,
  taskBelongsToDesk,
  TURN_MODE_TTL_MS,
} from '../state.js'
import {
  ACP_WORKBENCH_BRIDGE_KEY,
  ACTIVE_DISPATCH_WINDOW_MS,
  ARTIFACTS_BRIDGE_KEY,
  CosHttpError,
  DEDUPE_LIMIT,
  EVENT_ROUTER_BRIDGE_KEY,
  extractLastAssistantText,
  hashTitleKey,
  isAcpProvider,
  MAX_DISPATCHED_SESSION_MAP,
  MAX_SESSION_CACHE,
  NEW_TASK_IDEMPOTENCY_MAX,
  TASK_BOARD_BRIDGE_KEY,
} from './parsers.js'

export function registerCosViews(cosRt) {
  const {
    worktreeCreateLockByRepo,
    ctx,
    activeAcpInteractionsBySession,
    deferredAcpSettlements,
    runDispatchCounts,
    dispatchGuardTailByDesk,
    recentNewTaskDispatches,
    activeTurnMode,
    pendingTurnModesByRpcId,
    settledConsultIds,
    pendingConsultBySession,
    autoRelayTimersByDesk,
    autoRelayReasonsByDesk,
    seenEventKeys,
    store,
    trackedWorkersBySession,
    grantTierByInboxId,
    consecutiveAutoRelaysByDesk,
    lastAutoRelayAtByDesk,
    lastQuietAtByDesk,
    sessionComboGrants,
  } = cosRt

  const deskViewCache = new Map()
  const deskMetaRevs = new Map()
  const deskRebuildCounts = new Map()
  let globalMetaRev = 0
  let projectionRev = 0
  const sseClients = new Map()
  const dirtySseDesks = new Set()
  let dirtySseGlobal = false
  let dirtySseRouterMode = false
  let sseFlushTimer = null
  let sseFlushRunning = false

  const writeSseEvent = (res, eventName, payload) => {
    if (!res || res.destroyed || res.writableEnded) return false
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`)
      return true
    } catch {
      return false
    }
  }

  const removeSseClient = res => {
    const entry = sseClients.get(res)
    if (!entry) return
    clearInterval(entry.heartbeat)
    sseClients.delete(res)
  }

  const notifyCosChange = ({ deskId = null, global = false, routerModeChanged = false } = {}) => {
    if (cosRt.closed) return
    if (routerModeChanged) dirtySseRouterMode = true
    if (global) {
      dirtySseGlobal = true
    } else if (typeof deskId === 'string' && deskId.trim()) {
      dirtySseDesks.add(deskId.trim())
    } else if (!routerModeChanged) {
      dirtySseGlobal = true
    }
    if (sseClients.size === 0) return
    if (sseFlushTimer || sseFlushRunning) return
    sseFlushTimer = setTimeout(() => {
      sseFlushTimer = null
      void flushSseUpdates()
    }, 20)
    sseFlushTimer.unref?.()
  }

  const bumpRuntimeMetaRev = (deskId = null, reason = 'meta') => {
    cosRt.runtimeMetaRev += 1
    cosRt.cachedFullState = null
    const cleanDesk = typeof deskId === 'string' && deskId.trim() ? deskId.trim() : null
    if (cleanDesk) {
      deskMetaRevs.set(cleanDesk, (deskMetaRevs.get(cleanDesk) ?? 0) + 1)
      notifyCosChange({ deskId: cleanDesk, reason })
    } else {
      globalMetaRev += 1
      notifyCosChange({ global: true, reason })
    }
  }

  const unsubStoreChanges = typeof store.subscribe === 'function'
    ? store.subscribe(evt => {
        cosRt.cachedFullState = null
        if (!evt?.deskId || evt.kind === 'registry') {
          notifyCosChange({ global: true, reason: `store:${evt?.kind ?? 'change'}` })
        } else {
          notifyCosChange({ deskId: evt.deskId, reason: `store:${evt.kind}` })
        }
      })
    : () => {}

  ctx.on?.('event-router/mode-changed', () => {
    cosRt.cachedFullState = null
    notifyCosChange({ routerModeChanged: true, reason: 'event-router:mode' })
  })

  const withWorktreeCreateLock = async (repoKey, fn) => {
    const key = repoKey || 'default'
    const prev = worktreeCreateLockByRepo.get(key) ?? Promise.resolve()
    let release
    const next = new Promise(resolve => { release = resolve })
    const tail = prev.catch(() => {}).then(() => next)
    worktreeCreateLockByRepo.set(key, tail)
    await prev.catch(() => {})
    try {
      return await fn()
    } finally {
      release()
      if (worktreeCreateLockByRepo.get(key) === tail) {
        worktreeCreateLockByRepo.delete(key)
      }
    }
  }

  const canonicalizeNearestPath = async rawPath => {
    if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) return ''
    const abs = resolvePath(rawPath.trim())
    const trailing = []
    let cursor = abs
    for (;;) {
      try {
        const real = await realpath(cursor)
        const joined = trailing.length === 0 ? real : join(real, ...trailing.toReversed())
        return joined.length > 1 ? joined.replace(/[\\/]+$/, '') : joined
      } catch {
        const parent = dirname(cursor)
        if (parent === cursor) return abs.length > 1 ? abs.replace(/[\\/]+$/, '') : abs
        trailing.push(basename(cursor))
        cursor = parent
      }
    }
  }

  const safeSessionSegment = raw => {
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (!text) return ''
    return text.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 120)
  }

  const extractLastWorkspaceRootCwd = events => {
    if (!Array.isArray(events)) return ''
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (ev?.type === 'workspace-root/change' && typeof ev.data?.cwd === 'string' && ev.data.cwd.trim()) {
        return ev.data.cwd.trim()
      }
    }
    return ''
  }

  const readLiveSessionCwd = session => {
    if (!session) return ''
    const wdSvc = ctx.get?.('workingDirectory')
    if (typeof wdSvc?.get === 'function') {
      try {
        const current = wdSvc.get(session)
        if (typeof current === 'string' && current.trim()) return current.trim()
      } catch {}
    }
    if (typeof session.snapshotEvents === 'function') {
      try {
        const fromEvents = extractLastWorkspaceRootCwd(session.snapshotEvents())
        if (fromEvents) return fromEvents
      } catch {}
    }
    const fallback = session?.cwd || session?.header?.cwd
    return typeof fallback === 'string' && fallback.trim() ? fallback.trim() : ''
  }

  const readSessionCreatedWorktree = session => {
    if (!session) return null
    const wtSvc = ctx.get?.('worktrees')
    if (typeof wtSvc?.sessionState === 'function') {
      try {
        const created = wtSvc.sessionState(session)?.created
        if (created && typeof created.path === 'string' && created.path.trim()) return created
      } catch {}
    }
    if (typeof session.snapshotEvents === 'function') {
      try {
        const events = session.snapshotEvents()
        if (Array.isArray(events)) {
          for (let i = events.length - 1; i >= 0; i -= 1) {
            const ev = events[i]
            const rec = ev?.type === 'plugin:worktree/created'
              ? ev.data
              : (ev?.type === 'plugin/record' && ev.data?.type === 'plugin:worktree/created' ? ev.data.data : null)
            if (rec && typeof rec.path === 'string' && rec.path.trim()) return rec
          }
        }
      } catch {}
    }
    return null
  }

  const getTaskBoard = () => ctx.get?.('taskBoard') ?? globalThis[TASK_BOARD_BRIDGE_KEY] ?? null

  const getArtifactsBridge = () => globalThis[ARTIFACTS_BRIDGE_KEY]

  const getEventRouterBridge = () => ctx.get?.('eventRouter') ?? globalThis[EVENT_ROUTER_BRIDGE_KEY] ?? null

  const getAcpWorkbenchBridge = () => {
    const bridge = globalThis[ACP_WORKBENCH_BRIDGE_KEY]
    return bridge && bridge.version === 1 ? bridge : null
  }

  const getGithubPanelBridge = () => {
    const bridge = globalThis[GITHUB_PANEL_BRIDGE_KEY]
    return bridge && bridge.version === 1 ? bridge : null
  }

  const getGithubCapabilitiesSnapshot = () => {
    const bridge = getGithubPanelBridge()
    if (!bridge) {
      return {
        available: false,
        read: false,
        write: false,
        allowedHosts: [],
        expectedAccountByHost: {},
        authState: 'unavailable',
      }
    }
    try {
      const caps = bridge.capabilities?.() ?? {}
      return {
        available: true,
        read: caps.read !== false,
        write: caps.write === true,
        allowedHosts: Array.isArray(caps.allowedHosts) ? caps.allowedHosts : [],
        expectedAccountByHost: caps.expectedAccountByHost && typeof caps.expectedAccountByHost === 'object'
          ? caps.expectedAccountByHost
          : {},
        authState: typeof caps.authState === 'string' ? caps.authState : 'unknown',
      }
    } catch {
      return {
        available: false,
        read: false,
        write: false,
        allowedHosts: [],
        expectedAccountByHost: {},
        authState: 'unknown',
      }
    }
  }

  const getAvailableEnginesSnapshot = ({ includeModels = false } = {}) => {
    const llm = ctx.get?.('llm')
    const rawProviders = typeof llm?.listProviders === 'function' ? llm.listProviders() : null
    const dshAvailable = Array.isArray(rawProviders)
      ? rawProviders.some(p => p && typeof p.id === 'string' && !isAcpProvider(p.id))
      : Boolean(llm)
    const bridge = getAcpWorkbenchBridge()
    if (!bridge || typeof bridge.listProviders !== 'function') {
      return { dshAvailable, acpAvailable: false, acpProviders: [] }
    }
    try {
      const list = bridge.listProviders({ includeModels })
      const acpProviders = Array.isArray(list) ? list : []
      return { dshAvailable, acpAvailable: true, acpProviders }
    } catch {
      return { dshAvailable, acpAvailable: false, acpProviders: [] }
    }
  }

  const hasAcpPendingBackgroundWork = sid => {
    if (!sid) return false
    const bridge = getAcpWorkbenchBridge()
    if (!bridge || typeof bridge.getSessionDiagnostics !== 'function') return false
    try {
      return bridge.getSessionDiagnostics(sid)?.pendingBackgroundWork?.hasPending === true
    } catch {
      return false
    }
  }

  const hasActiveAcpInteraction = sid => {
    const map = sid ? activeAcpInteractionsBySession.get(sid) : null
    return Boolean(map && map.size > 0)
  }

  const augmentRuntimeSnapshotWithAcp = (runtimeSnap, dispatches = null) => {
    const bridge = getAcpWorkbenchBridge()
    const baseSessions = runtimeSnap?.sessions && typeof runtimeSnap.sessions === 'object'
      ? runtimeSnap.sessions
      : null
    let patchedSessions = null
    const ensurePatched = () => {
      if (!patchedSessions) patchedSessions = { ...baseSessions }
      return patchedSessions
    }
    for (const [sid, interMap] of activeAcpInteractionsBySession) {
      if (!interMap || interMap.size === 0) continue
      let latest = null
      for (const item of interMap.values()) {
        if (!latest || (item.createdAt ?? 0) >= (latest.createdAt ?? 0)) latest = item
      }
      if (!latest) continue
      const reason = ['question', 'form', 'url'].includes(latest.kind) ? 'waiting_question' : 'waiting_approval'
      const sessionsObj = ensurePatched()
      const prev = sessionsObj[sid] ?? {}
      sessionsObj[sid] = {
        ...prev,
        state: 'needs_attention',
        reason,
        detail: latest.title || prev.detail || `ACP ${latest.kind} pending`,
        audience: 'owner',
        updatedAt: Math.max(Number(prev.updatedAt) || 0, Number(latest.createdAt) || Date.now()),
        acpInteractionId: latest.id,
        acpInteractionKind: latest.kind,
      }
    }
    if (bridge && typeof bridge.getSessionDiagnostics === 'function') {
      const candidateSids = new Set()
      if (Array.isArray(dispatches)) {
        for (const rec of dispatches) {
          if (rec?.sessionId && !rec.settledAt) candidateSids.add(rec.sessionId)
        }
      }
      for (const sid of deferredAcpSettlements.keys()) candidateSids.add(sid)
      for (const sid of candidateSids) {
        if (hasActiveAcpInteraction(sid)) continue
        try {
          const diag = bridge.getSessionDiagnostics(sid)
          if (diag?.pendingBackgroundWork?.hasPending === true) {
            const sessionsObj = ensurePatched()
            const prev = sessionsObj[sid] ?? {}
            if (prev.state !== 'needs_attention' && prev.state !== 'running') {
              sessionsObj[sid] = {
                ...prev,
                state: 'running',
                updatedAt: Math.max(Number(prev.updatedAt) || 0, Date.now()),
              }
            }
          }
        } catch {}
      }
    }
    if (!patchedSessions) return runtimeSnap
    return { ...(runtimeSnap && typeof runtimeSnap === 'object' ? runtimeSnap : {}), sessions: patchedSessions }
  }

  const getEventRouterMode = async () => {
    const er = getEventRouterBridge()
    if (!er || typeof er.getState !== 'function') return 'normal'
    try {
      const st = await Promise.resolve(er.getState())
      const mode = st?.mode
      return mode === 'quiet' || mode === 'freeze' ? mode : 'normal'
    } catch {
      return 'normal'
    }
  }

  const pruneRunDispatchCounts = (now = Date.now()) => {
    for (const [k, entry] of runDispatchCounts) {
      if (!entry || entry.expiresAt <= now) runDispatchCounts.delete(k)
    }
  }

  const clearSessionRunDispatchCounts = sid => {
    if (!sid) return
    const suffix = `:session:${sid}`
    for (const key of runDispatchCounts.keys()) {
      if (key.endsWith(suffix)) runDispatchCounts.delete(key)
    }
  }

  const clearDeskRunDispatchCounts = deskId => {
    if (!deskId) return
    const prefix = `desk:${deskId}:`
    for (const key of runDispatchCounts.keys()) {
      if (key.startsWith(prefix)) runDispatchCounts.delete(key)
    }
  }

  const withDeskGuardrailLock = (deskId, fn) => {
    const prev = dispatchGuardTailByDesk.get(deskId) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    dispatchGuardTailByDesk.set(deskId, tail)
    tail.finally(() => {
      if (dispatchGuardTailByDesk.get(deskId) === tail) {
        dispatchGuardTailByDesk.delete(deskId)
      }
    })
    return run
  }

  const turnStarts = new Map()

  const completedTurns = new Map()

  const dispatchFor = (records, deskId, event) => records.findLast(d =>
    d.deskId === deskId && d.sessionId === event.sessionId
    && (!event.taskId || d.taskId === event.taskId)
    && (!event.dispatchId || !d.dispatchId || d.dispatchId === event.dispatchId))

  const workerTurnKey = (deskId, dispatch, payload) => {
    const sid = payload.sessionId
    const turn = payload.turnId ?? payload.next?.turnId ?? turnStarts.get(sid)
      ?? payload.frictionSignals?.turns ?? payload.ts
    const id = dispatch?.dispatchId ?? [sid, dispatch?.createdAt, payload.taskId]
    return createHash('sha256').update(JSON.stringify([deskId, id, turn])).digest('hex')
  }

  const visibleWorkerInbox = (deskId, inbox, dispatches) => {
    const bySession = new Map()
    const latestByTask = new Map()
    for (const d of dispatches) {
      if (d.deskId !== deskId) continue
      bySession.set(d.sessionId, d)
      if (d.taskId && d.createdAt >= (latestByTask.get(d.taskId)?.createdAt ?? 0)) latestByTask.set(d.taskId, d)
    }
    return inbox.filter(e => {
      const rec = bySession.get(e.sessionId)
      if (e.kind === 'retro_candidate') return Boolean(rec && (!e.taskId || rec.taskId === e.taskId))
      if (e.kind !== 'needs_attention' && e.kind !== 'turn_ready') return true
      if (['approval', 'question', 'waiting_approval', 'waiting_question'].includes(e.attentionReason)) return true
      const latest = latestByTask.get(e.taskId)
      return !latest || latest.sessionId === e.sessionId || (!rec && e.ts >= latest.createdAt)
    })
  }

  const isWorkerRunning = (sid, runtimeSnap = null) => {
    if (!sid) return false
    if (hasActiveAcpInteraction(sid) || hasAcpPendingBackgroundWork(sid)) return true
    const sessions = runtimeSnap?.sessions && typeof runtimeSnap.sessions === 'object'
      ? runtimeSnap.sessions
      : runtimeSnap
    if (sessions?.[sid]?.state === 'running') return true
    const liveAgent = ctx.get?.('agents')?.get?.(sid)
    return cosRt.lifecycle.bus.isRunning(sid, liveAgent, ctx)
  }

  const isActiveDispatchRecord = (record, { now = Date.now(), runtimeSnap = null, archivedSet = null } = {}) => {
    if (!record?.sessionId) return false
    if (archivedSet?.has(record.sessionId)) return false
    if (hasActiveAcpInteraction(record.sessionId) || hasAcpPendingBackgroundWork(record.sessionId)) return true
    if (isWorkerRunning(record.sessionId, runtimeSnap)) return true
    if (!record.settledAt && now - (record.createdAt ?? 0) < ACTIVE_DISPATCH_WINDOW_MS) return true
    return false
  }

  const resolveBoardTask = (boardState, ref) => {
    if (!boardState || !ref) return null
    const raw = String(ref).trim()
    if (!raw) return null
    const projectKeyById = new Map((boardState.projects ?? []).map(p => [p.id, p.key || 'TASK']))
    const lower = raw.toLowerCase()
    const tasks = boardState.tasks ?? []
    let task = tasks.find(t => t.id === raw)
    if (!task) {
      for (const candidate of tasks) {
        const ident = `${projectKeyById.get(candidate.projectId) || 'TASK'}-${candidate.number}`
        if (ident.toLowerCase() !== lower) continue
        if (task) return null
        task = candidate
      }
    }
    if (!task) return null
    const identifier = `${projectKeyById.get(task.projectId) || 'TASK'}-${task.number}`
    const stage = (boardState.stages ?? []).find(s => s.id === task.statusId) ?? null
    return { task, identifier, stage }
  }

  const findActiveTitleDuplicate = ({
    allDispatches,
    boardState,
    deskId,
    projectId,
    title,
    archivedSet,
  }) => {
    if (!Array.isArray(allDispatches) || !title) return null
    const targetTitleHash = hashTitleKey(title)
    const wantProjectId = projectId ?? boardState?.projects?.[0]?.id ?? null
    for (let i = allDispatches.length - 1; i >= 0; i -= 1) {
      const rec = allDispatches[i]
      if (!rec?.sessionId) continue
      if ((rec.deskId || DEFAULT_DESK_ID) !== deskId) continue
      if (rec.settledAt) continue
      if (archivedSet?.has(rec.sessionId)) continue
      const taskInfo = (rec.taskId || rec.identifier)
        ? resolveBoardTask(boardState, rec.taskId || rec.identifier)
        : null
      const stageCategory = taskInfo?.stage?.category ?? null
      if (stageCategory === 'completed' || stageCategory === 'cancelled') continue
      const recTitle = taskInfo?.task?.title ?? (typeof rec.title === 'string' ? rec.title : '')
      if (!recTitle || hashTitleKey(recTitle) !== targetTitleHash) continue
      const recProjectId = taskInfo?.task?.projectId ?? rec.projectId ?? null
      if ((wantProjectId ?? '') !== (recProjectId ?? '')) continue
      return { rec, taskInfo, title: recTitle, projectId: recProjectId }
    }
    return null
  }

  const pruneNewTaskIdempotencyCache = (now = Date.now()) => {
    for (const [k, entry] of recentNewTaskDispatches) {
      if (!entry || entry.expiresAt <= now) recentNewTaskDispatches.delete(k)
    }
    while (recentNewTaskDispatches.size > NEW_TASK_IDEMPOTENCY_MAX) {
      const oldest = recentNewTaskDispatches.keys().next().value
      if (oldest === undefined) break
      recentNewTaskDispatches.delete(oldest)
    }
  }

  const setActiveTurnMode = (sid, mode, deskId, deliveredInboxIds = [], dispatchGrant = null, extra = null) => {
    if (!sid) return
    const now = Date.now()
    const ids = Array.isArray(deliveredInboxIds) ? deliveredInboxIds.filter(Boolean) : []
    const validGrant = (mode === 'auto-relay' || mode === 'loop') ? sanitizeDispatchGrant(dispatchGrant, deskId) : null
    const loopIds = mode === 'loop' && Array.isArray(extra?.loopIds) ? extra.loopIds.filter(Boolean) : []
    const loopMode = mode === 'loop'
      ? (extra?.loopMode === 'autonomy_l2' && validGrant ? 'autonomy_l2' : 'report_only')
      : null
    const downgradeReason = mode === 'loop' && typeof extra?.downgradeReason === 'string' && extra.downgradeReason
      ? extra.downgradeReason
      : null
    const consult = mode === 'consult-sidechat' && extra?.consult && typeof extra.consult === 'object'
      ? extra.consult
      : null
    setBoundedMap(activeTurnMode, sid, {
      mode,
      deskId,
      startedAt: now,
      expiresAt: now + TURN_MODE_TTL_MS,
      ...(mode === 'auto-relay' ? { verifyCallCount: 0 } : {}),
      ...(ids.length > 0 ? { deliveredInboxIds: ids } : {}),
      ...(validGrant ? { dispatchGrant: validGrant } : {}),
      ...(mode === 'loop' ? { loopIds, loopMode, playbookInjected: extra?.playbookInjected === true } : {}),
      ...(downgradeReason ? { downgradeReason } : {}),
      ...(consult ? { consult } : {}),
      ...(extra?.requireTerminalReceipt === true ? { requireTerminalReceipt: true } : {}),
    }, MAX_SESSION_CACHE)
  }

  const registerPendingTurnMode = (requestId, sid, mode, deskId, { deliveredInboxIds = [], dispatchGrant = null, consult = null, requireTerminalReceipt = false } = {}) => {
    if (!requestId || !sid) return
    const now = Date.now()
    for (const [k, v] of pendingTurnModesByRpcId) {
      if (now > v.expiresAt) pendingTurnModesByRpcId.delete(k)
    }
    const ids = Array.isArray(deliveredInboxIds) ? deliveredInboxIds.filter(Boolean) : []
    const validGrant = mode === 'auto-relay' ? sanitizeDispatchGrant(dispatchGrant, deskId) : null
    pendingTurnModesByRpcId.set(requestId, {
      sid,
      mode,
      deskId,
      expiresAt: now + TURN_MODE_TTL_MS,
      ...(ids.length > 0 ? { deliveredInboxIds: ids } : {}),
      ...(validGrant ? { dispatchGrant: validGrant } : {}),
      ...(consult ? { consult } : {}),
      ...(requireTerminalReceipt === true ? { requireTerminalReceipt: true } : {}),
    })
  }

  const consumePendingTurnMode = (requestId, sid) => {
    if (!requestId) return null
    const entry = pendingTurnModesByRpcId.get(requestId)
    if (!entry) return null
    pendingTurnModesByRpcId.delete(requestId)
    if (Date.now() > entry.expiresAt || (sid && entry.sid !== sid)) return null
    return entry
  }

  const getActiveTurnMode = sid => {
    if (!sid) return null
    const entry = activeTurnMode.get(sid)
    if (!entry) return null
    if (Date.now() > entry.expiresAt) {
      activeTurnMode.delete(sid)
      return null
    }
    return entry
  }

  const markConsultSettled = consultId => {
    if (!consultId) return
    settledConsultIds.add(consultId)
    while (settledConsultIds.size > MAX_SESSION_CACHE) {
      const oldest = settledConsultIds.values().next().value
      if (oldest === undefined) break
      settledConsultIds.delete(oldest)
    }
  }

  const COS_DESK_TOOL_NAMES = COS_ALL_TOOL_NAMES

  const cosToolRestrictions = new Map()
  const cosSeatHiddenToolRestrictions = new Map()

  const releaseCosSeatHiddenRestriction = agent => {
    const dispose = cosSeatHiddenToolRestrictions.get(agent)
    if (!dispose) return
    cosSeatHiddenToolRestrictions.delete(agent)
    try { dispose() } catch {}
  }

  const releaseCosToolRestriction = agent => {
    const dispose = cosToolRestrictions.get(agent)
    if (dispose) {
      cosToolRestrictions.delete(agent)
      try { dispose() } catch {}
    }
    releaseCosSeatHiddenRestriction(agent)
  }

  const clearAllCosToolRestrictions = () => {
    for (const dispose of cosToolRestrictions.values()) {
      try { dispose() } catch {}
    }
    cosToolRestrictions.clear()
    for (const dispose of cosSeatHiddenToolRestrictions.values()) {
      try { dispose() } catch {}
    }
    cosSeatHiddenToolRestrictions.clear()
  }

  const syncCosToolScopeForAgent = agent => {
    if (!agent || cosRt.closed) return
    const isSubagent = agent.session?.header?.origin === 'subagent'
    if (isSubagent) {
      releaseCosSeatHiddenRestriction(agent)
      if (!cosToolRestrictions.has(agent) && typeof agent.ctx?.tools?.restrict === 'function') {
        try {
          cosToolRestrictions.set(agent, agent.ctx.tools.restrict({ deny: COS_DESK_TOOL_NAMES }))
        } catch {}
      }
      return
    }
    if (!cosRt.registryLoaded) return
    const sid = agent.session?.id ?? ''
    const isActiveDeskSeat = Boolean(sid && findDeskByActiveSession(cosRt.registry, sid))
    const isDeskSession = Boolean(
      isActiveDeskSeat
      || (sid && (
        getActiveTurnMode(sid)?.mode === 'consult-sidechat'
        || pendingConsultBySession.has(sid)
      )),
    )
    if (isDeskSession) {
      const disposeNonDesk = cosToolRestrictions.get(agent)
      if (disposeNonDesk) {
        cosToolRestrictions.delete(agent)
        try { disposeNonDesk() } catch {}
      }
    } else if (!cosToolRestrictions.has(agent) && typeof agent.ctx?.tools?.restrict === 'function') {
      try {
        cosToolRestrictions.set(agent, agent.ctx.tools.restrict({ deny: COS_DESK_TOOL_NAMES }))
      } catch {}
    }
    if (isActiveDeskSeat) {
      if (!cosSeatHiddenToolRestrictions.has(agent) && typeof agent.ctx?.tools?.restrict === 'function') {
        try {
          cosSeatHiddenToolRestrictions.set(agent, agent.ctx.tools.restrict({ deny: COS_SEAT_HIDDEN_TOOLS }))
        } catch {}
      }
    } else {
      releaseCosSeatHiddenRestriction(agent)
    }
  }

  const syncCosToolScopes = () => {
    for (const agent of ctx.get?.('agents')?.list?.() ?? []) {
      syncCosToolScopeForAgent(agent)
    }
  }

  const registerPendingConsultTurn = (requestId, sid, deskId, consultMeta) => {
    if (!requestId || !sid || !consultMeta) return
    registerPendingTurnMode(requestId, sid, 'consult-sidechat', deskId, { consult: consultMeta })
    setBoundedMap(pendingConsultBySession, sid, {
      requestId,
      deskId,
      consult: consultMeta,
      expiresAt: Date.now() + TURN_MODE_TTL_MS,
    }, MAX_SESSION_CACHE)
    const liveAgent = ctx.get?.('agents')?.get?.(sid)
    if (liveAgent) syncCosToolScopeForAgent(liveAgent)
  }

  const cancelPendingConsultTurn = (requestId, sid) => {
    if (requestId) pendingTurnModesByRpcId.delete(requestId)
    if (sid) {
      const pending = pendingConsultBySession.get(sid)
      if (!requestId || pending?.requestId === requestId) {
        pendingConsultBySession.delete(sid)
      }
      const cur = activeTurnMode.get(sid)
      if (cur?.mode === 'consult-sidechat' && (!requestId || cur.consult?.requestId === requestId)) {
        activeTurnMode.delete(sid)
      }
      const liveAgent = ctx.get?.('agents')?.get?.(sid)
      if (liveAgent) syncCosToolScopeForAgent(liveAgent)
    }
  }

  const readConsultReplyText = (session, sid, turnEndEvent) => {
    const direct = extractLastAssistantText(turnEndEvent).trim()
    if (direct) return direct
    const liveSess = session
      ?? ctx.get?.('agents')?.get?.(sid)?.session
      ?? ctx.get?.('sessions')?.get?.(sid)
    const events = typeof liveSess?.snapshotEvents === 'function' ? liveSess.snapshotEvents() : []
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (ev?.type === 'user/message') break
      if (ev?.type !== 'assistant/message') continue
      const txt = extractLastAssistantText(ev).trim()
      if (txt) return txt
    }
    return ''
  }

  const finalizeConsultSession = (sid, { session = null, event = null, status = 'completed', reason = '' } = {}) => {
    if (!sid) return
    const active = activeTurnMode.get(sid)
    const pending = pendingConsultBySession.get(sid)
    const consult = active?.mode === 'consult-sidechat'
      ? active.consult
      : (pending?.consult ?? null)
    if (active?.mode === 'consult-sidechat') activeTurnMode.delete(sid)
    if (pending) {
      pendingConsultBySession.delete(sid)
      if (pending.requestId) pendingTurnModesByRpcId.delete(pending.requestId)
    }
    if (consult?.requestId) pendingTurnModesByRpcId.delete(consult.requestId)
    if (!consult || settledConsultIds.has(consult.consultId)) return
    markConsultSettled(consult.consultId)
    const replyText = status === 'completed' || status === 'aborted' || status === 'failed'
      ? readConsultReplyText(session, sid, event)
      : ''
    const effectiveStatus = status === 'completed' && !replyText ? 'empty' : status
    if (cosRt.extensions && typeof cosRt.extensions.completeConsultSideChat === 'function') {
      cosRt.extensions.completeConsultSideChat(consult, {
        replyText,
        status: effectiveStatus,
        reason,
      }).catch(err => cosRt.logAsyncError('consult-sidechat-complete', err))
    }
  }

  const clearDeskAutoRelayTimer = deskId => {
    const t = autoRelayTimersByDesk.get(deskId)
    if (t) {
      clearTimeout(t)
      autoRelayTimersByDesk.delete(deskId)
      bumpRuntimeMetaRev()
    }
    autoRelayReasonsByDesk.delete(deskId)
  }

  const trackSeenEvent = key => {
    if (seenEventKeys.has(key)) return false
    seenEventKeys.add(key)
    while (seenEventKeys.size > DEDUPE_LIMIT) {
      const oldest = seenEventKeys.keys().next().value
      if (oldest === undefined) break
      seenEventKeys.delete(oldest)
    }
    return true
  }

  const hydrateBoardDispatches = async () => {
    const tb = getTaskBoard()
    if (!tb || typeof tb.hydrateDispatchedMeta !== 'function') return 0
    if (cosRt.hydratedBoardRef === tb) return 0
    const all = await store.getAllDispatches(cosRt.registry).catch(() => [])
    const unsettled = all.filter(item => !item.settledAt)
    cosRt.hydratedBoardRef = tb
    await cosRt.reconcileSettledChains?.().catch(err => cosRt.logAsyncError('reconcile-settled-chains', err))
    if (unsettled.length === 0) return 0
    return tb.hydrateDispatchedMeta(unsettled)
  }

  const syncTrackedWorkersFromList = all => {
    trackedWorkersBySession.clear()
    for (const rec of Array.isArray(all) ? all : []) {
      if (!rec?.sessionId || rec.settledAt) continue
      trackedWorkersBySession.set(rec.sessionId, {
        deskId: rec.deskId,
        taskId: rec.taskId ?? null,
        identifier: rec.identifier ?? null,
        engine: rec.engine ?? null,
        acpProviderId: rec.acpProviderId ?? null,
        reasoningEffort: rec.modelSelection?.reasoningEffort ?? null,
        workerTier: rec.workerTier ?? null,
        grantTier: resolveEffectiveGrantTier({ grantTier: rec.grantTier ?? null, writePaths: rec.writePaths }),
      })
    }
    cosRt.trackedWorkersDispatchesRev = store.getRevisions().dispatchesRev
  }

  const refreshTrackedWorkersIfStale = async () => {
    const rev = store.getRevisions().dispatchesRev
    if (rev === cosRt.trackedWorkersDispatchesRev) return
    cosRt.trackedWorkersDispatchesRev = rev
    const all = await store.getAllDispatches(cosRt.registry).catch(() => [])
    syncTrackedWorkersFromList(all)
  }

  let readyPromise = null
  const startReady = () => {
    if (!readyPromise) {
      readyPromise = (async () => {
    const loaded = await store.initialize()
    const rules = await store.readSharedRules()
    if (!cosRt.closed) {
      cosRt.registry = loaded
      cosRt.registryLoaded = true
      cosRt.sharedRulesCache = rules
      syncCosToolScopes()
      const allDispatches = await store.getAllDispatches(loaded).catch(() => [])
      syncTrackedWorkersFromList(allDispatches)
      await hydrateBoardDispatches()
      await cosRt.reconcileSettledChains?.().catch(err => cosRt.logAsyncError('reconcile-settled-chains', err))
      await cosRt.reconcileAcpPendingInteractions().catch(err => cosRt.logAsyncError('reconcile-acp-interactions', err))
      for (const desk of loaded.desks) {
        if (!desk.activeSessionId || desk.paused || desk.autoWakePolicy === 'passive_only') continue
        const inbox = await store.getInbox(desk.id)
        for (const entry of inbox) {
          if (entry.kind === 'turn_ready' && entry.watch === 'notify' && entry.relayOutcome === 'queued'
            && !entry.consumedAt && !entry.dismissedAt && !entry.deliveredAt) {
            cosRt.scheduleAutoRelay(desk, entry.id, true)
          }
        }
      }
    }
    return loaded
  })()
      readyPromise.catch(err => ctx.logger?.warn?.(`chief-of-staff: init failed: ${err?.message ?? err}`))
      cosRt.ready = readyPromise
    }
    return readyPromise
  }

  const ensureReady = async () => {
    await startReady()
    cosRt.attachBoardBridge()
    await hydrateBoardDispatches()
    return cosRt.registry
  }

  const resolveTargetDesk = (opts = {}, callerSessionId = null) => {
    const explicitId = typeof opts.deskId === 'string' && opts.deskId.trim() ? opts.deskId.trim() : ''
    if (explicitId) {
      const found = cosRt.registry.desks.find(d => d.id === explicitId)
      if (found) return found
      throw new CosHttpError(`Desk "${explicitId}" not found`, 404, 'desk_not_found')
    }
    if (callerSessionId) {
      const byCaller = findDeskByActiveSession(cosRt.registry, callerSessionId)
      if (byCaller) return byCaller
      const consultMode = getActiveTurnMode(callerSessionId)
      if (consultMode?.mode === 'consult-sidechat' && consultMode.deskId) {
        const byConsult = cosRt.registry.desks.find(d => d.id === consultMode.deskId)
        if (byConsult) return byConsult
      }
    }
    const projId = typeof opts.projectId === 'string' && opts.projectId.trim() ? opts.projectId.trim() : ''
    if (projId) {
      const byProj = resolveDeskForProject(cosRt.registry, projId)
      if (byProj) return byProj
    }
    return findDeskById(cosRt.registry, cosRt.registry.defaultDeskId)
  }

  const isSessionAlive = async sessionId => {
    if (!sessionId) return false
    const archived = ctx.get?.('workspaceRegistry')?.archivedSessionIds
    if (Array.isArray(archived) && archived.includes(sessionId)) return false
    if (ctx.get?.('agents')?.get?.(sessionId)) return true
    const sessionQuery = ctx.get?.('sessionQuery')
    if (typeof sessionQuery?.readSession === 'function') {
      try {
        const snap = await sessionQuery.readSession(sessionId)
        return Boolean(snap && (snap.header || Array.isArray(snap.events)))
      } catch {
        return false
      }
    }
    return true
  }

  const buildDeskView = async (desk, boardState, runtimeSnap, allDispatches, { includeWiki = true, hostSchedules = null } = {}) => {
    deskRebuildCounts.set(desk.id, (deskRebuildCounts.get(desk.id) ?? 0) + 1)
    const [inbox, wikiIndex, deskSched, subscriptions, prWatches, workerNotes, consultChats, rawChains] = await Promise.all([
      store.getInbox(desk.id),
      includeWiki ? store.readWikiIndex(desk.id, desk.name) : Promise.resolve(null),
      cosRt.collectDeskSchedules(desk, hostSchedules),
      cosRt.extensions ? cosRt.extensions.listSubscriptionsForDesk(desk.id).catch(() => []) : Promise.resolve([]),
      store.getPrWatches(desk.id).catch(() => []),
      store.getWorkerNotes(desk.id, { limit: 12 }).catch(() => []),
      cosRt.extensions ? cosRt.extensions.listConsultChatsForDesk(desk.id).catch(() => []) : Promise.resolve([]),
      store.getChains(desk.id).catch(() => []),
    ])
    syncTrackedWorkersFromList(allDispatches)
    const visible = visibleWorkerInbox(desk.id, inbox, allDispatches)
    const effectiveRuntime = augmentRuntimeSnapshotWithAcp(runtimeSnap, allDispatches)
    const chains = projectDeskChainsView(rawChains, boardState, effectiveRuntime, allDispatches)
    const buckets = collectOverviewBucketsForDesk(
      desk,
      cosRt.registry,
      boardState,
      effectiveRuntime,
      allDispatches,
      visible,
      cosRt.stallMonitor ? cosRt.stallMonitor.getSnapshot() : null,
      prWatches,
    )
    const needsYou = cosRt.extensions
      ? await cosRt.extensions.getNeedsYouQueueForDesk(desk, buckets, boardState, subscriptions, prWatches).catch(() => ({
          active: [],
          snoozed: [],
          resolved: [],
          counts: { total: 0, snoozed: 0, grant_request: 0, decision: 0, pr_action: 0, fyi: 0 },
        }))
      : { active: [], snoozed: [], resolved: [], counts: { total: 0, snoozed: 0, grant_request: 0, decision: 0, pr_action: 0, fyi: 0 } }
    const decorateInboxForView = entry => {
      const isExternalBridge = entry.kind === 'paseo_event'
        || entry.kind === 'router_event'
        || entry.kind === 'external_event'
        || entry.source === 'paseo-hub'
        || entry.source === 'event-router'
      if (!isExternalBridge) return entry
      const tier = grantTierByInboxId.get(entry.id) ?? 'L3'
      return { ...entry, authTier: tier }
    }
    const viewInbox = visible.map(decorateInboxForView)
    const unconsumedInbox = viewInbox.filter(e => !e.consumedAt && !e.dismissedAt)
    const ownerAlertKeys = new Set(
      buckets.needsAttention.map(r => r.taskId || r.sessionId).filter(Boolean),
    )
    for (const e of unconsumedInbox) {
      if (e.audience !== 'owner') continue
      ownerAlertKeys.add(e.taskId || e.sessionId || e.id)
    }
    for (const ny of (Array.isArray(needsYou?.active) ? needsYou.active : [])) {
      if (!ny || ny.snoozed) continue
      const isProjectedAttentionMirror = ny.persisted === false
        && ny.refs?.taskId
        && ny.sourceKey === `task:${ny.refs.taskId}`
      if (isProjectedAttentionMirror && ownerAlertKeys.has(ny.refs.taskId)) continue
      const nyKey = ny.sourceKey || ny.id
      if (nyKey) ownerAlertKeys.add(nyKey)
    }
    const retroQueue = viewInbox.filter(e => e.kind === 'retro_candidate' && !e.dismissedAt)
    const ownerAlertCount = ownerAlertKeys.size
    const wikiRoot = store.deskWikiDirOf(desk.id)
    const activeMode = desk.activeSessionId ? getActiveTurnMode(desk.activeSessionId) : null
    const wikiPageSet = new Set(Array.isArray(wikiIndex?.pages) ? wikiIndex.pages : [])
    const schedById = new Map(deskSched.items.map(item => [item.id, item]))
    const loopsView = (Array.isArray(desk.loops) ? desk.loops : []).map(loop => {
      const boundSched = loop.scheduleId ? (schedById.get(loop.scheduleId) ?? null) : null
      return {
        ...loop,
        projectNames: (loop.allowedProjects ?? [])
          .map(ref => resolveBoardProjectByRef(boardState?.projects ?? [], ref)?.name).filter(Boolean),
        playbookExists: wikiIndex ? wikiPageSet.has(loop.playbookPath) : null,
        schedule: boundSched,
        scheduleActive: boundSched ? boundSched.active === true : false,
        nextRunAt: boundSched?.nextRunAt ?? null,
        orphaned: Boolean(loop.scheduleId && deskSched.available && !boundSched),
      }
    })
    return {
      desk,
      buckets,
      inbox: viewInbox,
      unconsumedInbox,
      ownerAlertCount,
      retroQueue,
      schedules: deskSched.items,
      subscriptions,
      prWatches,
      needsYou,
      workerNotes,
      consultChats,
      chains,
      loops: loopsView,
      autoShift: desk.autoShift,
      wiki: wikiIndex
        ? {
            root: wikiIndex.root,
            path: wikiIndex.path,
            rev: wikiIndex.rev,
            pages: wikiIndex.pages,
            preview: wikiIndex.content.slice(0, 1200),
          }
        : {
            root: wikiRoot,
            path: join(wikiRoot, 'index.md'),
            rev: '',
            pages: [],
            preview: '',
          },
      autoRelay: {
        timings: relayTimings(inbox),
        policy: desk.autoWakePolicy,
        paused: desk.paused,
        consecutiveAutoRelays: consecutiveAutoRelaysByDesk.get(desk.id) ?? 0,
        lastAutoRelayAt: lastAutoRelayAtByDesk.get(desk.id) ?? null,
        lastQuietAt: lastQuietAtByDesk.get(desk.id) ?? null,
        pendingDebounce: autoRelayTimersByDesk.has(desk.id),
        activeGrantTier: activeMode?.mode === 'auto-relay'
          ? (activeMode.dispatchGrant ? 'L2' : 'L3')
          : (activeMode?.mode === 'loop'
              ? (activeMode.loopMode === 'autonomy_l2' && activeMode.dispatchGrant ? 'L2' : 'L3')
              : null),
      },
      activeGrant: (() => {
        if (activeMode?.mode === 'auto-relay') {
          return {
            authorityTier: activeMode.dispatchGrant ? 'L2' : 'L3',
            grantTier: activeMode.dispatchGrant ? 'edit_verify' : 'read_only',
            capabilities: activeMode.dispatchGrant ? ['read', 'edit', 'verify', 'card_receipt'] : ['read'],
            allowedProjects: activeMode.dispatchGrant ? [...activeMode.dispatchGrant.allowedProjects] : [],
            allowedBranch: null,
            issuedBy: activeMode.dispatchGrant ? (activeMode.dispatchGrant.source || 'router_grant') : 'relay_default',
            reason: null,
            expiresAt: activeMode.expiresAt ?? null,
          }
        }
        if (activeMode?.mode === 'loop') {
          const isL2 = activeMode.loopMode === 'autonomy_l2' && Boolean(activeMode.dispatchGrant)
          return {
            authorityTier: isL2 ? 'L2' : 'L3',
            grantTier: isL2 ? 'edit_verify' : 'read_only',
            capabilities: isL2 ? ['read', 'edit', 'verify', 'card_receipt'] : ['read'],
            allowedProjects: isL2 ? [...activeMode.dispatchGrant.allowedProjects] : [],
            allowedBranch: null,
            issuedBy: 'loop_policy',
            reason: null,
            expiresAt: activeMode.expiresAt ?? null,
          }
        }
        const combo = desk.activeSessionId ? sessionComboGrants.get(desk.activeSessionId) : null
        if (combo && (!combo.expiresAt || combo.expiresAt > Date.now())) {
          return combo
        }
        if (combo && desk.activeSessionId) sessionComboGrants.delete(desk.activeSessionId)
        return null
      })(),
    }
  }

  const computeDeskViewSignature = (desk, boardState, runtimeSnap, allDispatches, { includeWiki = true, hostSchedules = null } = {}) => {
    const deskDispatches = Array.isArray(allDispatches)
      ? allDispatches.filter(d => d && d.deskId === desk.id)
      : []
    const sessionIds = new Set()
    if (desk.activeSessionId) sessionIds.add(desk.activeSessionId)
    for (const d of deskDispatches) {
      if (d.sessionId) sessionIds.add(d.sessionId)
    }
    const boardTasks = Array.isArray(boardState?.tasks)
      ? boardState.tasks
          .filter(t => taskBelongsToDesk(t, desk, cosRt.registry))
          .map(t => {
            if (Array.isArray(t.sessionIds)) {
              for (const sid of t.sessionIds) if (sid) sessionIds.add(sid)
            }
            if (t.primarySessionId) sessionIds.add(t.primarySessionId)
            return [t.id, t.rev ?? 0, t.statusId ?? '', t.updatedAt ?? 0, t.title ?? '', t.priority ?? '', (t.sessionIds ?? []).join(',')]
          })
      : []
    const boardStages = Array.isArray(boardState?.stages)
      ? boardState.stages.map(s => [s.id, s.category, s.name, s.position ?? 0])
      : []
    const rtSessions = runtimeSnap?.sessions && typeof runtimeSnap.sessions === 'object' ? runtimeSnap.sessions : {}
    const deskRt = {}
    for (const sid of [...sessionIds].toSorted()) {
      if (rtSessions[sid]) deskRt[sid] = rtSessions[sid]
    }
    const acpSig = [...sessionIds]
      .toSorted()
      .map(sid => {
        const m = activeAcpInteractionsBySession.get(sid)
        return m && m.size > 0 ? `${sid}:${[...m.keys()].toSorted().join(',')}` : ''
      })
      .filter(Boolean)
      .join(';')
    const schedSig = Array.isArray(hostSchedules)
      ? hostSchedules
          .filter(s => s && (s.deskId === desk.id || (Array.isArray(desk.loops) && desk.loops.some(l => l.scheduleId === s.id))))
          .map(s => [s.id, s.active, s.cron, s.nextRunAt ?? 0, s.updatedAt ?? 0])
      : []
    const activeMode = desk.activeSessionId ? getActiveTurnMode(desk.activeSessionId) : null
    const combo = desk.activeSessionId ? sessionComboGrants.get(desk.activeSessionId) : null
    const stallSnap = cosRt.stallMonitor ? cosRt.stallMonitor.getSnapshot() : null
    const deskStall = stallSnap && typeof stallSnap === 'object'
      ? Object.fromEntries([...sessionIds].filter(sid => stallSnap[sid]).map(sid => [sid, stallSnap[sid]]))
      : null
    return shortHash(JSON.stringify([
      desk,
      store.getDeskRevision ? store.getDeskRevision(desk.id) : store.getRevisions().stateRev,
      deskMetaRevs.get(desk.id) ?? 0,
      includeWiki ? 1 : 0,
      consecutiveAutoRelaysByDesk.get(desk.id) ?? 0,
      lastAutoRelayAtByDesk.get(desk.id) ?? 0,
      lastQuietAtByDesk.get(desk.id) ?? 0,
      autoRelayTimersByDesk.has(desk.id) ? 1 : 0,
      activeMode ? [activeMode.mode, activeMode.loopMode ?? '', Boolean(activeMode.dispatchGrant), activeMode.expiresAt ?? 0] : null,
      combo ? [combo.grantTier ?? '', combo.expiresAt ?? 0] : null,
      deskDispatches.map(d => [d.dispatchId, d.taskId, d.sessionId, d.settledAt ?? 0, d.status ?? '', d.updatedAt ?? d.createdAt ?? 0]),
      boardTasks,
      boardStages,
      deskRt,
      Array.isArray(runtimeSnap?.idleTasks) ? runtimeSnap.idleTasks : null,
      Array.isArray(runtimeSnap?.dueRoutines) ? runtimeSnap.dueRoutines : null,
      acpSig,
      schedSig,
      deskStall,
      cosRt.extensions?.getGithubOverviewsCacheAt?.() ?? 0,
    ]))
  }

  const getOrBuildDeskView = async (desk, boardState, runtimeSnap, allDispatches, { includeWiki = true, hostSchedules = null, force = false } = {}) => {
    const sig = computeDeskViewSignature(desk, boardState, runtimeSnap, allDispatches, { includeWiki, hostSchedules })
    const cached = deskViewCache.get(desk.id)
    if (!force && cached && cached.sig === sig && cached.includeWiki === includeWiki) {
      return cached.view
    }
    const view = await buildDeskView(desk, boardState, runtimeSnap, allDispatches, { includeWiki, hostSchedules })
    const postSig = computeDeskViewSignature(desk, boardState, runtimeSnap, allDispatches, { includeWiki, hostSchedules })
    deskViewCache.set(desk.id, { sig: postSig, includeWiki, view })
    return view
  }

  const computeDispatchedSessionsMap = (allDispatches, validDeskIds) => {
    const dispatchedSessions = {}
    if (Array.isArray(allDispatches) && allDispatches.length > 0) {
      const rankedDispatches = allDispatches
        .filter(r => r && typeof r.sessionId === 'string' && r.sessionId && typeof r.deskId === 'string' && validDeskIds.has(r.deskId))
        .toSorted((a, b) => {
          const aActive = !(a.settledAt && a.settledAt > 0)
          const bActive = !(b.settledAt && b.settledAt > 0)
          if (aActive !== bActive) return aActive ? -1 : 1
          const aTs = typeof a.createdAt === 'number' ? a.createdAt : 0
          const bTs = typeof b.createdAt === 'number' ? b.createdAt : 0
          return bTs - aTs
        })
      let count = 0
      for (const rec of rankedDispatches) {
        if (Object.prototype.hasOwnProperty.call(dispatchedSessions, rec.sessionId)) continue
        if (count >= MAX_DISPATCHED_SESSION_MAP) break
        dispatchedSessions[rec.sessionId] = rec.deskId
        count += 1
      }
    }
    return dispatchedSessions
  }

  const computeStateFingerprint = async (selectedDeskId = null) => {
    await ensureReady()
    const tb = getTaskBoard()
    const [runtimeSnap, rulesMeta, routerMode] = await Promise.all([
      tb ? tb.getRuntimeSnapshot().catch(() => null) : Promise.resolve(null),
      store.getSharedRulesMeta(),
      getEventRouterMode(),
    ])
    const githubCacheAt = cosRt.extensions?.getGithubOverviewsCacheAt?.() ?? 0
    const revs = store.getRevisions()
    const normDeskId = selectedDeskId || cosRt.registry.defaultDeskId
    const rtDigest = runtimeSnap
      ? shortHash(JSON.stringify([
        runtimeSnap.rev ?? 0,
        runtimeSnap.sessions ?? null,
        runtimeSnap.idleTasks ?? null,
        runtimeSnap.dueRoutines ?? null,
      ]))
      : 'none'
    const acpEnginesSnap = getAvailableEnginesSnapshot()
    const acpSig = [
      acpEnginesSnap.acpAvailable ? 1 : 0,
      acpEnginesSnap.acpProviders.map(p => `${p.id}:${p.defaultMode ?? ''}:${p.steering ? 1 : 0}`).join(','),
      [...activeAcpInteractionsBySession.entries()]
        .map(([sid, m]) => `${sid}:${[...m.keys()].toSorted().join(',')}`)
        .toSorted()
        .join(';'),
    ].join('#')
    const raw = [
      tb ? 1 : 0,
      normDeskId,
      cosRt.registry.updatedAt ?? 0,
      revs.stateRev,
      revs.registryRev,
      revs.inboxRev,
      revs.dispatchesRev,
      revs.wikiRev,
      revs.chainsRev ?? 0,
      rulesMeta.exists ? `${rulesMeta.mtimeMs}:${rulesMeta.size}` : '0',
      cosRt.runtimeMetaRev,
      rtDigest,
      routerMode,
      githubCacheAt,
      acpSig,
    ].join('|')
    return { etag: `"cos-${shortHash(raw)}"`, tb, runtimeSnap }
  }

  const extractSummaryFields = full => ({
    boardConnected: Boolean(full.boardConnected),
    registry: full.registry,
    defaultDeskId: full.defaultDeskId,
    fleet: full.fleet,
    templates: full.templates,
    executionTargets: full.executionTargets,
    availableEngines: full.availableEngines,
    githubBridge: full.githubBridge,
    webhookConfig: full.webhookConfig,
    totalOwnerAlertCount: full.totalOwnerAlertCount,
    allBoardProjects: full.allBoardProjects,
    allBoardStages: full.allBoardStages,
    projectClaimMap: full.projectClaimMap,
    dispatchedSessions: full.dispatchedSessions,
    sharedRulesPath: full.sharedRulesPath,
    routerMode: full.routerMode ?? 'normal',
    revision: full.revision ?? projectionRev,
  })

  const buildFullState = async (selectedDeskId = null, preloaded = null) => {
    await ensureReady()
    const tb = preloaded ? preloaded.tb : getTaskBoard()
    const sched = ctx.get?.('schedule')
    const [boardState, runtimeSnap, allDispatches, rules, hostSchedules, routerMode] = await Promise.all([
      tb ? tb.getState().catch(() => null) : Promise.resolve(null),
      preloaded && 'runtimeSnap' in preloaded
        ? Promise.resolve(preloaded.runtimeSnap)
        : (tb ? tb.getRuntimeSnapshot().catch(() => null) : Promise.resolve(null)),
      store.getAllDispatches(cosRt.registry),
      store.readSharedRules(),
      sched ? cosRt.listHostSchedules(sched) : Promise.resolve([]),
      getEventRouterMode(),
    ])
    cosRt.sharedRulesCache = rules
    const validDeskIdSet = new Set(cosRt.registry.desks.map(d => d.id))
    for (const cachedId of deskViewCache.keys()) {
      if (!validDeskIdSet.has(cachedId)) deskViewCache.delete(cachedId)
    }
    const deskViews = await Promise.all(
      cosRt.registry.desks.map(d => getOrBuildDeskView(d, boardState, runtimeSnap, allDispatches, { hostSchedules })),
    )
    const mail = deskViews.flatMap(view => view.inbox.filter(e => e.kind === 'desk_mail' && e.refs && !e.refDisplays))
    if (mail.length) {
      const senders = new Map(cosRt.registry.desks.map(d => [d.id, d]))
      const indexes = await cosRt.readDisplaySources(
        mail.flatMap(e => cosRt.artifactActions(e.refs)),
        mail.map(e => senders.get(e.fromDeskId)).filter(Boolean),
        { board: boardState, runtime: runtimeSnap, dispatches: allDispatches },
      )
      for (const entry of mail) {
        const sender = senders.get(entry.fromDeskId)
        if (sender) entry.refDisplays = cosRt.mailDisplays(entry.refs, sender, indexes.get(sender.id))
      }
    }
    const totalOwnerAlertCount = deskViews.reduce(
      (acc, v) => acc + (v.desk.paused ? 0 : v.ownerAlertCount),
      0,
    )
    const allBoardProjects = (boardState?.projects ?? []).map(p => ({
      id: p.id,
      key: p.key,
      name: p.name,
      cwd: p.cwd ?? null,
      color: p.color ?? null,
    }))
    const allBoardStages = (boardState?.stages ?? []).map(s => ({
      id: s.id,
      projectId: s.projectId ?? null,
      name: s.name,
      category: s.category,
      color: s.color ?? null,
      position: Number(s.position) || 0,
    }))
    const projectClaimMap = {}
    const validDeskIds = new Set()
    for (const d of cosRt.registry.desks) {
      validDeskIds.add(d.id)
      if (d.scope === 'projects') {
        for (const pid of d.projectIds) {
          if (pid === DEFAULT_PROJECT_ID) continue
          projectClaimMap[pid] = { deskId: d.id, deskName: d.name, deskColor: d.color }
        }
      } else if (d.scope === 'standalone' && d.defaultProjectId && d.defaultProjectId !== DEFAULT_PROJECT_ID) {
        projectClaimMap[d.defaultProjectId] = { deskId: d.id, deskName: d.name, deskColor: d.color }
      }
    }
    const dispatchedSessions = computeDispatchedSessionsMap(allDispatches, validDeskIds)
    const picked = (selectedDeskId && deskViews.find(v => v.desk.id === selectedDeskId))
      ?? deskViews.find(v => v.desk.id === cosRt.registry.defaultDeskId)
      ?? deskViews[0]
    const [executionTargets, templates, webhookConfig] = cosRt.extensions
      ? await Promise.all([
          cosRt.extensions.getExecutionTargetsCatalog().catch(() => []),
          cosRt.extensions.listAllTemplates().catch(() => []),
          cosRt.extensions.getWebhookConfig().catch(() => ({ enabled: false, updatedAt: null })),
        ])
      : [[], [], { enabled: false, updatedAt: null }]
    const fleet = cosRt.extensions ? cosRt.extensions.buildFleetSummary(deskViews) : []
    const availableEngines = getAvailableEnginesSnapshot()
    const githubBridge = getGithubCapabilitiesSnapshot()
    return {
      boardConnected: Boolean(tb),
      registry: cosRt.registry,
      defaultDeskId: cosRt.registry.defaultDeskId,
      desks: deskViews,
      fleet,
      templates,
      executionTargets,
      availableEngines,
      githubBridge,
      webhookConfig,
      totalOwnerAlertCount,
      allBoardProjects,
      allBoardStages,
      projectClaimMap,
      dispatchedSessions,
      sharedRulesPath: store.sharedRulesPath,
      routerMode,
      revision: projectionRev,
      ...picked,
    }
  }

  const buildSummaryState = async () => {
    const full = await buildFullState(null)
    return {
      ...extractSummaryFields(full),
      desks: full.desks.map(v => ({
        desk: v.desk,
        ownerAlertCount: v.ownerAlertCount,
        runningCount: v.buckets?.running?.length ?? 0,
        blockedCount: v.buckets?.needsAttention?.length ?? 0,
        activeChainCount: Array.isArray(v.chains) ? v.chains.filter(c => c.lifecycle === 'active' || (c.status === 'active' && c.lifecycle !== 'ended')).length : 0,
      })),
    }
  }

  const buildDeskDetail = async (deskId, { includeWiki = true, force = false } = {}) => {
    await ensureReady()
    const desk = cosRt.registry.desks.find(d => d.id === deskId)
    if (!desk) throw new CosHttpError(`Desk "${deskId}" not found`, 404, 'desk_not_found')
    const tb = getTaskBoard()
    const sched = ctx.get?.('schedule')
    const [boardState, runtimeSnap, deskDispatches, hostSchedules, routerMode] = await Promise.all([
      tb ? tb.getState().catch(() => null) : Promise.resolve(null),
      tb ? tb.getRuntimeSnapshot().catch(() => null) : Promise.resolve(null),
      store.getDispatches(desk.id),
      sched ? cosRt.listHostSchedules(sched) : Promise.resolve([]),
      getEventRouterMode(),
    ])
    const view = await getOrBuildDeskView(desk, boardState, runtimeSnap, deskDispatches, {
      includeWiki,
      hostSchedules,
      force,
    })
    return {
      ok: true,
      deskId: desk.id,
      desk: view,
      routerMode,
      revision: projectionRev,
    }
  }

  const flushSseUpdates = async () => {
    if (cosRt.closed || sseClients.size === 0 || sseFlushRunning) return
    sseFlushRunning = true
    try {
      while (!cosRt.closed && sseClients.size > 0 && (dirtySseGlobal || dirtySseRouterMode || dirtySseDesks.size > 0)) {
        const isGlobal = dirtySseGlobal
        const routerChanged = dirtySseRouterMode
        const targetDeskIds = [...dirtySseDesks]
        dirtySseGlobal = false
        dirtySseRouterMode = false
        dirtySseDesks.clear()
        projectionRev += 1
        const rev = projectionRev

        if (!isGlobal && targetDeskIds.length === 0 && routerChanged) {
          const routerMode = await getEventRouterMode()
          const payload = { type: 'router_mode', revision: rev, routerMode }
          for (const res of [...sseClients.keys()]) {
            if (!writeSseEvent(res, 'router_mode', payload)) removeSseClient(res)
          }
          continue
        }

        if (!isGlobal && targetDeskIds.length > 0) {
          await ensureReady()
          const tb = getTaskBoard()
          const sched = ctx.get?.('schedule')
          const [boardState, runtimeSnap, allDispatches, hostSchedules, routerMode] = await Promise.all([
            tb ? tb.getState().catch(() => null) : Promise.resolve(null),
            tb ? tb.getRuntimeSnapshot().catch(() => null) : Promise.resolve(null),
            store.getAllDispatches(cosRt.registry),
            sched ? cosRt.listHostSchedules(sched) : Promise.resolve([]),
            getEventRouterMode(),
          ])
          const updatedById = new Map()
          for (const tid of targetDeskIds) {
            const deskObj = cosRt.registry.desks.find(d => d.id === tid)
            if (!deskObj) continue
            const view = await getOrBuildDeskView(deskObj, boardState, runtimeSnap, allDispatches, { hostSchedules })
            updatedById.set(deskObj.id, view)
          }
          if (updatedById.size === 0 && !routerChanged) continue
          const allKnownViews = cosRt.registry.desks
            .map(d => updatedById.get(d.id) ?? deskViewCache.get(d.id)?.view ?? null)
            .filter(Boolean)
          const totalOwnerAlertCount = allKnownViews.reduce(
            (acc, v) => acc + (v.desk.paused ? 0 : (Number(v.ownerAlertCount) || 0)),
            0,
          )
          const fleet = cosRt.extensions && allKnownViews.length > 0
            ? cosRt.extensions.buildFleetSummary(allKnownViews)
            : []
          const validDeskIds = new Set(cosRt.registry.desks.map(d => d.id))
          const dispatchedSessions = computeDispatchedSessionsMap(allDispatches, validDeskIds)
          const lightSummary = {
            totalOwnerAlertCount,
            fleet,
            dispatchedSessions,
            routerMode,
            revision: rev,
          }
          for (const [res, meta] of [...sseClients.entries()]) {
            if (meta.deskId) {
              const matched = updatedById.get(meta.deskId)
              if (matched) {
                const payload = {
                  type: 'desk_patch',
                  revision: rev,
                  deskId: meta.deskId,
                  desk: matched,
                  summary: lightSummary,
                  routerMode,
                }
                if (!writeSseEvent(res, 'patch', payload)) removeSseClient(res)
              } else if (routerChanged) {
                if (!writeSseEvent(res, 'router_mode', { type: 'router_mode', revision: rev, routerMode })) {
                  removeSseClient(res)
                }
              }
            } else {
              const payload = {
                type: 'desk_patch',
                revision: rev,
                deskIds: [...updatedById.keys()],
                desks: Object.fromEntries(updatedById),
                summary: lightSummary,
                routerMode,
              }
              if (!writeSseEvent(res, 'patch', payload)) removeSseClient(res)
            }
          }
          continue
        }

        const full = await buildFullState(null)
        const summary = extractSummaryFields(full)
        for (const [res, meta] of [...sseClients.entries()]) {
          if (meta.deskId) {
            const deskView = full.desks.find(v => v.desk.id === meta.deskId) ?? null
            const payload = {
              type: 'snapshot',
              revision: rev,
              deskId: meta.deskId,
              desk: deskView,
              summary,
              routerMode: full.routerMode,
            }
            if (!writeSseEvent(res, 'snapshot', payload)) removeSseClient(res)
          } else {
            const payload = {
              type: 'snapshot',
              revision: rev,
              ...full,
            }
            if (!writeSseEvent(res, 'snapshot', payload)) removeSseClient(res)
          }
        }
      }
    } catch (err) {
      ctx.logger?.warn?.(`chief-of-staff: SSE projection flush failed: ${err?.message ?? err}`)
    } finally {
      sseFlushRunning = false
    }
  }

  const registerSseClient = async (res, { deskId = null } = {}) => {
    await ensureReady()
    const cleanDeskId = typeof deskId === 'string' && deskId.trim() ? deskId.trim() : null
    if (cleanDeskId && !cosRt.registry.desks.some(d => d.id === cleanDeskId)) {
      throw new CosHttpError(`Desk "${cleanDeskId}" not found`, 404, 'desk_not_found')
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 2000\n')
    const heartbeat = setInterval(() => {
      if (res.destroyed || res.writableEnded) {
        removeSseClient(res)
        return
      }
      try { res.write(': heartbeat\n\n') } catch { removeSseClient(res) }
    }, 25_000)
    heartbeat.unref?.()
    sseClients.set(res, { deskId: cleanDeskId, heartbeat })
    res.on?.('close', () => removeSseClient(res))

    try {
      if (cleanDeskId) {
        const detail = await buildDeskDetail(cleanDeskId, { includeWiki: true })
        const payload = {
          type: 'snapshot',
          revision: projectionRev,
          deskId: cleanDeskId,
          desk: detail.desk,
          routerMode: detail.routerMode,
          defaultDeskId: cosRt.registry.defaultDeskId,
        }
        if (!writeSseEvent(res, 'snapshot', payload)) removeSseClient(res)
      } else {
        const full = await buildFullState(null)
        const payload = {
          type: 'snapshot',
          revision: projectionRev,
          ...full,
        }
        if (!writeSseEvent(res, 'snapshot', payload)) removeSseClient(res)
      }
    } catch {
      removeSseClient(res)
    }
  }

  const closeSseStreams = () => {
    unsubStoreChanges()
    if (sseFlushTimer) {
      clearTimeout(sseFlushTimer)
      sseFlushTimer = null
    }
    dirtySseDesks.clear()
    dirtySseGlobal = false
    dirtySseRouterMode = false
    for (const [res, meta] of [...sseClients.entries()]) {
      clearInterval(meta.heartbeat)
      try { res.end() } catch {}
    }
    sseClients.clear()
    deskViewCache.clear()
  }

  const buildOverviewForDesk = async (deskId, { includeWiki = true } = {}) => {
    await ensureReady()
    const desk = findDeskById(cosRt.registry, deskId)
    const tb = getTaskBoard()
    const sched = ctx.get?.('schedule')
    const [boardState, runtimeSnap, allDispatches, rules, hostSchedules] = await Promise.all([
      tb ? tb.getState().catch(() => null) : Promise.resolve(null),
      tb ? tb.getRuntimeSnapshot().catch(() => null) : Promise.resolve(null),
      store.getAllDispatches(cosRt.registry),
      includeWiki ? store.readSharedRules() : Promise.resolve(null),
      sched ? cosRt.listHostSchedules(sched) : Promise.resolve([]),
    ])
    if (includeWiki && typeof rules === 'string') cosRt.sharedRulesCache = rules
    const view = await buildDeskView(desk, boardState, runtimeSnap, allDispatches, { includeWiki, hostSchedules })
    const archivedSet = new Set(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? [])
    const peers = cosRt.registry.desks
      .filter(d => d.id !== desk.id)
      .map(d => ({
        id: d.id,
        name: d.name,
        scope: d.scope,
        paused: d.paused === true,
        active: Boolean(d.activeSessionId && !archivedSet.has(d.activeSessionId)),
      }))
    return {
      boardConnected: Boolean(tb),
      schedulesAvailable: Boolean(sched),
      availableEngines: getAvailableEnginesSnapshot(),
      githubBridge: getGithubCapabilitiesSnapshot(),
      peers,
      ...view,
    }
  }

  Object.assign(cosRt, {
    augmentRuntimeSnapshotWithAcp,
    buildDeskDetail,
    buildFullState,
    buildOverviewForDesk,
    buildSummaryState,
    bumpRuntimeMetaRev,
    cancelPendingConsultTurn,
    canonicalizeNearestPath,
    clearDeskAutoRelayTimer,
    clearAllCosToolRestrictions,
    clearDeskRunDispatchCounts,
    clearSessionRunDispatchCounts,
    closeSseStreams,
    completedTurns,
    computeStateFingerprint,
    consumePendingTurnMode,
    cosSeatHiddenToolRestrictions,
    cosToolRestrictions,
    deskRebuildCounts,
    deskViewCache,
    dispatchFor,
    ensureReady,
    extractLastWorkspaceRootCwd,
    finalizeConsultSession,
    findActiveTitleDuplicate,
    flushSseUpdates,
    getAcpWorkbenchBridge,
    getActiveTurnMode,
    getArtifactsBridge,
    getEventRouterBridge,
    getEventRouterMode,
    getGithubCapabilitiesSnapshot,
    getGithubPanelBridge,
    getOrBuildDeskView,
    getTaskBoard,
    hasAcpPendingBackgroundWork,
    hasActiveAcpInteraction,
    isActiveDispatchRecord,
    isSessionAlive,
    isWorkerRunning,
    markConsultSettled,
    notifyCosChange,
    pruneNewTaskIdempotencyCache,
    pruneRunDispatchCounts,
    readLiveSessionCwd,
    readSessionCreatedWorktree,
    refreshTrackedWorkersIfStale,
    registerPendingConsultTurn,
    registerPendingTurnMode,
    registerSseClient,
    releaseCosToolRestriction,
    resolveBoardTask,
    resolveTargetDesk,
    safeSessionSegment,
    setActiveTurnMode,
    sseClients,
    syncCosToolScopeForAgent,
    syncCosToolScopes,
    trackSeenEvent,
    turnStarts,
    visibleWorkerInbox,
    withDeskGuardrailLock,
    withWorktreeCreateLock,
    workerTurnKey,
    startReady,
  })
}
