import { resolve as resolvePath } from 'node:path'
import { extractRecentOwnerMessages, judgeComboGrantAuthorization, triageWorkerNotesForSynthesis } from '../decision-model.js'
import { PR_AUTO_HEAL_MODES } from '../pr-watch.js'
import {
  AUTO_DONE_POLICIES,
  AUTO_RELAY_DENIED_TOOLS,
  AUTO_RELAY_MAX_DENIALS_PER_TOOL,
  AUTO_RELAY_MAX_VERIFY_CALLS,
  AUTO_RELAY_SCOPED_FS_TOOLS,
  CHAIN_MAX_TASKS,
  CHAIN_WORKSPACE_STRATEGIES,
  CONSULT_SENSITIVE_PATH_RE,
  CONSULT_SIDECHAT_ALLOWED_TOOLS,
  DEFAULT_INSPECT_EVENTS,
  DEFAULT_INSPECT_MAX_CHARS,
  DESK_MAIL_BODY_MAX,
  DESK_MAIL_DELIVERIES,
  DESK_MAIL_KINDS,
  DESK_MAIL_SUBJECT_MAX,
  DESK_SCOPES,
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
import { SUBSCRIPTION_ACTIONS, SUBSCRIPTION_SOURCES } from '../subscriptions.js'
import { COS_TOOLS, CosHttpError, DISPATCH_PRIORITIES, MAX_DISPATCH_DEPENDS_ON, OFFLINE_POLICIES, parseDispatchIntentOrThrow, WATCH_VALUES } from './parsers.js'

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
        const isScopedFs = policy.isScopedFs === true
        const isVerifyCall = policy.isVerifyCall === true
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
        for (const dispose of cosRt.cosToolRestrictions.values()) {
          try { dispose() } catch {}
        }
        cosRt.cosToolRestrictions.clear()
      }
    }, 'chief-of-staff: scope cos_* tools to active desk sessions')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_overview',
      host: 'independent',
      description: 'Read live radar scoped strictly to the current Chief of Staff desk: needs-attention items, unblocked todo tasks, running workers, idle-started tasks, ready items, unconsumed inbox delta, availableEngines (DSH and ACP CLI providers), peer desks (peers[]), associated host schedules (schedules[]), declarative loops (loops[] with playbook & mode & autoShift), due routines, retro candidates, and desk Wiki index.',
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
      description: 'Dispatch a task-bound Kanban worker for deliverable changes, verifications, fault/bug root-cause analysis, repo source research, UI/interaction/architecture design, or cross-tool/multi-config/host resource inventory from the current Chief of Staff desk (routed to project or desk cwd with logical desk ownership across shifts). Never substitute dsh_agents (spawn_agent) for these workloads; when an external CLI engine is needed, pass engine directly to cos_dispatch (see availableEngines in cos_overview). Pass concise context pointers in brief rather than pasting full docs.',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Existing task id or identifier (e.g. NA-12).' },
          title: { type: 'string', description: 'Create a new task with this title when taskId is omitted.' },
          description: { type: 'string', description: 'Spec body when creating a new task.' },
          project: { type: 'string', description: 'Project id, key, or name (defaults to desk defaultProjectId).' },
          priority: { type: 'string', enum: DISPATCH_PRIORITIES },
          dependsOn: {
            type: 'array',
            maxItems: MAX_DISPATCH_DEPENDS_ON,
            items: { type: 'string', maxLength: 128 },
            description: 'Prerequisite task IDs or identifiers when creating a new task (max 16).',
          },
          parentTaskId: {
            type: 'string',
            maxLength: 128,
            description: 'Optional parent task ID or identifier when creating a new subtask.',
          },
          brief: { type: 'string', description: 'Concise kickoff prompt with context pointers (wiki paths, files, goal, ruled-out items).' },
          readPaths: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 256 }, description: 'Planned input paths relative to the project (e.g. ["packages/chief-of-staff"]). In-project absolute paths are normalized; put cross-repo or external paths in brief. Does not grant access.' },
          writePaths: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 256 }, description: 'Planned edit paths relative to the project (e.g. ["src/app.js"]). Use [] for read-only work; put external paths in brief. Does not grant access.' },
          skills: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional kebab-case skill names to prepend as /<name> on line 1 of brief (omit to inherit desk skillsHint; pass [] to skip skill injection).',
          },
          watch: { type: 'string', enum: WATCH_VALUES, description: 'Inherits dispatchDefaults.watch (default notify). Notify requests a single read-only desk relay on completion; inbox tracks it passively. Desk wake policy still applies.' },
          roleId: { type: 'string', description: 'Optional role id to assign to the worker session.' },
          useWorktree: { type: 'boolean', description: 'Launch worker in an isolated git worktree (defaults to desk dispatchDefaults.useWorktree).' },
          branchName: { type: 'string', description: 'Optional branch name when useWorktree is true (defaults to desk dispatchDefaults.branchPrefix if configured).' },
          baseRef: { type: 'string', description: 'Optional git base ref when useWorktree is true (defaults to desk dispatchDefaults.baseRef).' },
          executionTarget: {
            type: 'string',
            enum: EXECUTION_TARGET_VALUES,
            description: 'Optional execution target: local_worktree, local_direct, compute_cloud (when dsh-compute is active), or herdr_ssh (when dsh-herdr has SSH machines).',
          },
          targetHost: { type: 'string', maxLength: 120, description: 'Optional remote host id/label when executionTarget is compute_cloud or herdr_ssh.' },
          targetMachineId: { type: 'string', maxLength: 128, description: 'Optional remote dshd machineId override.' },
          targetMachineTags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 64 }, description: 'Optional remote dshd machine tags selector.' },
          machineSelector: {
            type: 'object',
            properties: {
              machineId: { type: 'string', maxLength: 128 },
              tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 64 } },
              offlinePolicy: { type: 'string', enum: OFFLINE_POLICIES },
            },
            additionalProperties: false,
            description: 'Optional remote daemon machine selector and offline queuing policy.',
          },
          offlinePolicy: {
            type: 'string',
            enum: OFFLINE_POLICIES,
            description: 'Remote daemon offline handling: fail_fast (default) or queue_until_online (creates task card and persists full dispatch intent until machine reconnects).',
          },
          force: { type: 'boolean', description: 'Override unmet prerequisite dependencies (unmet_dependencies) and dispatch anyway.' },
          allowDuplicate: { type: 'boolean', description: 'Allow dispatching another worker even when this task already has an active worker.' },
          idempotencyKey: { type: 'string', maxLength: 160, description: 'Optional desk-scoped retry key (60s window). Reuse only for the same task and parameters. Use a new key for intentional repeat work.' },
          workerTier: {
            type: 'string',
            enum: WORKER_TIERS,
            description: 'Optional worker tier override. Otherwise use the recommendation: workerTierReason risk (high risk or broad scope), unclear (unclear scope or acceptance) and control (comparison group) use default; local (bounded, verifiable edit) uses fast with default fallback. Explicit modelSelection takes precedence.',
          },
          engine: {
            type: 'string',
            maxLength: MAX_ENGINE_LEN,
            description: 'Optional execution engine: "dsh" or an ACP provider id/route from availableEngines in cos_overview (e.g. "claude-code", "codex", "grok-build", "pi"). Explicit modelSelection takes precedence.',
          },
          acpModeId: {
            type: 'string',
            maxLength: MAX_ACP_MODE_LEN,
            description: 'Optional ACP execution mode override (e.g. "plan", "accept-edits", "default"). Implicit bypass/yolo is blocked unless desk dispatchDefaults.allowAcpBypass is enabled.',
          },
          grantTier: {
            type: 'string',
            enum: DISPATCH_GRANT_TIERS,
            description: 'Optional dispatch capability tier: read_only (writePaths: [], auto-closes to Done when verified clean), edit_verify (default, uncommitted edits + checks), edit_commit (owner combo grant adding local commit), edit_commit_push (owner combo grant adding non-force push, auto-closes to Done when cleanly pushed).',
          },
          allowedBranch: {
            type: 'string',
            maxLength: 128,
            description: 'Authorized target git branch for edit_commit_push (required when useWorktree is false).',
          },
          grantReason: {
            type: 'string',
            maxLength: 320,
            description: 'Concise citation of the owner authorization in this turn (<= 320 chars; required when invoking edit_commit or edit_commit_push outside an Action Card).',
          },
          autoDonePolicy: {
            type: 'string',
            enum: AUTO_DONE_POLICIES,
            description: 'Optional host auto-close policy override: auto (default), review_only, or off.',
          },
          allowCardReceipt: {
            type: 'boolean',
            description: 'Optional override for whether the worker is authorized to post a task-board card receipt.',
          },
          allowServiceRestart: {
            type: 'boolean',
            description: 'Owner combo grant flag allowing local service/plugin restart verification.',
          },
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
      description: 'Steer, follow up with, or immediately interrupt a dispatched worker session whitelisted in the current Chief of Staff desk (behavior: followup, steer, or interrupt; omit message with interrupt for pure abort).',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Task id or identifier dispatched by this desk.' },
          sessionId: { type: 'string', description: 'Explicit whitelisted worker session id.' },
          message: { type: 'string', description: 'Instruction for the worker (required for followup/steer; optional for interrupt, omit for pure emergency stop).' },
          behavior: {
            type: 'string',
            enum: ['followup', 'steer', 'interrupt'],
            description: 'Delivery mode: followup (default, queue for next turn), steer (inject into running turn when supported), or interrupt (cancel active turn and clear pending queue, optionally queue message immediately).',
          },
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
      description: 'Rotate the current Chief of Staff desk to a fresh clean session while handing over all in-flight dispatched workers and carrying concise desk digest + Wiki index pointer.',
      parameters: {
        type: 'object',
        properties: {
          handoffNote: { type: 'string', description: 'Short handoff note for the incoming shift.' },
          modelSelection: {
            type: 'object',
            description: 'Optional model override for the incoming shift session (overrides desk default and previous shift model).',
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
      description: 'Read, ingest dated/commit-cited claims, apply host-validated tidy-up plans, forget retired facts, or inspect/undo external Wiki history in the current desk isolated Wiki.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['index', 'read', 'ingest', 'lint_preview', 'apply_tidy_up', 'forget', 'history', 'undo', 'notes', 'synthesize_notes'] },
          page: { type: 'string', description: 'Relative markdown path under desk wiki/ (e.g. decisions/architecture.md).' },
          title: { type: 'string' },
          claim: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD' },
          commitRef: { type: 'string', description: 'e.g. dsh-plugins@abc1234' },
          keep: { type: 'boolean' },
          summaryForIndex: { type: 'string' },
          dismissRetroSessionId: { type: 'string', description: 'Optional worker sessionId whose retro_candidate entry should be dismissed when ingesting into retros/.' },
          expectedRev: { type: 'string' },
          ops: { type: 'array', items: { type: 'object' } },
          line: { type: 'integer', description: '1-based line number for action=forget.' },
          hash: { type: 'string', description: 'Line short hash from numbered index for action=forget.' },
          fact: { type: 'string', description: 'Unique exact substring locator for action=forget.' },
          reason: { type: 'string', description: 'Reason for forgetting a fact (required for action=forget).' },
          limit: { type: 'integer', description: 'Max records for action=history (default 20, max 50).' },
          historyId: { type: 'string', description: 'History record id for action=undo.' },
          fileNames: { type: 'array', items: { type: 'string' }, description: 'Worker note filenames to archive after synthesizing into wiki (for action=synthesize_notes).' },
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
      description: 'Read-only inspection of a dispatched worker session in the current Chief of Staff desk (whitelisted by dispatches.json, including cross-repo workers): returns recent DSH event summaries, phase/tool call counts, runtime state, ACP diagnostics, and optionally the redacted final assistant reply (includeFinalReply: true) or a specific event by seq (with optional before/after neighbors), all secret-redacted and length-capped.',
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Dispatched worker sessionId.' },
          taskId: { type: 'string', description: 'Task id or identifier (e.g. DP-96) dispatched by this desk.' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_INSPECT_EVENTS, description: `Number of recent events to summarize (default ${DEFAULT_INSPECT_EVENTS}, max ${MAX_INSPECT_EVENTS}).` },
          includeFinalReply: { type: 'boolean', description: 'When true, include the worker redacted final assistant reply text bounded by maxChars.' },
          includeGitFact: { type: 'boolean', description: 'When true, include host-probed git status/HEAD/upstream/ahead facts for the worker local cwd (zero shell).' },
          seq: { type: 'integer', minimum: 0, description: 'Optional specific event sequence number (matching recentEvents[].seq or finalReplySeq) to read in redacted detail.' },
          before: { type: 'integer', minimum: 0, maximum: MAX_INSPECT_NEIGHBORS, description: `Optional count of neighboring event summaries before seq (requires seq, default 0, max ${MAX_INSPECT_NEIGHBORS}).` },
          after: { type: 'integer', minimum: 0, maximum: MAX_INSPECT_NEIGHBORS, description: `Optional count of neighboring event summaries after seq (requires seq, default 0, max ${MAX_INSPECT_NEIGHBORS}).` },
          maxChars: { type: 'integer', minimum: MIN_INSPECT_MAX_CHARS, maximum: MAX_INSPECT_MAX_CHARS, description: `Maximum characters for finalReply text and seq event detail (default ${DEFAULT_INSPECT_MAX_CHARS}, max ${MAX_INSPECT_MAX_CHARS}).` },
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
      description: 'Send a controlled cross-desk message to a peer Chief of Staff desk (handoff, consult, reply, escalation, or fyi) with server-derived sender identity, hop <= 2 cap, untrusted ~~~text cos-desk-mail fencing, pair wake quota, and silent-by-default delivery.',
      parameters: {
        type: 'object',
        properties: {
          toDeskId: { type: 'string', description: 'Target peer desk id (from peers[] in cos_overview).' },
          kind: { type: 'string', enum: DESK_MAIL_KINDS, description: 'Message intent: handoff, consult, reply, escalation, or fyi.' },
          subject: { type: 'string', maxLength: DESK_MAIL_SUBJECT_MAX, description: 'Concise subject line (<= 120 chars).' },
          body: { type: 'string', maxLength: DESK_MAIL_BODY_MAX, description: 'Structured body (<= 4000 chars); wrapped in ~~~text cos-desk-mail on recipient.' },
          refs: {
            type: 'object',
            properties: {
              artifactIds: { type: 'array', items: { type: 'string', pattern: '^[\\w-]{1,160}$' } },
              taskIds: { type: 'array', items: { type: 'string' } },
              wikiPages: { type: 'array', items: { type: 'string' } },
            },
            additionalProperties: false,
          },
          delivery: { type: 'string', enum: DESK_MAIL_DELIVERIES, description: 'Default inbox. wake_once is permitted only for hop=1 handoff/consult; reply and other kinds force downgrade to silent inbox.' },
          replyToId: { type: 'string', description: 'Optional inbox mail id being replied to (sets hop = parent.hop + 1; > 2 rejected with DESK_MAIL_HOP_LIMIT).' },
          dedupeKey: { type: 'string', description: 'Optional sliding-window deduplication key.' },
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
      name: 'cos_subscribe',
      host: 'independent',
      description: 'List, propose, pause, or remove event subscriptions (GitHub PR/CI/Issue, inbound webhook, router event, Paseo trigger) for the current Chief of Staff desk. Newly proposed subscriptions wait in Needs You for owner approval before activating.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'propose', 'pause', 'remove'] },
          subscriptionId: { type: 'string' },
          name: { type: 'string', maxLength: 100 },
          source: { type: 'string', enum: SUBSCRIPTION_SOURCES },
          deliveryAction: { type: 'string', enum: SUBSCRIPTION_ACTIONS },
          filter: {
            type: 'object',
            properties: {
              repo: { type: 'string' },
              branch: { type: 'string' },
              triggerName: { type: 'string' },
              eventTypes: { type: 'array', items: { type: 'string' } },
              labels: { type: 'array', items: { type: 'string' } },
              containsText: { type: 'string' },
              onlyFailing: { type: 'boolean' },
            },
            additionalProperties: false,
          },
          instruction: { type: 'string', maxLength: 1000 },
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
        return cosRt.extensions.manageSubscription(args ?? {}, sid, { ownerInitiated: false })
      },
    }), 'chief-of-staff: cos_subscribe tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_adopt_session',
      host: 'independent',
      description: 'Adopt an existing standalone DSH conversation into the current Chief of Staff desk dispatches and task board without restarting context.',
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Existing DSH conversation session id to adopt.' },
          taskId: { type: 'string', description: 'Optional existing task id or identifier to link.' },
          title: { type: 'string', description: 'Optional task title when creating a board card.' },
          projectId: { type: 'string' },
          note: { type: 'string', maxLength: 1000 },
        },
        required: ['sessionId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        return cosRt.extensions.adoptSessionIntoDesk(args ?? {}, sid)
      },
    }), 'chief-of-staff: cos_adopt_session tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_pr_watch',
      host: 'independent',
      description: 'Manage local 14-day GitHub PR watches (list, watch, pause, resume, unwatch, poll_now) with 3-round auto-heal circuit breaker, immediate pause on human push, and review-bot comment filtering. Agent watch requests start in report_only; stage_only or push_pr_branch submits a Needs You grant request for owner approval.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'watch', 'pause', 'resume', 'unwatch', 'poll_now'] },
          watchId: { type: 'string', maxLength: 80 },
          host: { type: 'string', maxLength: 128 },
          repo: { type: 'string', maxLength: 200, description: 'GitHub repository in "owner/repo" format.' },
          number: { type: 'integer', minimum: 1, description: 'Pull request number.' },
          url: { type: 'string', maxLength: 400, description: 'Optional full GitHub PR URL.' },
          taskId: { type: 'string', maxLength: 128 },
          identifier: { type: 'string', maxLength: 48 },
          projectId: { type: 'string', maxLength: 128 },
          autoHealMode: { type: 'string', enum: PR_AUTO_HEAL_MODES },
          healEngine: { type: 'string', maxLength: 64 },
          ignoredBotLogins: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 32 },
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
        if (!cosRt.prWatchController) throw new CosHttpError('PR Watch is not initialized', 503, 'unavailable')
        return cosRt.prWatchController.managePrWatch(args ?? {}, sid, { ownerInitiated: false })
      },
    }), 'chief-of-staff: cos_pr_watch tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_propose_desk',
      host: 'independent',
      description: 'Propose creating a new specialized Chief of Staff desk (optionally from a template) when recurring work warrants its own coordinator. Submits a grant_request card in Needs You for owner approval.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', maxLength: 80 },
          scope: { type: 'string', enum: DESK_SCOPES },
          templateId: { type: 'string', maxLength: 48 },
          focusPrompt: { type: 'string', maxLength: 4000 },
          projectIds: { type: 'array', items: { type: 'string' } },
          cwd: { type: 'string', maxLength: 240 },
          reason: { type: 'string', maxLength: 600 },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id ?? exec?.agent?.id ?? null
        return cosRt.extensions.proposeDesk(args ?? {}, sid)
      },
    }), 'chief-of-staff: cos_propose_desk tool')

    toolCtx.effect(() => toolCtx.tools.register({
      name: 'cos_chain',
      host: 'independent',
      description: 'Inspect, stop, or start a deterministic host-managed ChainGrant (status, stop, create_and_start). create_and_start requires high-confidence explicit owner combo authorization (same gate as edit_commit) or returns chain_grant_requires_action_card so CoS emits a start_chain Action Card.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'stop', 'create_and_start'] },
          chainId: { type: 'string', maxLength: 80 },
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
          if (dispatchDefaults.comboGrantPolicy === 'action_card_only') {
            return {
              ok: false,
              code: 'chain_grant_requires_action_card',
              error: `CHAIN_GRANT_REQUIRES_ACTION_CARD: desk "${ownerDesk.id}" requires owner Action Card sign-off for ChainGrant.`,
              hint: 'Emit a start_chain Action Card for 1-click owner approval.',
            }
          }
          if (!ownerDesk.decisionModelSelection) {
            return {
              ok: false,
              code: 'chain_grant_requires_action_card',
              error: 'CHAIN_GRANT_REQUIRES_ACTION_CARD: no decisionModelSelection configured to verify explicit owner combo authorization in this turn.',
              hint: 'Emit a start_chain Action Card for 1-click owner approval.',
            }
          }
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
              error: `CHAIN_GRANT_JUDGE_DENIED: decision model rejected ChainGrant (${judgeResult.reason}).`,
              decisionJudge: judgeResult,
            }
          }
          if (!judgeResult?.ok || judgeResult.decision !== 'allow' || judgeResult.confidence !== 'high') {
            return {
              ok: false,
              code: 'chain_grant_requires_action_card',
              error: `CHAIN_GRANT_REQUIRES_ACTION_CARD: decision model could not confirm high-confidence explicit owner authorization (${judgeResult?.reason || 'low_confidence'}).`,
              hint: 'Emit a start_chain Action Card for 1-click owner approval.',
              decisionJudge: judgeResult,
            }
          }
          try {
            return await cosRt.startChainGrant({
              desk: ownerDesk,
              taskIds: args?.taskIds,
              maxGrantTier,
              workspaceStrategy: args?.workspaceStrategy ?? null,
              ttlMinutes: args?.ttlMinutes ?? null,
              stepOverrides: args?.stepOverrides ?? null,
              grantReason: grantReason || judgeResult.reason || 'Owner approved chain in turn',
              authorizedBy: 'owner_turn_judged',
              allowTerminalPushOrRestart: args?.allowTerminalPushOrRestart === true,
              callerSessionId: sid,
            })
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
