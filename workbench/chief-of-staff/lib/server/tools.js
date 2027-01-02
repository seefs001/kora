import { randomUUID } from 'node:crypto'
import { resolve as resolvePath } from 'node:path'
import {
  buildCosProposeParametersSchema,
  COS_MANAGE_DOMAINS,
} from '../../../_shared/cos-action-contract.js'
import {
  evaluateCapabilityLeaseBoundary,
  normalizeCapabilityLease,
} from '../../../_shared/orchestration-contract.js'
import { extractRecentOwnerMessages, judgeComboGrantAuthorization, triageWorkerNotesForSynthesis } from '../decision-model.js'
import {
  AUTO_RELAY_DENIED_TOOLS,
  AUTO_RELAY_MAX_CONTAINER_CALLS,
  AUTO_RELAY_MAX_DENIALS_PER_TOOL,
  AUTO_RELAY_MAX_VERIFY_CALLS,
  AUTO_RELAY_SCOPED_FS_TOOLS,
  CHAIN_MAX_TASKS,
  CHAIN_WORKSPACE_STRATEGIES,
  CONSULT_SENSITIVE_PATH_RE,
  CONSULT_SIDECHAT_ALLOWED_TOOLS,
  DESK_MAIL_BODY_MAX,
  DESK_MAIL_DELIVERIES,
  DESK_MAIL_KINDS,
  DESK_MAIL_SUBJECT_MAX,
  DISPATCH_GRANT_TIERS,
  evaluateAutoRelayToolPolicy,
  evaluateLoopToolPolicy,
  EXECUTION_TARGET_VALUES,
  findDeskByActiveSession,
  findDeskById,
  isConsultSensitivePath,
  MAX_ACP_MODE_LEN,
  MAX_ENGINE_LEN,
  MAX_INSPECT_EVENTS,
  MAX_INSPECT_MAX_CHARS,
  MAX_INSPECT_NEIGHBORS,
  MIN_INSPECT_MAX_CHARS,
  normalizeDispatchDefaults,
  READ_ONLY_WORKER_ALLOWED_BRANCH_ACTIONS,
  READ_ONLY_WORKER_DENIED_TOOLS,
  WORKER_TIERS,
} from '../state.js'
import { normalizeNeedsYouItem } from '../needs-you.js'
import {
  cosProposePayloadSchema,
  COS_TOOLS,
  CosHttpError,
  DISPATCH_PRIORITIES,
  MAX_DISPATCH_DEPENDS_ON,
  parseDispatchIntentOrThrow,
  WATCH_VALUES,
} from './parsers.js'

export function registerCosTools(cosRt) {
  const { ctx, trackedWorkersBySession, pendingConsultBySession, store } = cosRt

  ctx.inject(['tools'], toolCtx => {
    toolCtx.effect(() => toolCtx.on('tools/pre-execute', async (exec, next) => {
      if (await cosRt.isWikiAuditProtectedExec(exec)) {
        return {
          kind: 'deny',
          reason: 'WIKI_AUDIT_PROTECTED: External Wiki history and retired indexes are host-managed and cannot be modified by tools.',
        }
      }
      const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? ''
      const trackedWorker = sid ? trackedWorkersBySession.get(sid) : null
      const boardDispatchMeta = !trackedWorker?.grantTier && sid
        ? (cosRt.getTaskBoard?.()?.getDispatchMeta?.(sid) ?? null)
        : null
      const workerGrantTier = trackedWorker?.grantTier ?? boardDispatchMeta?.grantTier ?? null
      const workerDeskId = trackedWorker?.deskId ?? boardDispatchMeta?.deskId ?? null
      if (workerGrantTier === 'read_only') {
        const wArgs = exec.arguments ?? exec.args ?? {}
        if (exec.name === 'branch_switcher') {
          const action = typeof wArgs.action === 'string' ? wArgs.action.trim() : ''
          if (!READ_ONLY_WORKER_ALLOWED_BRANCH_ACTIONS.has(action)) {
            return {
              kind: 'deny',
              reason: `READ_ONLY_WORKER_WRITE_DENIED: branch_switcher action "${action || 'unknown'}" is blocked because this worker session was dispatched with grantTier "read_only" (writePaths: []).`,
            }
          }
        } else if (READ_ONLY_WORKER_DENIED_TOOLS.has(exec.name)) {
          const targetPath = String(wArgs.path ?? wArgs.file_path ?? wArgs.filePath ?? wArgs.file ?? '')
          const allowExempt = exec.name !== 'board_write' && (
            cosRt.isWorkerNotesTarget(workerDeskId, targetPath)
            || await cosRt.isSessionScratchTarget(sid, targetPath)
          )
          if (!allowExempt) {
            return {
              kind: 'deny',
              reason: 'READ_ONLY_WORKER_WRITE_DENIED: This worker session was dispatched with grantTier "read_only" (writePaths: []). Do not edit repository files or board cards; only assigned worker-notes and current session scratch paths are writable.',
            }
          }
        }
      }
      let modeEntry = sid ? cosRt.getActiveTurnMode(sid) : null
      if (!modeEntry && sid && pendingConsultBySession.has(sid)) {
        const pendingConsult = pendingConsultBySession.get(sid)
        if (pendingConsult && Date.now() <= pendingConsult.expiresAt) {
          cosRt.setActiveTurnMode(
            sid,
            'consult-sidechat',
            pendingConsult.deskId,
            [],
            null,
            { consult: pendingConsult.consult },
          )
          modeEntry = cosRt.getActiveTurnMode(sid)
        } else {
          pendingConsultBySession.delete(sid)
        }
      }
      if (modeEntry?.mode === 'reply-only') {
        return {
          kind: 'deny',
          reason: 'REPLY_ONLY: This turn runs without tools; respond directly without calling any tools.',
        }
      }
      if (modeEntry?.mode === 'consult-sidechat') {
        const args = exec.arguments ?? exec.args ?? {}
        const toolAllowed = CONSULT_SIDECHAT_ALLOWED_TOOLS.has(exec.name)
          && (exec.name !== 'cos_wiki' || ['index', 'read', 'notes'].includes(args.action))
        const rawPathArg = String(args.path ?? args.page ?? args.file ?? '')
        const rawGlobArg = String(args.glob ?? (exec.name === 'find' ? (args.pattern ?? '') : ''))
        const sensitiveHit = isConsultSensitivePath(rawPathArg)
          || isConsultSensitivePath(rawGlobArg)
          || (rawGlobArg && CONSULT_SENSITIVE_PATH_RE.test(rawGlobArg))
        let scopeDenied = false
        if (toolAllowed && !sensitiveHit && AUTO_RELAY_SCOPED_FS_TOOLS.has(exec.name)) {
          const targetDeskId = modeEntry.deskId
          if (!targetDeskId) {
            scopeDenied = true
          } else {
            const targetDesk = findDeskById(cosRt.registry, targetDeskId)
            const check = await cosRt.validateScopedReadOnlyTool({
              exec,
              baseCwd: targetDesk?.cwd || process.cwd(),
              allowedRoots: [
                resolvePath(store.deskWikiDirOf(targetDeskId)),
                resolvePath(store.deskWorkerNotesDir(targetDeskId)),
              ],
            })
            if (!check.ok) scopeDenied = true
          }
        }
        if (!toolAllowed || sensitiveHit || scopeDenied) {
          return {
            kind: 'deny',
            reason: `CONSULT_SIDECHAT_READONLY: Tool "${exec.name}" or sensitive path is host-blocked in read-only peer consult side chats.`,
          }
        }
        return next()
      }
      const hasL2CosDispatchGrant = (
        modeEntry?.mode === 'auto-relay'
        || (modeEntry?.mode === 'loop' && modeEntry.loopMode === 'autonomy_l2')
      )
        && exec.name === 'cos_dispatch'
        && Boolean(modeEntry.dispatchGrant)
      if (modeEntry?.mode === 'auto-relay') {
        const args = exec.arguments ?? exec.args ?? {}
        if (!modeEntry.deniedToolCounts || typeof modeEntry.deniedToolCounts !== 'object') {
          modeEntry.deniedToolCounts = {}
        }
        const recordToolDenial = (toolKey, reasonText) => {
          const prevCount = Number.isInteger(modeEntry.deniedToolCounts[toolKey]) ? modeEntry.deniedToolCounts[toolKey] : 0
          const nextCount = prevCount + 1
          modeEntry.deniedToolCounts[toolKey] = nextCount
          const repeatSuffix = nextCount > AUTO_RELAY_MAX_DENIALS_PER_TOOL
            ? ` (denied ${nextCount}x for "${toolKey}"; stop retrying this tool)`
            : ''
          return {
            kind: 'deny',
            reason: `${reasonText}${repeatSuffix}`,
          }
        }
        const policy = evaluateAutoRelayToolPolicy(exec.name, args, {
          deliveredInboxIds: modeEntry.deliveredInboxIds,
          hasL2DispatchGrant: hasL2CosDispatchGrant,
        })
        if (!policy.allowed) {
          return recordToolDenial(
            exec.name,
            `AUTO_RELAY_READONLY: Tool "${exec.name}" (${policy.reason || 'denied'}) is blocked in background relay. Do not retry this tool; use allowed read-only checks or request human review. This is not a worker failure.`,
          )
        }
        const isContainer = policy.isContainer === true
        const isScopedFs = policy.isScopedFs === true
        const isVerifyCall = policy.isVerifyCall === true
        if (isContainer) {
          const curContainers = Number.isInteger(modeEntry.containerCallCount) ? modeEntry.containerCallCount : 0
          if (curContainers >= AUTO_RELAY_MAX_CONTAINER_CALLS) {
            return {
              kind: 'deny',
              reason: `AUTO_RELAY_CONTAINER_BUDGET_EXCEEDED: Read-only codemode container budget (${AUTO_RELAY_MAX_CONTAINER_CALLS}) reached; summarize verified and unverified facts now.`,
            }
          }
          modeEntry.containerCallCount = curContainers + 1
        }
        if (isVerifyCall) {
          const curCalls = Number.isInteger(modeEntry.verifyCallCount) ? modeEntry.verifyCallCount : 0
          if (curCalls >= AUTO_RELAY_MAX_VERIFY_CALLS) {
            return {
              kind: 'deny',
              reason: `AUTO_RELAY_VERIFY_BUDGET_EXCEEDED: Read-only verification budget (${AUTO_RELAY_MAX_VERIFY_CALLS}) reached; summarize verified and unverified facts now.`,
            }
          }
        }
        if (isScopedFs) {
          const allowedRoots = await cosRt.resolveAutoRelayAllowedRoots(modeEntry.deskId, modeEntry.deliveredInboxIds)
          const deskBase = findDeskById(cosRt.registry, modeEntry.deskId)?.cwd || exec?.agent?.session?.header?.cwd || process.cwd()
          const scopeCheck = await cosRt.validateScopedReadOnlyTool({
            exec,
            allowedRoots,
            baseCwd: deskBase,
          })
          if (!scopeCheck.ok) {
            return recordToolDenial(
              exec.name,
              `AUTO_RELAY_READONLY: Read path denied (${scopeCheck.reason}). Do not retry this path; use the structured receipt or request human review.`,
            )
          }
        }
        if (isVerifyCall) {
          modeEntry.verifyCallCount = (Number.isInteger(modeEntry.verifyCallCount) ? modeEntry.verifyCallCount : 0) + 1
        }
      }
      if (modeEntry?.mode === 'loop') {
        const loopArgs = exec.arguments && typeof exec.arguments === 'object'
          ? exec.arguments
          : (exec.args && typeof exec.args === 'object' ? exec.args : {})
        const loopPolicy = evaluateLoopToolPolicy(exec.name, loopArgs, {
          hasL2DispatchGrant: hasL2CosDispatchGrant,
        })
        if (!loopPolicy.allowed) {
          return {
            kind: 'deny',
            reason: loopPolicy.reason,
          }
        }
      }
      if (COS_TOOLS.has(exec.name)) {
        const ownerDesk = sid ? findDeskByActiveSession(cosRt.registry, sid) : null
        if (!ownerDesk) {
          return {
            kind: 'deny',
            reason: 'COS_SCOPE_DENIED: Chief of Staff orchestration tools are restricted to an active Chief of Staff desk session.',
          }
        }
        if (exec.name === 'cos_dispatch') {
          const depth = cosRt.getTaskBoard()?.getDispatchMeta?.(sid)?.dispatchDepth ?? 0
          if (depth >= ownerDesk.maxDispatchDepth) {
            return {
              kind: 'deny',
              reason: `nested_worker_depth_exceeded: depth ${depth + 1} exceeds host limit ${ownerDesk.maxDispatchDepth}`,
            }
          }
          if (hasL2CosDispatchGrant) {
            const rawArgs = exec.arguments && typeof exec.arguments === 'object'
              ? exec.arguments
              : (exec.args && typeof exec.args === 'object' ? exec.args : {})
            const l2Check = await cosRt.validateL2DispatchGuardrails({
              grant: modeEntry.dispatchGrant,
              targetDesk: ownerDesk,
              opts: rawArgs,
              callerSessionId: sid,
            })
            if (!l2Check.ok) {
              if (modeEntry.mode === 'auto-relay') {
                if (!modeEntry.deniedToolCounts || typeof modeEntry.deniedToolCounts !== 'object') {
                  modeEntry.deniedToolCounts = {}
                }
                modeEntry.deniedToolCounts[exec.name] = (modeEntry.deniedToolCounts[exec.name] ?? 0) + 1
              }
              return {
                kind: 'deny',
                reason: l2Check.message,
              }
            }
          }
        }
      }
      const result = await next()
      if (result?.kind === 'deny' && modeEntry?.mode === 'auto-relay' && !String(result.reason ?? '').startsWith('AUTO_RELAY_VERIFY_BUDGET_EXCEEDED')) {
        if (!modeEntry.deniedToolCounts || typeof modeEntry.deniedToolCounts !== 'object') {
          modeEntry.deniedToolCounts = {}
        }
        modeEntry.deniedToolCounts[exec.name] = (modeEntry.deniedToolCounts[exec.name] ?? 0) + 1
      }
      return result
    }), 'chief-of-staff: host tool guard')

    toolCtx.effect(() => {
      const eventHost = typeof toolCtx?.on === 'function' ? toolCtx : ctx
      const offCreated = typeof eventHost?.on === 'function'
        ? eventHost.on('agent/created', ({ agent }) => cosRt.syncCosToolScopeForAgent(agent))
        : null
      const offDisposed = typeof eventHost?.on === 'function'
        ? eventHost.on('agent/disposed', ({ agent }) => cosRt.releaseCosToolRestriction(agent))
        : null
      cosRt.syncCosToolScopes()
      return () => {
        try { offCreated?.() } catch {}
        try { offDisposed?.() } catch {}
        if (typeof cosRt.clearAllCosToolRestrictions === 'function') {
          cosRt.clearAllCosToolRestrictions()
        } else {
          for (const dispose of cosRt.cosToolRestrictions.values()) {
            try { dispose() } catch {}
          }
          cosRt.cosToolRestrictions.clear()
        }
      }
    }, 'chief-of-staff: scope cos_* tools to active desk sessions')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_overview',
      host: 'independent',
      description: 'Read live desk radar: active/blocked tasks, workers, inbox, availableEngines, dispatchDefaults, loops, schedules, peers, and Wiki index.',
      isConcurrencySafe: () => true,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(_args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        const desk = cosRt.resolveTargetDesk({}, sid)
        return cosRt.buildOverviewForDesk(desk.id)
      },
    }), 'chief-of-staff: cos_overview tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_dispatch',
      host: 'independent',
      description: 'Dispatch a task-bound Kanban worker from the current desk. Pass engine (from cos_overview) for ACP CLIs; pass concise pointers in brief.',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Existing task id/identifier.' },
          title: { type: 'string', description: 'New task title when taskId omitted.' },
          description: { type: 'string', description: 'New task spec.' },
          project: { type: 'string' },
          priority: { type: 'string', enum: DISPATCH_PRIORITIES },
          dependsOn: { type: 'array', maxItems: MAX_DISPATCH_DEPENDS_ON, items: { type: 'string', maxLength: 128 } },
          parentTaskId: { type: 'string', maxLength: 128 },
          brief: { type: 'string', description: 'Kickoff prompt with file/wiki pointers and goal.' },
          readPaths: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 256 } },
          writePaths: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 256 }, description: 'Planned edit paths ([] for read_only).' },
          skills: { type: 'array', items: { type: 'string' } },
          watch: { type: 'string', enum: WATCH_VALUES },
          useWorktree: { type: 'boolean' },
          branchName: { type: 'string' },
          baseRef: { type: 'string' },
          executionTarget: { type: 'string', enum: EXECUTION_TARGET_VALUES },
          targetHost: { type: 'string', maxLength: 120 },
          force: { type: 'boolean' },
          allowDuplicate: { type: 'boolean' },
          idempotencyKey: { type: 'string', maxLength: 160 },
          workerTier: { type: 'string', enum: WORKER_TIERS },
          engine: { type: 'string', maxLength: MAX_ENGINE_LEN },
          acpModeId: { type: 'string', maxLength: MAX_ACP_MODE_LEN },
          grantTier: { type: 'string', enum: DISPATCH_GRANT_TIERS },
          allowedBranch: { type: 'string', maxLength: 128 },
          grantReason: { type: 'string', maxLength: 320 },
          allowServiceRestart: { type: 'boolean' },
          modelSelection: {
            type: 'object',
            properties: {
              provider: { type: 'string' },
              model: { type: 'string' },
              reasoningEffort: { type: 'string' },
            },
            required: ['provider', 'model'],
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        try {
          const normalized = parseDispatchIntentOrThrow(args ?? {}, { source: 'tool', requireTarget: false, deferPaths: true })
          return await cosRt.dispatchTask(normalized, sid)
        } catch (err) {
          if (
            err instanceof CosHttpError
            && (
              (err.status >= 400 && err.status < 500)
              || err.code === 'dispatch_outcome_unknown'
              || err.code === 'acp_engine_unavailable'
              || err.code === 'MACHINE_OFFLINE'
              || err.code === 'ROUTER_FROZEN'
            )
          ) {
            return {
              ok: false,
              error: err.code,
              code: err.code,
              message: err.message,
              ...err.extra,
            }
          }
          throw err
        }
      },
    }), 'chief-of-staff: cos_dispatch tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_steer',
      host: 'independent',
      description: 'Follow up with, steer, or interrupt a dispatched worker in this desk (omit message with interrupt for pure abort).',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          sessionId: { type: 'string' },
          message: { type: 'string' },
          behavior: { type: 'string', enum: ['followup', 'steer', 'interrupt'] },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        await cosRt.ensureReady()
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        const ownerDesk = sid ? findDeskByActiveSession(cosRt.registry, sid) : null
        if (!ownerDesk) {
          throw new CosHttpError(
            'COS_SCOPE_DENIED: cos_steer is restricted to an active Chief of Staff desk session.',
            403,
            'cos_scope_denied',
          )
        }
        const raw = args && typeof args === 'object' ? args : {}
        try {
          return await cosRt.steerWorker({
            deskId: ownerDesk.id,
            ...(raw.taskId !== undefined ? { taskId: raw.taskId } : {}),
            ...(raw.sessionId !== undefined ? { sessionId: raw.sessionId } : {}),
            ...(raw.message !== undefined ? { message: raw.message } : {}),
            ...(raw.behavior !== undefined ? { behavior: raw.behavior } : {}),
          }, sid)
        } catch (err) {
          if (err instanceof CosHttpError && err.status >= 400 && err.status < 500) {
            return {
              ok: false,
              error: err.code,
              code: err.code,
              message: err.message,
              ...err.extra,
            }
          }
          throw err
        }
      },
    }), 'chief-of-staff: cos_steer tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_shift',
      host: 'independent',
      description: 'Rotate this desk to a fresh session while preserving active workers and Wiki digest.',
      parameters: {
        type: 'object',
        properties: {
          handoffNote: { type: 'string' },
          modelSelection: {
            type: 'object',
            properties: {
              provider: { type: 'string' },
              model: { type: 'string' },
              reasoningEffort: { type: 'string' },
            },
            required: ['provider', 'model'],
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        return cosRt.shiftDesk({
          handoffNote: args?.handoffNote ?? '',
          sendKickoff: true,
          ...(args?.modelSelection !== undefined ? { modelSelection: args.modelSelection } : {}),
        }, sid)
      },
    }), 'chief-of-staff: cos_shift tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_wiki',
      host: 'independent',
      description: 'Read, ingest, lint, tidy, forget, or harvest worker notes in the current desk Wiki.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['index', 'read', 'ingest', 'lint_preview', 'apply_tidy_up', 'forget', 'history', 'undo', 'notes', 'synthesize_notes'] },
          page: { type: 'string' },
          title: { type: 'string' },
          claim: { type: 'string' },
          date: { type: 'string' },
          commitRef: { type: 'string' },
          keep: { type: 'boolean' },
          summaryForIndex: { type: 'string' },
          dismissRetroSessionId: { type: 'string' },
          expectedRev: { type: 'string' },
          ops: { type: 'array', items: { type: 'object' } },
          line: { type: 'integer' },
          hash: { type: 'string' },
          fact: { type: 'string' },
          reason: { type: 'string' },
          limit: { type: 'integer' },
          historyId: { type: 'string' },
          fileNames: { type: 'array', items: { type: 'string' } },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        const desk = cosRt.resolveTargetDesk({}, sid)
        switch (args?.action) {
          case 'index':
            return store.readWikiIndex(desk.id, desk.name)
          case 'read':
            return store.readWikiPage(desk.id, args.page)
          case 'ingest': {
            const out = await cosRt.ingestWikiForDesk(desk.id, args, {
              actor: cosRt.resolveWikiActor({ sessionId: sid, dismissRetroSessionId: args.dismissRetroSessionId, action: 'ingest' }),
              forceReadd: false,
            })
            if (out?.ok !== false) {
              cosRt.cachedFullState = null
              cosRt.bumpRuntimeMetaRev()
            }
            return out
          }
          case 'lint_preview':
            return cosRt.runReplyOnlyWikiLint(desk)
          case 'apply_tidy_up': {
            const out = await store.applyWikiTidyUp(desk.id, {
              expectedRev: args.expectedRev,
              ops: args.ops,
              actor: cosRt.resolveWikiActor({ sessionId: sid, action: 'apply_tidy_up' }),
              allowRetire: false,
              allowKeep: false,
              forceReadd: false,
            })
            if (out?.ok !== false && out?.changed !== false) {
              cosRt.cachedFullState = null
              cosRt.bumpRuntimeMetaRev()
            }
            return out
          }
          case 'forget': {
            const out = await store.forgetWikiEntry(desk.id, {
              page: args.page || 'index.md',
              line: args.line,
              hash: args.hash,
              fact: args.fact,
              reason: args.reason,
              expectedRev: args.expectedRev,
              actor: cosRt.resolveWikiActor({ sessionId: sid, action: 'forget' }),
              allowKeep: false,
            })
            if (out?.ok !== false) {
              cosRt.cachedFullState = null
              cosRt.bumpRuntimeMetaRev()
            }
            return out
          }
          case 'history':
            return {
              ok: true,
              deskId: desk.id,
              entries: await store.readWikiHistory(desk.id, { limit: args.limit }),
            }
          case 'undo': {
            const out = await store.undoWikiHistory(desk.id, {
              historyId: args.historyId,
              force: false,
            })
            if (out?.ok !== false) {
              cosRt.cachedFullState = null
              cosRt.bumpRuntimeMetaRev()
            }
            return out
          }
          case 'notes': {
            const notes = await store.getWorkerNotes(desk.id, { limit: 20 })
            let triage
            if (desk.decisionModelSelection && notes.some(n => !n.synthesized)) {
              const wikiIdx = await store.readWikiIndex(desk.id, desk.name).catch(() => null)
              const triaged = await triageWorkerNotesForSynthesis(ctx, {
                modelSelection: desk.decisionModelSelection,
                notes,
                wikiIndexPreview: wikiIdx?.content ?? '',
                sessionId: sid,
              }).catch(() => null)
              if (triaged?.ok && triaged.items.length > 0) triage = triaged.items
            }
            return {
              ok: true,
              deskId: desk.id,
              workerNotesDir: store.deskWorkerNotesDir(desk.id),
              notes,
              ...(triage ? { triage } : {}),
            }
          }
          case 'synthesize_notes':
            return {
              ok: true,
              deskId: desk.id,
              ...(await store.archiveWorkerNotes(desk.id, args.fileNames ?? [])),
            }
          default:
            throw new Error(`Unknown cos_wiki action: ${args?.action}`)
        }
      },
    }), 'chief-of-staff: cos_wiki tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_worker_inspect',
      host: 'independent',
      description: 'Read-only inspection of a dispatched worker in this desk: events, state, optional redacted finalReply, git facts, or seq detail.',
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          taskId: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_INSPECT_EVENTS },
          includeFinalReply: { type: 'boolean' },
          includeGitFact: { type: 'boolean' },
          seq: { type: 'integer', minimum: 0 },
          before: { type: 'integer', minimum: 0, maximum: MAX_INSPECT_NEIGHBORS },
          after: { type: 'integer', minimum: 0, maximum: MAX_INSPECT_NEIGHBORS },
          maxChars: { type: 'integer', minimum: MIN_INSPECT_MAX_CHARS, maximum: MAX_INSPECT_MAX_CHARS },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        return cosRt.inspectWorker(args ?? {}, sid)
      },
    }), 'chief-of-staff: cos_worker_inspect tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_artifact',
      host: 'independent',
      description: 'Submit a Markdown decision brief for owner review in Foldwork and optionally link it to a task. Returns the artifact ID, URL, revision and review status. Requires dsh-artifacts.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          summary: { type: 'string' },
          options: {
            type: 'array',
            items: {
              oneOf: [
                { type: 'string' },
                {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    title: { type: 'string' },
                    label: { type: 'string' },
                    description: { type: 'string' },
                    summary: { type: 'string' },
                    recommended: { type: 'boolean' },
                  },
                },
              ],
            },
          },
          taskId: { type: 'string' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        return cosRt.createLinkedArtifact(args ?? {}, sid, exec)
      },
    }), 'chief-of-staff: cos_artifact tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_desk_send',
      host: 'independent',
      description: 'Send structured mail/handoff/consult to a peer desk (see peers[] in cos_overview).',
      parameters: {
        type: 'object',
        properties: {
          toDeskId: { type: 'string' },
          kind: { type: 'string', enum: DESK_MAIL_KINDS },
          subject: { type: 'string', maxLength: DESK_MAIL_SUBJECT_MAX },
          body: { type: 'string', maxLength: DESK_MAIL_BODY_MAX },
          refs: {
            type: 'object',
            properties: {
              artifactIds: { type: 'array', items: { type: 'string', pattern: '^[\\w-]{1,160}$' } },
              taskIds: { type: 'array', items: { type: 'string' } },
              wikiPages: { type: 'array', items: { type: 'string' } },
            },
            additionalProperties: false,
          },
          delivery: { type: 'string', enum: DESK_MAIL_DELIVERIES },
          replyToId: { type: 'string' },
          dedupeKey: { type: 'string' },
        },
        required: ['toDeskId', 'kind', 'subject', 'body'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        try {
          return await cosRt.sendDeskMail(args ?? {}, sid)
        } catch (err) {
          if (err instanceof CosHttpError) {
            return {
              ok: false,
              error: err.code,
              code: err.code,
              message: err.message,
              ...err.extra,
            }
          }
          throw err
        }
      },
    }), 'chief-of-staff: cos_desk_send tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_propose',
      host: 'independent',
      description: 'Propose an owner decision card (pure options or executable actions, persisted to Needs You and rendered inline in chat).',
      parameters: buildCosProposeParametersSchema(),
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        const parsed = cosProposePayloadSchema.safeParse(args)
        if (!parsed.success) {
          throw new CosHttpError(parsed.error?.message || 'Invalid cos_propose payload', 400, 'invalid_proposal')
        }
        const data = parsed.data
        const desk = cosRt.resolveTargetDesk({ deskId: data.deskId }, sid)
        const cardId = `cos_prop_${randomUUID().slice(0, 12)}`
        const refs = {
          ...(data.detailsRef?.taskId ? { taskId: data.detailsRef.taskId } : {}),
          ...(data.detailsRef?.identifier ? { identifier: data.detailsRef.identifier } : {}),
          ...(data.detailsRef?.sessionId ? { sessionId: data.detailsRef.sessionId } : {}),
          ...(data.detailsRef?.artifactId ? { artifactId: data.detailsRef.artifactId } : {}),
        }
        const rawNeedsYou = {
          id: `ny_${randomUUID().slice(0, 12)}`,
          deskId: desk.id,
          kind: 'decision',
          status: 'open',
          title: data.title,
          summary: data.brief,
          ...(data.tradeoffs?.length ? { tradeoffs: data.tradeoffs } : {}),
          ...(data.detailsRef ? { detailsRef: data.detailsRef } : {}),
          cardId,
          options: data.options,
          ...(data.recommendedOptionId ? { recommendedOptionId: data.recommendedOptionId } : {}),
          refs,
          ...(data.sourceKey ? { sourceKey: data.sourceKey } : {}),
        }
        let savedItem = null
        if (typeof cosRt.extensions?.createNeedsYouItem === 'function') {
          savedItem = await cosRt.extensions.createNeedsYouItem(desk.id, rawNeedsYou)
        } else if (typeof store?.upsertNeedsYouItem === 'function') {
          savedItem = await store.upsertNeedsYouItem(desk.id, rawNeedsYou)
          cosRt.cachedFullState = null
          cosRt.bumpRuntimeMetaRev?.(desk.id, 'cos_propose')
        } else {
          savedItem = normalizeNeedsYouItem(rawNeedsYou, desk.id)
        }
        const activeMode = sid ? cosRt.getActiveTurnMode?.(sid) : null
        if (activeMode?.mode === 'auto-relay') {
          activeMode.proposedInTurn = true
          if (refs.taskId) {
            if (!(activeMode.proposedTaskIds instanceof Set)) activeMode.proposedTaskIds = new Set()
            activeMode.proposedTaskIds.add(refs.taskId)
          }
        }
        const proposal = {
          action: 'cos_action',
          title: data.title,
          brief: data.brief,
          details: {
            deskId: desk.id,
            actions: data.actions,
          },
        }
        return {
          ok: true,
          proposed: true,
          itemId: savedItem.id,
          cardId,
          deskId: desk.id,
          title: data.title,
          brief: data.brief,
          options: savedItem.options ?? data.options,
          actions: data.actions,
          item: savedItem,
          actionCard: proposal,
        }
      },
    }), 'chief-of-staff: cos_propose tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_manage',
      host: 'independent',
      description: 'Manage desk administration domains: subscribe (list/propose/pause/remove), adopt_session, pr_watch (list/watch/pause/resume/unwatch/poll_now), or propose_desk.',
      parameters: {
        type: 'object',
        properties: {
          domain: { type: 'string', enum: [...COS_MANAGE_DOMAINS] },
          action: { type: 'string', maxLength: 32 },
          payload: {
            type: 'object',
            description: 'Domain params (subscriptionId/name/source/filter/instruction, sessionId/taskId/title/note, watchId/repo/number/url/autoHealMode, or desk name/scope/templateId/focusPrompt/reason).',
          },
        },
        required: ['domain'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        const domain = typeof args?.domain === 'string' ? args.domain.trim() : ''
        const params = {
          ...(args?.payload && typeof args.payload === 'object' && !Array.isArray(args.payload) ? args.payload : {}),
          ...(args?.action !== undefined ? { action: args.action } : {}),
        }
        switch (domain) {
          case 'subscribe':
            return cosRt.extensions.manageSubscription(params, sid, { ownerInitiated: false })
          case 'adopt_session':
            return cosRt.extensions.adoptSessionIntoDesk(params, sid)
          case 'pr_watch':
            if (!cosRt.prWatchController) throw new CosHttpError('PR Watch is not initialized', 503, 'unavailable')
            return cosRt.prWatchController.managePrWatch(params, sid, { ownerInitiated: false })
          case 'propose_desk':
            return cosRt.extensions.proposeDesk(params, sid)
          default:
            throw new CosHttpError(`Unknown cos_manage domain "${domain}"`, 400, 'invalid_domain')
        }
      },
    }), 'chief-of-staff: cos_manage tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_chain',
      host: 'independent',
      description: 'Inspect, stop, resume, or start a host-managed ChainGrant (status, stop, resume, create_and_start).',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'stop', 'resume', 'create_and_start'] },
          chainId: { type: 'string', maxLength: 80 },
          fromTaskId: { type: 'string', maxLength: 128 },
          reason: { type: 'string', maxLength: 180 },
          taskIds: {
            type: 'array',
            items: { type: 'string', maxLength: 128 },
            minItems: 1,
            maxItems: CHAIN_MAX_TASKS,
          },
          maxGrantTier: { type: 'string', enum: DISPATCH_GRANT_TIERS },
          workspaceStrategy: { type: 'string', enum: CHAIN_WORKSPACE_STRATEGIES },
          ttlMinutes: { type: 'integer', minimum: 15, maximum: 1440 },
          grantReason: { type: 'string', maxLength: 320 },
          stepOverrides: { type: 'object' },
          allowTerminalPushOrRestart: { type: 'boolean' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        await cosRt.ensureReady()
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        const ownerDesk = sid ? findDeskByActiveSession(cosRt.registry, sid) : null
        if (!ownerDesk) {
          return {
            ok: false,
            code: 'cos_scope_denied',
            error: 'cos_chain is restricted to an active Chief of Staff desk session.',
          }
        }
        const action = typeof args?.action === 'string' ? args.action.trim() : ''
        if (action === 'status') {
          const chains = await store.getChains(ownerDesk.id)
          if (args?.chainId) {
            const match = chains.find(c => c.chainId === String(args.chainId).trim()) ?? null
            return { ok: Boolean(match), deskId: ownerDesk.id, chain: match }
          }
          return {
            ok: true,
            deskId: ownerDesk.id,
            activeCount: chains.filter(c => c.status === 'active').length,
            chains: chains.slice(-12).toReversed(),
          }
        }
        const callerMode = sid ? cosRt.getActiveTurnMode(sid) : null
        if (action === 'resume') {
          const targetChainId = typeof args?.chainId === 'string' ? args.chainId.trim() : ''
          if (!targetChainId) {
            return { ok: false, code: 'invalid_chain_id', error: 'cos_chain(resume) requires chainId.' }
          }
          const existingChain = await store.getChain(ownerDesk.id, targetChainId).catch(() => null)
          if (!existingChain) {
            return { ok: false, code: 'chain_not_found', error: `ChainGrant "${targetChainId}" not found on desk "${ownerDesk.id}".` }
          }
          if (callerMode?.mode === 'loop') {
            return {
              ok: false,
              code: 'chain_grant_owner_only',
              error: 'CHAIN_GRANT_OWNER_ONLY: cos_chain(resume) is prohibited in scheduled loop turns.',
            }
          }
          if (callerMode?.mode === 'auto-relay') {
            const chainLease = normalizeCapabilityLease({
              grantTier: existingChain.maxGrantTier,
              allowServiceRestart: Object.values(existingChain.stepSpecs ?? {}).some(s => s?.allowServiceRestart === true),
              expiresAt: existingChain.expiresAt,
            })
            const validLease = Date.now() < existingChain.expiresAt
            const ownerAuthorized = Boolean(existingChain.authorizedBy && existingChain.authorizedBy !== 'unverified')
            if (!validLease || !ownerAuthorized || !chainLease.reversible) {
              return {
                ok: false,
                code: 'chain_resume_requires_owner',
                error: `CHAIN_RESUME_REQUIRES_OWNER: chain "${targetChainId}" cannot be auto-resumed in auto-relay (${!validLease ? 'expired' : (!chainLease.reversible ? 'irreversible_scope' : 'unverified_auth')}).`,
              }
            }
            if (args?.fromTaskId) {
              const cleanFrom = String(args.fromTaskId).trim()
              const matched = existingChain.allowedTaskIds.includes(cleanFrom)
                || Object.values(existingChain.dispatchedTaskIds ?? {}).some(d => d?.identifier === cleanFrom)
              if (!matched) {
                return {
                  ok: false,
                  code: 'chain_task_not_allowed',
                  error: `CHAIN_TASK_NOT_ALLOWED: "${cleanFrom}" is not in authorized ChainGrant "${targetChainId}".`,
                }
              }
            }
          }
          try {
            return await cosRt.resumeChainGrant({
              desk: ownerDesk,
              chainId: targetChainId,
              fromTaskId: args?.fromTaskId ?? null,
              ttlMinutes: args?.ttlMinutes ?? null,
              callerSessionId: sid,
            })
          } catch (err) {
            if (err instanceof CosHttpError) {
              return { ok: false, code: err.code, error: err.message, ...(err.extra ?? {}) }
            }
            throw err
          }
        }
        if (callerMode?.mode === 'auto-relay' || callerMode?.mode === 'loop') {
          return {
            ok: false,
            code: 'chain_grant_owner_only',
            error: `CHAIN_GRANT_OWNER_ONLY: cos_chain(${action}) is prohibited in background ${callerMode.mode} turns.`,
          }
        }
        if (action === 'stop') {
          try {
            return await cosRt.stopChainGrant({
              deskId: ownerDesk.id,
              chainId: args?.chainId,
              reason: args?.reason || 'owner_stopped',
            })
          } catch (err) {
            if (err instanceof CosHttpError) {
              return { ok: false, code: err.code, error: err.message, ...(err.extra ?? {}) }
            }
            throw err
          }
        }
        if (action === 'create_and_start') {
          const dispatchDefaults = ownerDesk.dispatchDefaults ?? normalizeDispatchDefaults({})
          const maxGrantTier = typeof args?.maxGrantTier === 'string' && args.maxGrantTier.trim()
            ? args.maxGrantTier.trim()
            : 'edit_verify'
          const grantReason = typeof args?.grantReason === 'string' ? args.grantReason.trim() : ''
          const capabilityLease = normalizeCapabilityLease({
            grantTier: maxGrantTier,
            allowServiceRestart: args?.allowTerminalPushOrRestart === true,
            reason: grantReason,
          })
          const boundary = evaluateCapabilityLeaseBoundary(capabilityLease, {
            ownerTurn: true,
            ownerInitiated: false,
            comboGrantPolicy: dispatchDefaults.comboGrantPolicy,
            hasDecisionModel: Boolean(ownerDesk.decisionModelSelection),
            backgroundMode: callerMode?.mode ?? null,
          })
          let authorizedBy = 'owner_turn_reversible'
          let effectiveGrantReason = grantReason
          if (boundary.decision === 'allow') {
            authorizedBy = 'owner_turn_reversible'
            effectiveGrantReason = grantReason || `Owner authorized reversible ${maxGrantTier} chain in turn`
          } else if (boundary.decision === 'require_judge') {
            const judgeSid = sid || ownerDesk.activeSessionId || null
            const callerEvents = judgeSid ? await cosRt.readWorkerEventsSnapshot(judgeSid) : null
            const ownerMessages = extractRecentOwnerMessages(callerEvents)
            const judgeResult = await judgeComboGrantAuthorization(ctx, {
              modelSelection: ownerDesk.decisionModelSelection,
              ownerMessages,
              grantTier: maxGrantTier,
              allowServiceRestart: args?.allowTerminalPushOrRestart === true,
              taskTitle: `Chain (${Array.isArray(args?.taskIds) ? args.taskIds.join(', ') : ''})`,
              grantReason,
              sessionId: judgeSid,
            })
            if (judgeResult?.ok && judgeResult.decision === 'deny') {
              return {
                ok: false,
                code: 'chain_grant_judge_denied',
                error: `CHAIN_GRANT_JUDGE_DENIED: decision model rejected irreversible ChainGrant (${judgeResult.reason}).`,
                decisionJudge: judgeResult,
                capabilityLease,
              }
            }
            if (!judgeResult?.ok || judgeResult.decision !== 'allow' || judgeResult.confidence !== 'high') {
              return {
                ok: false,
                code: 'chain_grant_requires_action_card',
                error: `CHAIN_GRANT_REQUIRES_ACTION_CARD: irreversible scope (${capabilityLease.irreversibleScopes.join(', ')}) requires explicit owner confirmation (${judgeResult?.reason || 'low_confidence'}).`,
                hint: 'Emit a start_chain Action Card for 1-click owner approval.',
                decisionJudge: judgeResult,
                capabilityLease,
              }
            }
            authorizedBy = 'owner_turn_judged'
            effectiveGrantReason = grantReason || judgeResult.reason || 'Owner approved irreversible chain in turn'
          } else {
            return {
              ok: false,
              code: 'chain_grant_requires_action_card',
              error: `CHAIN_GRANT_REQUIRES_ACTION_CARD: irreversible scope (${capabilityLease.irreversibleScopes.join(', ') || maxGrantTier}) requires owner Action Card sign-off.`,
              hint: 'Emit a start_chain Action Card for 1-click owner approval.',
              capabilityLease,
            }
          }
          try {
            const started = await cosRt.startChainGrant({
              desk: ownerDesk,
              taskIds: args?.taskIds,
              maxGrantTier,
              workspaceStrategy: args?.workspaceStrategy ?? null,
              ttlMinutes: args?.ttlMinutes ?? null,
              stepOverrides: args?.stepOverrides ?? null,
              grantReason: effectiveGrantReason,
              authorizedBy,
              allowTerminalPushOrRestart: args?.allowTerminalPushOrRestart === true,
              callerSessionId: sid,
            })
            return { ...started, capabilityLease }
          } catch (err) {
            if (err instanceof CosHttpError) {
              return { ok: false, code: err.code, error: err.message, ...(err.extra ?? {}) }
            }
            throw err
          }
        }
        return { ok: false, code: 'invalid_action', error: `Unsupported cos_chain action "${action}"` }
      },
    }), 'chief-of-staff: cos_chain tool')
  })
}
