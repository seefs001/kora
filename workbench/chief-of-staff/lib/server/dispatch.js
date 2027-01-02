import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { access, mkdir, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { promisify } from 'node:util'
import {
  detectWritePathsConflict,
  normalizeCapabilityLease,
  normalizeLeaseBudget,
} from '../../../_shared/orchestration-contract.js'
import { extractRecentOwnerMessages, judgeComboGrantAuthorization } from '../decision-model.js'
import { setBoundedMap } from '../session-lifecycle.js'
import {
  AUTO_DONE_POLICIES,
  buildUpstreamChainReceiptsBlock,
  buildWorkerKickoff,
  capabilitiesForGrantTier,
  CHAIN_DEFAULT_TTL_MS,
  CHAIN_INACTIVE_OVERLAP_THRESHOLD,
  CHAIN_MAX_TTL_MS,
  computeEffectiveL2DispatchCap,
  computeTaskSetOverlap,
  DEFAULT_PROJECT_ID,
  getTaskDependencyInfo,
  isAcpBypassModeId,
  isChainSettledOnBoard,
  matchesAllowedProject,
  MAX_ACP_MODE_LEN,
  MAX_ENGINE_LEN,
  normalizeAcpModeId,
  normalizeChainGrant,
  normalizeDispatchDefaults,
  normalizeEngineRef,
  normalizeModelSelection,
  normalizeSkillList,
  parseDispatchGrantTier,
  parseDispatchSkills,
  parseWorkerTier,
  prependSkillsToPrompt,
  recommendWorkerTier,
  resolveBoardProjectByRef,
  resolveEffectiveGrantTier,
  resolveWorkerModelSelection,
  sanitizeDispatchGrant,
  sanitizeDisplay,
  taskBelongsToDesk,
  TURN_MODE_TTL_MS,
  validateChainGrantSpec,
} from '../state.js'
import {
  cleanOptStr,
  CosHttpError,
  dispatchPaths,
  hashTitleKey,
  isAcpProvider,
  MAX_SESSION_CACHE,
  NEW_TASK_IDEMPOTENCY_TTL_MS,
  parseDispatchIntentOrThrow,
  parseModelSelectionInput,
  probeWorkerGitFact,
  PROMPT_TIMEOUT_MS,
  ROLES_BRIDGE_KEY,
  WATCH_VALUES,
} from './parsers.js'
import { prepareDaemonDispatch, removeRemoteWorktree, signExecutionPolicyEnvelope } from './remote-daemon.js'

const execFileAsync = promisify(execFile)

const PENDING_DISPATCH_UNKNOWN_TTL_MS = 10 * 60 * 1000

function staticWritePathPrefixes(rawPath) {
  if (typeof rawPath !== 'string') return []
  const cleaned = rawPath.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!cleaned || cleaned === '.' || cleaned === '*' || cleaned === '**') return []
  const parts = cleaned.split('/').filter(Boolean)
  const staticParts = []
  for (const part of parts) {
    if (/[*?[\]{}]/.test(part)) break
    staticParts.push(part)
  }
  const prefixes = []
  for (let len = staticParts.length; len >= 1; len -= 1) {
    prefixes.push(staticParts.slice(0, len).join('/'))
  }
  return prefixes
}

export function collectFallbackRepoCandidates({
  boardState = null,
  targetDesk = null,
  writePaths = [],
  explicitCwd = null,
  briefText = '',
} = {}) {
  const candidates = []
  const seen = new Set()
  const exclude = typeof explicitCwd === 'string' && explicitCwd.trim() && isAbsolute(explicitCwd)
    ? resolvePath(explicitCwd)
    : null
  const push = dir => {
    if (typeof dir !== 'string' || !dir.trim() || !isAbsolute(dir)) return
    const resolved = resolvePath(dir)
    if ((exclude && resolved === exclude) || seen.has(resolved) || !existsSync(resolved)) return
    seen.add(resolved)
    candidates.push(resolved)
  }

  const projects = Array.isArray(boardState?.projects) ? boardState.projects : []
  const deskProjectIds = new Set([
    ...(Array.isArray(targetDesk?.projectIds) ? targetDesk.projectIds : []),
    ...(targetDesk?.defaultProjectId ? [targetDesk.defaultProjectId] : []),
  ])
  const relWritePaths = []
  const absWritePaths = []
  for (const wp of Array.isArray(writePaths) ? writePaths : []) {
    if (typeof wp !== 'string' || !wp.trim()) continue
    if (isAbsolute(wp.trim())) absWritePaths.push(wp.trim())
    else relWritePaths.push(wp.trim())
  }

  // 1. Registered projects matching writePaths static prefixes (desk-scoped first, then all projects)
  const orderedProjects = [
    ...projects.filter(p => p?.id && deskProjectIds.has(p.id)),
    ...projects.filter(p => !p?.id || !deskProjectIds.has(p.id)),
  ]
  if (relWritePaths.length > 0) {
    for (const proj of orderedProjects) {
      if (!proj?.cwd || !isAbsolute(proj.cwd) || !existsSync(proj.cwd)) continue
      const matched = relWritePaths.some(wp =>
        staticWritePathPrefixes(wp).some(prefix => existsSync(join(proj.cwd, prefix))),
      )
      if (matched) push(proj.cwd)
    }
  }

  // 2. Absolute writePaths (nearest existing parent directory)
  for (const wp of absWritePaths) {
    let cur = wp.replace(/\/[*?[\]{}].*$/, '')
    for (let depth = 0; depth < 6 && cur && cur !== '/'; depth += 1) {
      if (existsSync(cur)) {
        push(cur)
        break
      }
      cur = dirname(cur)
    }
  }

  // 3. Registered project cwds explicitly referenced in task brief/description
  if (typeof briefText === 'string' && briefText.trim()) {
    for (const proj of orderedProjects) {
      if (!proj?.cwd || !isAbsolute(proj.cwd)) continue
      if (briefText.includes(proj.cwd)) push(proj.cwd)
    }
  }

  // 4. Desk defaultProjectId cwd, then other desk-scoped project cwds
  if (targetDesk?.defaultProjectId) {
    const defProj = projects.find(p => p?.id === targetDesk.defaultProjectId)
    if (defProj?.cwd) push(defProj.cwd)
  }
  for (const proj of projects) {
    if (proj?.id && deskProjectIds.has(proj.id) && proj.cwd) push(proj.cwd)
  }

  return candidates
}

function sessionHasDispatchEvent(events, dispatchId) {
  if (!Array.isArray(events) || !dispatchId) return false
  const marker = `"dispatchId":"${dispatchId}"`
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    if (ev.type !== 'user/message') continue
    const data = ev.data ?? ev
    const rpcId = data?.source?.rpcId ?? data?.source?.requestId ?? data?.requestId ?? ev.requestId ?? null
    if (rpcId === dispatchId) return true
    const blocks = Array.isArray(data?.content) ? data.content : []
    for (const blk of blocks) {
      const text = typeof blk === 'string' ? blk : (typeof blk?.text === 'string' ? blk.text : '')
      if (text && text.includes(marker)) return true
    }
  }
  return false
}

export function registerCosDispatch(cosRt) {
  const {
    ctx,
    inFlightDispatches,
    store,
    recentNewTaskDispatches,
    inFlightDispatchCountByDesk,
    runDispatchCounts,
    trackedWorkersBySession,
    sessionComboGrants,
  } = cosRt
  const activeDispatchIds = new Set()

  const reconcilePendingEntry = async ({ entry }) => {
    if (!entry || typeof entry !== 'object') return { outcome: 'not_sent' }
    if (entry.dispatchId && activeDispatchIds.has(entry.dispatchId)) {
      return { outcome: 'in_flight' }
    }
    const sid = typeof entry.sessionId === 'string' && entry.sessionId.trim() ? entry.sessionId.trim() : null
    if (!sid) {
      return { outcome: 'not_sent' }
    }
    const liveAgent = ctx.get?.('agents')?.get?.(sid) ?? null
    const liveSess = liveAgent?.session ?? ctx.get?.('sessions')?.get?.(sid) ?? null
    let events = null
    let sessionMissing = false
    if (typeof liveSess?.snapshotEvents === 'function') {
      try {
        const snap = liveSess.snapshotEvents()
        if (Array.isArray(snap)) events = snap
      } catch {}
    }
    if (!Array.isArray(events)) {
      const sq = ctx.get?.('sessionQuery')
      if (typeof sq?.readSession === 'function') {
        try {
          const snap = await sq.readSession(sid)
          if (Array.isArray(snap?.events)) events = snap.events
          else if (snap === null || snap?.notFound === true) sessionMissing = true
        } catch {}
      }
    }
    if (Array.isArray(events)) {
      if (sessionHasDispatchEvent(events, entry.dispatchId)) {
        return { outcome: 'landed' }
      }
      if (liveAgent?.status === 'running') {
        return { outcome: 'unknown' }
      }
      return { outcome: 'not_sent' }
    }
    if (sessionMissing) {
      return { outcome: 'not_sent' }
    }
    const createdAt = Number.isFinite(entry.createdAt) ? entry.createdAt : 0
    if (createdAt > 0 && Date.now() - createdAt >= PENDING_DISPATCH_UNKNOWN_TTL_MS) {
      return { outcome: 'not_sent' }
    }
    return { outcome: 'unknown' }
  }

  store.setPendingReconciler?.(reconcilePendingEntry)

  const registeredOfflineBoards = new WeakSet()
  const offlineExecutorDisposers = new Set()

  const executeQueuedCosDispatch = async (queuedOpts = {}) => {
    await cosRt.ensureReady()
    const embeddedIntent = queuedOpts?.cosDispatchIntent && typeof queuedOpts.cosDispatchIntent === 'object'
      ? queuedOpts.cosDispatchIntent
      : null
    const deskId = cleanOptStr(queuedOpts.deskId ?? embeddedIntent?.deskId, 128) || cosRt.registry?.defaultDeskId
    const persisted = typeof store.findOfflineDispatch === 'function'
      ? await store.findOfflineDispatch(deskId, {
          queueId: queuedOpts.queueId ?? null,
          taskId: queuedOpts.taskId ?? null,
        }).catch(() => null)
      : null
    const savedIntent = persisted?.intent && typeof persisted.intent === 'object'
      ? persisted.intent
      : embeddedIntent
    if (!savedIntent) {
      throw new CosHttpError('Missing persisted Chief of Staff offline dispatch intent', 409, 'offline_intent_missing', {
        deskId,
        taskId: queuedOpts.taskId ?? null,
        queueId: queuedOpts.queueId ?? null,
      })
    }
    const reentryOpts = { ...savedIntent }
    const savedCallerSessionId = typeof savedIntent.callerSessionId === 'string' && savedIntent.callerSessionId.trim()
      ? savedIntent.callerSessionId.trim()
      : null
    const savedOwnerInitiated = savedIntent.ownerInitiated === true
    delete reentryOpts.callerSessionId
    delete reentryOpts.ownerInitiated
    delete reentryOpts.queuedAt
    delete reentryOpts.preAuthorizedComboGrant
    reentryOpts.deskId = deskId
    reentryOpts.taskId = queuedOpts.taskId ?? savedIntent.taskId
    if (queuedOpts.targetMachineId) reentryOpts.targetMachineId = queuedOpts.targetMachineId
    reentryOpts.offlinePolicy = 'queue_until_online'
    const res = await dispatchTask(reentryOpts, savedCallerSessionId, {
      ownerInitiated: savedOwnerInitiated,
      fromOfflineQueue: true,
      offlineQueueId: queuedOpts.queueId ?? persisted?.queueId ?? null,
      preAuthorizedFromOfflineQueue: Boolean(persisted || savedIntent.preAuthorizedComboGrant),
    })
    if (res && res.queued !== true && typeof store.removeOfflineDispatch === 'function') {
      await store.removeOfflineDispatch(deskId, {
        queueId: queuedOpts.queueId ?? persisted?.queueId ?? null,
        taskId: reentryOpts.taskId,
      }).catch(err => cosRt.logAsyncError('remove-offline-dispatch', err))
    }
    return res
  }

  const ensureOfflineExecutorRegistered = tb => {
    if (!tb || typeof tb.registerOfflineDispatchExecutor !== 'function') return
    if (registeredOfflineBoards.has(tb)) return
    registeredOfflineBoards.add(tb)
    const unreg = tb.registerOfflineDispatchExecutor('chief-of-staff', executeQueuedCosDispatch)
    if (typeof unreg === 'function') offlineExecutorDisposers.add(unreg)
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of offlineExecutorDisposers) {
        try { dispose() } catch {}
      }
      offlineExecutorDisposers.clear()
    }, 'chief-of-staff: offline dispatch executor')
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['taskBoard'], scope => {
      ensureOfflineExecutorRegistered(scope.taskBoard)
    })
  }
  ensureOfflineExecutorRegistered(cosRt.getTaskBoard?.())

  const dispatchTask = async (rawOpts = {}, rawCallerSessionId = null, rawInternalOpts = {}) => {
    await cosRt.ensureReady()
    const tb = cosRt.getTaskBoard()
    if (!tb) throw new CosHttpError('dsh-task-board service is not active', 503, 'board_unavailable')
    ensureOfflineExecutorRegistered(tb)

    let opts = rawOpts ?? {}
    let callerSessionId = rawCallerSessionId
    let internalOpts = rawInternalOpts ?? {}
    if (opts.fromOfflineQueue === true && !internalOpts.fromOfflineQueue) {
      const preDesk = cosRt.resolveTargetDesk(opts, callerSessionId)
      const persisted = typeof store.findOfflineDispatch === 'function'
        ? await store.findOfflineDispatch(preDesk.id, {
            queueId: opts.queueId ?? null,
            taskId: opts.taskId ?? opts.task ?? null,
          }).catch(() => null)
        : null
      if (persisted?.intent && typeof persisted.intent === 'object') {
        const hydrated = { ...persisted.intent }
        const savedCallerSid = typeof hydrated.callerSessionId === 'string' && hydrated.callerSessionId.trim()
          ? hydrated.callerSessionId.trim()
          : callerSessionId
        const savedOwner = hydrated.ownerInitiated === true
        delete hydrated.callerSessionId
        delete hydrated.ownerInitiated
        delete hydrated.queuedAt
        delete hydrated.preAuthorizedComboGrant
        opts = {
          ...hydrated,
          deskId: preDesk.id,
          taskId: opts.taskId ?? hydrated.taskId,
          ...(opts.targetMachineId ? { targetMachineId: opts.targetMachineId } : {}),
          offlinePolicy: 'queue_until_online',
        }
        callerSessionId = savedCallerSid
        internalOpts = {
          ...internalOpts,
          ownerInitiated: savedOwner,
          fromOfflineQueue: true,
          offlineQueueId: opts.queueId ?? persisted.queueId ?? null,
          preAuthorizedFromOfflineQueue: true,
        }
      }
    }

    const targetDesk = cosRt.resolveTargetDesk(opts, callerSessionId)
    const activeChainGrant = internalOpts?.chainGrant && typeof internalOpts.chainGrant === 'object'
      ? normalizeChainGrant(internalOpts.chainGrant, targetDesk.id)
      : null
    let chainGuardResult = null
    if (activeChainGrant) {
      const chainTaskRef = typeof opts.taskId === 'string' && opts.taskId.trim()
        ? opts.taskId.trim()
        : (typeof opts.task === 'string' && opts.task.trim() ? opts.task.trim() : '')
      chainGuardResult = await cosRt.validateChainDispatchGuardrails({
        chain: activeChainGrant,
        taskId: chainTaskRef,
        targetDesk,
        allowAlreadyWriteAhead: internalOpts?.chainWriteAhead === true,
      })
      if (!chainGuardResult.ok) {
        throw new CosHttpError(chainGuardResult.message, chainGuardResult.status, chainGuardResult.code, chainGuardResult.extra)
      }
    }
    const callerMode = !internalOpts?.ownerInitiated && !internalOpts?.fromOfflineQueue && !activeChainGrant && callerSessionId
      ? cosRt.getActiveTurnMode(callerSessionId)
      : null
    if (callerMode?.mode === 'reply-only') {
      throw new CosHttpError(
        'REPLY_ONLY: This turn runs without tools; worker dispatch is blocked.',
        403,
        'reply_only_blocked',
      )
    }
    let activeGrant = null
    if (callerMode?.mode === 'auto-relay') {
      activeGrant = sanitizeDispatchGrant(callerMode.dispatchGrant, targetDesk.id)
      if (!activeGrant) {
        throw new CosHttpError(
          'AUTO_RELAY_READONLY: Background relay turns cannot dispatch workers without a valid L2 dispatch grant for this desk.',
          403,
          'auto_relay_readonly',
        )
      }
    } else if (callerMode?.mode === 'loop') {
      activeGrant = callerMode.loopMode === 'autonomy_l2'
        ? sanitizeDispatchGrant(callerMode.dispatchGrant, targetDesk.id)
        : null
      if (!activeGrant) {
        throw new CosHttpError(
          'LOOP_REPORT_ONLY: Scheduled loop runs in report_only mode (or lacks a valid L2 project whitelist); cos_dispatch is blocked.',
          403,
          'loop_report_only',
          { deskId: targetDesk.id, loopIds: callerMode.loopIds ?? [] },
        )
      }
    }
    const callerDepth = callerSessionId ? (tb.getDispatchMeta?.(callerSessionId)?.dispatchDepth ?? 0) : 0
    if (callerDepth >= targetDesk.maxDispatchDepth) {
      throw new CosHttpError(
        `nested_worker_depth_exceeded: depth ${callerDepth + 1} exceeds maxDispatchDepth ${targetDesk.maxDispatchDepth}`,
        403,
        'nested_worker_depth_exceeded',
      )
    }
    const nextDepth = callerDepth + 1
    const hasAbsPath = list => Array.isArray(list) && list.some(p => typeof p === 'string' && isAbsolute(p.trim()))
    let pathBaseCwd = null
    if (hasAbsPath(opts.readPaths) || hasAbsPath(opts.writePaths)) {
      if (typeof opts.cwd === 'string' && opts.cwd.trim()) {
        pathBaseCwd = opts.cwd.trim()
      } else {
        const pathBoardState = await tb.getState()
        const pathProjects = pathBoardState.projects ?? []
        const rawPathTaskRef = typeof opts.taskId === 'string' && opts.taskId.trim()
          ? opts.taskId.trim()
          : (typeof opts.task === 'string' && opts.task.trim() ? opts.task.trim() : '')
        const matchedPathTask = rawPathTaskRef ? cosRt.resolveBoardTask(pathBoardState, rawPathTaskRef) : null
        const pathProjectRef = opts.projectId ?? opts.project ?? targetDesk.defaultProjectId
        const emptyPathMap = new Map()
        const pathProject = matchedPathTask
          ? pathProjects.find(p => p.id === matchedPathTask.task.projectId)
          : pathProjectRef
            ? resolveBoardProjectByRef(pathProjects, pathProjectRef)
            : (pathProjects.find(p => p.id === DEFAULT_PROJECT_ID && taskBelongsToDesk(targetDesk, cosRt.registry, { projectId: p.id }, emptyPathMap))
              ?? pathProjects.find(p => taskBelongsToDesk(targetDesk, cosRt.registry, { projectId: p.id }, emptyPathMap))
              ?? pathProjects[0])
        pathBaseCwd = pathProject?.cwd || targetDesk.cwd || null
      }
    }
    const normOpts = parseDispatchIntentOrThrow(opts, {
      source: internalOpts?.source || 'dispatch',
      requireTarget: false,
      pathBaseCwd,
    })
    opts = { ...opts, ...normOpts }
    const dispatchSkills = normOpts.skills === undefined
      ? normalizeSkillList(targetDesk.skillsHint)
      : normOpts.skills
    const parsedWorkerTier = { ok: true, workerTier: normOpts.workerTier ?? null }
    const explicitModelSelection = normOpts.modelSelection ?? null
    const explicitEngine = normOpts.engine ?? null
    const explicitAcpModeId = normOpts.acpModeId ?? null
    const readPaths = normOpts.readPaths
    const writePaths = normOpts.writePaths
    const parsedGrantTier = { ok: true, grantTier: normOpts.grantTier ?? null }
    const effectiveGrantTier = resolveEffectiveGrantTier({
      grantTier: parsedGrantTier.grantTier,
      writePaths,
    })
    const isElevatedComboGrant = effectiveGrantTier === 'edit_commit' || effectiveGrantTier === 'edit_commit_push'
    const allowServiceRestart = normOpts.allowServiceRestart === true
    const allowCardReceipt = typeof normOpts.allowCardReceipt === 'boolean' ? normOpts.allowCardReceipt : undefined
    const grantReason = normOpts.grantReason ?? null
    const allowedBranch = normOpts.allowedBranch ?? null
    if (allowedBranch && (!/^[A-Za-z0-9._/@-]+$/.test(allowedBranch) || allowedBranch.includes('..') || allowedBranch.startsWith('-'))) {
      throw new CosHttpError('allowedBranch contains invalid git branch characters', 400, 'invalid_allowed_branch')
    }
    if (effectiveGrantTier === 'read_only' && Array.isArray(writePaths) && writePaths.length > 0) {
      throw new CosHttpError('grantTier "read_only" conflicts with non-empty writePaths', 400, 'invalid_grant_scope')
    }
    if (isElevatedComboGrant && Array.isArray(writePaths) && writePaths.length === 0) {
      throw new CosHttpError(`grantTier "${effectiveGrantTier}" conflicts with read-only writePaths: []`, 400, 'invalid_grant_scope')
    }
    if (
      (callerMode?.mode === 'auto-relay' || callerMode?.mode === 'loop')
      && (isElevatedComboGrant || allowServiceRestart)
    ) {
      throw new CosHttpError(
        `COMBO_GRANT_OWNER_ONLY: grantTier "${effectiveGrantTier}" is prohibited in background ${callerMode.mode} turns.`,
        403,
        'combo_grant_owner_only',
        { deskId: targetDesk.id, grantTier: effectiveGrantTier },
      )
    }
    const dispatchDefaults = targetDesk.dispatchDefaults ?? normalizeDispatchDefaults({})
    const rawAutoDone = opts.autoDonePolicy !== undefined && opts.autoDonePolicy !== null && opts.autoDonePolicy !== ''
      ? String(opts.autoDonePolicy).trim()
      : ''
    if (rawAutoDone && !AUTO_DONE_POLICIES.includes(rawAutoDone)) {
      throw new CosHttpError(`autoDonePolicy must be one of ${AUTO_DONE_POLICIES.join(', ')}`, 400, 'invalid_auto_done_policy')
    }
    const effectiveAutoDonePolicy = rawAutoDone || dispatchDefaults.autoDonePolicy || 'auto'
    let effectiveGrantReason = grantReason
    let comboGrantJudgeResult = null
    if ((isElevatedComboGrant || allowServiceRestart) && !internalOpts?.ownerInitiated && !internalOpts?.preAuthorizedFromOfflineQueue && !activeChainGrant) {
      if (dispatchDefaults.comboGrantPolicy === 'action_card_only') {
        throw new CosHttpError(
          `COMBO_GRANT_REQUIRES_ACTION_CARD: desk "${targetDesk.id}" requires owner Action Card sign-off for grantTier "${effectiveGrantTier}".`,
          403,
          'combo_grant_requires_action_card',
          { deskId: targetDesk.id, grantTier: effectiveGrantTier },
        )
      }
      if (targetDesk.decisionModelSelection) {
        const judgeSid = callerSessionId || targetDesk.activeSessionId || null
        const callerEvents = judgeSid ? await cosRt.readWorkerEventsSnapshot(judgeSid) : null
        const ownerMessages = extractRecentOwnerMessages(callerEvents)
        comboGrantJudgeResult = await judgeComboGrantAuthorization(ctx, {
          modelSelection: targetDesk.decisionModelSelection,
          ownerMessages,
          grantTier: effectiveGrantTier,
          allowedBranch,
          allowServiceRestart,
          writePaths,
          taskTitle: typeof opts.title === 'string' ? opts.title.trim() : '',
          taskIdentifier: typeof opts.taskId === 'string' ? opts.taskId.trim() : (typeof opts.task === 'string' ? opts.task.trim() : ''),
          grantReason,
          sessionId: judgeSid,
        })
        if (comboGrantJudgeResult.ok && comboGrantJudgeResult.decision === 'deny') {
          throw new CosHttpError(
            `COMBO_GRANT_JUDGE_DENIED: decision model rejected grantTier "${effectiveGrantTier}" (${comboGrantJudgeResult.reason}).`,
            403,
            'combo_grant_judge_denied',
            { deskId: targetDesk.id, grantTier: effectiveGrantTier, decisionJudge: comboGrantJudgeResult },
          )
        }
        if (!comboGrantJudgeResult.ok || comboGrantJudgeResult.decision !== 'allow' || comboGrantJudgeResult.confidence !== 'high') {
          throw new CosHttpError(
            `COMBO_GRANT_REQUIRES_ACTION_CARD: decision model could not confirm explicit owner authorization for grantTier "${effectiveGrantTier}" (${comboGrantJudgeResult.reason}). Emit an Action Card for 1-click owner approval.`,
            403,
            'combo_grant_requires_action_card',
            { deskId: targetDesk.id, grantTier: effectiveGrantTier, decisionJudge: comboGrantJudgeResult },
          )
        }
        if (!effectiveGrantReason && comboGrantJudgeResult.reason) {
          effectiveGrantReason = comboGrantJudgeResult.reason
        }
      } else if (!effectiveGrantReason) {
        throw new CosHttpError(
          `COMBO_GRANT_REASON_REQUIRED: grantTier "${effectiveGrantTier}" requires a non-empty grantReason citing the owner's explicit authorization in this turn.`,
          400,
          'combo_grant_reason_required',
          { deskId: targetDesk.id, grantTier: effectiveGrantTier },
        )
      }
    }
    const recommendation = recommendWorkerTier({ ...opts, writePaths })
    const resolveAcpGuardrailedPlan = ({
      bridge,
      rawEngine,
      model = undefined,
      reasoningEffort = undefined,
      requestedModeId = null,
      modeWasExplicit = false,
    }) => {
      let resolved = bridge.resolveEngine({
        engine: rawEngine,
        ...(model ? { model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(requestedModeId ? { modeId: requestedModeId } : {}),
      })
      if (!resolved?.ok && resolved?.code === 'invalid_mode' && !modeWasExplicit && requestedModeId) {
        resolved = bridge.resolveEngine({
          engine: rawEngine,
          ...(model ? { model } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {}),
        })
      }
      if (!resolved?.ok) {
        const code = resolved?.code === 'unknown_engine'
          ? 'acp_engine_unavailable'
          : (resolved?.code === 'invalid_mode' ? 'invalid_acp_mode' : 'invalid_model_selection')
        const status = code === 'acp_engine_unavailable' ? 409 : 400
        return {
          ok: false,
          status,
          code,
          message: resolved?.message || `ACP engine "${rawEngine}" is unavailable`,
          extra: { engine: rawEngine, ...(requestedModeId ? { acpModeId: requestedModeId } : {}) },
        }
      }
      const providerInfo = (bridge.listProviders?.() ?? []).find(p => p.id === resolved.providerId) ?? null
      const modes = Array.isArray(providerInfo?.modes) ? providerInfo.modes : []
      const isReadOnly = Array.isArray(writePaths) && writePaths.length === 0
      let effectiveModeId = resolved.modeId ?? null
      let effectiveBypass = false
      let readonlyAdvisory = null
      if (effectiveModeId && isAcpBypassModeId(effectiveModeId)) {
        if (activeGrant) {
          return {
            ok: false,
            status: 403,
            code: 'l2_grant_engine_denied',
            message: 'L2_GRANT_ENGINE_DENIED: ACP bypass/yolo mode is prohibited under an autonomy_l2 grant.',
            extra: { deskId: targetDesk.id, engine: resolved.providerId, acpModeId: effectiveModeId },
          }
        }
        if (dispatchDefaults.allowAcpBypass !== true) {
          if (modeWasExplicit) {
            return {
              ok: false,
              status: 403,
              code: 'acp_bypass_denied',
              message: 'ACP_BYPASS_DENIED: bypass/yolo mode requires explicit desk dispatchDefaults.allowAcpBypass: true.',
              extra: { deskId: targetDesk.id, engine: resolved.providerId, acpModeId: effectiveModeId },
            }
          }
          effectiveModeId = null
        } else {
          effectiveBypass = true
        }
      }
      if (!effectiveModeId) {
        if (isReadOnly) {
          const planMode = modes.find(m => !m.isBypass && m.id.toLowerCase() === 'plan')
            ?? modes.find(m => !m.isBypass && /^(?:ask|read[-_]?only)$/iu.test(m.id))
            ?? null
          if (planMode) {
            effectiveModeId = planMode.id
          } else {
            const safeDefault = providerInfo?.defaultMode && !isAcpBypassModeId(providerInfo.defaultMode)
              ? providerInfo.defaultMode
              : null
            effectiveModeId = safeDefault ?? modes.find(m => !m.isBypass)?.id ?? null
            readonlyAdvisory = {
              code: 'acp_readonly_advisory',
              message: `ACP engine "${resolved.providerId}" does not advertise a read-only/plan mode; writePaths=[] is advisory because external CLI tools bypass DSH pre-execute hooks.`,
            }
          }
        } else {
          const safeDefault = providerInfo?.defaultMode && !isAcpBypassModeId(providerInfo.defaultMode)
            ? providerInfo.defaultMode
            : null
          effectiveModeId = safeDefault
            ?? modes.find(m => !m.isBypass && /^(?:accept[-_]?edits|acceptedits|default|auto|agent)$/iu.test(m.id))?.id
            ?? modes.find(m => !m.isBypass)?.id
            ?? null
        }
      }
      return {
        ok: true,
        acpPlan: {
          providerId: resolved.providerId,
          route: resolved.route,
          label: resolved.label,
          modelSelection: resolved.modelSelection,
          modeId: effectiveModeId,
          bypass: effectiveBypass,
          steering: resolved.steering === true,
        },
        readonlyAdvisory,
      }
    }

    let acpPlan = null
    let acpDegraded = false
    let acpDegradedWarning = null
    let acpReadonlyAdvisory = null
    let resolvedWorkerModel = null
    const baseTier = parsedWorkerTier.workerTier ?? recommendation.recommendedWorkerTier
    if (explicitModelSelection) {
      if (isAcpProvider(explicitModelSelection.provider)) {
        const acpBridge = cosRt.getAcpWorkbenchBridge()
        if (!acpBridge || typeof acpBridge.resolveEngine !== 'function') {
          throw new CosHttpError(
            `ACP engine "${explicitModelSelection.provider}" is unavailable (dsh-acp-workbench is not active).`,
            409,
            'acp_engine_unavailable',
            { provider: explicitModelSelection.provider },
          )
        }
        const checked = resolveAcpGuardrailedPlan({
          bridge: acpBridge,
          rawEngine: explicitModelSelection.provider,
          model: explicitModelSelection.model,
          reasoningEffort: explicitModelSelection.reasoningEffort,
          requestedModeId: explicitAcpModeId,
          modeWasExplicit: Boolean(explicitAcpModeId),
        })
        if (!checked.ok) throw new CosHttpError(checked.message, checked.status, checked.code, checked.extra)
        acpPlan = checked.acpPlan
        acpReadonlyAdvisory = checked.readonlyAdvisory
        resolvedWorkerModel = {
          workerTier: 'custom',
          requestedWorkerTier: baseTier,
          modelSelection: acpPlan.modelSelection,
          fallbackToDefault: false,
        }
      } else {
        resolvedWorkerModel = resolveWorkerModelSelection(targetDesk, {
          workerTier: baseTier,
          modelSelection: explicitModelSelection,
        })
      }
    } else if (explicitEngine) {
      if (explicitEngine.toLowerCase() === 'dsh') {
        resolvedWorkerModel = resolveWorkerModelSelection(targetDesk, {
          workerTier: baseTier,
          modelSelection: null,
        })
      } else {
        const acpBridge = cosRt.getAcpWorkbenchBridge()
        if (!acpBridge || typeof acpBridge.resolveEngine !== 'function') {
          throw new CosHttpError(
            `ACP engine "${explicitEngine}" is unavailable (dsh-acp-workbench is not active).`,
            409,
            'acp_engine_unavailable',
            { engine: explicitEngine },
          )
        }
        const checked = resolveAcpGuardrailedPlan({
          bridge: acpBridge,
          rawEngine: explicitEngine,
          requestedModeId: explicitAcpModeId,
          modeWasExplicit: Boolean(explicitAcpModeId),
        })
        if (!checked.ok) throw new CosHttpError(checked.message, checked.status, checked.code, checked.extra)
        acpPlan = checked.acpPlan
        acpReadonlyAdvisory = checked.readonlyAdvisory
        resolvedWorkerModel = {
          workerTier: 'custom',
          requestedWorkerTier: baseTier,
          modelSelection: acpPlan.modelSelection,
          fallbackToDefault: false,
        }
      }
    } else if (dispatchDefaults.defaultEngine && dispatchDefaults.defaultEngine.toLowerCase() !== 'dsh') {
      const acpBridge = cosRt.getAcpWorkbenchBridge()
      const requestedMode = explicitAcpModeId || dispatchDefaults.defaultAcpModeId || null
      const checked = acpBridge && typeof acpBridge.resolveEngine === 'function'
        ? resolveAcpGuardrailedPlan({
            bridge: acpBridge,
            rawEngine: dispatchDefaults.defaultEngine,
            requestedModeId: requestedMode,
            modeWasExplicit: Boolean(explicitAcpModeId),
          })
        : {
            ok: false,
            status: 409,
            code: 'acp_engine_unavailable',
            message: `Default ACP engine "${dispatchDefaults.defaultEngine}" is unavailable (dsh-acp-workbench is not active).`,
            extra: { engine: dispatchDefaults.defaultEngine },
          }
      if (checked.ok) {
        acpPlan = checked.acpPlan
        acpReadonlyAdvisory = checked.readonlyAdvisory
        resolvedWorkerModel = {
          workerTier: 'custom',
          requestedWorkerTier: baseTier,
          modelSelection: acpPlan.modelSelection,
          fallbackToDefault: false,
        }
      } else if (checked.code === 'acp_engine_unavailable' && dispatchDefaults.acpFallbackPolicy === 'fallback_default') {
        acpDegraded = true
        acpDegradedWarning = {
          code: 'acp_engine_degraded',
          message: `Default ACP engine "${dispatchDefaults.defaultEngine}" is unavailable; fell back to DSH default worker model.`,
        }
        resolvedWorkerModel = resolveWorkerModelSelection(targetDesk, {
          workerTier: baseTier,
          modelSelection: null,
        })
      } else {
        throw new CosHttpError(checked.message, checked.status, checked.code, checked.extra)
      }
    } else {
      resolvedWorkerModel = resolveWorkerModelSelection(targetDesk, {
        workerTier: baseTier,
        modelSelection: null,
      })
    }
    const resolvedEngineKey = acpPlan ? `acp:${acpPlan.providerId}` : 'dsh'
    const rawTaskRef = opts.taskId ?? opts.task ?? null
    const isExistingTask = Boolean(rawTaskRef)
    const cleanTitle = typeof opts.title === 'string' ? opts.title.trim() : ''
    if (!isExistingTask && !cleanTitle) {
      throw new CosHttpError('taskId (or title to create a new task) is required', 400, 'missing_task')
    }
    const initialBoardState = await tb.getState()
    const projects = initialBoardState.projects ?? []
    const preMatched = isExistingTask ? cosRt.resolveBoardTask(initialBoardState, rawTaskRef) : null
    if (isExistingTask && !preMatched) throw new CosHttpError('Task unavailable or ambiguous', 409, 'changed')
    const canonicalTaskId = preMatched?.task.id ?? null
    const projectRef = opts.projectId ?? opts.project ?? targetDesk.defaultProjectId
    const emptySessionDeskMap = new Map()
    const initialProject = isExistingTask
      ? projects.find(p => p.id === preMatched.task.projectId)
      : projectRef
        ? resolveBoardProjectByRef(projects, projectRef)
        : (projects.find(p => p.id === DEFAULT_PROJECT_ID && taskBelongsToDesk(targetDesk, cosRt.registry, { projectId: p.id }, emptySessionDeskMap))
          ?? projects.find(p => taskBelongsToDesk(targetDesk, cosRt.registry, { projectId: p.id }, emptySessionDeskMap))
          ?? projects[0])
    if (!initialProject || [opts.projectId, opts.project].some(ref =>
      ref != null && resolveBoardProjectByRef(projects, ref)?.id !== initialProject.id)) {
      throw new CosHttpError('Task and requested project must match', 409, 'project_mismatch')
    }
    const resolvedProjectId = initialProject.id
    const projectCwd = initialProject.cwd ?? null
    const assertTarget = state => {
      const project = state.projects?.find(p => p.id === resolvedProjectId)
      if (!project || (project.cwd ?? null) !== projectCwd
        || (activeGrant && !matchesAllowedProject(activeGrant.allowedProjects, project))) {
        throw new CosHttpError('Project changed', 409, 'changed')
      }
    }
    if (activeGrant) {
      const l2Check = await cosRt.validateL2DispatchGuardrails({
        grant: activeGrant,
        targetDesk,
        opts,
        callerSessionId,
        boardState: initialBoardState,
      })
      if (!l2Check.ok) {
        throw new CosHttpError(l2Check.message, l2Check.status, l2Check.code, l2Check.extra ?? null)
      }
      if (l2Check.targetProject.id !== resolvedProjectId) throw new CosHttpError('Project changed', 409, 'changed')
    }
    const expected = internalOpts.expected
    if (expected && ((expected.projectId && expected.projectId !== resolvedProjectId)
      || (isExistingTask && canonicalTaskId !== expected.id))) {
      throw new CosHttpError('Task changed', 409, 'changed')
    }
    const allowDuplicate = opts.allowDuplicate === true
    const explicitIdemKey = typeof opts.idempotencyKey === 'string' ? opts.idempotencyKey.trim() : ''
    if (explicitIdemKey.length > 160) throw new CosHttpError('Idempotency key too long', 400, 'invalid_idempotency_key')
    const defaults = targetDesk.dispatchDefaults ?? normalizeDispatchDefaults({})
    const execPlan = cosRt.extensions
      ? await cosRt.extensions.resolveExecutionForDispatch({
          desk: targetDesk,
          requestedTarget: opts.executionTarget,
          requestedHost: opts.targetHost,
          requestedMachineId: opts.targetMachineId ?? opts.machineId ?? opts.machineSelector?.machineId,
          requestedMachineTags: opts.targetMachineTags ?? opts.machineSelector?.tags,
          requestedUseWorktree: typeof opts.useWorktree === 'boolean' ? opts.useWorktree : undefined,
          offlinePolicy: opts.offlinePolicy ?? opts.machineSelector?.offlinePolicy ?? 'fail_fast',
        })
      : null
    if (execPlan?.failClosed) {
      throw new CosHttpError(execPlan.message, execPlan.status || 503, execPlan.code || 'MACHINE_OFFLINE', { deskId: targetDesk.id, executionTarget: execPlan.executionTarget, targetHost: execPlan.targetHost, machineId: execPlan.machineId })
    }
    const effectiveExecutionTarget = execPlan?.executionTarget ?? (defaults.useWorktree ? 'local_worktree' : 'local_direct')
    const effectiveTargetHost = execPlan?.targetHost ?? null
    const requestedExecutionTarget = execPlan?.requestedExecutionTarget ?? null
    const requestedTargetHost = execPlan?.requestedTargetHost ?? null
    const plannedExecHostHandle = execPlan?.execHostHandle ?? null
    const plannedDaemonMachineId = execPlan?.bindingMode === 'dshd' ? execPlan.machineId : null
    const effectiveUseWorktree = plannedExecHostHandle
      ? false
      : ((activeGrant && activeGrant.requireWorktree !== false)
        || (typeof opts.useWorktree === 'boolean'
          ? opts.useWorktree
          : (execPlan ? execPlan.useWorktree : defaults.useWorktree === true)))
    const explicitBranchName = cleanOptStr(opts.branchName, 128) || null
    const effectiveBaseRef = cleanOptStr(opts.baseRef, 128) || defaults.baseRef || null
    if (effectiveGrantTier === 'edit_commit_push' && !effectiveUseWorktree && !allowedBranch) {
      throw new CosHttpError(
        'COMBO_GRANT_BRANCH_REQUIRED: grantTier "edit_commit_push" without useWorktree: true requires an explicit allowedBranch.',
        400,
        'combo_grant_branch_required',
        { deskId: targetDesk.id, grantTier: effectiveGrantTier },
      )
    }
    if (opts.roleId != null && (typeof opts.roleId !== 'string' || !opts.roleId.trim() || opts.roleId.trim().length > 128)) {
      throw new CosHttpError('Invalid worker role', 400, 'dispatch_precondition_failed')
    }
    const roleId = cleanOptStr(opts.roleId, 128) || targetDesk.defaultRoleId || null
    const mode = opts.mode === 'blank' ? 'blank' : 'brief'
    const watch = opts.watch ?? defaults.watch
    if (!WATCH_VALUES.includes(watch)) throw new CosHttpError('watch must be inbox or notify', 400, 'invalid_watch')
    const pointerBrief = typeof opts.brief === 'string' && opts.brief.trim()
      ? opts.brief.trim()
      : (typeof opts.prompt === 'string' ? opts.prompt.trim() : '')
    if (execPlan?.queuedOffline) {
      let queuedTaskId = canonicalTaskId
      let queuedIdentifier = preMatched?.identifier ?? null
      if (!isExistingTask) {
        if (!allowDuplicate) {
          const [preDispatches, preBoardState, preRuntime] = await Promise.all([
            store.getAllDispatches(cosRt.registry),
            tb.getState(),
            Promise.resolve(tb.getRuntimeSnapshot?.()).catch(() => null),
          ])
          assertTarget(preBoardState)
          const preArchivedSet = new Set(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? [])
          const dupHit = cosRt.findActiveTitleDuplicate({
            allDispatches: preDispatches.filter(rec => cosRt.isActiveDispatchRecord(rec, {
              runtimeSnap: preRuntime, archivedSet: preArchivedSet,
            })),
            boardState: preBoardState,
            deskId: targetDesk.id,
            projectId: resolvedProjectId,
            title: cleanTitle,
            archivedSet: preArchivedSet,
          })
          if (dupHit) {
            const dupTaskId = dupHit.taskInfo?.task?.id ?? dupHit.rec.taskId ?? null
            const dupIdent = dupHit.taskInfo?.identifier ?? dupHit.rec.identifier ?? dupTaskId ?? cleanTitle
            throw new CosHttpError(
              `duplicate_active_dispatch: "${cleanTitle}" (${dupIdent}) already has an active worker (${dupHit.rec.sessionId}). Steer the existing worker or pass allowDuplicate: true.`,
              409,
              'duplicate_active_dispatch',
              {
                taskId: dupTaskId,
                identifier: dupHit.taskInfo?.identifier ?? dupHit.rec.identifier ?? null,
                title: dupHit.title,
                sessionId: dupHit.rec.sessionId,
                deskId: dupHit.rec.deskId ?? targetDesk.id,
                projectId: dupHit.projectId,
              },
            )
          }
        }
        const created = await tb.runOp({
          action: 'create_task',
          title: cleanTitle,
          ...(normOpts.description ? { description: normOpts.description } : {}),
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          ...(normOpts.priority ? { priority: normOpts.priority } : {}),
          ...(normOpts.dependsOn?.length ? { dependsOn: normOpts.dependsOn } : {}),
          ...(normOpts.parentTaskId ? { parentTaskId: normOpts.parentTaskId } : {}),
          ...(execPlan.machineId ? { targetMachineId: execPlan.machineId } : {}),
          ...(execPlan.targetMachineTags?.length ? { targetMachineTags: execPlan.targetMachineTags } : {}),
          ...(normOpts.machineSelector ? { machineSelector: normOpts.machineSelector } : {}),
        }, { author: 'agent', sessionId: callerSessionId ?? targetDesk.activeSessionId })
        queuedTaskId = created?.result?.task?.id ?? null
        queuedIdentifier = created?.result?.identifier ?? null
        if (!queuedTaskId || created.result.task.projectId !== resolvedProjectId) {
          throw new CosHttpError('Created task project changed', 409, 'dispatch_precondition_failed', { taskId: queuedTaskId })
        }
      }
      const cosDispatchIntent = {
        deskId: targetDesk.id,
        taskId: queuedTaskId,
        projectId: resolvedProjectId,
        ...(normOpts.runId ? { runId: normOpts.runId } : {}),
        ...(normOpts.cwd ? { cwd: normOpts.cwd } : {}),
        ...(pointerBrief ? { brief: pointerBrief } : {}),
        mode,
        watch,
        useWorktree: effectiveUseWorktree,
        ...(explicitBranchName ? { branchName: explicitBranchName } : {}),
        ...(effectiveBaseRef ? { baseRef: effectiveBaseRef } : {}),
        ...(normOpts.force === true ? { force: true } : {}),
        ...(allowDuplicate ? { allowDuplicate: true } : {}),
        ...(explicitIdemKey ? { idempotencyKey: explicitIdemKey } : {}),
        skills: dispatchSkills,
        ...(parsedWorkerTier.workerTier ? { workerTier: parsedWorkerTier.workerTier } : {}),
        ...(explicitEngine ? { engine: explicitEngine } : {}),
        ...(explicitAcpModeId ? { acpModeId: explicitAcpModeId } : {}),
        ...(explicitModelSelection ? { modelSelection: explicitModelSelection } : {}),
        ...(roleId ? { roleId } : {}),
        ...(readPaths !== undefined ? { readPaths } : {}),
        ...(writePaths !== undefined ? { writePaths } : {}),
        grantTier: effectiveGrantTier,
        ...(allowedBranch ? { allowedBranch } : {}),
        ...(effectiveGrantReason ? { grantReason: effectiveGrantReason } : {}),
        autoDonePolicy: effectiveAutoDonePolicy,
        ...(typeof allowCardReceipt === 'boolean' ? { allowCardReceipt } : {}),
        ...(allowServiceRestart ? { allowServiceRestart: true } : {}),
        ...(normOpts.executionTarget ? { executionTarget: normOpts.executionTarget } : (execPlan.executionTarget ? { executionTarget: execPlan.executionTarget } : {})),
        ...(normOpts.targetHost ? { targetHost: normOpts.targetHost } : (execPlan.targetHost ? { targetHost: execPlan.targetHost } : {})),
        ...(execPlan.machineId ? { targetMachineId: execPlan.machineId } : {}),
        ...(execPlan.targetMachineTags?.length ? { targetMachineTags: [...execPlan.targetMachineTags] } : {}),
        ...(normOpts.machineSelector ? { machineSelector: normOpts.machineSelector } : {}),
        offlinePolicy: 'queue_until_online',
        ...(normOpts.lang ? { lang: normOpts.lang } : {}),
        ...(normOpts.nmemAgentId ? { nmemAgentId: normOpts.nmemAgentId } : {}),
        ...(normOpts.policyExpiresAtMs !== undefined ? { policyExpiresAtMs: normOpts.policyExpiresAtMs } : {}),
        callerSessionId: callerSessionId ?? targetDesk.activeSessionId ?? null,
        ownerInitiated: Boolean(internalOpts?.ownerInitiated),
        preAuthorizedComboGrant: Boolean(isElevatedComboGrant || allowServiceRestart),
        queuedAt: Date.now(),
      }
      const queuePayload = {
        taskId: queuedTaskId,
        targetMachineId: execPlan.machineId,
        targetMachineTags: execPlan.targetMachineTags,
        ...(normOpts.machineSelector ? { machineSelector: normOpts.machineSelector } : {}),
        offlinePolicy: 'queue_until_online',
        dispatchedBy: 'chief-of-staff',
        deskId: targetDesk.id,
        dispatchDepth: nextDepth,
        watch,
        useWorktree: effectiveUseWorktree,
        ...(explicitBranchName ? { branchName: explicitBranchName } : {}),
        ...(effectiveBaseRef ? { baseRef: effectiveBaseRef } : {}),
        grantTier: effectiveGrantTier,
        ...(writePaths !== undefined ? { writePaths } : {}),
        autoDonePolicy: effectiveAutoDonePolicy,
        cosDispatchIntent,
      }
      let queued = null
      if (typeof tb?.enqueueOfflineDispatch === 'function') {
        queued = await tb.enqueueOfflineDispatch({
          taskId: queuedTaskId,
          identifier: queuedIdentifier,
          targetMachineId: execPlan.machineId,
          targetMachineTags: execPlan.targetMachineTags,
          machineSelector: normOpts.machineSelector ?? null,
          offlinePolicy: 'queue_until_online',
          payload: queuePayload,
        })
      } else if (typeof tb?.startTaskSession === 'function') {
        queued = await tb.startTaskSession(queuePayload)
      }
      const queueId = queued?.queueId ?? queued?.queueEntry?.queueId ?? null
      if (typeof store.saveOfflineDispatch === 'function') {
        await store.saveOfflineDispatch(targetDesk.id, {
          ...(queueId ? { queueId } : {}),
          taskId: queuedTaskId,
          identifier: queuedIdentifier,
          machineId: execPlan.machineId ?? queued?.targetMachineId ?? null,
          targetMachineTags: execPlan.targetMachineTags ?? [],
          intent: cosDispatchIntent,
        })
      }
      return {
        ...(queued && typeof queued === 'object' ? queued : {}),
        ok: true,
        queued: true,
        status: queued?.status ?? 'queued_machine_offline',
        code: 'MACHINE_OFFLINE',
        ...(queueId ? { queueId } : {}),
        deskId: targetDesk.id,
        taskId: queuedTaskId,
        identifier: queuedIdentifier,
        machineId: execPlan.machineId ?? queued?.targetMachineId ?? null,
        targetMachineId: execPlan.machineId ?? queued?.targetMachineId ?? null,
        ...(execPlan.targetMachineTags?.length ? { targetMachineTags: execPlan.targetMachineTags } : {}),
        targetHost: execPlan.targetHost ?? null,
        executionTarget: execPlan.executionTarget ?? null,
        grantTier: effectiveGrantTier,
        autoDonePolicy: effectiveAutoDonePolicy,
        ...(writePaths !== undefined ? { writePaths } : {}),
        ...(explicitBranchName ? { branchName: explicitBranchName } : {}),
        ...(explicitEngine ? { engine: explicitEngine } : {}),
        skills: dispatchSkills,
        watch,
        message: execPlan.message,
      }
    }
    const titleDupKey = isExistingTask ? '' : `new:${targetDesk.id}:${resolvedProjectId}:${hashTitleKey(cleanTitle)}`
    const idemKey = explicitIdemKey ? `idem:${targetDesk.id}:${explicitIdemKey}` : ''
    const idempotencyKeyHash = explicitIdemKey ? createHash('sha256').update(explicitIdemKey).digest('hex') : null
    const fingerprint = createHash('sha256').update(JSON.stringify({
      deskId: targetDesk.id, projectId: resolvedProjectId, taskId: canonicalTaskId,
      title: cleanTitle, description: opts.description ?? '', priority: opts.priority ?? '',
      dependsOn: normOpts.dependsOn ?? null, parentTaskId: normOpts.parentTaskId ?? null,
      spec: preMatched ? [preMatched.task.title, preMatched.task.description] : null,
      mode, watch, pointerBrief, readPaths, writePaths, dispatchSkills, roleId, allowDuplicate,
      grantTier: effectiveGrantTier, allowedBranch, allowCardReceipt: allowCardReceipt ?? null, allowServiceRestart,
      autoDonePolicy: effectiveAutoDonePolicy,
      workerTier: parsedWorkerTier.workerTier, modelSelection: resolvedWorkerModel.modelSelection,
      engine: resolvedEngineKey, acpModeId: acpPlan?.modeId ?? null,
      executionTarget: requestedExecutionTarget, targetHost: requestedTargetHost,
      useWorktree: effectiveUseWorktree, explicitBranchName, effectiveBaseRef,
      force: opts.force === true, cwd: opts.cwd ?? null, lang: opts.lang === 'en',
    })).digest('hex')
    const checkFingerprint = prior => {
      if (prior.fingerprint !== fingerprint) {
        throw new CosHttpError('Idempotency key already used with different parameters', 409, 'idempotency_conflict')
      }
    }
    const lockKeys = []
    if (idemKey) lockKeys.push(idemKey)
    if (!allowDuplicate) lockKeys.push(isExistingTask ? `task:${canonicalTaskId}` : titleDupKey)
    for (const key of lockKeys) {
      const flight = inFlightDispatches.get(key)
      if (!flight) continue
      if (key === idemKey) {
        checkFingerprint(flight)
        return { ...await flight.promise, deduplicated: true }
      }
      if (flight.deskId !== targetDesk.id) throw new CosHttpError('Task is active in another desk', 409, 'conflict')
      const prior = await flight.promise
      throw new CosHttpError('Task already has an active worker', 409, 'duplicate_active_dispatch', {
        taskId: prior.taskId, identifier: prior.identifier, sessionId: prior.sessionId,
        deskId: prior.deskId, projectId: resolvedProjectId, title: prior.title,
      })
    }
    const dispatchId = randomUUID()
    activeDispatchIds.add(dispatchId)
    const executeLockedDispatch = async () => {
      const reconciled = typeof store.reconcilePendingDispatches === 'function'
        ? await store.reconcilePendingDispatches(targetDesk.id)
        : { records: null, pending: await store.getPendingDispatches(targetDesk.id) }
      const pending = reconciled.pending
      const unresolved = pending.find(entry => !entry.record && (
        (idempotencyKeyHash && entry.idempotencyKeyHash === idempotencyKeyHash)
        || (!allowDuplicate && (isExistingTask ? entry.taskId === canonicalTaskId : entry.titleDupKey === titleDupKey))
      ))
      if (unresolved) {
        if (idempotencyKeyHash && unresolved.idempotencyKeyHash === idempotencyKeyHash) checkFingerprint(unresolved)
        throw new CosHttpError('Previous dispatch is unresolved. Inspect the bound task before retrying.', 409, 'dispatch_outcome_unknown', {
          dispatchId: unresolved.dispatchId, taskId: unresolved.taskId, sessionId: unresolved.sessionId ?? null,
        })
      }
      if (idemKey) {
        cosRt.pruneNewTaskIdempotencyCache()
        const cached = recentNewTaskDispatches.get(idemKey)
        if (cached && !cached.result.bookkeepingPending) {
          checkFingerprint(cached)
          return { ...cached.result, deduplicated: true }
        }
        const records = await store.getDispatches(targetDesk.id)
        const previous = records.findLast(rec => rec.idempotencyKeyHash === idempotencyKeyHash
          && (rec.bookkeepingPending || rec.createdAt + NEW_TASK_IDEMPOTENCY_TTL_MS > Date.now()
            || pending.some(entry => entry.dispatchId === rec.dispatchId)))
        if (previous) {
          checkFingerprint(previous)
          const receipt = { ...previous }
          delete receipt.idempotencyKeyHash
          delete receipt.fingerprint
          return { ...receipt, ...recommendation, useWorktree: previous.useWorktree === true, ok: true, deduplicated: true }
        }
      }
      const requestedCwd = typeof opts.cwd === 'string' ? opts.cwd.trim() : ''
      const hasPrebuiltSharedWorktree = Boolean(
        activeChainGrant
        && activeChainGrant.workspaceStrategy === 'shared_worktree'
        && internalOpts?.sharedWorktree?.path,
      )
      if (effectiveUseWorktree && ((!projectCwd && !requestedCwd && !targetDesk.cwd && !hasPrebuiltSharedWorktree)
        || (!plannedDaemonMachineId && !hasPrebuiltSharedWorktree && typeof ctx.get?.('worktrees')?.create !== 'function'))) {
        throw new CosHttpError('An isolated workspace requires a working directory and worktree support', 409, 'dispatch_precondition_failed')
      }
      if (roleId && typeof globalThis[ROLES_BRIDGE_KEY]?.assignSessionRole !== 'function') {
        throw new CosHttpError('Worker role assignment unavailable', 409, 'dispatch_precondition_failed')
      }
      if (acpPlan && plannedExecHostHandle) {
        throw new CosHttpError(
          `ACP engine "${acpPlan.providerId}" runs locally and cannot be combined with remote execution target "${effectiveExecutionTarget}".`,
          409,
          'dispatch_precondition_failed',
        )
      }
      let modelSel = resolvedWorkerModel.modelSelection
      if (modelSel) {
        const resolved = await cosRt.resolveModelForApply(modelSel, { strict: true })
        if (resolved?.selection) modelSel = resolved.selection
      }
      const effectiveMaxDispatchesPerRun = activeGrant
        ? computeEffectiveL2DispatchCap(defaults, activeGrant)
        : defaults.maxDispatchesPerRun
      const runKey = activeGrant
        ? (callerSessionId ? `desk:${targetDesk.id}:session:${callerSessionId}` : `desk:${targetDesk.id}:direct`)
        : (typeof opts.runId === 'string' && opts.runId.trim()
            ? `desk:${targetDesk.id}:run:${opts.runId.trim().slice(0, 128)}`
            : (callerSessionId ? `desk:${targetDesk.id}:session:${callerSessionId}` : `desk:${targetDesk.id}:direct`))

      let reservedSlot = false
      let dispatchSucceeded = false

      await cosRt.withDeskGuardrailLock(targetDesk.id, async () => {
        if (activeGrant) {
          const routerModeNow = await cosRt.getEventRouterMode()
          if (routerModeNow === 'freeze') {
            throw new CosHttpError(
              'ROUTER_FROZEN: event-router is in freeze mode; L2 background dispatch is blocked.',
              423,
              'ROUTER_FROZEN',
              { routerMode: routerModeNow, deskId: targetDesk.id },
            )
          }
        }
        const nowCheck = Date.now()
        cosRt.pruneRunDispatchCounts(nowCheck)
        if (defaults.maxConcurrentWorkers !== null) {
          const [deskDispatches, runtimeSnap] = await Promise.all([
            store.getDispatches(targetDesk.id),
            typeof tb.getRuntimeSnapshot === 'function'
              ? Promise.resolve(tb.getRuntimeSnapshot()).catch(() => null)
              : Promise.resolve(null),
          ])
          const archivedSet = new Set(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? [])
          const activeWorkers = deskDispatches.filter(rec => cosRt.isActiveDispatchRecord(rec, { now: nowCheck, runtimeSnap, archivedSet }))
          const inFlightCount = inFlightDispatchCountByDesk.get(targetDesk.id) ?? 0
          const totalActive = activeWorkers.length + inFlightCount
          if (totalActive >= defaults.maxConcurrentWorkers) {
            throw new CosHttpError(
              `max_concurrent_workers_exceeded: desk "${targetDesk.id}" already has ${totalActive}/${defaults.maxConcurrentWorkers} active worker(s). Wait for a worker to settle or raise dispatchDefaults.maxConcurrentWorkers.`,
              429,
              'max_concurrent_workers_exceeded',
              {
                deskId: targetDesk.id,
                activeCount: totalActive,
                maxConcurrentWorkers: defaults.maxConcurrentWorkers,
                activeSessions: activeWorkers.map(r => ({
                  sessionId: r.sessionId,
                  taskId: r.taskId ?? null,
                  identifier: r.identifier ?? null,
                })),
              },
            )
          }
        }
        if (effectiveMaxDispatchesPerRun !== null) {
          const curRun = runDispatchCounts.get(runKey)
          const curCount = curRun && curRun.expiresAt > nowCheck ? curRun.count : 0
          if (curCount >= effectiveMaxDispatchesPerRun) {
            throw new CosHttpError(
              `max_dispatches_per_run_exceeded: desk "${targetDesk.id}" reached ${curCount}/${effectiveMaxDispatchesPerRun} dispatches in this run.`,
              429,
              'max_dispatches_per_run_exceeded',
              {
                deskId: targetDesk.id,
                runCount: curCount,
                maxDispatchesPerRun: effectiveMaxDispatchesPerRun,
              },
            )
          }
          runDispatchCounts.set(runKey, { count: curCount + 1, expiresAt: nowCheck + TURN_MODE_TTL_MS })
        }
        inFlightDispatchCountByDesk.set(targetDesk.id, (inFlightDispatchCountByDesk.get(targetDesk.id) ?? 0) + 1)
        reservedSlot = true
      })

      try {
        let taskId = canonicalTaskId
        if (!isExistingTask) {
          if (!allowDuplicate) {
            const [preDispatches, preBoardState, preRuntime] = await Promise.all([
              store.getAllDispatches(cosRt.registry),
              tb.getState(),
              Promise.resolve(tb.getRuntimeSnapshot?.()).catch(() => null),
            ])
            assertTarget(preBoardState)
            const preArchivedSet = new Set(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? [])
            const dupHit = cosRt.findActiveTitleDuplicate({
              allDispatches: preDispatches.filter(rec => cosRt.isActiveDispatchRecord(rec, {
                runtimeSnap: preRuntime, archivedSet: preArchivedSet,
              })),
              boardState: preBoardState,
              deskId: targetDesk.id,
              projectId: resolvedProjectId,
              title: cleanTitle,
              archivedSet: preArchivedSet,
            })
            if (dupHit) {
              const dupTaskId = dupHit.taskInfo?.task?.id ?? dupHit.rec.taskId ?? null
              const dupIdent = dupHit.taskInfo?.identifier ?? dupHit.rec.identifier ?? dupTaskId ?? cleanTitle
              throw new CosHttpError(
                `duplicate_active_dispatch: "${cleanTitle}" (${dupIdent}) already has an active worker (${dupHit.rec.sessionId}). Steer the existing worker or pass allowDuplicate: true.`,
                409,
                'duplicate_active_dispatch',
                {
                  taskId: dupTaskId,
                  identifier: dupHit.taskInfo?.identifier ?? dupHit.rec.identifier ?? null,
                  title: dupHit.title,
                  sessionId: dupHit.rec.sessionId,
                  deskId: dupHit.rec.deskId ?? targetDesk.id,
                  projectId: dupHit.projectId,
                },
              )
            }
          }
          const created = await tb.runOp({
            action: 'create_task',
            title: cleanTitle,
            ...(opts.description ? { description: String(opts.description) } : {}),
            ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
            ...(opts.priority ? { priority: opts.priority } : {}),
            ...(normOpts.dependsOn?.length ? { dependsOn: normOpts.dependsOn } : {}),
            ...(normOpts.parentTaskId ? { parentTaskId: normOpts.parentTaskId } : {}),
          }, { author: 'agent', sessionId: callerSessionId ?? targetDesk.activeSessionId })
          taskId = created?.result?.task?.id ?? null
          if (!taskId || created.result.task.projectId !== resolvedProjectId) {
            throw new CosHttpError('Created task project changed', 409, 'dispatch_precondition_failed', { taskId })
          }
          if (!allowDuplicate) {
            const taskKey = `task:${taskId}`
            if (inFlightDispatches.has(taskKey)) throw new CosHttpError('Task dispatch in progress', 409, 'conflict')
            lockKeys.push(taskKey)
            inFlightDispatches.set(taskKey, flight)
          }
        }
        const boardState = await tb.getState()
        assertTarget(boardState)
        const projectKeyById = new Map((boardState?.projects ?? []).map(p => [p.id, p.key || 'TASK']))
        const matchedInfo = cosRt.resolveBoardTask(boardState, taskId)
        const matchedTask = matchedInfo?.task ?? null
        const matchedIdent = matchedInfo?.identifier ?? null
        const effectiveTaskId = taskId
        if (!matchedTask || matchedTask.id !== taskId || matchedTask.projectId !== resolvedProjectId
          || (preMatched && (preMatched.task.title !== matchedTask.title || preMatched.task.description !== matchedTask.description))) {
          throw new CosHttpError('Task changed', 409, 'changed')
        }

        const [allDispatches, runtimeSnap] = await Promise.all([
          store.getAllDispatches(cosRt.registry),
          typeof tb.getRuntimeSnapshot === 'function'
            ? Promise.resolve(tb.getRuntimeSnapshot()).catch(() => null)
            : Promise.resolve(null),
        ])
        const archivedSet = new Set(ctx.get?.('workspaceRegistry')?.archivedSessionIds ?? [])
        const now = Date.now()

        if (isExistingTask && !allowDuplicate) {
          let activeDispatch = null
          for (let i = allDispatches.length - 1; i >= 0; i -= 1) {
            const rec = allDispatches[i]
            const matchesTarget = rec.taskId && matchedTask
              ? rec.taskId === effectiveTaskId
              : rec.taskId === effectiveTaskId || (matchedIdent && rec.identifier === matchedIdent)
            if (!matchesTarget) continue
            if (cosRt.isActiveDispatchRecord(rec, { now, runtimeSnap, archivedSet })) {
              activeDispatch = rec
              break
            }
          }
          if (activeDispatch?.deskId && activeDispatch.deskId !== targetDesk.id) {
            throw new CosHttpError('Task is active in another desk', 409, 'conflict')
          }
          if (activeDispatch) {
            const dupIdent = matchedIdent ?? activeDispatch.identifier ?? effectiveTaskId
            throw new CosHttpError(
              `duplicate_active_dispatch: ${dupIdent} already has an active worker (${activeDispatch.sessionId}). Steer the existing worker or pass allowDuplicate: true.`,
              409,
              'duplicate_active_dispatch',
              {
                taskId: effectiveTaskId,
                identifier: dupIdent,
                sessionId: activeDispatch.sessionId,
                deskId: activeDispatch.deskId ?? targetDesk.id,
              },
            )
          }
        }

        if (matchedTask && opts.force !== true) {
          const depInfo = getTaskDependencyInfo(boardState, matchedTask)
          if (depInfo.isBlockedByDeps) {
            const taskIdent = `${projectKeyById.get(matchedTask.projectId) || 'TASK'}-${matchedTask.number}`
            const unresolvedDependsOn = depInfo.unresolvedDependsOn.map(d => ({
              id: d.id,
              identifier: d.identifier,
              title: d.title,
              stage: d.stage,
              category: d.category,
            }))
            const cancelledDependsOn = depInfo.cancelledDependsOn.map(d => ({
              id: d.id,
              identifier: d.identifier,
              title: d.title,
              stage: d.stage,
              category: d.category,
            }))
            const summaryText = unresolvedDependsOn.map(d => `${d.identifier} (${d.stage || d.category})`).join(', ')
            throw new CosHttpError(
              `unmet_dependencies: ${taskIdent} has ${unresolvedDependsOn.length} unresolved prerequisite(s): ${summaryText}. Pass force: true to override.`,
              409,
              'unmet_dependencies',
              {
                taskId: matchedTask.id,
                identifier: taskIdent,
                unresolvedDependsOn,
                cancelledDependsOn,
              },
            )
          }
        }

        let explicitCwd = requestedCwd || null
        if (!explicitCwd) {
          if (matchedTask) {
            const proj = (boardState?.projects ?? []).find(p => p.id === matchedTask.projectId)
            if (proj?.cwd) explicitCwd = proj.cwd
          }
          if (!explicitCwd) {
            if (targetDesk.cwd) explicitCwd = targetDesk.cwd
            else {
              explicitCwd = store.deskDirOf(targetDesk.id)
              await mkdir(explicitCwd, { recursive: true })
            }
          }
        }

        const isSharedChainWorktree = Boolean(
          activeChainGrant
          && activeChainGrant.workspaceStrategy === 'shared_worktree'
          && internalOpts?.sharedWorktree?.path
          && !plannedDaemonMachineId,
        )
        const sharedChainWorktree = isSharedChainWorktree ? internalOpts.sharedWorktree : null
        const cwdConflicts = []
        if (!effectiveUseWorktree && !isSharedChainWorktree && explicitCwd) {
          const normTargetCwd = explicitCwd.replace(/\/+$/, '')
          const projectCwdById = new Map((boardState?.projects ?? []).map(p => [p.id, p.cwd || '']))
          for (const rec of allDispatches) {
            if (!cosRt.isActiveDispatchRecord(rec, { now, runtimeSnap, archivedSet })) continue
            const liveSess = ctx.get?.('agents')?.get?.(rec.sessionId)?.session ?? ctx.get?.('sessions')?.get?.(rec.sessionId)
            let workerCwd = cosRt.readLiveSessionCwd(liveSess)
            if (!workerCwd && rec.useWorktree !== true) {
              workerCwd = rec.cwd || (rec.projectId ? projectCwdById.get(rec.projectId) || '' : '')
            }
            if (!workerCwd) continue
            const normWorkerCwd = await cosRt.canonicalizeNearestPath(workerCwd)
            const normTargetCanonical = await cosRt.canonicalizeNearestPath(normTargetCwd)
            if (normWorkerCwd && normTargetCanonical && normWorkerCwd === normTargetCanonical) {
              cwdConflicts.push({
                sessionId: rec.sessionId,
                taskId: rec.taskId ?? null,
                identifier: rec.identifier ?? null,
                deskId: rec.deskId ?? null,
              })
            }
          }
        }

        let effectiveBranchName = isSharedChainWorktree && sharedChainWorktree?.branch
          ? sharedChainWorktree.branch
          : explicitBranchName
        if (effectiveUseWorktree && !effectiveBranchName && defaults.branchPrefix) {
          const titleSlug = String(matchedTask?.title || cleanTitle || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 32)
          const identSlug = String(matchedIdent || effectiveTaskId || 'task')
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '')
          const suffix = Array.isArray(matchedTask?.sessionIds) && matchedTask.sessionIds.length > 0
            ? `-${Date.now().toString(36).slice(-4)}`
            : ''
          const leaf = titleSlug ? `${identSlug}-${titleSlug}${suffix}` : `${identSlug}${suffix}`
          effectiveBranchName = `${defaults.branchPrefix}/${leaf}`.slice(0, 120)
        }

        const loopGuardNote = activeGrant?.source === 'cos-loop'
          ? '[L2 Loop Guardrail] Work strictly inside the isolated git worktree and stop at uncommitted local edits (do not commit, push, merge, or perform external writes).'
          : ''
        const activeWriteEntries = []
        if (writePaths?.length) {
          for (const rec of allDispatches) {
            if (rec.projectId === resolvedProjectId && cosRt.isActiveDispatchRecord(rec, { now, runtimeSnap, archivedSet }) && Array.isArray(rec.writePaths) && rec.writePaths.length > 0) {
              activeWriteEntries.push({
                sessionId: rec.sessionId ?? null,
                taskId: rec.taskId ?? null,
                identifier: rec.identifier ?? null,
                writePaths: rec.writePaths,
              })
            }
          }
          for (const other of new Set(inFlightDispatches.values())) {
            if (other !== flight && other.projectId === resolvedProjectId && Array.isArray(other.writePaths) && other.writePaths.length > 0) {
              activeWriteEntries.push({
                sessionId: null,
                taskId: other.taskId ?? null,
                identifier: null,
                writePaths: other.writePaths,
              })
            }
          }
        }
        const conflictCheck = typeof cosRt.checkParallelWritePathsConflict === 'function'
          ? cosRt.checkParallelWritePathsConflict(activeWriteEntries, writePaths ?? [])
          : {
              conflict: activeWriteEntries.some(e => detectWritePathsConflict(writePaths ?? [], e.writePaths).conflict),
              conflicts: [],
              overlappingPaths: (writePaths ?? []).filter(p => activeWriteEntries.some(e => detectWritePathsConflict([p], e.writePaths).conflict)),
            }
        const overlap = conflictCheck.overlappingPaths
        const overlapNotice = overlap.length
          ? 'Other workers have declared overlapping edits to these paths. Coordinate a single integrator before editing them: ' + JSON.stringify(overlap)
          : ''
        const sharedCtx = cosRt.extensions
          ? await cosRt.extensions.prepareWorkerSharedContext({
              desk: targetDesk,
              taskId: effectiveTaskId,
              identifier: matchedIdent,
              title: matchedTask?.title || cleanTitle,
              executionNote: execPlan?.executionNote || '',
            }).catch(() => null)
          : null
        const combinedBrief = [pointerBrief, loopGuardNote, overlapNotice, sharedCtx?.block].filter(Boolean).join('\n\n')
        const metadata = {
          dispatchId, fingerprint, ...(idempotencyKeyHash ? { idempotencyKeyHash } : {}),
          taskId: effectiveTaskId, projectId: resolvedProjectId, deskId: targetDesk.id,
        }
        const getCurrentTask = async () => {
          const live = await tb.getState()
          assertTarget(live)
          const current = cosRt.resolveBoardTask(live, effectiveTaskId)
          if (current?.task.id !== effectiveTaskId || current.task.projectId !== resolvedProjectId
            || current.task.title !== matchedTask.title || current.task.description !== matchedTask.description
            || (opts.force !== true && getTaskDependencyInfo(live, current.task).isBlockedByDeps)) {
            throw new CosHttpError('Task or prerequisites changed', 409, 'changed')
          }
          return { live, current }
        }
        await cosRt.acquireDispatchSlot(targetDesk.id)
        try {
          await store.prepareDispatch(targetDesk.id, {
            ...metadata, titleDupKey, createdAt: Date.now(),
          })
        } catch {
          throw new CosHttpError('Could not save dispatch intent. Worker not started.', 503, 'dispatch_precondition_failed', {
            dispatchId, taskId: effectiveTaskId, identifier: matchedIdent,
          })
        }
        let started
        let record
        let boundTask
        let inputs
        let prompting = false
        let acpPreparedRoute = null
        let remoteWorktree = null
        let signedPolicy = null
        const actualExecutionTarget = effectiveExecutionTarget
        let actualTargetHost = effectiveTargetHost
        let actualRemoteCwd = null
        const executionDegraded = execPlan?.degraded === true || acpDegraded
        const executionWarning = execPlan?.warning ?? acpDegradedWarning ?? null
        try {
          await getCurrentTask()
          const canonicalExplicitCwd = plannedDaemonMachineId ? explicitCwd : await cosRt.canonicalizeNearestPath(explicitCwd)
          if (plannedDaemonMachineId) {
            const wtBranch = effectiveBranchName || `${String(matchedIdent || dispatchId.slice(0, 8)).toLowerCase()}-wt`
            const prep = await prepareDaemonDispatch({ ctx, machineId: plannedDaemonMachineId, sessionId: dispatchId, repoPath: explicitCwd, useWorktree: effectiveUseWorktree, branchName: wtBranch, baseRef: effectiveBaseRef, grantTier: effectiveGrantTier, writePaths, readOnlyPaths: [store.deskWikiRoot?.(targetDesk.id)], workerNotesDir: store.deskWorkerNotesDir?.(targetDesk.id) ?? null, nmemAgentId: opts.nmemAgentId ?? targetDesk.nmemAgentId ?? null, expiresAtMs: opts.policyExpiresAtMs ?? null })
            signedPolicy = prep.signedPolicy
            remoteWorktree = prep.remoteWorktree
            actualRemoteCwd = prep.remoteCwd
          }
          const launchCwd = remoteWorktree?.path || sharedChainWorktree?.path || explicitCwd
          const localUseWorktree = (plannedDaemonMachineId || isSharedChainWorktree) ? false : effectiveUseWorktree
          const startSessionPayload = {
            taskId: effectiveTaskId,
            mode: 'blank',
            cwd: launchCwd,
            ...(modelSel ? { modelSelection: modelSel } : {}),
            ...(localUseWorktree ? { useWorktree: true } : {}),
            ...(localUseWorktree && effectiveBranchName ? { branchName: effectiveBranchName } : {}),
            ...(localUseWorktree && effectiveBaseRef ? { baseRef: effectiveBaseRef } : {}),
            ...(plannedDaemonMachineId ? { targetMachineId: plannedDaemonMachineId, policyEnvelope: signedPolicy?.envelope } : {}),
            dispatchedBy: 'chief-of-staff',
            deskId: targetDesk.id,
            dispatchDepth: nextDepth,
            watch,
            grantTier: effectiveGrantTier,
            ...(writePaths !== undefined ? { writePaths } : {}),
            autoDonePolicy: effectiveAutoDonePolicy,
            lang: opts.lang === 'en' ? 'en' : 'zh',
          }
          started = localUseWorktree
            ? await cosRt.withWorktreeCreateLock(canonicalExplicitCwd || explicitCwd, () => tb.startTaskSession(startSessionPayload))
            : await tb.startTaskSession(startSessionPayload)
          if (!started?.sessionId || started.taskId !== effectiveTaskId) throw new Error('Worker binding not confirmed')
          const sid = started.sessionId
          await store.bindPreparedDispatch(targetDesk.id, dispatchId, sid)
          if (plannedDaemonMachineId) {
            signedPolicy = await signExecutionPolicyEnvelope(ctx, { machineId: plannedDaemonMachineId, sessionId: sid, grantTier: effectiveGrantTier, writePaths: writePaths ?? [], readOnlyPaths: [store.deskWikiRoot?.(targetDesk.id)].filter(Boolean), workspaceRoot: launchCwd, dshFsRoots: { fs: 'dshfs://fs', ro: 'dshfs://ro', run: 'dshfs://run', workerNotesDir: store.deskWorkerNotesDir?.(targetDesk.id) ?? null }, nmemAgentId: opts.nmemAgentId ?? targetDesk.nmemAgentId ?? null, expiresAtMs: opts.policyExpiresAtMs ?? null })
          }
          const session = ctx.get?.('agents')?.get?.(sid)?.session ?? ctx.get?.('sessions')?.get?.(sid)
          const liveSessionCwd = cosRt.readLiveSessionCwd(session)
          const startedCwd = typeof started.cwd === 'string' && started.cwd.trim() ? started.cwd.trim() : ''
          const createdWorktree = cosRt.readSessionCreatedWorktree(session)
          const hasLiveWorkingDirService = Boolean(session && typeof ctx.get?.('workingDirectory')?.get === 'function')
          const cwd = plannedDaemonMachineId
            ? launchCwd
            : (hasLiveWorkingDirService ? (liveSessionCwd || startedCwd) : (startedCwd || liveSessionCwd))
          const canonicalCwd = plannedDaemonMachineId ? launchCwd : await cosRt.canonicalizeNearestPath(cwd)
          const canonicalWorktreePath = remoteWorktree?.path
            ? remoteWorktree.path
            : (typeof started.worktree?.path === 'string' && started.worktree.path.trim()
                ? await cosRt.canonicalizeNearestPath(started.worktree.path.trim())
                : (typeof createdWorktree?.path === 'string' && createdWorktree.path.trim()
                    ? await cosRt.canonicalizeNearestPath(createdWorktree.path.trim())
                    : ''))
          const canonicalSharedWtPath = isSharedChainWorktree && sharedChainWorktree?.path
            ? await cosRt.canonicalizeNearestPath(sharedChainWorktree.path)
            : ''
          const useWorktree = isSharedChainWorktree
            || Boolean(remoteWorktree)
            || started.useWorktree === true
            || started.worktreeCreated === true
            || started.worktree === true
            || (Boolean(canonicalWorktreePath) && canonicalWorktreePath === canonicalCwd)
          if (!canonicalCwd || effectiveUseWorktree !== useWorktree) throw new Error('Worker workspace not confirmed')
          if (isSharedChainWorktree) {
            if (!canonicalSharedWtPath || canonicalCwd !== canonicalSharedWtPath) {
              throw new Error('Worker directory does not match shared chain worktree')
            }
          } else if (!plannedDaemonMachineId) {
            const sameDirectory = canonicalCwd === canonicalExplicitCwd
            if (sameDirectory === useWorktree) throw new Error('Worker directory does not match requested isolation')
            if (hasLiveWorkingDirService && startedCwd) {
              const canonicalStartedCwd = await cosRt.canonicalizeNearestPath(startedCwd)
              if (canonicalStartedCwd && canonicalStartedCwd !== canonicalCwd) {
                throw new Error('Worker directory does not match requested isolation')
              }
            }
          }
          const reportedBranchName = useWorktree
            ? cleanOptStr(sharedChainWorktree?.branch ?? remoteWorktree?.branch ?? started.branchName ?? started.worktree?.branch ?? createdWorktree?.branch, 128)
            : null
          const baseRef = useWorktree ? cleanOptStr(sharedChainWorktree?.baseRef ?? remoteWorktree?.baseRef ?? started.baseRef ?? started.worktree?.baseRef, 128) : null
          if ((reportedBranchName && effectiveBranchName && reportedBranchName !== effectiveBranchName)
            || (baseRef && effectiveBaseRef && baseRef !== effectiveBaseRef)) throw new Error('Worker branch or base changed')
          const branchName = useWorktree ? (reportedBranchName || effectiveBranchName || null) : null
          if (plannedExecHostHandle) {
            const policySvc = ctx.get?.('execHostPolicy')
            const execHostsSvc = ctx.get?.('execHosts')
            let workerAgent = ctx.get?.('agents')?.get?.(sid) ?? null
            if (!workerAgent && typeof ctx.sessionController?.resolveAgent === 'function') {
              const resolved = await ctx.sessionController.resolveAgent(sid).catch(() => null)
              if (resolved && !('error' in resolved)) workerAgent = resolved.agent ?? resolved
            }
            if (!workerAgent || !policySvc || typeof policySvc.setAllowedHosts !== 'function'
              || typeof policySvc.setCurrentHost !== 'function' || typeof policySvc.currentHost !== 'function') {
              throw new Error(`Remote host "${plannedExecHostHandle}" cannot be bound: execHostPolicy or worker agent unavailable`)
            }
            let remoteCwd = null
            if (typeof execHostsSvc?.handle === 'function' && typeof execHostsSvc?.capabilities === 'function') {
              const caps = await execHostsSvc.capabilities(
                execHostsSvc.handle(plannedExecHostHandle),
                { signal: AbortSignal.timeout(PROMPT_TIMEOUT_MS) },
              )
              if (typeof caps?.cwd === 'string' && caps.cwd.startsWith('/')) remoteCwd = caps.cwd
            }
            if (!remoteCwd && typeof opts.cwd === 'string' && opts.cwd.trim().startsWith('/')) {
              remoteCwd = opts.cwd.trim()
            }
            if (!remoteCwd) {
              throw new Error(`Remote host "${plannedExecHostHandle}" did not report a usable remote working directory`)
            }
            const hostTarget = { kind: 'exec-host', id: plannedExecHostHandle, cwd: remoteCwd }
            policySvc.setAllowedHosts(workerAgent.session, [hostTarget])
            await policySvc.setCurrentHost(workerAgent, hostTarget, AbortSignal.timeout(PROMPT_TIMEOUT_MS))
            const bound = policySvc.currentHost(workerAgent.session)
            if (bound?.kind !== 'exec-host' || bound.id !== plannedExecHostHandle) {
              throw new Error(`Remote host binding verification failed for "${plannedExecHostHandle}"`)
            }
            actualRemoteCwd = typeof bound.cwd === 'string' && bound.cwd ? bound.cwd : remoteCwd
            actualTargetHost = bound.id
          }
          if (roleId) {
            const assigned = await globalThis[ROLES_BRIDGE_KEY].assignSessionRole(sid, roleId)
            if (assigned === false || assigned?.ok === false || assigned?.error) throw new Error('Worker role unavailable')
          }
          const actualModel = await cosRt.readSessionModelSelection(sid) ?? normalizeModelSelection(started.modelSelection)
          if (modelSel && (actualModel?.provider !== modelSel.provider || actualModel.model !== modelSel.model
            || (modelSel.reasoningEffort && actualModel.reasoningEffort !== modelSel.reasoningEffort))) {
            throw new Error('Worker model selection not confirmed')
          }
          if (acpPlan) {
            const acpBridge = cosRt.getAcpWorkbenchBridge()
            if (!acpBridge || typeof acpBridge.prepareSession !== 'function') {
              throw new Error(`ACP bridge became unavailable before preparing ${acpPlan.providerId}`)
            }
            acpPreparedRoute = acpPlan.route
            const prep = await acpBridge.prepareSession({
              sessionId: sid,
              route: acpPlan.route,
              ...(acpPlan.modeId ? { modeId: acpPlan.modeId } : {}),
              bypass: acpPlan.bypass === true,
            })
            if (!prep?.ok) {
              throw new Error(prep?.message || `Failed to prepare ACP session (${prep?.code || 'prepare_failed'})`)
            }
          }
          const { live, current } = await getCurrentTask()
          if (!current.task.sessionIds?.includes(sid)) throw new Error('Worker is no longer bound to the task')
          let readProjection = false
          const pointer = async info => {
            const uid = info.task.id
            const id = info.identifier
            if (!/^[\w-]+-\d+$/.test(id)) throw new Error('Invalid task identifier')
            const path = join(store.boardRoot, 'tasks', id + '.md')
            let rev = info.task.rev
            if (!Number.isSafeInteger(rev)) {
              readProjection = true
              const card = await readFile(path, 'utf8')
              const header = card.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? ''
              if (header.match(/^uid: +(\S+)\s*$/m)?.[1] !== uid || header.match(/^id: +(\S+)\s*$/m)?.[1] !== id) {
                throw new Error('Task projection does not match the live binding')
              }
              rev = Number(header.match(/^rev: +(\d+)\s*$/m)?.[1])
              if (!Number.isSafeInteger(rev)) throw new Error('Task revision unavailable')
            }
            return { uid, id, path, rev }
          }
          boundTask = await pointer(current)
          inputs = await Promise.all([...new Set([current.task.parentId, ...(current.task.dependsOn ?? [])])]
            .filter(id => id && id !== effectiveTaskId)
            .map(id => cosRt.resolveBoardTask(live, id)).filter(Boolean).map(pointer))
          if (readProjection) {
            const { current: confirmed } = await getCurrentTask()
            if (!confirmed.task.sessionIds?.includes(sid) || confirmed.identifier !== boundTask.id
              || confirmed.task.version !== current.task.version || confirmed.task.rev !== current.task.rev) {
              throw new Error('Task binding changed while reading the board projection')
            }
          }
          let baselineGit = await probeWorkerGitFact(cwd, null, actualExecutionTarget, {
            ctx,
            machineId: plannedDaemonMachineId,
            targetHost: actualTargetHost,
            policyEnvelope: signedPolicy?.envelope ?? null,
          }).catch(() => null)
          let resolvedRepoCwd = null
          const shouldResolveFallbackRepo = !plannedDaemonMachineId
            && !baselineGit?.available
            && (baselineGit?.reason === 'not_git_repo' || !cwd)
            && (Boolean(activeChainGrant) || (Array.isArray(writePaths) && writePaths.length > 0))
          if (shouldResolveFallbackRepo) {
            const candidates = collectFallbackRepoCandidates({
              boardState: live ?? boardState,
              targetDesk,
              writePaths,
              explicitCwd: cwd,
              briefText: [current?.task?.title, current?.task?.description, opts.prompt, opts.brief].filter(Boolean).join('\n'),
            })
            for (const cand of candidates.slice(0, 6)) {
              const probed = await probeWorkerGitFact(cand, null, actualExecutionTarget, {
                ctx,
                machineId: plannedDaemonMachineId,
                targetHost: actualTargetHost,
                policyEnvelope: signedPolicy?.envelope ?? null,
              }).catch(() => null)
              if (probed?.available) {
                baselineGit = probed
                resolvedRepoCwd = cand
                break
              }
            }
          }
          const effectiveAllowedBranch = allowedBranch || (effectiveGrantTier === 'edit_commit_push' && useWorktree ? branchName : null)
          const normalizedBudget = normalizeLeaseBudget(opts.budget ?? activeChainGrant?.stepSpecs?.[effectiveTaskId]?.budget ?? null)
          const allowTestEdits = typeof opts.allowTestEdits === 'boolean'
            ? opts.allowTestEdits
            : (typeof activeChainGrant?.stepSpecs?.[effectiveTaskId]?.allowTestEdits === 'boolean'
                ? activeChainGrant.stepSpecs[effectiveTaskId].allowTestEdits
                : undefined)
          const grantMeta = {
            issuedBy: activeChainGrant
              ? 'chain_grant'
              : (internalOpts?.ownerInitiated
                  ? 'owner_action_card'
                  : (activeGrant ? (activeGrant.source || 'router_grant') : (comboGrantJudgeResult?.ok ? 'owner_turn_judged' : 'owner_turn'))),
            ...(effectiveAllowedBranch ? { allowedBranch: effectiveAllowedBranch } : {}),
            ...(effectiveGrantReason ? { reason: effectiveGrantReason } : {}),
            ...(allowCardReceipt === true ? { allowCardReceipt: true } : {}),
            ...(allowServiceRestart ? { allowServiceRestart: true } : {}),
            ...(allowTestEdits !== undefined ? { allowTestEdits } : {}),
          }
          const capabilityLease = normalizeCapabilityLease({
            grantTier: effectiveGrantTier,
            allowServiceRestart,
            writePaths,
            allowTestEdits,
            budget: normalizedBudget,
            issuedBy: grantMeta.issuedBy,
            reason: effectiveGrantReason,
            expiresAt: activeChainGrant?.expiresAt ?? null,
          })
          record = {
            ...metadata, sessionId: sid, identifier: current.identifier,
            ...(writePaths !== undefined ? { writePaths } : {}),
            ...(normalizedBudget ? { budget: normalizedBudget } : {}),
            capabilityLease,
            runProgress: 'running',
            ...(overlap.length > 0 ? { writePathsConflictWarning: { overlappingPaths: overlap, conflicts: conflictCheck.conflicts } } : {}),
            grantTier: effectiveGrantTier,
            grantMeta,
            autoDonePolicy: effectiveAutoDonePolicy,
            ...(activeChainGrant ? { chainId: activeChainGrant.chainId } : {}),
            ...(isSharedChainWorktree && sharedChainWorktree?.path ? { sharedWorktreePath: sharedChainWorktree.path } : {}),
            ...(resolvedRepoCwd ? { repoCwd: resolvedRepoCwd } : {}),
            ...(baselineGit?.available && baselineGit.headSha ? { baseHeadSha: baselineGit.headSha } : {}),
            ...(baselineGit?.available && baselineGit.branch ? { baseBranch: baselineGit.branch } : {}),
            ...(baselineGit?.available && baselineGit.dirty === true ? { baseDirty: true } : {}),
            ...(baselineGit?.available && baselineGit.dirtyFingerprint ? { baseDirtyFingerprint: baselineGit.dirtyFingerprint } : {}),
            ...(baselineGit?.available && baselineGit.dirtyFileDigests && Object.keys(baselineGit.dirtyFileDigests).length > 0
              ? { baseDirtyFileDigests: baselineGit.dirtyFileDigests }
              : {}),
            ...(typeof current.task.version === 'number' && Number.isInteger(current.task.version) ? { boundTaskRev: current.task.version } : {}),
            boundNoteCount: Array.isArray(current.task.notes) ? current.task.notes.length : 0,
            boundEvidenceCount: Array.isArray(current.task.evidences) ? current.task.evidences.length : 0,
            title: current.task.title, cwd,
            ...(actualRemoteCwd ? { remoteCwd: actualRemoteCwd } : {}),
            useWorktree, watch: started.watch ?? watch,
            dispatchDepth: started.dispatchDepth ?? nextDepth,
            ...(roleId ? { roleId } : {}),
            ...(branchName ? { branchName } : {}),
            ...(baseRef ? { baseRef } : {}),
            ...(actualExecutionTarget ? { executionTarget: actualExecutionTarget } : {}),
            ...(actualTargetHost ? { targetHost: actualTargetHost } : {}),
            ...(plannedDaemonMachineId ? { machineId: plannedDaemonMachineId, bindingMode: 'dshd', remoteRepoPath: explicitCwd } : {}),
            ...(remoteWorktree?.path ? { remoteWorktreePath: remoteWorktree.path } : {}),
            ...(signedPolicy?.spec?.policyId ? { policyId: signedPolicy.spec.policyId, policySigned: signedPolicy.signed === true } : {}),
            ...(requestedExecutionTarget ? { requestedExecutionTarget } : {}),
            ...(requestedTargetHost ? { requestedTargetHost } : {}),
            ...(executionDegraded ? { executionDegraded: true } : {}),
            ...(executionWarning ? { executionWarning } : {}),
            workerTier: resolvedWorkerModel.workerTier,
            ...(actualModel ? { modelSelection: actualModel } : {}),
            ...(resolvedWorkerModel.fallbackToDefault ? { workerTierFallback: true } : {}),
            engine: resolvedEngineKey,
            ...(acpPlan ? { acpProviderId: acpPlan.providerId } : {}),
            ...(acpPlan?.modeId ? { acpModeId: acpPlan.modeId } : {}),
            ...(acpDegraded ? { acpDegraded: true } : {}),
          }
          if (activeChainGrant) {
            await store.bindChainDispatchSession(targetDesk.id, activeChainGrant.chainId, effectiveTaskId, {
              dispatchId,
              sessionId: sid,
              identifier: current.identifier,
              ...(resolvedRepoCwd ? { repoCwd: resolvedRepoCwd } : {}),
              ...(baselineGit?.available && baselineGit.headSha ? { baseHeadSha: baselineGit.headSha } : {}),
              ...(baselineGit?.available && baselineGit.dirtyFingerprint ? { baseDirtyFingerprint: baselineGit.dirtyFingerprint } : {}),
              ...(baselineGit?.available && baselineGit.dirtyFileDigests ? { baseDirtyFileDigests: baselineGit.dirtyFileDigests } : {}),
            }).catch(() => {})
          }
          if (mode !== 'blank') {
            const exemptWritePaths = effectiveGrantTier === 'read_only'
              ? [
                  sharedCtx?.assignedNotePath || store.deskWorkerNotesDir?.(targetDesk.id),
                  ...(sid && store.boardRoot
                    ? [join(resolvePath(store.boardRoot, '..', '..'), 'run', cosRt.safeSessionSegment(sid), 'scratch')]
                    : []),
                ].filter(Boolean)
              : undefined
            const upstreamReceiptsBlock = activeChainGrant
              ? buildUpstreamChainReceiptsBlock(activeChainGrant, current.task.dependsOn ?? [])
              : ''
            const prompt = prependSkillsToPrompt(buildWorkerKickoff({
              brief: combinedBrief, boundTask, inputs, readPaths, writePaths, exemptWritePaths, dispatchId,
              baseRef: useWorktree ? effectiveBaseRef : null,
              grantTier: effectiveGrantTier,
              allowedBranch: effectiveAllowedBranch,
              allowCardReceipt,
              allowServiceRestart,
              autoDonePolicy: effectiveAutoDonePolicy,
              ...(activeChainGrant
                ? {
                    chainStep: {
                      chainId: activeChainGrant.chainId,
                      isTerminal: chainGuardResult?.isTerminal === true,
                      grantTier: effectiveGrantTier,
                    },
                    upstreamReceiptsBlock,
                  }
                : {}),
            }), dispatchSkills)
            await store.markPendingPrompting?.(targetDesk.id, dispatchId, record).catch(() => {})
            prompting = true
            const response = await ctx.sessionController.prompt({
              requestId: dispatchId, sessionId: sid, mode: 'queue', content: [{ type: 'text', text: prompt }],
            }, AbortSignal.timeout(PROMPT_TIMEOUT_MS))
            if (response?.accepted !== true) throw new Error('Worker prompt was not acknowledged')
          }
        } catch (err) {
          const startedSid = started?.sessionId ?? null
          const extra = { dispatchId, taskId: effectiveTaskId, identifier: matchedIdent, sessionId: startedSid }
          if (prompting) {
            dispatchSucceeded = true
            throw new CosHttpError('Prompt acceptance unknown. Inspect the bound session; do not resend.', 409, 'dispatch_outcome_unknown', extra)
          }
          if (acpPreparedRoute && startedSid) {
            try {
              cosRt.getAcpWorkbenchBridge()?.clearPreparedSession?.({
                sessionId: startedSid,
                route: acpPreparedRoute,
              })
            } catch {}
          }
          if (startedSid) {
            const cleanupErrors = []
            try {
              await Promise.resolve(tb.runOp({
                action: 'unlink_session',
                taskId: effectiveTaskId,
                sessionId: startedSid,
              }, { actor: 'chief-of-staff-rollback' }))
            } catch (error) {
              cleanupErrors.push(`unlink: ${error?.message ?? error}`)
              cosRt.logAsyncError('rollback-unlink-session', error)
            }
            const wsCtrl = ctx.get?.('workspaceController')
            const wsReg = ctx.get?.('workspaceRegistry')
            try {
              if (typeof wsCtrl?.archiveSession === 'function') {
                await Promise.resolve(wsCtrl.archiveSession({ sessionId: startedSid, stopActivity: true }))
              } else if (typeof wsReg?.archiveSession === 'function') {
                await Promise.resolve(wsReg.archiveSession(startedSid))
              } else {
                cleanupErrors.push('archive: unavailable')
              }
            } catch (error) {
              cleanupErrors.push(`archive: ${error?.message ?? error}`)
              cosRt.logAsyncError('rollback-archive-session', error)
            }
            if (remoteWorktree && plannedDaemonMachineId) {
              try {
                await removeRemoteWorktree(ctx, {
                  machineId: plannedDaemonMachineId,
                  repoPath: explicitCwd,
                  worktreePath: remoteWorktree.path,
                  force: true,
                  policyEnvelope: signedPolicy?.envelope ?? null,
                })
              } catch (error) {
                cleanupErrors.push(`remote-worktree: ${error?.message ?? error}`)
                cosRt.logAsyncError('rollback-remote-worktree-cleanup', error)
              }
            } else if (started?.worktreeCreated === true || started?.useWorktree === true || effectiveUseWorktree) {
              const worktreesSvc = ctx.get?.('worktrees')
              if (typeof worktreesSvc?.cleanupOf === 'function') {
                let timer = null
                try {
                  const scheduled = await Promise.resolve(worktreesSvc.cleanupOf(startedSid, null))
                  if (scheduled && Number.isInteger(scheduled.revision) && scheduled.status === 'scheduled') {
                    await Promise.race([
                      Promise.resolve(worktreesSvc.cleanupOf(startedSid, scheduled.revision)),
                      new Promise(resolve => {
                        timer = setTimeout(resolve, 5000)
                        timer.unref?.()
                      }),
                    ])
                  }
                } catch (error) {
                  cleanupErrors.push(`worktree: ${error?.message ?? error}`)
                  cosRt.logAsyncError('rollback-worktree-cleanup', error)
                } finally {
                  if (timer) clearTimeout(timer)
                }
              }
            }
            if (cleanupErrors.length === 0) {
              extra.sessionId = null
              extra.sessionRolledBack = true
            } else {
              extra.sessionRolledBack = false
              extra.cleanupErrors = cleanupErrors
            }
          }
          await store.cancelPreparedDispatch(targetDesk.id, dispatchId).catch(error => cosRt.logAsyncError('clear-dispatch', error))
          throw new CosHttpError(`Worker not started: ${err.message ?? err}`, 409, 'dispatch_precondition_failed', extra)
        }
        dispatchSucceeded = true
        const saved = await store.recordDispatch(targetDesk.id, record).catch(err => {
          cosRt.logAsyncError('record-dispatch', err)
          return null
        })
        if (record.sessionId) {
          trackedWorkersBySession.set(record.sessionId, {
            deskId: targetDesk.id,
            taskId: record.taskId ?? null,
            identifier: record.identifier ?? null,
            engine: record.engine ?? null,
            acpProviderId: record.acpProviderId ?? null,
            reasoningEffort: record.modelSelection?.reasoningEffort ?? null,
            workerTier: record.workerTier ?? null,
            grantTier: record.grantTier ?? effectiveGrantTier,
          })
          cosRt.trackedWorkersDispatchesRev = store.getRevisions().dispatchesRev
        }
        if ((isElevatedComboGrant || allowServiceRestart) && targetDesk.activeSessionId) {
          setBoundedMap(sessionComboGrants, targetDesk.activeSessionId, {
            authorityTier: 'owner_combo',
            grantTier: effectiveGrantTier,
            capabilities: capabilitiesForGrantTier(effectiveGrantTier, { allowCardReceipt, allowServiceRestart }),
            allowedProjects: [resolvedProjectId],
            allowedBranch: record.grantMeta?.allowedBranch ?? null,
            issuedBy: record.grantMeta?.issuedBy ?? 'owner_turn',
            reason: record.grantMeta?.reason ?? null,
            expiresAt: Date.now() + TURN_MODE_TTL_MS,
          }, MAX_SESSION_CACHE)
          cosRt.bumpRuntimeMetaRev()
        }
        const bookkeepingPending = !saved || saved.bookkeepingPending === true
        if (isExistingTask) {
          await store.consumeNeedsAttentionForTask(targetDesk.id, {
            taskId: record.taskId, identifier: record.identifier, excludeSessionId: record.sessionId,
          }).catch(err => cosRt.logAsyncError('consume-dispatched-attention', err))
          await store.consumeUnblockedForTask(targetDesk.id, {
            taskId: record.taskId, identifier: record.identifier,
          }).catch(err => cosRt.logAsyncError('consume-dispatched-unblocked', err))
          cosRt.cachedFullState = null
        }
        const display = sanitizeDisplay({
          v: 1, kind: 'task', id: record.taskId, identifier: record.identifier,
          title: record.title, projectId: resolvedProjectId, projectName: initialProject.name,
          deskId: targetDesk.id, deskName: targetDesk.name,
          workspaceName: record.cwd.split(/[\\/]/).filter(Boolean).pop(),
          useWorktree: record.useWorktree, workspaceConflict: cwdConflicts.length > 0,
          branchName: record.branchName, baseRef: record.baseRef, capturedAt: Date.now(),
        })
        const dispatchResult = {
          ...record, ...recommendation, display, ok: true, bookkeepingPending,
          prompted: mode !== 'blank', dispatchedBy: 'chief-of-staff',
          boundTask, inputs,
          ...(readPaths !== undefined ? { readPaths } : {}),
          ...(modelSel ? { requestedModelSelection: modelSel } : {}),
          ...(roleId ? { requestedRoleId: roleId } : {}),
          ...(effectiveUseWorktree && effectiveBaseRef ? { requestedBaseRef: effectiveBaseRef } : {}),
          ...(resolvedWorkerModel.fallbackToDefault ? { requestedWorkerTier: 'fast' } : {}),
          ...(mode !== 'blank' ? { skills: dispatchSkills } : {}),
          ...(cwdConflicts.length > 0
            ? {
                warnings: [{
                  code: 'concurrent_same_cwd',
                  message: `${cwdConflicts.length} active non-worktree worker(s) already running in ${explicitCwd}; consider useWorktree: true to avoid file edit collisions.`,
                  cwd: explicitCwd,
                  conflictingWorkers: cwdConflicts,
                }],
              }
            : {}),
        }

        if (overlap.length) {
          dispatchResult.warnings ??= []
          dispatchResult.warnings.push({ code: 'overlapping_write_paths', paths: overlap, message: overlapNotice })
        }
        if (executionWarning) {
          dispatchResult.warnings ??= []
          dispatchResult.warnings.push(executionWarning)
        }
        if (acpReadonlyAdvisory) {
          dispatchResult.warning = acpReadonlyAdvisory
          dispatchResult.warnings ??= []
          dispatchResult.warnings.push(acpReadonlyAdvisory)
        }
        if (signedPolicy?.envelope) dispatchResult.policyEnvelope = signedPolicy.envelope
        delete dispatchResult.idempotencyKeyHash
        delete dispatchResult.fingerprint
        if (internalOpts?.fromOfflineQueue === true && typeof store.removeOfflineDispatch === 'function') {
          await store.removeOfflineDispatch(targetDesk.id, {
            queueId: internalOpts.offlineQueueId ?? null,
            taskId: record.taskId,
          }).catch(err => cosRt.logAsyncError('remove-offline-dispatch', err))
        }
        if (idemKey) {
          recentNewTaskDispatches.set(idemKey, {
            result: dispatchResult, fingerprint,
            expiresAt: Date.now() + NEW_TASK_IDEMPOTENCY_TTL_MS,
          })
          cosRt.pruneNewTaskIdempotencyCache()
        }
        return dispatchResult
      } finally {
        if (reservedSlot) {
          const curInFlight = (inFlightDispatchCountByDesk.get(targetDesk.id) ?? 1) - 1
          if (curInFlight > 0) inFlightDispatchCountByDesk.set(targetDesk.id, curInFlight)
          else inFlightDispatchCountByDesk.delete(targetDesk.id)
          if (!dispatchSucceeded && effectiveMaxDispatchesPerRun !== null) {
            const curRun = runDispatchCounts.get(runKey)
            if (curRun) {
              const nextCnt = curRun.count - 1
              if (nextCnt > 0) runDispatchCounts.set(runKey, { ...curRun, count: nextCnt })
              else runDispatchCounts.delete(runKey)
            }
          }
        }
      }
    }

    const flight = {
      deskId: targetDesk.id, projectId: resolvedProjectId, writePaths, fingerprint,
      promise: Promise.resolve().then(executeLockedDispatch),
    }
    for (const key of lockKeys) inFlightDispatches.set(key, flight)
    try {
      return await flight.promise
    } finally {
      activeDispatchIds.delete(dispatchId)
      for (const key of lockKeys) {
        if (inFlightDispatches.get(key) === flight) inFlightDispatches.delete(key)
      }
    }
  }

  const runGitLocal = async (cwd, args) => {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: 15_000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    })
    return typeof stdout === 'string' ? stdout.trim() : ''
  }

  const ensureChainSharedWorktree = async ({ chainId, repoRoot, baseRef = null, branchPrefix = null }) => {
    const cleanRoot = typeof repoRoot === 'string' ? repoRoot.trim() : ''
    if (!cleanRoot) {
      throw new CosHttpError('Cannot create shared_worktree: repository cwd is missing', 400, 'chain_missing_repo_cwd')
    }
    const lockKey = await cosRt.canonicalizeNearestPath(cleanRoot) || cleanRoot
    return cosRt.withWorktreeCreateLock(lockKey, async () => {
      let topLevel
      try {
        topLevel = await runGitLocal(cleanRoot, ['rev-parse', '--show-toplevel'])
      } catch {
        throw new CosHttpError(`Cannot create shared_worktree: "${cleanRoot}" is not a git repository`, 400, 'chain_not_git_repo')
      }
      const slug = chainId.replace(/^chn_/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || randomUUID().slice(0, 8)
      const prefix = typeof branchPrefix === 'string' && branchPrefix.trim()
        ? branchPrefix.trim().replace(/\/+$/, '')
        : 'cos'
      const branch = `${prefix}/chain-${slug}`.slice(0, 120)
      const worktreeDir = join(topLevel, '.worktrees')
      const worktreePath = join(worktreeDir, `cos-chain-${slug}`)
      let effectiveBaseRef = typeof baseRef === 'string' && baseRef.trim() ? baseRef.trim() : ''
      if (!effectiveBaseRef) {
        try {
          const curBranch = await runGitLocal(topLevel, ['rev-parse', '--abbrev-ref', 'HEAD'])
          effectiveBaseRef = curBranch && curBranch !== 'HEAD' ? curBranch : 'HEAD'
        } catch {
          effectiveBaseRef = 'HEAD'
        }
      }
      let exists = false
      try {
        await access(worktreePath)
        exists = true
      } catch {}
      if (!exists) {
        await mkdir(worktreeDir, { recursive: true })
        let branchExists = false
        try {
          await runGitLocal(topLevel, ['rev-parse', '--verify', `refs/heads/${branch}`])
          branchExists = true
        } catch {}
        try {
          if (branchExists) {
            await runGitLocal(topLevel, ['worktree', 'add', worktreePath, branch])
          } else {
            await runGitLocal(topLevel, ['worktree', 'add', '-b', branch, worktreePath, effectiveBaseRef])
          }
        } catch (err) {
          throw new CosHttpError(
            `Failed to create shared chain worktree at ${worktreePath}: ${err?.message ?? err}`,
            500,
            'chain_worktree_create_failed',
          )
        }
      }
      return {
        path: worktreePath,
        branch,
        baseRef: effectiveBaseRef,
        repoRoot: topLevel,
      }
    })
  }

  const dispatchChainStep = async ({ desk, chain, taskId, boardState = null, allowDuplicate = false }) => {
    const targetDesk = desk && typeof desk === 'object' ? desk : cosRt.registry.desks.find(d => d.id === chain?.deskId)
    if (!targetDesk) {
      throw new CosHttpError('Desk not found for chain step dispatch', 404, 'desk_not_found')
    }
    const freshChain = await store.getChain(targetDesk.id, chain.chainId)
    if (!freshChain) {
      return { ok: false, skipped: true, code: 'chain_not_found' }
    }
    const guard = await cosRt.validateChainDispatchGuardrails({
      chain: freshChain,
      taskId,
      targetDesk,
    })
    if (!guard.ok) {
      return { ok: false, skipped: true, code: guard.code, message: guard.message }
    }
    const requireSingleFlight = freshChain.workspaceStrategy !== 'per_wave_worktree'
    const preDispatchId = `dsp_chn_${randomUUID().slice(0, 12)}`
    const wa = await store.recordChainDispatchWriteAhead(
      targetDesk.id,
      freshChain.chainId,
      taskId,
      { dispatchId: preDispatchId },
      { requireSingleFlight },
    )
    if (!wa.ok) {
      return { ok: false, skipped: true, code: wa.code, chain: wa.chain }
    }
    const stepSpec = freshChain.stepSpecs?.[taskId] ?? {}
    const effectiveGrantTier = resolveEffectiveGrantTier({
      grantTier: stepSpec.grantTier ?? freshChain.maxGrantTier,
      writePaths: stepSpec.writePaths,
    })
    const stepOpts = {
      deskId: targetDesk.id,
      taskId,
      grantTier: effectiveGrantTier,
      ...(stepSpec.writePaths !== undefined ? { writePaths: stepSpec.writePaths } : {}),
      ...(stepSpec.readPaths !== undefined ? { readPaths: stepSpec.readPaths } : {}),
      ...(stepSpec.engine ? { engine: stepSpec.engine } : {}),
      ...(stepSpec.acpModeId ? { acpModeId: stepSpec.acpModeId } : {}),
      ...(stepSpec.workerTier ? { workerTier: stepSpec.workerTier } : {}),
      ...(stepSpec.brief ? { brief: stepSpec.brief } : {}),
      ...(stepSpec.roleId ? { roleId: stepSpec.roleId } : {}),
      ...(stepSpec.skills ? { skills: stepSpec.skills } : {}),
      ...(stepSpec.allowedBranch ? { allowedBranch: stepSpec.allowedBranch } : {}),
      ...(stepSpec.allowServiceRestart === true ? { allowServiceRestart: true } : {}),
      ...(freshChain.sharedWorktree?.branch ? { branchName: freshChain.sharedWorktree.branch } : {}),
      ...(freshChain.sharedWorktree?.baseRef ? { baseRef: freshChain.sharedWorktree.baseRef } : {}),
      grantReason: freshChain.grantReason || `ChainGrant ${freshChain.chainId}`,
      useWorktree: freshChain.workspaceStrategy !== 'local_direct',
      watch: 'inbox',
      autoDonePolicy: 'auto',
      ...(allowDuplicate === true ? { allowDuplicate: true } : {}),
    }
    try {
      const result = await dispatchTask(stepOpts, null, {
        ownerInitiated: false,
        chainGrant: wa.chain,
        sharedWorktree: wa.chain.sharedWorktree ?? null,
        chainWriteAhead: true,
        source: 'chain_grant',
      })
      return { ok: true, chain: await store.getChain(targetDesk.id, freshChain.chainId), dispatch: result }
    } catch (err) {
      const stopDetail = err instanceof CosHttpError
        ? `${err.code}: ${err.message}`
        : String(err?.message ?? err)
      const stopped = await store.completeChainStep(targetDesk.id, freshChain.chainId, taskId, {
        nextStatus: 'stopped_failed',
        stopReason: 'dispatch_error',
        stopDetail,
        clearDispatchedIfUnlaunched: true,
      }).catch(() => null)
      await cosRt.notifyChainHalt?.({
        desk: targetDesk,
        chain: stopped ?? freshChain,
        taskId,
        stopReason: 'dispatch_error',
        stopDetail,
      }).catch(() => {})
      return {
        ok: false,
        code: err instanceof CosHttpError ? err.code : 'dispatch_error',
        message: stopDetail,
        chain: stopped ?? freshChain,
      }
    }
  }

  const startChainGrant = async ({
    desk = null,
    deskId = null,
    taskIds = [],
    maxGrantTier = 'edit_verify',
    workspaceStrategy = null,
    ttlMinutes = null,
    stepOverrides = null,
    title = '',
    grantReason = '',
    authorizedBy = 'owner_action_card',
    allowTerminalPushOrRestart = false,
    callerSessionId = null,
  } = {}) => {
    await cosRt.ensureReady()
    const tb = cosRt.getTaskBoard()
    if (!tb) throw new CosHttpError('Task board is not available', 503, 'task_board_unavailable')
    const targetDesk = desk ?? cosRt.resolveTargetDesk({ deskId }, callerSessionId)
    if (targetDesk.paused) {
      throw new CosHttpError(`Desk "${targetDesk.id}" is paused`, 409, 'desk_paused')
    }
    const routerMode = await cosRt.getEventRouterMode()
    if (routerMode === 'freeze') {
      throw new CosHttpError('event-router is in freeze mode; cannot start ChainGrant', 423, 'ROUTER_FROZEN')
    }
    const boardState = await tb.getState()
    const resolvedTaskIds = []
    const refToUid = new Map()
    for (const rawRef of Array.isArray(taskIds) ? taskIds : []) {
      const info = cosRt.resolveBoardTask(boardState, rawRef)
      if (!info?.task?.id) {
        throw new CosHttpError(`Chain task "${rawRef}" was not found on the task board`, 404, 'chain_task_not_found', { taskRef: rawRef })
      }
      if (!resolvedTaskIds.includes(info.task.id)) resolvedTaskIds.push(info.task.id)
      refToUid.set(String(rawRef).trim(), info.task.id)
      if (info.identifier) refToUid.set(info.identifier, info.task.id)
      refToUid.set(info.task.id, info.task.id)
    }
    const mappedStepSpecs = {}
    if (stepOverrides && typeof stepOverrides === 'object' && !Array.isArray(stepOverrides)) {
      for (const [k, spec] of Object.entries(stepOverrides)) {
        const uid = refToUid.get(String(k).trim())
        if (uid && spec && typeof spec === 'object') {
          mappedStepSpecs[uid] = spec
        }
      }
    }
    const allDispatches = await store.getAllDispatches(cosRt.registry)
    const sessionDeskMap = new Map(allDispatches.map(r => [r.sessionId, r.deskId]))
    const validated = validateChainGrantSpec({
      allowedTaskIds: resolvedTaskIds,
      boardState,
      desk: targetDesk,
      registry: cosRt.registry,
      maxGrantTier,
      workspaceStrategy,
      stepSpecs: mappedStepSpecs,
      allowTerminalPushOrRestart: allowTerminalPushOrRestart === true,
      sessionDeskMap,
    })
    if (!validated.ok) {
      throw new CosHttpError(validated.message, validated.status, validated.code)
    }

    // Resolve repository root from first task project or desk cwd
    const firstTask = (boardState.tasks ?? []).find(t => t.id === validated.allowedTaskIds[0])
    const firstProject = (boardState.projects ?? []).find(p => p.id === firstTask?.projectId) ?? null
    const repoCwd = firstProject?.cwd || targetDesk.cwd || null

    if (validated.workspaceStrategy === 'local_direct' && repoCwd) {
      const runtimeSnap = tb.getRuntimeSnapshot?.() ?? {}
      const archivedSet = new Set(tb.getArchivedSessionIds?.() ?? [])
      const now = Date.now()
      const normTarget = await cosRt.canonicalizeNearestPath(repoCwd)
      for (const rec of allDispatches) {
        if (!cosRt.isActiveDispatchRecord(rec, { now, runtimeSnap, archivedSet })) continue
        if (rec.useWorktree === true) continue
        const recCwd = rec.cwd || ''
        if (!recCwd) continue
        const normRec = await cosRt.canonicalizeNearestPath(recCwd)
        if (normRec && normTarget && normRec === normTarget) {
          throw new CosHttpError(
            `local_direct chain blocked: active worker "${rec.sessionId}" is already running in ${repoCwd}. Use shared_worktree instead.`,
            409,
            'chain_local_direct_conflict',
            { conflictingSessionId: rec.sessionId, cwd: repoCwd },
          )
        }
      }
    }

    const chainId = `chn_${randomUUID().replace(/-/g, '').slice(0, 14)}`
    let sharedWorktree = null
    if (validated.workspaceStrategy === 'shared_worktree') {
      const defaults = targetDesk.dispatchDefaults ?? normalizeDispatchDefaults({})
      sharedWorktree = await ensureChainSharedWorktree({
        chainId,
        repoRoot: repoCwd,
        baseRef: defaults.baseRef ?? null,
        branchPrefix: defaults.branchPrefix ?? null,
      })
    }

    const now = Date.now()
    const ttlMs = Number.isInteger(ttlMinutes) && ttlMinutes >= 15
      ? Math.min(CHAIN_MAX_TTL_MS, ttlMinutes * 60_000)
      : CHAIN_DEFAULT_TTL_MS
    const newChain = await store.upsertChain(targetDesk.id, {
      chainId,
      deskId: targetDesk.id,
      status: 'active',
      authorizedBy,
      ...(typeof title === 'string' && title.trim() ? { title: title.trim() } : {}),
      grantReason: grantReason || `Owner approved ${validated.allowedTaskIds.length}-step ${maxGrantTier} chain`,
      createdAt: now,
      expiresAt: now + ttlMs,
      updatedAt: now,
      maxGrantTier,
      workspaceStrategy: validated.workspaceStrategy,
      sharedWorktree,
      allowedTaskIds: validated.allowedTaskIds,
      terminalTaskIds: validated.terminalTaskIds,
      stepSpecs: validated.stepSpecs,
      budget: {
        maxSteps: validated.allowedTaskIds.length,
        maxAttemptsPerTask: 1,
        hopCount: 0,
      },
      activeStepTaskId: null,
      dispatchedTaskIds: {},
      acceptedTaskIds: {},
      stopReason: null,
    })

    // Dispatch root wave(s): serial/shared_worktree launches first root; parallel/per_wave launches all roots
    const rootsToLaunch = validated.workspaceStrategy === 'per_wave_worktree'
      ? validated.rootTaskIds
      : validated.rootTaskIds.slice(0, 1)
    const launched = []
    for (const rootId of rootsToLaunch) {
      const stepRes = await dispatchChainStep({
        desk: targetDesk,
        chain: newChain,
        taskId: rootId,
        boardState,
      })
      launched.push({ taskId: rootId, ...stepRes })
      if (!stepRes.ok) break
    }
    const finalChain = await store.getChain(targetDesk.id, chainId)
    return {
      ok: launched.every(r => r.ok),
      chainId,
      chain: finalChain,
      launched,
    }
  }

  const stopChainGrant = async ({ deskId, chainId, reason = 'owner_stopped', status = 'stopped_cancelled' } = {}) => {
    await cosRt.ensureReady()
    const cleanId = typeof chainId === 'string' ? chainId.trim() : ''
    if (!cleanId) throw new CosHttpError('chainId is required', 400, 'invalid_chain_id')
    const targetDeskId = deskId || cosRt.registry?.defaultDeskId
    const existing = await store.getChain(targetDeskId, cleanId)
    if (!existing) throw new CosHttpError(`Chain "${cleanId}" not found`, 404, 'chain_not_found')
    const updated = await store.mutateChain(targetDeskId, cleanId, chain => {
      chain.status = status
      chain.stopReason = cleanOptStr(reason, 120) || 'owner_stopped'
      chain.activeStepTaskId = null
      return chain
    })
    return { ok: true, chainId: cleanId, chain: updated }
  }

  const resumeChainGrant = async ({ desk = null, deskId = null, chainId, fromTaskId = null, ttlMinutes = null, callerSessionId = null } = {}) => {
    await cosRt.ensureReady()
    const tb = cosRt.getTaskBoard()
    if (!tb) throw new CosHttpError('Task board is not available', 503, 'task_board_unavailable')
    const targetDesk = desk ?? cosRt.resolveTargetDesk({ deskId }, callerSessionId)
    if (targetDesk.paused) {
      throw new CosHttpError(`Desk "${targetDesk.id}" is paused`, 409, 'desk_paused')
    }
    const existing = await store.getChain(targetDesk.id, chainId)
    if (!existing) throw new CosHttpError(`Chain "${chainId}" not found`, 404, 'chain_not_found')
    if (existing.status === 'completed' || existing.status === 'superseded_done' || existing.status === 'archived') {
      throw new CosHttpError(`Chain "${chainId}" is already completed or archived`, 409, 'chain_already_completed')
    }
    const boardState = await tb.getState()
    const settled = isChainSettledOnBoard(existing, boardState)
    if (settled.allSettled) {
      await store.mutateChain(targetDesk.id, chainId, chain => {
        chain.status = 'superseded_done'
        chain.activeStepTaskId = null
        chain.stopReason = chain.stopReason || 'all_tasks_settled'
        return chain
      }).catch(() => {})
      throw new CosHttpError(`Chain "${chainId}" tasks are already completed or cancelled on the board`, 409, 'chain_already_completed')
    }
    const stages = Array.isArray(boardState.stages) ? boardState.stages : []
    const stageById = new Map(stages.map(s => [s.id, s]))
    const taskById = new Map((boardState.tasks ?? []).map(t => [t.id, t]))
    let resolvedFromUid = null
    if (fromTaskId) {
      const info = cosRt.resolveBoardTask(boardState, fromTaskId)
      resolvedFromUid = info?.task?.id ?? fromTaskId
      if (!existing.allowedTaskIds.includes(resolvedFromUid)) {
        throw new CosHttpError(`fromTaskId "${fromTaskId}" is not in chain "${chainId}"`, 400, 'chain_task_not_allowed')
      }
      const explicitTask = taskById.get(resolvedFromUid)
      const explicitCat = explicitTask?.statusId ? stageById.get(explicitTask.statusId)?.category : null
      if (existing.acceptedTaskIds?.[resolvedFromUid] || explicitCat === 'completed' || explicitCat === 'cancelled') {
        throw new CosHttpError(`fromTaskId "${fromTaskId}" is already settled on the board`, 409, 'chain_task_already_settled')
      }
    }

    // Determine next candidate task to dispatch
    const nextTaskId = resolvedFromUid ?? existing.allowedTaskIds.find(tid => {
      if (existing.acceptedTaskIds?.[tid]) return false
      const task = taskById.get(tid)
      if (!task) return false
      const cat = stageById.get(task.statusId)?.category
      if (cat === 'completed' || cat === 'cancelled') return false
      return !getTaskDependencyInfo(boardState, task).isBlockedByDeps
    })
    if (!nextTaskId) {
      throw new CosHttpError(`No eligible unblocked task remaining to resume in chain "${chainId}"`, 409, 'chain_no_resumable_task')
    }

    const now = Date.now()
    const ttlMs = Number.isInteger(ttlMinutes) && ttlMinutes >= 15
      ? Math.min(CHAIN_MAX_TTL_MS, ttlMinutes * 60_000)
      : CHAIN_DEFAULT_TTL_MS
    const resumed = await store.mutateChain(targetDesk.id, chainId, chain => {
      chain.status = 'active'
      chain.stopReason = null
      delete chain.stopDetail
      chain.activeStepTaskId = null
      if (now >= chain.expiresAt || ttlMinutes) {
        chain.expiresAt = Math.min(now + ttlMs, chain.createdAt + CHAIN_MAX_TTL_MS)
      }
      // Clear unaccepted failed dispatch ledger entry for nextTaskId so owner-approved resume can run it cleanly
      if (chain.dispatchedTaskIds?.[nextTaskId] && !chain.acceptedTaskIds?.[nextTaskId]) {
        delete chain.dispatchedTaskIds[nextTaskId]
        if (chain.budget.hopCount > 0) chain.budget.hopCount -= 1
      }
      return chain
    })

    const stepRes = await dispatchChainStep({
      desk: targetDesk,
      chain: resumed,
      taskId: nextTaskId,
      boardState,
      allowDuplicate: true,
    })
    const finalChain = await store.getChain(targetDesk.id, chainId)
    return {
      ok: stepRes.ok,
      chainId,
      resumedTaskId: nextTaskId,
      chain: finalChain,
      dispatch: stepRes.dispatch ?? null,
      ...(stepRes.ok ? {} : { code: stepRes.code, message: stepRes.message }),
    }
  }

  const reconcileSettledChains = async ({ deskId = null, boardState = null } = {}) => {
    const tb = cosRt.getTaskBoard?.()
    const effectiveBoard = boardState ?? (tb ? await Promise.resolve(tb.getState()).catch(() => null) : null)
    if (!effectiveBoard || !Array.isArray(effectiveBoard.tasks)) return { convergedCount: 0, convergedIds: [] }
    const targetDeskIds = deskId
      ? [deskId]
      : (cosRt.registry?.desks ?? []).map(d => d.id)
    const convergedIds = []
    for (const did of targetDeskIds) {
      const res = await store.reconcileChains(did, (chain, now) => {
        if (chain.status === 'completed' || chain.status === 'superseded_done' || chain.status === 'archived') return null
        const settled = isChainSettledOnBoard(chain, effectiveBoard)
        if (!settled.allSettled) return null
        chain.status = 'superseded_done'
        chain.activeStepTaskId = null
        chain.stopReason = chain.stopReason || 'all_tasks_settled'
        chain.updatedAt = now
        return chain
      }).catch(() => ({ updatedIds: [] }))
      if (Array.isArray(res?.updatedIds) && res.updatedIds.length > 0) {
        convergedIds.push(...res.updatedIds)
      }
    }
    return { convergedCount: convergedIds.length, convergedIds }
  }

  const archiveEndedChains = async ({ deskId = null, chainIds = null } = {}) => {
    await cosRt.ensureReady()
    const targetDeskId = deskId || cosRt.registry?.defaultDeskId
    const tb = cosRt.getTaskBoard?.()
    const boardState = tb ? await Promise.resolve(tb.getState()).catch(() => null) : null
    const existingList = await store.getChains(targetDeskId).catch(() => [])
    const explicitSet = Array.isArray(chainIds) && chainIds.length > 0
      ? new Set(chainIds.map(id => String(id ?? '').trim()).filter(Boolean))
      : null

    const targetIds = new Set()
    const archivedTaskSets = []
    for (const c of existingList) {
      if (!c || c.status === 'archived') continue
      const settled = isChainSettledOnBoard(c, boardState)
      const isLiveActive = c.status === 'active' && !settled.allSettled
      if (isLiveActive) continue
      const matchesExplicit = explicitSet ? explicitSet.has(c.chainId) : false
      const isEndedByDefault = !explicitSet && (
        settled.allSettled
        || c.status === 'completed'
        || c.status === 'superseded_done'
        || c.status === 'stopped_cancelled'
        || c.status === 'expired'
        || c.status === 'stopped_vetoed'
      )
      if (matchesExplicit || isEndedByDefault) {
        targetIds.add(c.chainId)
        archivedTaskSets.push(c.allowedTaskIds ?? [])
      }
    }
    // Also archive any older inactive chains whose task set overlaps >= 50% with archived chains so folded records do not resurface
    if (archivedTaskSets.length > 0) {
      for (const c of existingList) {
        if (!c || c.status === 'archived' || targetIds.has(c.chainId)) continue
        const settled = isChainSettledOnBoard(c, boardState)
        if (c.status === 'active' && !settled.allSettled) continue
        if (archivedTaskSets.some(ids => computeTaskSetOverlap(ids, c.allowedTaskIds ?? []) >= CHAIN_INACTIVE_OVERLAP_THRESHOLD)) {
          targetIds.add(c.chainId)
        }
      }
    }
    if (targetIds.size === 0) {
      return { ok: true, deskId: targetDeskId, archivedCount: 0, archivedIds: [] }
    }
    const res = await store.archiveChains(targetDeskId, c => targetIds.has(c.chainId))
    return {
      ok: true,
      deskId: targetDeskId,
      archivedCount: res.updatedIds.length,
      archivedIds: res.updatedIds,
    }
  }

  Object.assign(cosRt, {
    archiveEndedChains,
    dispatchChainStep,
    dispatchTask,
    ensureChainSharedWorktree,
    reconcileSettledChains,
    resumeChainGrant,
    startChainGrant,
    stopChainGrant,
  })
}
