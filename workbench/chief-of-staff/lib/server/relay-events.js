import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path'
import { evaluateWorkerCompletionWithDecisionModel } from '../decision-model.js'
import { setBoundedMap } from '../session-lifecycle.js'
import {
  AUTO_WAKE_DEBOUNCE_MS,
  AUTO_WAKE_SELF_LOOP_THRESHOLD,
  AUTO_WAKE_SELF_LOOP_WINDOW_MS,
  AUTO_WAKE_SOURCE_LIMITS,
  buildWorkerFinalReply,
  capabilitiesForGrantTier,
  cleanSingleLine,
  DEFAULT_PROJECT_ID,
  evaluateAutoDoneEligibility,
  eventSeqOf,
  extractEventText,
  extractObservedWorkerVerification,
  extractToolResultCallId,
  isShelvedStage,
  isToolResultError,
  fenceQuotedText,
  findDeskByActiveSession,
  findFinalWorkerReplyIndex,
  isChainSettledOnBoard,
  formatRelayWorkerUpdateBlock,
  normalizeDispatchDefaults,
  parseWorkerReceipt,
  READ_ONLY_WORKER_DENIED_TOOLS,
  resolveDeskForEvent,
  resolveEffectiveGrantTier,
  shortHash,
  shouldQueueRetro,
  stripReadInlineSelectors,
  workerEvidence,
} from '../state.js'
import {
  AUTO_RELAY_SOURCE_KIND,
  cleanOptStr,
  DEDUPE_LIMIT,
  deepFreeze,
  probeWorkerGitFact,
  PROMPT_TIMEOUT_MS,
} from './parsers.js'
import { gcDoneRemoteWorktree } from './remote-daemon.js'

export function registerCosRelayEvents(cosRt) {
  const {
    ctx,
    store,
    trackedWorkersBySession,
    consecutiveAutoRelaysByDesk,
    lastAutoRelayAtByDesk,
    pendingTurnModesByRpcId,
    autoRelayReasonsByDesk,
    autoRelayTimersByDesk,
    deferredAcpSettlements,
    activeAcpInteractionsBySession,
  } = cosRt

  const autoWakeWindowByDeskSource = new Map()
  const autoWakeSelfLoopByDesk = new Map()
  const chainTailById = new Map()

  const withChainLock = (chainId, fn) => {
    const key = typeof chainId === 'string' && chainId.trim() ? chainId.trim() : '__default__'
    const prev = chainTailById.get(key) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    chainTailById.set(key, next)
    next.finally(() => {
      if (chainTailById.get(key) === next) chainTailById.delete(key)
    })
    return next
  }

  const resolveWakeSourceKind = entry => {
    if (!entry || typeof entry !== 'object') return 'default'
    if (entry.kind === 'chain_event' || entry.chainId || (typeof entry.dedupeKey === 'string' && entry.dedupeKey.startsWith('chain:'))) {
      return 'chain_stop'
    }
    if (String(entry.kind ?? '').startsWith('pr_') || String(entry.dedupeKey ?? '').startsWith('pr-watch:')) {
      return 'pr_watch'
    }
    if (entry.kind === 'task_unblocked') return 'task_unblocked'
    if (entry.kind === 'needs_attention') return 'needs_attention'
    if (entry.kind === 'turn_ready') return 'turn_ready'
    if (entry.kind === 'desk_mail') return 'desk_mail'
    return 'default'
  }

  const checkAutoWakeAllowance = (deskId, { sourceKind = 'default', entityKey = null, bypassRateLimit = false } = {}) => {
    const now = Date.now()
    if (entityKey) {
      const loopKey = `${deskId}:${sourceKind}:${entityKey}`
      const recentLoop = (autoWakeSelfLoopByDesk.get(loopKey) ?? []).filter(ts => now - ts < AUTO_WAKE_SELF_LOOP_WINDOW_MS)
      if (recentLoop.length > 0) autoWakeSelfLoopByDesk.set(loopKey, recentLoop)
      else autoWakeSelfLoopByDesk.delete(loopKey)
      if (recentLoop.length >= AUTO_WAKE_SELF_LOOP_THRESHOLD) {
        return { allowed: false, reason: 'self_trigger_loop' }
      }
    }
    if (!bypassRateLimit) {
      const lim = AUTO_WAKE_SOURCE_LIMITS[sourceKind] ?? AUTO_WAKE_SOURCE_LIMITS.default
      const winKey = `${deskId}:${sourceKind}`
      const recentWin = (autoWakeWindowByDeskSource.get(winKey) ?? []).filter(ts => now - ts < lim.windowMs)
      if (recentWin.length > 0) autoWakeWindowByDeskSource.set(winKey, recentWin)
      else autoWakeWindowByDeskSource.delete(winKey)
      if (recentWin.length >= lim.maxWakes) {
        return { allowed: false, reason: 'source_rate_limited' }
      }
    }
    return { allowed: true, reason: null }
  }

  const recordAutoWake = (deskId, { sourceKind = 'default', entityKey = null } = {}) => {
    const now = Date.now()
    const lim = AUTO_WAKE_SOURCE_LIMITS[sourceKind] ?? AUTO_WAKE_SOURCE_LIMITS.default
    const winKey = `${deskId}:${sourceKind}`
    const recentWin = (autoWakeWindowByDeskSource.get(winKey) ?? []).filter(ts => now - ts < lim.windowMs)
    recentWin.push(now)
    autoWakeWindowByDeskSource.set(winKey, recentWin)
    if (entityKey) {
      const loopKey = `${deskId}:${sourceKind}:${entityKey}`
      const recentLoop = (autoWakeSelfLoopByDesk.get(loopKey) ?? []).filter(ts => now - ts < AUTO_WAKE_SELF_LOOP_WINDOW_MS)
      recentLoop.push(now)
      autoWakeSelfLoopByDesk.set(loopKey, recentLoop)
    }
  }

  const resetAutoWakeCounters = deskId => {
    if (!deskId) return
    const prev = consecutiveAutoRelaysByDesk.get(deskId) ?? 0
    consecutiveAutoRelaysByDesk.set(deskId, 0)
    const prefix = `${deskId}:`
    let cleared = prev !== 0
    for (const k of [...autoWakeWindowByDeskSource.keys()]) {
      if (k.startsWith(prefix)) {
        autoWakeWindowByDeskSource.delete(k)
        cleared = true
      }
    }
    for (const k of [...autoWakeSelfLoopByDesk.keys()]) {
      if (k.startsWith(prefix)) {
        autoWakeSelfLoopByDesk.delete(k)
        cleared = true
      }
    }
    if (cleared) cosRt.bumpRuntimeMetaRev()
  }

  const notifyChainHalt = async ({
    desk,
    chain,
    taskId = null,
    identifier = null,
    stopReason = 'chain_stopped',
    stopDetail = '',
    status = null,
  } = {}) => {
    const targetDesk = desk && typeof desk === 'object' ? desk : cosRt.registry.desks.find(d => d.id === chain?.deskId)
    if (!targetDesk || !chain) return null
    const effStatus = status || chain.status || 'stopped_failed'
    const label = identifier || taskId || chain.chainId
    const detailSuffix = stopDetail ? `: ${cleanSingleLine(stopDetail, 180)}` : ''
    const receiptLine = cleanSingleLine(
      `Chain ${chain.chainId} [${effStatus}] at ${label} (${stopReason}${detailSuffix})`,
      280,
    )
    const { entry, deduplicated } = await store.appendInboxChecked(targetDesk.id, {
      dedupeKey: `chain:${chain.chainId}:${effStatus}:${taskId || 'all'}:${stopReason}`,
      kind: 'needs_attention',
      deskId: targetDesk.id,
      audience: 'owner',
      taskId: taskId ?? null,
      identifier: identifier ?? null,
      title: `Chain ${chain.chainId} ${effStatus}`,
      projectId: null,
      sessionId: null,
      summary: receiptLine,
      terminalReceipt: receiptLine,
      watch: 'notify',
      attentionReason: stopReason,
      relayOutcome: 'queued',
      ts: Date.now(),
    })
    if (deduplicated) return entry
    cosRt.cachedFullState = null
    if (!targetDesk.paused && targetDesk.activeSessionId && targetDesk.autoWakePolicy !== 'passive_only') {
      scheduleAutoRelay(targetDesk, entry.id, true, { sourceKind: 'chain_stop', entityKey: `${chain.chainId}:${stopReason}`, force: true })
    }
    return entry
  }

  const enqueueNoticeMessage = async (sessionId, text, source, { requestId = randomUUID() } = {}) => {
    let agent = ctx.get?.('agents')?.get?.(sessionId) ?? null
    if (!agent && typeof ctx.sessionController?.resolveAgent === 'function') {
      const resolved = await ctx.sessionController.resolveAgent(sessionId).catch(() => null)
      if (resolved && !('error' in resolved)) agent = resolved.agent ?? resolved
    }
    if (agent && typeof agent.followup === 'function') {
      const message = deepFreeze({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: { ...source, rpcId: requestId },
      })
      agent.followup(message)
      await Promise.resolve(ctx.get?.('sessions')?.flush?.(agent.session)).catch(() => {})
      return { accepted: true }
    }
    return ctx.sessionController.prompt({
      requestId,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text }],
      source,
    }, AbortSignal.timeout(PROMPT_TIMEOUT_MS))
  }

  const runAutoRelay = async (deskId, reasons) => {
    if (cosRt.closed) return
    await cosRt.ensureReady()
    const desk = cosRt.registry.desks.find(d => d.id === deskId)
    if (!desk || desk.paused) return
    const sid = desk.activeSessionId
    if (!sid || desk.autoWakePolicy === 'passive_only') return
    const [inbox, records] = await Promise.all([store.getInbox(desk.id), store.getDispatches(desk.id)])
    const ids = new Set(reasons)
    const activeMode = cosRt.getActiveTurnMode?.(sid)
    if (activeMode?.mode === 'auto-relay' && activeMode.dispatchGrant) {
      // Never merge plain auto-relay messages into an active L2 dispatchGrant turn; defer briefly
      const list = autoRelayReasonsByDesk.get(desk.id) ?? []
      for (const rid of ids) {
        if (!list.includes(rid)) list.push(rid)
      }
      autoRelayReasonsByDesk.set(desk.id, list)
      if (!autoRelayTimersByDesk.has(desk.id)) {
        const timer = setTimeout(() => {
          autoRelayTimersByDesk.delete(desk.id)
          const pending = (autoRelayReasonsByDesk.get(desk.id) ?? []).splice(0)
          autoRelayReasonsByDesk.delete(desk.id)
          if (pending.length > 0) {
            runAutoRelay(desk.id, pending).catch(err => {
              ctx.logger?.warn?.(`chief-of-staff: deferred auto-relay failed (${desk.id}): ${err?.message ?? err}`)
            })
          }
        }, AUTO_WAKE_DEBOUNCE_MS)
        timer.unref?.()
        autoRelayTimersByDesk.set(desk.id, timer)
      }
      return
    }
    const candidates = cosRt.visibleWorkerInbox(desk.id, inbox, records)
      .filter(e => ids.has(e.id) && !e.dismissedAt && !e.consumedAt)
    const batch = []
    const blocked = []
    for (const entry of candidates) {
      const sourceKind = resolveWakeSourceKind(entry)
      const entityKey = entry.taskId || entry.sessionId || entry.identifier || entry.id
      const isUrgentTerminal = Boolean(
        (typeof entry.terminalReceipt === 'string' && entry.terminalReceipt.trim())
        || sourceKind === 'chain_stop',
      )
      const check = checkAutoWakeAllowance(desk.id, {
        sourceKind,
        entityKey,
        bypassRateLimit: isUrgentTerminal,
      })
      if (check.allowed) {
        batch.push({ entry, sourceKind, entityKey })
      } else {
        blocked.push(entry)
      }
    }
    if (blocked.length) {
      await store.markWorkerRelay(desk.id, blocked.map(e => e.id), { relayOutcome: 'denied' })
    }
    const batchEntries = batch.map(item => item.entry)
    if (!batchEntries.length || cosRt.closed || !cosRt.registry.desks.some(d => d.id === desk.id && d.activeSessionId === sid && !d.paused && d.autoWakePolicy !== 'passive_only')) return
    const deliveredInboxIds = batchEntries.map(e => e.id)
    const blockLines = []
    let usedChars = 0
    const MAX_RELAY_UPDATES_CHARS = 3200
    for (const e of batchEntries.slice(-6)) {
      const formatted = formatRelayWorkerUpdateBlock(e) || `- ${e.summary}`
      if (usedChars > 0 && usedChars + formatted.length > MAX_RELAY_UPDATES_CHARS) break
      blockLines.push(formatted)
      usedChars += formatted.length + 1
    }
    if (batchEntries.length > 6) blockLines.unshift(`${batchEntries.length - 6} more updates in cos_overview.`)
    const hasTerminalReceipts = batchEntries.some(e => typeof e.terminalReceipt === 'string' && e.terminalReceipt.trim())
    const promptText = [
      `[CoS Relay: ${desk.name} (${desk.id})]`,
      fenceQuotedText(blockLines.join('\n'), 'worker-updates'),
    ].join('\n')
    const requestId = randomUUID()
    cosRt.registerPendingTurnMode(requestId, sid, 'auto-relay', desk.id, {
      deliveredInboxIds,
      requireTerminalReceipt: hasTerminalReceipts,
    })
    const recordedSources = new Set()
    for (const item of batch) {
      const k = `${item.sourceKind}:${item.entityKey}`
      if (!recordedSources.has(k)) {
        recordedSources.add(k)
        recordAutoWake(desk.id, { sourceKind: item.sourceKind, entityKey: item.entityKey })
      }
    }
    const curCount = consecutiveAutoRelaysByDesk.get(desk.id) ?? 0
    consecutiveAutoRelaysByDesk.set(desk.id, curCount + 1)
    lastAutoRelayAtByDesk.set(desk.id, Date.now())
    cosRt.bumpRuntimeMetaRev()
    try {
      await store.markWorkerRelay(desk.id, deliveredInboxIds, { relayOutcome: 'pending' })
      const accepted = await enqueueNoticeMessage(
        sid,
        promptText,
        { kind: AUTO_RELAY_SOURCE_KIND, form: 'notice', summary: `Background relay (${desk.name})` },
        { requestId },
      )
      if (accepted?.accepted === false || accepted?.error) throw new Error('Relay prompt rejected')
    } catch (err) {
      pendingTurnModesByRpcId.delete(requestId)
      await store.markWorkerRelay(desk.id, deliveredInboxIds, { relayOutcome: 'failed' })
      for (const e of batchEntries) {
        if (e?.workerReceipt?.nextAction === 'owner_decision') {
          void ensureOwnerDecisionFallback(desk.id, e).catch(() => {})
        }
      }
      ctx.logger?.warn?.(`chief-of-staff: auto-relay prompt failed (${desk.id}): ${err?.message ?? err}`)
    }
  }

  const ensureOwnerDecisionFallback = async (deskId, info = {}) => {
    if (cosRt.closed || !deskId || !info) return null
    const receipt = info.workerReceipt && typeof info.workerReceipt === 'object' ? info.workerReceipt : null
    const nextAction = cleanOptStr(info.nextAction ?? receipt?.nextAction, 40)
    if (nextAction !== 'owner_decision') return null
    const taskId = cleanOptStr(info.taskId, 80) || null
    const identifier = cleanOptStr(info.identifier, 40) || null
    const sessionId = cleanOptStr(info.sessionId, 120) || null
    const keyTarget = taskId || sessionId || identifier
    if (!keyTarget) return null
    const sourceKey = `owner_decision:${keyTarget}`
    const existingItems = await store.getNeedsYouItems(deskId).catch(() => [])
    if (existingItems.some(it => it.sourceKey === sourceKey)) return null
    if (taskId && existingItems.some(it => it.kind === 'decision' && it.status === 'open' && it.refs?.taskId === taskId)) {
      return null
    }
    const label = identifier || taskId || 'Task'
    const rawTitle = cleanSingleLine(info.title || '', 120)
    const title = cleanSingleLine(rawTitle ? `${label} ${rawTitle}` : `${label} needs your decision`, 180)
    const summary = cleanSingleLine(
      receipt?.summary || info.summary || 'Worker completed and requested owner decision.',
      600,
    )
    const refs = {
      ...(taskId ? { taskId } : {}),
      ...(identifier ? { identifier } : {}),
      ...(sessionId ? { sessionId } : {}),
    }
    const rawItem = {
      kind: 'decision',
      status: 'open',
      title,
      summary,
      sourceKey,
      refs,
      options: [
        {
          id: 'proceed',
          label: 'Proceed with worker proposal',
          summary: 'Notify coordinator to continue based on the worker output.',
          recommended: true,
        },
        {
          id: 'hold',
          label: 'Hold for manual review',
          summary: 'Keep the task in review until further instructions.',
        },
      ],
      recommendedOptionId: 'proceed',
    }
    if (typeof cosRt.extensions?.createNeedsYouItem === 'function') {
      return cosRt.extensions.createNeedsYouItem(deskId, rawItem).catch(() => null)
    }
    if (typeof store.upsertNeedsYouItem === 'function') {
      const saved = await store.upsertNeedsYouItem(deskId, { ...rawItem, id: `ny_${randomUUID().slice(0, 12)}` }).catch(() => null)
      if (saved) {
        cosRt.cachedFullState = null
        cosRt.bumpRuntimeMetaRev(deskId, 'owner_decision_fallback')
      }
      return saved
    }
    return null
  }

  function scheduleAutoRelay(desk, entryId, watched = false, meta = null) {
    const triggerSkippedFallback = () => {
      if (!desk?.id || !entryId) return
      void store.getInbox(desk.id).then(inbox => {
        const hit = inbox.find(e => e.id === entryId)
        if (hit?.workerReceipt?.nextAction === 'owner_decision') {
          return ensureOwnerDecisionFallback(desk.id, hit)
        }
        return null
      }).catch(() => {})
    }
    if (cosRt.closed || !desk || desk.paused) {
      triggerSkippedFallback()
      return
    }
    if (!desk.activeSessionId || desk.autoWakePolicy === 'passive_only') {
      triggerSkippedFallback()
      return
    }
    const sourceKind = meta?.sourceKind || (watched ? 'turn_ready' : 'default')
    const check = checkAutoWakeAllowance(desk.id, {
      sourceKind,
      entityKey: meta?.entityKey ?? null,
      bypassRateLimit: Boolean(watched || meta?.force),
    })
    if (!check.allowed) {
      triggerSkippedFallback()
      return
    }
    const list = autoRelayReasonsByDesk.get(desk.id) ?? []
    list.push(entryId)
    autoRelayReasonsByDesk.set(desk.id, list)
    const existingTimer = autoRelayTimersByDesk.get(desk.id)
    if (existingTimer) clearTimeout(existingTimer)
    const timer = setTimeout(() => {
      autoRelayTimersByDesk.delete(desk.id)
      cosRt.bumpRuntimeMetaRev()
      const batch = (autoRelayReasonsByDesk.get(desk.id) ?? []).splice(0)
      autoRelayReasonsByDesk.delete(desk.id)
      if (batch.length > 0) {
        runAutoRelay(desk.id, batch).catch(err => {
          ctx.logger?.warn?.(`chief-of-staff: auto-relay failed (${desk.id}): ${err?.message ?? err}`)
        })
      }
    }, AUTO_WAKE_DEBOUNCE_MS)
    timer.unref?.()
    autoRelayTimersByDesk.set(desk.id, timer)
    cosRt.bumpRuntimeMetaRev()
  }

  const readWorkerEventsSnapshot = async targetSid => {
    if (!targetSid) return null
    const liveAgent = ctx.get?.('agents')?.get?.(targetSid)
    if (typeof liveAgent?.session?.snapshotEvents === 'function') {
      const evs = liveAgent.session.snapshotEvents()
      if (Array.isArray(evs)) return evs
    }
    const liveSess = ctx.get?.('sessions')?.get?.(targetSid)
    if (typeof liveSess?.snapshotEvents === 'function') {
      const evs = liveSess.snapshotEvents()
      if (Array.isArray(evs)) return evs
    }
    const sq = ctx.get?.('sessionQuery')
    if (typeof sq?.readSession === 'function') {
      const snap = await sq.readSession(targetSid).catch(() => null)
      if (Array.isArray(snap?.events)) return snap.events
    }
    return null
  }

  const isWorkerNotesTarget = (deskId, rawPath) => {
    if (!deskId || typeof rawPath !== 'string' || !rawPath.trim()) return false
    const stripped = stripReadInlineSelectors(rawPath).trim()
    const expanded = stripped.startsWith('~/') || stripped === '~'
      ? join(homedir(), stripped.slice(2))
      : stripped
    const notesDir = resolvePath(store.deskWorkerNotesDir(deskId))
    const candidate = isAbsolute(expanded) ? resolvePath(expanded) : null
    if (!candidate) return false
    const rel = relative(notesDir, candidate)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  }

  const isSessionScratchTarget = async (sessionId, rawPath) => {
    const seg = cosRt.safeSessionSegment(sessionId)
    if (!seg || typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) return false
    const stripped = stripReadInlineSelectors(rawPath).trim()
    const expanded = stripped.startsWith('~/') || stripped === '~'
      ? join(homedir(), stripped.slice(2))
      : stripped
    if (!isAbsolute(expanded)) return false
    const dshHomeRoot = resolvePath(store.boardRoot, '..', '..')
    const scratchDir = await cosRt.canonicalizeNearestPath(join(dshHomeRoot, 'run', seg, 'scratch'))
    const candidate = await cosRt.canonicalizeNearestPath(expanded)
    if (!scratchDir || !candidate) return false
    const rel = relative(scratchDir, candidate)
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  }

  const collectWorkerCompletionSnapshot = async ({ desk, dispatch, sessionId, boardState, task, payload }) => {
    const events = sessionId ? await readWorkerEventsSnapshot(sessionId) : null
    let finalReply = null
    let fullReplyText = ''
    let finalReplySeq = null
    let parsedReceipt = null
    let replySnippet = null
    let lastTurnEndReason = null
    let mutatingToolCallsCount = 0
    const exemptWritePaths = new Set()
    if (Array.isArray(events) && events.length > 0) {
      const idx = findFinalWorkerReplyIndex(events)
      if (idx >= 0) {
        finalReplySeq = eventSeqOf(events[idx], idx)
        fullReplyText = extractEventText(events[idx]).trim()
        finalReply = buildWorkerFinalReply(events, { maxChars: 4000, index: idx })
        const parseSource = fullReplyText || finalReply?.text || ''
        if (parseSource) {
          parsedReceipt = parseWorkerReceipt(parseSource)
          if (!parsedReceipt && finalReply?.text) {
            replySnippet = cleanSingleLine(finalReply.text, 360)
          }
        }
      }
      const failedCallIds = new Set()
      for (const ev of events) {
        if (!ev || typeof ev !== 'object' || ev.type !== 'tool/result') continue
        const callId = extractToolResultCallId(ev.data)
        if (!callId) continue
        if (isToolResultError(ev.data)) {
          failedCallIds.add(callId)
        }
      }
      for (const ev of events) {
        if (!ev || typeof ev !== 'object') continue
        if (ev.type === 'turn/end') {
          const rk = ev.data?.reason?.kind ?? null
          if (rk) lastTurnEndReason = { kind: rk }
        } else if (ev.type === 'tool/call') {
          const tName = typeof ev.data?.name === 'string' ? ev.data.name.trim() : ''
          if (READ_ONLY_WORKER_DENIED_TOOLS.has(tName)) {
            const callId = typeof ev.data?.callId === 'string' ? ev.data.callId : (typeof ev.data?.id === 'string' ? ev.data.id : '')
            if (callId && failedCallIds.has(callId)) continue
            const rawArgs = ev.data?.arguments ?? ev.data?.args
            let argObj = rawArgs && typeof rawArgs === 'object' ? rawArgs : null
            if (!argObj && typeof rawArgs === 'string' && rawArgs.trim().startsWith('{')) {
              try { argObj = JSON.parse(rawArgs) } catch {}
            }
            const targetPath = String(argObj?.path ?? argObj?.file_path ?? argObj?.filePath ?? argObj?.file ?? '')
            if (tName !== 'board_write' && (isWorkerNotesTarget(desk.id, targetPath) || await isSessionScratchTarget(sessionId, targetPath))) {
              if (targetPath) exemptWritePaths.add(targetPath)
              continue
            }
            mutatingToolCallsCount += 1
          }
        }
      }
    }

    const preliminaryObs = Array.isArray(events) && events.length > 0
      ? extractObservedWorkerVerification(events, {
          dispatch,
          parsedReceipt,
          isExemptPath: p => exemptWritePaths.has(p),
        })
      : null

    let gitFact = dispatch
      ? await probeWorkerGitFact(dispatch.remoteWorktreePath || dispatch.remoteCwd || dispatch.repoCwd || dispatch.cwd, dispatch.baseHeadSha ?? null, dispatch.executionTarget ?? null, {
        ctx,
        machineId: dispatch.machineId ?? (dispatch.bindingMode === 'dshd' ? dispatch.targetHost : null),
        targetHost: dispatch.targetHost ?? null,
        baseDirtyFingerprint: dispatch.baseDirtyFingerprint ?? null,
      })
      : null

    // Cross-repo / cwd=null fallback (e.g. prj_general desk dir returning not_git_repo):
    // discover target repository from mutated absolute paths or registered board projects matching changedFiles.
    if (dispatch && !gitFact?.available && (gitFact?.reason === 'not_git_repo' || !dispatch.cwd)) {
      const candidateCwds = []
      const seenCwds = new Set()
      const pushCandidate = dir => {
        if (typeof dir !== 'string' || !dir.trim() || !isAbsolute(dir)) return
        const resolved = resolvePath(dir)
        if (seenCwds.has(resolved) || !existsSync(resolved)) return
        seenCwds.add(resolved)
        candidateCwds.push(resolved)
      }
      for (const rawPath of preliminaryObs?.rawObservedPaths ?? []) {
        if (isAbsolute(rawPath)) pushCandidate(dirname(rawPath))
      }
      const receiptFiles = Array.isArray(parsedReceipt?.changedFiles) ? parsedReceipt.changedFiles : []
      for (const proj of boardState?.projects ?? []) {
        if (!proj?.cwd || !isAbsolute(proj.cwd)) continue
        if (receiptFiles.some(rel => existsSync(join(proj.cwd, rel)))) {
          pushCandidate(proj.cwd)
        }
      }
      for (const cand of candidateCwds.slice(0, 4)) {
        const probed = await probeWorkerGitFact(cand, dispatch.baseHeadSha ?? null, dispatch.executionTarget ?? null, {
          ctx,
          machineId: dispatch.machineId ?? (dispatch.bindingMode === 'dshd' ? dispatch.targetHost : null),
          targetHost: dispatch.targetHost ?? null,
          baseDirtyFingerprint: dispatch.baseDirtyFingerprint ?? null,
        }).catch(() => null)
        if (probed?.available) {
          gitFact = { ...probed, resolvedFrom: cand }
          break
        }
      }
    }

    const observedVerification = Array.isArray(events) && events.length > 0
      ? extractObservedWorkerVerification(events, {
          dispatch,
          gitFact,
          parsedReceipt,
          isExemptPath: p => exemptWritePaths.has(p),
        })
      : null

    const effectiveGrantTier = dispatch
      ? resolveEffectiveGrantTier({ grantTier: dispatch.grantTier ?? null, writePaths: dispatch.writePaths })
      : null
    const cardReceiptRequired = dispatch
      ? capabilitiesForGrantTier(effectiveGrantTier, dispatch.grantMeta ?? {}).includes('card_receipt')
      : true

    let cardReceipt = 'unknown'
    if (dispatch && !cardReceiptRequired) {
      cardReceipt = 'not_required'
    } else if (dispatch && (task || typeof payload?.taskRev === 'number')) {
      const curRev = typeof task?.version === 'number' ? task.version : payload?.taskRev
      const curNotes = Array.isArray(task?.notes) ? task.notes.length : payload?.noteCount
      const curEvs = Array.isArray(task?.evidences) ? task.evidences.length : payload?.evidenceCount
      const hasBoundRev = typeof dispatch.boundTaskRev === 'number'
      const hasBoundNotes = typeof dispatch.boundNoteCount === 'number'
      const hasBoundEvs = typeof dispatch.boundEvidenceCount === 'number'
      if (hasBoundRev || hasBoundNotes || hasBoundEvs) {
        const progressed = (hasBoundRev && typeof curRev === 'number' && curRev > dispatch.boundTaskRev)
          || (hasBoundNotes && typeof curNotes === 'number' && curNotes > dispatch.boundNoteCount)
          || (hasBoundEvs && typeof curEvs === 'number' && curEvs > dispatch.boundEvidenceCount)
        cardReceipt = progressed ? 'present' : 'missing'
      }
    }

    return {
      finalReply,
      fullReplyText,
      finalReplySeq,
      parsedReceipt,
      replySnippet,
      lastTurnEndReason,
      mutatingToolCallsCount,
      observedVerification,
      gitFact,
      cardReceipt,
      boardState,
    }
  }

  const inFlightBoardStateKeys = new Set()

  const handleBoardStateChanged = async payload => {
    if (cosRt.closed || !payload || typeof payload !== 'object') return
    const syncNextState = payload.next?.state ?? ''
    const syncSid = payload.sessionId ?? ''
    const syncTaskId = payload.taskId ?? ''
    const syncReason = syncNextState === 'needs_attention' ? (payload.attentionReason ?? payload.next?.reason ?? '') : ''
    const syncEpoch = payload.turnEpoch ?? payload.epoch ?? payload.ts ?? ''
    const syncKey = `sync:${syncSid}:${syncTaskId}:${syncNextState}:${syncReason}:${syncEpoch}`
    if (inFlightBoardStateKeys.has(syncKey)) return
    inFlightBoardStateKeys.add(syncKey)
    let resolvedKey = null
    try {
      await cosRt.ensureReady()
      const sid = payload.sessionId ?? ''
      if (sid && findDeskByActiveSession(cosRt.registry, sid)) {
        const activeDesk = findDeskByActiveSession(cosRt.registry, sid)
        if (activeDesk) cosRt.bumpRuntimeMetaRev(activeDesk.id, 'board:active-desk-state')
        return
      }
      const nextState = payload.next?.state ?? ''
      if (nextState !== 'needs_attention' && nextState !== 'ready') {
        const trackedDeskId = sid ? (trackedWorkersBySession.get(sid)?.deskId ?? null) : null
        if (trackedDeskId) cosRt.bumpRuntimeMetaRev(trackedDeskId, `board:state:${nextState || 'change'}`)
        return
      }
      if (nextState === 'ready' && sid && cosRt.hasAcpPendingBackgroundWork(sid)) {
        const prev = deferredAcpSettlements.get(sid) ?? {}
        setBoundedMap(deferredAcpSettlements, sid, { ...prev, statePayload: payload }, DEDUPE_LIMIT)
        return
      }

      const targetDesk = resolveDeskForEvent(cosRt.registry, {
        deskId: payload.deskId ?? null,
        projectId: payload.projectId ?? null,
      })
      if (!targetDesk) return

      const dispatches = await store.getDispatches(targetDesk.id)
      const deskDispatched = cosRt.dispatchFor(dispatches, targetDesk.id, payload)
      const attentionReason = nextState === 'needs_attention' ? payload.attentionReason ?? payload.next?.reason ?? null : null
      const turnKey = cosRt.workerTurnKey(targetDesk.id, deskDispatched, payload)
      const dedupeKey = `board:${turnKey}:${nextState}:${attentionReason ?? ''}`
      if (inFlightBoardStateKeys.has(dedupeKey)) return
      resolvedKey = dedupeKey
      inFlightBoardStateKeys.add(resolvedKey)

    const tb = cosRt.getTaskBoard()
    let boardState = null
    let taskInfo = null
    if (tb && (payload.taskId || deskDispatched?.taskId)) {
      boardState = await Promise.resolve(tb.getState()).catch(() => null)
      taskInfo = cosRt.resolveBoardTask(boardState, payload.taskId ?? deskDispatched?.taskId)
    }
    let stageCategory = typeof payload.stageCategory === 'string'
      ? payload.stageCategory
      : (taskInfo?.stage?.category ?? null)
    const isClosedTask = stageCategory === 'completed' || stageCategory === 'cancelled' || isShelvedStage(taskInfo?.stage)
    if (isClosedTask && !deskDispatched) return

    const blockedDependents = []
    if (boardState && taskInfo?.task?.id) {
      const depStageById = new Map((boardState.stages ?? []).map(s => [s.id, s]))
      const depProjectById = new Map((boardState.projects ?? []).map(p => [p.id, p]))
      for (const candidate of boardState.tasks ?? []) {
        if (!candidate || candidate.id === taskInfo.task.id) continue
        if (!Array.isArray(candidate.dependsOn) || !candidate.dependsOn.includes(taskInfo.task.id)) continue
        const st = depStageById.get(candidate.statusId)
        if (!st || st.category !== 'unstarted' || isShelvedStage(st)) continue
        const proj = depProjectById.get(candidate.projectId)
        const depIdent = proj?.key && candidate.number != null
          ? `${proj.key}-${candidate.number}`
          : (candidate.identifier || candidate.id)
        blockedDependents.push(depIdent)
      }
    }
    const hasWaitingDependents = blockedDependents.length > 0

    let completionSnap = null
    let autoStageTransition = null
    let anomaly = null
    let receiptSource = null
    let completionJudge = null
    let silentArchiveByJudge = false
    let terminalReceiptLine = null
    let requiresTerminalReceipt = false
    let chainHandledId = null

    // Handle active ChainGrant worker stall / needs_attention (Section 3.6 Fail-Closed halt)
    if (nextState === 'needs_attention' && deskDispatched?.chainId) {
      const activeChain = await store.getChain(targetDesk.id, deskDispatched.chainId).catch(() => null)
      if (activeChain && activeChain.status === 'active') {
        chainHandledId = activeChain.chainId
        const stopCode = attentionReason || 'worker_stalled'
        const stopDetail = payload.detail ? cleanSingleLine(payload.detail, 200) : `Worker entered needs_attention (${stopCode})`
        await withChainLock(activeChain.chainId, async () => {
          await store.completeChainStep(targetDesk.id, activeChain.chainId, payload.taskId ?? deskDispatched.taskId, {
            nextStatus: 'stopped_failed',
            stopReason: stopCode,
            stopDetail,
          }).catch(() => {})
        })
        requiresTerminalReceipt = true
        const identTag = payload.identifier ?? deskDispatched.identifier ?? payload.taskId ?? 'task'
        terminalReceiptLine = cleanSingleLine(
          `Chain ${activeChain.chainId} [stopped_failed] at ${identTag} (${stopCode}: ${stopDetail}). Inspect and use resume_chain after fixing.`,
          280,
        )
      }
    }

    if (nextState === 'ready' && deskDispatched && sid) {
      const issuedBy = deskDispatched.grantMeta?.issuedBy ?? null
      const isOwnerApprovedGrant = !issuedBy || ['owner_action_card', 'owner_turn', 'owner_turn_judged'].includes(issuedBy)
      const dispatchedGrantTier = resolveEffectiveGrantTier({
        grantTier: deskDispatched.grantTier ?? null,
        writePaths: deskDispatched.writePaths,
      })
      const isApprovedPush = dispatchedGrantTier === 'edit_commit_push'
      const isApprovedRestart = deskDispatched.grantMeta?.allowServiceRestart === true
      requiresTerminalReceipt = Boolean(isOwnerApprovedGrant && (isApprovedPush || isApprovedRestart))
      completionSnap = await collectWorkerCompletionSnapshot({
        desk: targetDesk,
        dispatch: deskDispatched,
        sessionId: sid,
        boardState,
        task: taskInfo?.task ?? null,
        payload,
      }).catch(() => null)
      if (completionSnap?.parsedReceipt) receiptSource = 'worker'

      const defaults = targetDesk.dispatchDefaults ?? normalizeDispatchDefaults({})
      const effectiveAutoDonePolicy = deskDispatched.autoDonePolicy ?? defaults.autoDonePolicy ?? 'auto'
      const task = taskInfo?.task ?? null
      const effectiveGrantTier = dispatchedGrantTier

      if (targetDesk.decisionModelSelection && (completionSnap?.fullReplyText || completionSnap?.finalReply?.text)) {
        completionJudge = await evaluateWorkerCompletionWithDecisionModel(ctx, {
          modelSelection: targetDesk.decisionModelSelection,
          identifier: payload.identifier ?? deskDispatched.identifier ?? '',
          title: task?.title ?? payload.title ?? deskDispatched.title ?? '',
          grantTier: effectiveGrantTier,
          gitFact: completionSnap.gitFact ?? null,
          existingReceipt: completionSnap.parsedReceipt ?? null,
          finalReplyText: completionSnap.fullReplyText || completionSnap.finalReply.text,
          sessionId: sid,
        }).catch(() => null)
        if (completionJudge?.ok && !completionSnap.parsedReceipt && completionJudge.extractedReceipt) {
          completionSnap.parsedReceipt = completionJudge.extractedReceipt
          completionSnap.replySnippet = null
          receiptSource = 'decision_model'
        }
      }

      const isPrimaryOrSole = Boolean(
        task && (
          !task.primarySessionId
          || task.primarySessionId === sid
          || !Array.isArray(task.sessionIds)
          || !task.sessionIds.includes(task.primarySessionId)
        ),
      )
      if (tb && boardState && task && isPrimaryOrSole) {
        const activeChain = deskDispatched.chainId
          ? await store.getChain(targetDesk.id, deskDispatched.chainId).catch(() => null)
          : null
        const runChainAwareEvaluation = async () => {
          const freshChain = activeChain
            ? await store.getChain(targetDesk.id, activeChain.chainId).catch(() => activeChain)
            : null
          const isActiveChainStep = Boolean(
            freshChain
            && freshChain.status === 'active'
            && Array.isArray(freshChain.allowedTaskIds)
            && freshChain.allowedTaskIds.includes(task.id),
          )
          if (isActiveChainStep) chainHandledId = freshChain.chainId
          const stages = Array.isArray(boardState.stages) ? boardState.stages : []
          const stageById = new Map(stages.map(s => [s.id, s]))
          const openSubtasksCount = (boardState.tasks ?? []).filter(t => {
            if ((t.parentTaskId || t.parentId) !== task.id) return false
            const cat = stageById.get(t.statusId)?.category
            return cat !== 'completed' && cat !== 'cancelled'
          }).length
          const project = (boardState.projects ?? []).find(p => p.id === task.projectId) ?? null
          const chainRouterMode = isActiveChainStep ? await cosRt.getEventRouterMode().catch(() => 'normal') : 'normal'
          let decision = evaluateAutoDoneEligibility({
            dispatch: deskDispatched,
            task,
            project,
            stages,
            openSubtasksCount,
            workerOutcome: 'ready',
            lastTurnEndReason: completionSnap?.lastTurnEndReason ?? null,
            finalReplyChars: completionSnap?.finalReply?.returnedChars ?? 0,
            parsedReceipt: completionSnap?.parsedReceipt ?? null,
            gitFact: completionSnap?.gitFact ?? null,
            mutatingToolCallsCount: completionSnap?.mutatingToolCallsCount ?? 0,
            observedVerification: completionSnap?.observedVerification ?? null,
            budgetUsage: {
              toolCalls: completionSnap?.observedVerification?.totalToolCalls ?? 0,
              ...(Number.isFinite(deskDispatched.dispatchedAt)
                ? { durationMs: Math.max(0, Date.now() - deskDispatched.dispatchedAt) }
                : {}),
            },
            autoDonePolicy: effectiveAutoDonePolicy,
            ...(isActiveChainStep
              ? {
                  chainContext: {
                    chain: freshChain,
                    stepSpec: freshChain.stepSpecs?.[task.id] ?? null,
                    sessionId: sid,
                    receiptSource,
                    deskPaused: targetDesk.paused === true,
                    routerMode: chainRouterMode,
                    decisionModelConfigured: Boolean(targetDesk.decisionModelSelection),
                    completionJudge,
                    baseDirtyFileDigests: deskDispatched.baseDirtyFileDigests
                      ?? freshChain.dispatchedTaskIds?.[task.id]?.baseDirtyFileDigests
                      ?? null,
                    now: Date.now(),
                  },
                }
              : {}),
          })
          if (!isActiveChainStep && completionJudge?.ok && completionJudge.vetoAutoDone && decision.action === 'move_done') {
            const projectStages = stages.filter(s => !s.projectId || s.projectId === task.projectId)
            const reviewStage = projectStages.find(s => s.id === 'stg_review' || /\breview\b/i.test(s.name ?? '')) ?? null
            decision = {
              action: reviewStage && task.statusId !== reviewStage.id ? 'move_review' : 'none',
              targetStage: reviewStage,
              reason: 'decision_model_veto',
              anomaly: null,
            }
          }
          anomaly = decision.anomaly ?? null

          const buildChainAcceptance = () => {
            const rec = completionSnap?.parsedReceipt
            const checks = Array.isArray(rec?.checks) ? rec.checks : []
            const passed = checks.filter(c => c?.status === 'pass').length
            const changedFiles = Array.isArray(rec?.changedFiles) && rec.changedFiles.length > 0
              ? rec.changedFiles
              : (Array.isArray(completionSnap?.gitFact?.changedFiles) ? completionSnap.gitFact.changedFiles : [])
            return {
              sessionId: sid,
              identifier: payload.identifier ?? deskDispatched.identifier ?? task.id,
              summary: rec?.summary || completionSnap?.replySnippet || task.title,
              changedFiles,
              checksPassed: passed,
              checksTotal: checks.length,
              branch: completionSnap?.gitFact?.branch || freshChain?.sharedWorktree?.branch || deskDispatched.branchName || null,
              headSha: completionSnap?.gitFact?.headSha || null,
              dirtyFingerprint: completionSnap?.gitFact?.dirtyFingerprint || null,
              mode: rec?.mode || null,
            }
          }

          let stageChangedExternally = false
          if (decision.targetStage && decision.action !== 'none' && task.statusId !== decision.targetStage.id) {
            const fromStageId = task.statusId
            try {
              let appliedStageUpdate = false
              try {
                await tb.runOp({
                  action: 'update_task',
                  taskId: task.id,
                  expectedVersion: task.version,
                  statusId: decision.targetStage.id,
                }, { actor: 'chief-of-staff-auto-done' })
                appliedStageUpdate = true
              } catch (firstErr) {
                const isVersionConflict = firstErr?.code === 'version_conflict'
                  || firstErr?.status === 409
                  || /version.?conflict/i.test(String(firstErr?.message ?? ''))
                if (!isVersionConflict) throw firstErr
                const freshBoard = await tb.getState().catch(() => null)
                const freshTask = freshBoard?.tasks?.find(t => t.id === task.id) ?? null
                if (!freshTask || freshTask.statusId !== fromStageId) {
                  stageChangedExternally = true
                  ctx.logger?.info?.(`chief-of-staff: auto-stage skipped (${task.id}): stage already changed externally`)
                } else {
                  await tb.runOp({
                    action: 'update_task',
                    taskId: freshTask.id,
                    expectedVersion: freshTask.version,
                    statusId: decision.targetStage.id,
                  }, { actor: 'chief-of-staff-auto-done' })
                  appliedStageUpdate = true
                }
              }
              if (appliedStageUpdate) {
                autoStageTransition = {
                  from: fromStageId,
                  to: decision.targetStage.id,
                  toName: decision.targetStage.name,
                  reason: decision.reason,
                  ...(completionSnap?.gitFact?.headSha ? { headSha: completionSnap.gitFact.headSha } : {}),
                  ...(completionSnap?.gitFact?.upstream ? { upstream: completionSnap.gitFact.upstream } : {}),
                  at: Date.now(),
                }
                stageCategory = decision.targetStage.category ?? stageCategory
                if (decision.action === 'move_done') {
                  const summaryLine = completionSnap?.parsedReceipt?.summary || completionSnap?.replySnippet || task.title
                  const shaTag = completionSnap?.gitFact?.available && completionSnap.gitFact.headSha
                    ? `${completionSnap.gitFact.upstream ? `${completionSnap.gitFact.upstream}@` : ''}${completionSnap.gitFact.headSha.slice(0, 7)}`
                    : ''
                  const dirtyTag = completionSnap?.gitFact?.dirtyFingerprint ? ` dirty=${completionSnap.gitFact.dirtyFingerprint}` : ''
                  const gitSuffix = shaTag || dirtyTag ? ` (${[shaTag, dirtyTag.trim()].filter(Boolean).join(' ')})` : ''
                  await tb.runOp({
                    action: 'add_note',
                    taskId: task.id,
                    author: 'agent',
                    body: `[${decision.reason}]${gitSuffix} ${cleanSingleLine(summaryLine, 260)}`,
                  }, { actor: 'chief-of-staff-auto-done' }).catch(() => {})
                  tb.acknowledgeSession?.(sid)
                  await store.markDispatchSettled(targetDesk.id, sid, turnKey).catch(() => {})
                  if (!isActiveChainStep || freshChain.workspaceStrategy !== 'shared_worktree') {
                    await gcDoneRemoteWorktree(ctx, deskDispatched, { prune: true, logger: ctx.logger }).catch(() => {})
                  }
                }
              }
            } catch (err) {
              ctx.logger?.warn?.(`chief-of-staff: auto-stage skipped (${task.id}): ${err?.message ?? err}`)
            }
          }

          if (isActiveChainStep) {
            const receiptIdent = payload.identifier ?? deskDispatched.identifier ?? task.id
            const verdict = stageChangedExternally ? 'skip_manual_stage' : decision.chainVerdict
            if (verdict === 'advance_intermediate') {
              // Gate 10: atomically persist acceptedTaskIds and release activeStepTaskId inside chain lock
              await store.completeChainStep(targetDesk.id, freshChain.chainId, task.id, {
                acceptance: buildChainAcceptance(),
              })
              // Zero-LLM happy path: intermediate wave advances silently via task-unblocked
              silentArchiveByJudge = true
              requiresTerminalReceipt = false
            } else if (verdict === 'complete_awaiting_review') {
              await store.completeChainStep(targetDesk.id, freshChain.chainId, task.id, {
                acceptance: buildChainAcceptance(),
                nextStatus: 'completed_awaiting_review',
              })
              requiresTerminalReceipt = true
              const wtLoc = freshChain.sharedWorktree?.path
                ? `${freshChain.sharedWorktree.path}${freshChain.sharedWorktree.branch ? ` (${freshChain.sharedWorktree.branch})` : ''}`
                : (deskDispatched.cwd || 'workspace')
              terminalReceiptLine = cleanSingleLine(
                `Chain ${freshChain.chainId} [completed_awaiting_review] finished terminal wave ${receiptIdent} -> Review. Diff at ${wtLoc}; inspect and propose commit/push Action Card.`,
                280,
              )
            } else if (verdict === 'complete_done') {
              await store.completeChainStep(targetDesk.id, freshChain.chainId, task.id, {
                acceptance: buildChainAcceptance(),
                nextStatus: 'completed',
              })
              requiresTerminalReceipt = true
              const shaShort = completionSnap?.gitFact?.headSha ? completionSnap.gitFact.headSha.slice(0, 7) : 'clean'
              terminalReceiptLine = cleanSingleLine(
                `Chain ${freshChain.chainId} [completed] finished terminal wave ${receiptIdent} (${shaShort}).`,
                280,
              )
            } else {
              const nextStatus = verdict === 'stop_vetoed'
                ? 'stopped_vetoed'
                : (verdict === 'stop_cancelled'
                    ? 'stopped_cancelled'
                    : (verdict === 'stop_expired' ? 'expired' : 'stopped_failed'))
              const stopCode = stageChangedExternally
                ? 'manual_stage_override'
                : (decision.stopCode || decision.reason || 'chain_gate_failed')
              const stopDetail = decision.vetoReason
                || (Array.isArray(decision.outOfBoundsFiles) && decision.outOfBoundsFiles.length > 0
                    ? `out-of-bounds writePaths: ${decision.outOfBoundsFiles.join(', ')}`
                    : (completionSnap?.parsedReceipt?.summary || decision.reason || ''))
              await store.completeChainStep(targetDesk.id, freshChain.chainId, task.id, {
                nextStatus,
                stopReason: stopCode,
                stopDetail,
              })
              requiresTerminalReceipt = true
              terminalReceiptLine = cleanSingleLine(
                `Chain ${freshChain.chainId} [${nextStatus}] halted at ${receiptIdent} (${stopCode}${stopDetail ? `: ${stopDetail}` : ''}). Zero auto-retry; inspect or use resume_chain after fixing.`,
                280,
              )
            }
          } else if (
            completionJudge?.ok
            && completionJudge.relayDecision === 'silent_archive'
            && !completionJudge.vetoAutoDone
            && !anomaly
            && stageCategory === 'completed'
            && targetDesk.autoWakePolicy !== 'active_relay'
            && !requiresTerminalReceipt
            && !(hasWaitingDependents && !chainHandledId)
          ) {
            silentArchiveByJudge = true
          }
        }

        if (activeChain?.chainId) {
          await withChainLock(activeChain.chainId, runChainAwareEvaluation)
        } else {
          await runChainAwareEvaluation()
        }
      }
      if (requiresTerminalReceipt && !terminalReceiptLine) {
        const receiptIdent = payload.identifier ?? deskDispatched.identifier ?? payload.taskId ?? 'task'
        const commitSha = completionSnap?.gitFact?.available && completionSnap.gitFact.headSha
          ? completionSnap.gitFact.headSha.slice(0, 7)
          : (Array.isArray(completionSnap?.parsedReceipt?.commits) && completionSnap.parsedReceipt.commits[0]
              ? String(completionSnap.parsedReceipt.commits[0]).slice(0, 7)
              : (deskDispatched.baseHeadSha ? String(deskDispatched.baseHeadSha).slice(0, 7) : null))
        const refTag = completionSnap?.gitFact?.upstream
          || completionSnap?.parsedReceipt?.pushedRef
          || completionSnap?.gitFact?.branch
          || deskDispatched.grantMeta?.allowedBranch
          || null
        const actionTag = [isApprovedPush ? 'push' : null, isApprovedRestart ? 'restart' : null].filter(Boolean).join('+')
        const shaTag = commitSha ? `${refTag ? `${refTag}@` : ''}${commitSha}` : (refTag || 'no-sha')
        const briefOutcome = cleanSingleLine(
          completionSnap?.parsedReceipt?.summary || completionSnap?.replySnippet || task?.title || receiptIdent,
          160,
        )
        terminalReceiptLine = cleanSingleLine(`${receiptIdent} [${actionTag}] (${shaTag}): ${briefOutcome}`, 280)
      }
      if (completionSnap?.parsedReceipt || autoStageTransition) {
        await store.updateDispatchRecord(targetDesk.id, sid, {
          ...(completionSnap?.parsedReceipt ? { latestReceipt: completionSnap.parsedReceipt } : {}),
          ...(autoStageTransition ? { autoStageTransition } : {}),
        }).catch(() => {})
      }
    }

    const receiptValue = completionSnap?.cardReceipt && completionSnap.cardReceipt !== 'unknown'
      ? completionSnap.cardReceipt
      : undefined
    const evidence = workerEvidence({
      ...payload.next,
      ...payload,
      attentionReason,
      ...cosRt.completedTurns.get(turnKey),
      ...(receiptValue ? { receipt: receiptValue } : {}),
      ...(completionSnap?.parsedReceipt ? { workerReceipt: completionSnap.parsedReceipt } : {}),
    }, nextState)

    const ident = payload.identifier ?? payload.taskId ?? 'task'
    const isReviewStageNow = Boolean(
      autoStageTransition?.to === 'stg_review'
      || /\breview\b/i.test(autoStageTransition?.toName ?? '')
      || (!autoStageTransition && (taskInfo?.stage?.id === 'stg_review' || /\breview\b/i.test(taskInfo?.stage?.name ?? '')))
    )
    const wakeForWaitingDependents = Boolean(
      nextState === 'ready'
      && deskDispatched
      && !chainHandledId
      && hasWaitingDependents
      && isReviewStageNow
    )
    const autoTag = autoStageTransition ? `; autoStage=${autoStageTransition.toName || autoStageTransition.to}` : ''
    const anomalyTag = anomaly ? `; anomaly=${anomaly}` : ''
    const blockedDepsTag = wakeForWaitingDependents ? `; blockedDependents=${blockedDependents.join(', ')}` : ''
    const summary = nextState === 'needs_attention'
      ? `${ident} needs attention (${attentionReason ?? 'blocked'}${payload.detail ? `: ${cleanSingleLine(payload.detail, 80)}` : ''})`
      : (terminalReceiptLine
          ? `${terminalReceiptLine}${blockedDepsTag}`
          : (completionSnap?.parsedReceipt?.summary
              ? `${ident}: ${cleanSingleLine(completionSnap.parsedReceipt.summary, 180)} (worker=${evidence.workerOutcome}; receipt=${evidence.receipt}${autoTag}${anomalyTag}${blockedDepsTag})`
              : `${ident} finished a turn (${payload.audience === 'coordinator_only' ? 'coordinator-only' : 'ready'}; worker=${evidence.workerOutcome}; receipt=${evidence.receipt}${autoTag}${anomalyTag}${blockedDepsTag})`))
    let diagnostics = null
    if (nextState === 'needs_attention') {
      const rawDiag = payload.diagnostics && typeof payload.diagnostics === 'object'
        ? payload.diagnostics
        : (sid ? cosRt.lifecycle.bus.getDiagnostics(sid) : null)
      if (rawDiag) {
        diagnostics = {
          phase: rawDiag.phase === 'running' ? 'running' : 'startup',
          toolCallsCount: Number.isInteger(rawDiag.toolCallsCount) && rawDiag.toolCallsCount >= 0
            ? rawDiag.toolCallsCount
            : 0,
        }
      }
    }

    const watch = deskDispatched?.watch ?? (payload.watch === 'notify' ? 'notify' : 'inbox')
    const watched = nextState === 'ready' && Boolean(deskDispatched) && (watch === 'notify' || requiresTerminalReceipt || wakeForWaitingDependents)
    const effectiveAudience = anomaly || requiresTerminalReceipt
      ? 'owner'
      : (payload.audience === 'owner' ? 'owner' : 'coordinator_only')
    const urgent = (nextState === 'needs_attention' && effectiveAudience === 'owner') || Boolean(anomaly) || requiresTerminalReceipt || wakeForWaitingDependents
    const shouldWake = !silentArchiveByJudge && !targetDesk.paused && targetDesk.activeSessionId && (nextState !== 'ready' || deskDispatched) && (
      targetDesk.autoWakePolicy === 'active_relay'
      || (targetDesk.autoWakePolicy === 'passive_plus_urgent' && (urgent || watch === 'notify'))
    )
    const decisionJudgeMeta = completionJudge?.ok
      ? {
          model: completionJudge.model,
          relayDecision: completionJudge.relayDecision,
          ...(completionJudge.vetoAutoDone ? { vetoAutoDone: true } : {}),
          ...(completionJudge.vetoReason ? { vetoReason: completionJudge.vetoReason } : {}),
          ...(completionJudge.relayReason ? { relayReason: completionJudge.relayReason } : {}),
          latencyMs: completionJudge.latencyMs,
        }
      : null
    const { entry, deduplicated } = await store.appendInboxChecked(targetDesk.id, {
      dedupeKey,
      ...evidence,
      ...(completionSnap?.parsedReceipt ? { workerReceipt: completionSnap.parsedReceipt } : {}),
      ...(receiptSource ? { receiptSource } : {}),
      ...(decisionJudgeMeta ? { decisionJudge: decisionJudgeMeta } : {}),
      ...(completionSnap?.gitFact ? { hostGitFact: completionSnap.gitFact } : {}),
      ...(autoStageTransition ? { autoStageTransition } : {}),
      ...(anomaly ? { anomaly } : {}),
      ...(terminalReceiptLine ? { terminalReceipt: terminalReceiptLine } : {}),
      ...(blockedDependents.length > 0 ? { blockedDependents } : {}),
      ...(completionSnap?.replySnippet ? { replySnippet: completionSnap.replySnippet } : {}),
      ...(completionSnap?.finalReplySeq != null ? { finalReplySeq: completionSnap.finalReplySeq } : {}),
      relayOutcome: silentArchiveByJudge ? 'quiet' : (watched && shouldWake ? 'queued' : 'not_requested'),
      kind: nextState === 'needs_attention' ? 'needs_attention' : 'turn_ready',
      deskId: targetDesk.id,
      audience: effectiveAudience,
      taskId: payload.taskId ?? null,
      identifier: payload.identifier ?? null,
      title: payload.title ?? null,
      projectId: payload.projectId ?? null,
      sessionId: sid || null,
      summary,
      watch,
      attentionReason,
      frictionSignals: payload.frictionSignals ?? null,
      ...(diagnostics ? { diagnostics } : {}),
      ts: payload.ts ?? Date.now(),
    })
      if (deduplicated) return
      cosRt.cachedFullState = null

      if (shouldWake) {
        scheduleAutoRelay(targetDesk, entry.id, watched, {
          sourceKind: chainHandledId ? 'chain_stop' : (nextState === 'needs_attention' ? 'needs_attention' : 'turn_ready'),
          entityKey: payload.taskId || sid || entry.id,
          force: Boolean(requiresTerminalReceipt),
        })
      }
    } finally {
      inFlightBoardStateKeys.delete(syncKey)
      if (resolvedKey) inFlightBoardStateKeys.delete(resolvedKey)
    }
  }

  const handleBoardTaskCompleted = async payload => {
    if (cosRt.closed || !payload || typeof payload !== 'object') return
    await cosRt.ensureReady()
    const sid = payload.sessionId ?? ''
    if (sid && findDeskByActiveSession(cosRt.registry, sid)) return

    const targetDesk = resolveDeskForEvent(cosRt.registry, {
      deskId: payload.deskId ?? null,
      projectId: payload.projectId ?? null,
    })
    if (!targetDesk) return

    const dispatch = cosRt.dispatchFor(await store.getDispatches(targetDesk.id), targetDesk.id, payload)
    if (!dispatch) return
    if (sid && cosRt.hasAcpPendingBackgroundWork(sid)) {
      const prev = deferredAcpSettlements.get(sid) ?? {}
      setBoundedMap(deferredAcpSettlements, sid, { ...prev, completedPayload: payload }, DEDUPE_LIMIT)
      return
    }
    const turnKey = cosRt.workerTurnKey(targetDesk.id, dispatch, payload)
    if (!cosRt.trackSeenEvent(`done:${turnKey}`)) return
    const dispatchSid = sid || dispatch.sessionId || ''
    await store.markDispatchSettled(targetDesk.id, dispatchSid, turnKey).catch(() => {})
    if (!await store.markDispatchRetroProcessed(targetDesk.id, dispatchSid, turnKey)) return

    const evidence = workerEvidence(payload)
    const completion = {
      ...(evidence.workerOutcome !== 'unknown' ? { workerOutcome: evidence.workerOutcome } : {}),
      ...(evidence.receipt !== 'unknown' ? { receipt: evidence.receipt } : {}),
      ...(evidence.verificationBlocked ? { verificationBlocked: true } : {}),
      ...(evidence.recoveryPoint ? { recoveryPoint: evidence.recoveryPoint } : {}),
    }
    setBoundedMap(cosRt.completedTurns, turnKey, completion, DEDUPE_LIMIT)
    const existingInbox = await store.getInbox(targetDesk.id)
    const readyEntry = existingInbox.find(e => e.dedupeKey === `board:${turnKey}:ready:`)
    if (readyEntry && Object.keys(completion).some(field => readyEntry[field] !== completion[field])) {
      const summary = `${readyEntry.identifier ?? readyEntry.taskId ?? 'task'} finished a turn (worker=${completion.workerOutcome ?? readyEntry.workerOutcome}; receipt=${completion.receipt ?? readyEntry.receipt})`
      await store.updateInboxEntry(targetDesk.id, readyEntry.id, { ...completion, summary })
    }

    const receipt = payload.workerReceipt
      || readyEntry?.workerReceipt
      || dispatch?.latestReceipt
      || (typeof payload.replyText === 'string' ? parseWorkerReceipt(payload.replyText) : null)
    if (receipt?.nextAction === 'owner_decision') {
      const relayDisabled = Boolean(
        targetDesk.paused
        || !targetDesk.activeSessionId
        || targetDesk.autoWakePolicy === 'passive_only',
      )
      const relayFailedOrSkipped = Boolean(
        readyEntry?.relayOutcome === 'failed'
        || readyEntry?.relayOutcome === 'not_requested',
      )
      const hasPendingRelayTimer = autoRelayTimersByDesk.has(targetDesk.id)
      const deskActiveMode = targetDesk.activeSessionId ? cosRt.getActiveTurnMode?.(targetDesk.activeSessionId) : null
      const relayInFlight = deskActiveMode?.mode === 'auto-relay'
      if (relayDisabled || relayFailedOrSkipped || (!hasPendingRelayTimer && !relayInFlight)) {
        await ensureOwnerDecisionFallback(targetDesk.id, {
          taskId: payload.taskId ?? readyEntry?.taskId ?? dispatch?.taskId,
          identifier: payload.identifier ?? readyEntry?.identifier ?? dispatch?.identifier,
          title: payload.title ?? readyEntry?.title ?? dispatch?.title,
          sessionId: dispatchSid,
          summary: readyEntry?.summary ?? payload.summary,
          workerReceipt: receipt,
        })
      }
    }

    let nextRetroCount = (targetDesk.retroCounter ?? 0) + 1
    cosRt.registry = await store.updateRegistry(cur => ({
      ...cur,
      desks: cur.desks.map(d => {
        if (d.id !== targetDesk.id) return d
        nextRetroCount = (d.retroCounter ?? 0) + 1
        return { ...d, retroCounter: nextRetroCount }
      }),
    }))

    const check = shouldQueueRetro(payload.frictionSignals, nextRetroCount)
    if (!check.shouldQueue) return
    const dup = existingInbox.some(e =>
      e.kind === 'retro_candidate'
      && !e.dismissedAt
      && e.taskId === (payload.taskId ?? null)
      && e.sessionId === (sid || null),
    )
    if (dup) return
    const ident = payload.identifier ?? payload.taskId ?? 'task'
    await store.appendInbox(targetDesk.id, {
      dedupeKey: `retro:${turnKey}`,
      kind: 'retro_candidate',
      deskId: targetDesk.id,
      audience: 'coordinator_only',
      taskId: payload.taskId ?? null,
      identifier: payload.identifier ?? null,
      title: payload.title ?? null,
      projectId: payload.projectId ?? null,
      sessionId: sid || null,
      summary: `Retro candidate for ${ident} (trigger: ${check.reason})`,
      attentionReason: check.reason,
      frictionSignals: payload.frictionSignals ?? null,
      ts: payload.ts ?? Date.now(),
    })
  }

  const handleRoutineDue = async payload => {
    if (cosRt.closed || !payload || typeof payload !== 'object') return
    await cosRt.ensureReady()
    const key = `routine:${payload.routineId ?? ''}:${Math.floor(Date.now() / 3_600_000)}`
    if (!cosRt.trackSeenEvent(key)) return
    const targetDesk = resolveDeskForEvent(cosRt.registry, { projectId: payload.projectId ?? null })
    if (!targetDesk) return
    await store.appendInbox(targetDesk.id, {
      kind: 'routine_due',
      deskId: targetDesk.id,
      audience: 'coordinator_only',
      taskId: null,
      identifier: payload.routineId ?? null,
      title: payload.title ?? null,
      projectId: payload.projectId ?? null,
      sessionId: null,
      summary: `Routine due: ${payload.title ?? payload.routineId ?? 'routine'}`,
      ts: Date.now(),
    })
  }

  const handleBoardTaskUnblocked = async payload => {
    if (cosRt.closed || !payload || typeof payload !== 'object' || !payload.taskId) return
    await cosRt.ensureReady()
    const sortedDeps = Array.isArray(payload.dependsOn)
      ? [...new Set(payload.dependsOn.filter(id => typeof id === 'string' && id.trim()))].toSorted()
      : []
    const depsHash = typeof payload.depsHash === 'string' && payload.depsHash.trim()
      ? payload.depsHash.trim()
      : shortHash(sortedDeps.join(','))
    const dedupeKey = typeof payload.dedupeKey === 'string' && payload.dedupeKey.trim()
      ? payload.dedupeKey.trim()
      : `unblocked:${payload.taskId}:${depsHash}`
    if (!cosRt.trackSeenEvent(dedupeKey)) return

    let targetDesk = null
    let activeChain = null

    if (payload.deskId) {
      const explicitDesk = (cosRt.registry?.desks ?? []).find(d => d.id === payload.deskId) ?? null
      if (explicitDesk && explicitDesk.paused !== true) {
        const explicitChain = await store.findActiveChainForTask(explicitDesk.id, payload.taskId).catch(() => null)
        if (explicitChain) {
          targetDesk = explicitDesk
          activeChain = explicitChain
        }
      }
    }

    if (!activeChain && typeof store.findActiveChainForTaskAcrossDesks === 'function') {
      const crossDesk = await store.findActiveChainForTaskAcrossDesks(cosRt.registry, payload.taskId).catch(() => null)
      if (crossDesk?.desk && crossDesk?.chain) {
        targetDesk = crossDesk.desk
        activeChain = crossDesk.chain
      }
    }

    if (
      !targetDesk
      && !payload.deskId
      && (!payload.projectId || payload.projectId === DEFAULT_PROJECT_ID)
      && Array.isArray(payload.completedBy)
      && payload.completedBy.length > 0
      && typeof store.getAllDispatches === 'function'
    ) {
      const upstreamTaskIds = new Set()
      const upstreamIdents = new Set()
      for (const dep of payload.completedBy) {
        if (typeof dep === 'string' && dep.trim()) {
          upstreamTaskIds.add(dep.trim())
        } else if (dep && typeof dep === 'object') {
          if (typeof dep.id === 'string' && dep.id.trim()) upstreamTaskIds.add(dep.id.trim())
          if (typeof dep.taskId === 'string' && dep.taskId.trim()) upstreamTaskIds.add(dep.taskId.trim())
          if (typeof dep.identifier === 'string' && dep.identifier.trim()) upstreamIdents.add(dep.identifier.trim())
        }
      }
      if (upstreamTaskIds.size > 0 || upstreamIdents.size > 0) {
        const allDispatches = await store.getAllDispatches(cosRt.registry).catch(() => [])
        let latestRec = null
        let latestTs = -1
        for (const rec of allDispatches) {
          if (!rec?.deskId) continue
          const matched = (rec.taskId && upstreamTaskIds.has(rec.taskId))
            || (rec.identifier && upstreamIdents.has(rec.identifier))
          if (!matched) continue
          const ts = Math.max(Number(rec.settledAt) || 0, Number(rec.dispatchedAt) || 0, Number(rec.createdAt) || 0)
          if (!latestRec || ts >= latestTs) {
            latestRec = rec
            latestTs = ts
          }
        }
        if (latestRec?.deskId) {
          const ownerDesk = (cosRt.registry?.desks ?? []).find(d => d.id === latestRec.deskId) ?? null
          if (ownerDesk) targetDesk = ownerDesk
        }
      }
    }

    if (!targetDesk) {
      targetDesk = resolveDeskForEvent(cosRt.registry, {
        deskId: payload.deskId ?? null,
        projectId: payload.projectId ?? null,
      })
    }
    if (!targetDesk) return

    // Host-deterministic ChainGrant next-hop dispatch (zero-LLM happy path)
    if (!activeChain) {
      activeChain = await store.findActiveChainForTask(targetDesk.id, payload.taskId).catch(() => null)
    }
    if (activeChain) {
      let chainDispatchedOrHalted = false
      await withChainLock(activeChain.chainId, async () => {
        const freshChain = await store.getChain(targetDesk.id, activeChain.chainId).catch(() => null)
        if (!freshChain || freshChain.status !== 'active') return
        if (Date.now() >= freshChain.expiresAt) {
          const expiredChain = await store.completeChainStep(targetDesk.id, freshChain.chainId, null, {
            nextStatus: 'expired',
            stopReason: 'chain_expired',
          }).catch(() => freshChain)
          await notifyChainHalt({
            desk: targetDesk,
            chain: expiredChain ?? freshChain,
            taskId: payload.taskId,
            identifier: payload.identifier,
            stopReason: 'chain_expired',
            status: 'expired',
          })
          chainDispatchedOrHalted = true
          return
        }
        if (targetDesk.paused) return
        const routerMode = await cosRt.getEventRouterMode().catch(() => 'normal')
        if (routerMode === 'freeze') return
        const tb = cosRt.getTaskBoard?.()
        const boardSnap = tb ? await Promise.resolve(tb.getState()).catch(() => null) : null
        if (boardSnap) {
          const settled = isChainSettledOnBoard(freshChain, boardSnap)
          if (settled.allSettled) {
            await store.completeChainStep(targetDesk.id, freshChain.chainId, null, {
              nextStatus: 'superseded_done',
              stopReason: 'all_tasks_settled',
            }).catch(() => {})
            chainDispatchedOrHalted = true
            return
          }
          const targetTask = (boardSnap.tasks ?? []).find(t => t?.id === payload.taskId)
          const targetCat = targetTask?.statusId
            ? (boardSnap.stages ?? []).find(s => s?.id === targetTask.statusId)?.category
            : null
          if (targetCat === 'completed' || targetCat === 'cancelled') {
            chainDispatchedOrHalted = true
            return
          }
        }
        if (Object.prototype.hasOwnProperty.call(freshChain.dispatchedTaskIds ?? {}, payload.taskId)) {
          chainDispatchedOrHalted = true
          return
        }
        await cosRt.dispatchChainStep({
          desk: targetDesk,
          chain: freshChain,
          taskId: payload.taskId,
        })
        chainDispatchedOrHalted = true
      })
      if (chainDispatchedOrHalted) return
    }

    const existingInbox = await store.getInbox(targetDesk.id)
    if (existingInbox.some(e => e.kind === 'task_unblocked' && e.dedupeKey === dedupeKey)) return

    const ident = payload.identifier ?? payload.taskId ?? 'task'
    const doneIds = Array.isArray(payload.completedBy)
      ? payload.completedBy.map(d => d?.identifier || d?.id).filter(Boolean).join(', ')
      : ''
    const summary = doneIds
      ? `${ident} is unblocked and ready to dispatch (completed: ${doneIds})`
      : `${ident} is unblocked and ready to dispatch`

    const unblocked = await store.appendInbox(targetDesk.id, {
      kind: 'task_unblocked',
      deskId: targetDesk.id,
      audience: 'coordinator_only',
      taskId: payload.taskId ?? null,
      identifier: payload.identifier ?? null,
      title: payload.title ?? null,
      projectId: payload.projectId ?? null,
      sessionId: null,
      summary,
      watch: 'inbox',
      dedupeKey,
      ts: payload.ts ?? Date.now(),
    })
    cosRt.cachedFullState = null
    cosRt.bumpRuntimeMetaRev()

    if (!targetDesk.paused) {
      const shouldWake = (
        targetDesk.autoWakePolicy === 'active_relay'
        || targetDesk.autoWakePolicy === 'passive_plus_urgent'
      )
      if (shouldWake) {
        scheduleAutoRelay(targetDesk, unblocked.id, false, {
          sourceKind: 'task_unblocked',
          entityKey: payload.taskId,
        })
      }
    }
  }

  const findWhitelistedDispatchForSession = async (sid, preferredDeskId = null) => {
    if (!sid) return null
    const allDispatches = await store.getAllDispatches(cosRt.registry)
    let matched = null
    for (let i = allDispatches.length - 1; i >= 0; i -= 1) {
      const rec = allDispatches[i]
      if (rec?.sessionId !== sid) continue
      if (preferredDeskId && rec.deskId !== preferredDeskId) continue
      matched = rec
      break
    }
    if (!matched) return null
    const desk = cosRt.registry.desks.find(d => d.id === matched.deskId) ?? null
    if (!desk) return null
    return { desk, dispatch: matched }
  }

  const handleAcpInteractionOpen = async (payload, { suppressWake = false } = {}) => {
    if (cosRt.closed || !payload || typeof payload !== 'object') return
    await cosRt.ensureReady()
    const sid = cleanOptStr(payload.dshSessionId ?? payload.session?.native?.sessionId, 128)
    const interactionId = cleanOptStr(payload.id ?? payload.interaction?.id, 128)
    if (!sid || !interactionId) return
    if (findDeskByActiveSession(cosRt.registry, sid)) return
    const found = await findWhitelistedDispatchForSession(sid)
    if (!found) return
    const { desk: targetDesk, dispatch } = found
    const kind = cleanOptStr(payload.kind ?? payload.interaction?.kind, 32) || 'permission'
    const params = payload.interaction?.params
    const rawTitle = payload.title
      ?? params?.toolCall?.title
      ?? params?.title
      ?? params?.message
      ?? params?.question
      ?? params?.prompt
      ?? (Array.isArray(params?.questions) ? params.questions[0]?.question : null)
      ?? ''
    const title = cleanSingleLine(rawTitle, 160)
    const createdAt = Number(payload.createdAt ?? payload.interaction?.createdAt) || Date.now()
    const acpSessionId = cleanOptStr(payload.acpSessionId ?? payload.session?.id, 128) || null
    let sidMap = activeAcpInteractionsBySession.get(sid)
    if (!sidMap) {
      sidMap = new Map()
      activeAcpInteractionsBySession.set(sid, sidMap)
    }
    const alreadyTracked = sidMap.has(interactionId)
    sidMap.set(interactionId, {
      id: interactionId,
      acpSessionId,
      kind,
      title,
      createdAt,
      deskId: targetDesk.id,
    })
    cosRt.stallMonitor?.onAgentPaused?.(sid, `acp:${interactionId}`)
    const attentionReason = ['question', 'form', 'url'].includes(kind) ? 'waiting_question' : 'waiting_approval'
    const ident = dispatch.identifier ?? dispatch.taskId ?? 'task'
    const engineTag = dispatch.acpProviderId ? ` (${dispatch.acpProviderId})` : ''
    const summary = `${ident}${engineTag} waiting for ${attentionReason === 'waiting_question' ? 'input' : 'approval'}${title ? `: ${cleanSingleLine(title, 80)}` : ''}`
    const dedupeKey = `acp-interaction:${targetDesk.id}:${sid}:${interactionId}`
    const { entry, deduplicated } = await store.appendInboxChecked(targetDesk.id, {
      dedupeKey,
      kind: 'needs_attention',
      deskId: targetDesk.id,
      audience: 'owner',
      taskId: dispatch.taskId ?? null,
      identifier: dispatch.identifier ?? null,
      title: dispatch.title ?? null,
      projectId: dispatch.projectId ?? null,
      sessionId: sid,
      summary,
      watch: 'notify',
      attentionReason,
      ts: createdAt,
    })
    cosRt.cachedFullState = null
    cosRt.bumpRuntimeMetaRev(targetDesk.id, 'acp:interaction-open')
    if (!suppressWake && !deduplicated && !alreadyTracked && !targetDesk.paused) {
      const shouldWake = (
        targetDesk.autoWakePolicy === 'active_relay'
        || targetDesk.autoWakePolicy === 'passive_plus_urgent'
      )
      if (shouldWake) scheduleAutoRelay(targetDesk, entry.id)
    }
  }

  const handleAcpInteractionClose = async payload => {
    if (cosRt.closed || !payload || typeof payload !== 'object') return
    const sid = cleanOptStr(payload.dshSessionId ?? payload.session?.native?.sessionId, 128)
    const interactionId = cleanOptStr(payload.id ?? payload.interactionId, 128)
    if (!sid) return
    const sidMap = activeAcpInteractionsBySession.get(sid)
    const removed = interactionId ? sidMap?.get(interactionId) : null
    if (sidMap) {
      if (interactionId) sidMap.delete(interactionId)
      else sidMap.clear()
      if (sidMap.size === 0) activeAcpInteractionsBySession.delete(sid)
    }
    cosRt.stallMonitor?.onAgentResumed?.(sid, interactionId ? `acp:${interactionId}` : null)
    const deskId = removed?.deskId ?? (await findWhitelistedDispatchForSession(sid).catch(() => null))?.desk?.id ?? null
    if (deskId) {
      await store.consumeAcpInteractionAttention(deskId, { sessionId: sid, interactionId: interactionId || null })
        .catch(err => logAsyncError('consume-acp-interaction', err))
    }
    cosRt.cachedFullState = null
    cosRt.bumpRuntimeMetaRev(deskId, 'acp:interaction-close')
  }

  const handleAcpBackgroundTaskSettled = async payload => {
    if (cosRt.closed || !payload || typeof payload !== 'object') return
    const sid = cleanOptStr(payload.dshSessionId ?? payload.session?.native?.sessionId, 128)
    if (!sid) return
    cosRt.cachedFullState = null
    cosRt.bumpRuntimeMetaRev()
    const deferred = deferredAcpSettlements.get(sid)
    if (!deferred) return
    if (cosRt.hasAcpPendingBackgroundWork(sid)) return
    deferredAcpSettlements.delete(sid)
    if (deferred.statePayload) {
      await handleBoardStateChanged(deferred.statePayload).catch(err => logAsyncError('deferred-state-changed', err))
    }
    if (deferred.completedPayload) {
      await handleBoardTaskCompleted(deferred.completedPayload).catch(err => logAsyncError('deferred-task-completed', err))
    }
  }

  async function reconcileAcpPendingInteractions(targetDeskId = null) {
    if (cosRt.closed) return
    const bridge = cosRt.getAcpWorkbenchBridge()
    if (!bridge || typeof bridge.listPendingInteractions !== 'function') return
    const allDispatches = await store.getAllDispatches(cosRt.registry).catch(() => [])
    const whitelistedSids = []
    const seenSids = new Set()
    for (const rec of allDispatches) {
      if (!rec?.sessionId) continue
      if (targetDeskId && rec.deskId !== targetDeskId) continue
      if (seenSids.has(rec.sessionId)) continue
      seenSids.add(rec.sessionId)
      whitelistedSids.push(rec.sessionId)
    }
    let liveList = []
    try {
      liveList = whitelistedSids.length > 0 ? bridge.listPendingInteractions({ sessionIds: whitelistedSids }) : []
    } catch {
      return
    }
    const liveKeys = new Set()
    for (const item of Array.isArray(liveList) ? liveList : []) {
      if (!item?.dshSessionId || !item?.id) continue
      liveKeys.add(`${item.dshSessionId}:${item.id}`)
      await handleAcpInteractionOpen(item, { suppressWake: true }).catch(() => {})
    }
    const staleInteractions = []
    for (const [sid, interMap] of activeAcpInteractionsBySession.entries()) {
      if (targetDeskId && !seenSids.has(sid)) continue
      for (const [iid] of interMap.entries()) {
        if (!liveKeys.has(`${sid}:${iid}`)) {
          staleInteractions.push({ dshSessionId: sid, id: iid })
        }
      }
    }
    for (const stale of staleInteractions) {
      await handleAcpInteractionClose(stale).catch(() => {})
    }
  }

  const logAsyncError = (label, err) => {
    ctx.logger?.warn?.(`chief-of-staff: ${label} failed: ${err?.message ?? err}`)
  }

  const attachBoardBridge = () => {
    if (cosRt.boardUnsub) return
    const tb = cosRt.getTaskBoard()
    if (!tb || typeof tb.onEvent !== 'function') return
    cosRt.boardUnsub = tb.onEvent((eventName, payload) => {
      if (eventName === 'task-board/session-state-changed') handleBoardStateChanged(payload).catch(err => logAsyncError('session-state-changed', err))
      else if (eventName === 'task-board/task-completed') handleBoardTaskCompleted(payload).catch(err => logAsyncError('task-completed', err))
      else if (eventName === 'task-board/task-unblocked') handleBoardTaskUnblocked(payload).catch(err => logAsyncError('task-unblocked', err))
      else if (eventName === 'task-board/routine-due') handleRoutineDue(payload).catch(err => logAsyncError('routine-due', err))
    })
  }

  ctx.on?.('task-board/session-state-changed', payload => {
    if (cosRt.boardUnsub) return
    handleBoardStateChanged(payload).catch(err => logAsyncError('session-state-changed', err))
  })

  ctx.on?.('task-board/task-completed', payload => {
    if (cosRt.boardUnsub) return
    handleBoardTaskCompleted(payload).catch(err => logAsyncError('task-completed', err))
  })

  ctx.on?.('task-board/task-unblocked', payload => {
    if (cosRt.boardUnsub) return
    handleBoardTaskUnblocked(payload).catch(err => logAsyncError('task-unblocked', err))
  })

  ctx.on?.('task-board/routine-due', payload => {
    if (cosRt.boardUnsub) return
    handleRoutineDue(payload).catch(err => logAsyncError('routine-due', err))
  })

  ctx.on?.('acp-workbench/interaction-open', payload => { handleAcpInteractionOpen(payload).catch(err => logAsyncError('acp-interaction-open', err)) })

  ctx.on?.('acp-workbench/interaction-close', payload => { handleAcpInteractionClose(payload).catch(err => logAsyncError('acp-interaction-close', err)) })

  ctx.on?.('acp-workbench/background-task-settled', payload => { handleAcpBackgroundTaskSettled(payload).catch(err => logAsyncError('acp-background-task-settled', err)) })

  Object.assign(cosRt, {
    attachBoardBridge,
    enqueueNoticeMessage,
    ensureOwnerDecisionFallback,
    inFlightBoardStateKeys,
    isSessionScratchTarget,
    isWorkerNotesTarget,
    logAsyncError,
    notifyChainHalt,
    readWorkerEventsSnapshot,
    reconcileAcpPendingInteractions,
    resetAutoWakeCounters,
    scheduleAutoRelay,
    withChainLock,
  })
}
