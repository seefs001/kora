import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { getDshFsBus } from '../../_shared/dsh-fs.js'
import {
  CAPABILITY_LEASE_SCOPES,
  createDecisionItem,
  detectWritePathsConflict,
  evaluateCapabilityLeaseBoundary,
  evaluateLeaseBudget,
  normalizeCapabilityLease,
  RUN_PROGRESS_STATES,
} from '../../_shared/orchestration-contract.js'
import { createBoardFsStore } from '../../task-board/lib/fs-store.js'
import { apply } from '../lib/index.js'
import {
  buildWorkerFinalReply,
  evaluateAutoDoneEligibility,
  extractObservedWorkerVerification,
  parseWorkerReceipt,
} from '../lib/state.js'
import { createCosStore } from '../lib/store.js'

const execFileAsync = promisify(execFile)

function makeStages() {
  return [
    { id: 'stg_todo', name: 'To Do', category: 'unstarted', projectId: null },
    { id: 'stg_progress', name: 'In Progress', category: 'started', projectId: null },
    { id: 'stg_review', name: 'Review', category: 'started', projectId: null },
    { id: 'stg_waiting', name: 'Needs Me', category: 'started', projectId: null },
    { id: 'stg_done', name: 'Done', category: 'completed', projectId: null },
    { id: 'stg_cancelled', name: 'Cancelled', category: 'cancelled', projectId: null },
  ]
}

async function initTempRepo(t) {
  const repoDir = await mkdtemp(join(tmpdir(), 'cos-w5-repo-'))
  t.after(async () => {
    await rm(repoDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'W5 Test',
    GIT_AUTHOR_EMAIL: 'w5@example.com',
    GIT_COMMITTER_NAME: 'W5 Test',
    GIT_COMMITTER_EMAIL: 'w5@example.com',
  }
  const runGit = (...args) => execFileAsync('git', args, { cwd: repoDir, env: gitEnv })
  await runGit('init', '-b', 'main')
  await writeFile(join(repoDir, 'app.js'), 'export const v = 0\n', 'utf8')
  await runGit('add', '.')
  await runGit('commit', '-m', 'init')
  return { repoDir, runGit }
}

async function createCosHarness(t, { projects = [], tasks = [], deskCwd = null, loops = [] } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'cos-w5-home-'))
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const cleanup = []
  t.after(async () => {
    for (const fn of cleanup.toReversed()) {
      if (typeof fn === 'function') await fn()
    }
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  const registeredTools = new Map()
  const sessionEvents = new Map()
  const promptCalls = []
  const emittedEvents = []
  const stages = makeStages()
  let sessionSeq = 0

  const store = createCosStore({ dshHome: home })
  const { desks: [desk0] } = await store.initialize()
  const tasksDir = join(home, 'fs', 'board', 'tasks')
  await mkdir(tasksDir, { recursive: true })
  for (const tk of tasks) {
    await writeFile(join(tasksDir, `${tk.identifier}.md`), `---\nrev: ${tk.version ?? 1}\nuid: ${tk.id}\nid: ${tk.identifier}\ntitle: "${tk.title}"\n---\n\n${tk.title}\n`, 'utf8')
  }
  const deskSessionId = 'cos-desk-sess-1'
  await store.updateRegistry({
    desks: [{
      ...desk0,
      id: 'dsh',
      name: 'DSH Desk',
      cwd: deskCwd ?? home,
      activeSessionId: deskSessionId,
      decisionModelSelection: null,
      autoWakePolicy: 'passive_plus_urgent',
      loops,
    }],
  })

  const ctx = Object.assign(new EventEmitter(), {
    effect: fn => cleanup.push(fn()),
    inject(deps, fn) {
      if (Array.isArray(deps) && deps.every(d => this[d] !== undefined)) fn?.(ctx)
    },
    systemPrompt: { section() {} },
    get(key) { return this[key] },
    webServer: { register() { return () => {} } },
    provide(name, api) { this[name] = api },
    tools: {
      register(def) {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
    },
    workingDirectory: {
      get: () => deskCwd ?? home,
      set() {},
    },
    sessions: {
      get: sid => ({
        id: sid,
        header: { id: sid, cwd: deskCwd ?? home },
        snapshotEvents: () => sessionEvents.get(sid) ?? [],
      }),
    },
    agents: {
      get: sid => ({
        session: {
          id: sid,
          header: { id: sid, cwd: deskCwd ?? home },
          snapshotEvents: () => sessionEvents.get(sid) ?? [],
        },
        prompt(input) {
          promptCalls.push({ sessionId: sid, input })
          return { rpcId: `rpc-${promptCalls.length}`, accepted: true }
        },
      }),
    },
    sessionController: {
      async prompt(req) {
        promptCalls.push(req)
        return { rpcId: `rpc-${promptCalls.length}`, accepted: true }
      },
    },
    sessionQuery: {
      readSession: async sid => ({ events: sessionEvents.get(sid) ?? [] }),
    },
  })

  const origEmit = ctx.emit.bind(ctx)
  ctx.emit = (evName, payload) => {
    emittedEvents.push({ evName, payload })
    return origEmit(evName, payload)
  }

  const sessionLinks = {}
  const taskBoard = {
    getState: () => ({ projects, tasks, stages, sessionLinks }),
    getRuntimeSnapshot: () => ({ sessions: {} }),
    getArchivedSessionIds: () => [],
    getDispatchMeta: () => ({ dispatchDepth: 0 }),
    acknowledgeSession() {},
    async startTaskSession(arg) {
      const taskId = typeof arg === 'string' ? arg : arg?.taskId
      sessionSeq += 1
      const sid = `worker-sess-${sessionSeq}`
      const task = tasks.find(tk => tk.id === taskId)
      if (task) {
        task.statusId = 'stg_progress'
        task.primarySessionId = sid
        task.sessionIds = [...(task.sessionIds ?? []), sid]
      }
      sessionLinks[sid] = { activeTaskId: taskId, boundSpecRev: 1 }
      sessionEvents.set(sid, [])
      return { sessionId: sid, taskId, cwd: arg?.cwd ?? deskCwd ?? home, dispatchDepth: 1, watch: 'inbox' }
    },
    async runOp(op) {
      if (op.action === 'update_task') {
        const task = tasks.find(tk => tk.id === op.taskId)
        assert.ok(task, `task ${op.taskId} should exist`)
        const prevStageId = task.statusId
        task.statusId = op.statusId
        task.version = (task.version ?? 1) + 1
        task.updatedAt = Date.now()
        // Emit task-unblocked for downstream tasks whose dependencies are all completed
        if (op.statusId === 'stg_done' && prevStageId !== 'stg_done') {
          const doneIds = new Set(tasks.filter(tk => tk.statusId === 'stg_done').map(tk => tk.id))
          for (const downstream of tasks) {
            if (downstream.statusId === 'stg_done' || downstream.statusId === 'stg_progress') continue
            if (!Array.isArray(downstream.dependsOn) || downstream.dependsOn.length === 0) continue
            if (downstream.dependsOn.includes(task.id) && downstream.dependsOn.every(dep => doneIds.has(dep))) {
              ctx.emit('task-board/task-unblocked', {
                deskId: 'dsh',
                projectId: downstream.projectId,
                taskId: downstream.id,
                identifier: downstream.identifier,
                dependsOn: downstream.dependsOn,
              })
            }
          }
        }
        return { task }
      }
      if (op.action === 'add_note') {
        const task = tasks.find(tk => tk.id === op.taskId)
        if (task) {
          task.notes = [...(task.notes ?? []), { author: op.author, body: op.body }]
        }
        return { ok: true }
      }
      return { ok: true }
    },
  }
  globalThis[Symbol.for('dsh-plugins.task-board.v1')] = taskBoard
  cleanup.push(() => { delete globalThis[Symbol.for('dsh-plugins.task-board.v1')] })

  await apply(ctx)
  return {
    home,
    ctx,
    store,
    deskSessionId,
    registeredTools,
    sessionEvents,
    promptCalls,
    emittedEvents,
    taskBoard,
    stages,
  }
}

test('W5-1: orchestration-contract defines CapabilityLease binary boundary, RunProgress, DecisionItem, writePaths conflict, and budget', () => {
  assert.deepEqual(CAPABILITY_LEASE_SCOPES, [
    'read_only',
    'worktree_edit',
    'git_commit',
    'git_push',
    'external_write',
    'service_restart',
  ])
  assert.deepEqual(RUN_PROGRESS_STATES, [
    'queued',
    'running',
    'verifying',
    'waiting_owner',
    'done',
    'failed',
    'cancelled',
  ])

  const revLease = normalizeCapabilityLease({ grantTier: 'edit_verify', writePaths: ['workbench/chief-of-staff/**'] })
  assert.equal(revLease.reversible, true)
  assert.equal(revLease.requiresOwnerConfirmation, false)
  assert.equal(revLease.scope, 'worktree_edit')
  const revDecision = evaluateCapabilityLeaseBoundary(revLease, { ownerTurn: true, hasDecisionModel: false })
  assert.equal(revDecision.decision, 'allow')

  const irrevLease = normalizeCapabilityLease({ grantTier: 'edit_commit_push' })
  assert.equal(irrevLease.reversible, false)
  assert.equal(irrevLease.requiresOwnerConfirmation, true)
  const irrevDecision = evaluateCapabilityLeaseBoundary(irrevLease, { ownerTurn: true, hasDecisionModel: false })
  assert.equal(irrevDecision.decision, 'require_action_card')

  const conflict = detectWritePathsConflict(['workbench/chief-of-staff/**'], ['workbench/chief-of-staff/lib/state.js'])
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.overlapping.length, 1)

  const noConflict = detectWritePathsConflict(['workbench/pi-tools/lib'], ['workbench/chief-of-staff/lib'])
  assert.equal(noConflict.conflict, false)

  const budgetFail = evaluateLeaseBudget({ maxToolCalls: 20, maxDurationMs: 60_000 }, { toolCalls: 25, durationMs: 10_000 })
  assert.equal(budgetFail.ok, false)
  assert.equal(budgetFail.exceededField, 'maxToolCalls')

  const item = createDecisionItem({
    kind: 'verification_failed',
    title: 'Forged check detected',
    reason: 'No observed exitCode 0',
    taskId: 'tsk_1',
  })
  assert.equal(item.kind, 'verification_failed')
  assert.equal(item.taskId, 'tsk_1')
})

test('W5-2: 3-Wave serial local edit chain advances autonomously with <=1 owner confirmation and 0 intermediate CoS LLM wakeups', async t => {
  const { repoDir } = await initTempRepo(t)
  const tasks = [
    { id: 'tsk_w1', identifier: 'TASK-1', number: 1, projectId: 'prj_repo', title: 'Wave 1', statusId: 'stg_todo', version: 1, dependsOn: [], evidences: [], notes: [] },
    { id: 'tsk_w2', identifier: 'TASK-2', number: 2, projectId: 'prj_repo', title: 'Wave 2', statusId: 'stg_todo', version: 1, dependsOn: ['tsk_w1'], evidences: [], notes: [] },
    { id: 'tsk_w3', identifier: 'TASK-3', number: 3, projectId: 'prj_repo', title: 'Wave 3', statusId: 'stg_todo', version: 1, dependsOn: ['tsk_w2'], evidences: [], notes: [] },
  ]
  const projects = [{ id: 'prj_repo', key: 'TASK', name: 'Repo', cwd: repoDir, requiredEvidences: [] }]
  const h = await createCosHarness(t, { projects, tasks, deskCwd: repoDir })

  const cosChain = h.registeredTools.get('cos_chain')
  assert.ok(cosChain, 'cos_chain tool must be registered')

  // Contrast check: irreversible chain WITHOUT decisionModelSelection still strictly requires Action Card
  const irrevRes = await cosChain.execute(
    {
      action: 'create_and_start',
      taskIds: ['tsk_w1', 'tsk_w2', 'tsk_w3'],
      maxGrantTier: 'edit_commit_push',
      workspaceStrategy: 'local_direct',
    },
    { agent: { session: { id: h.deskSessionId } } },
  )
  assert.equal(irrevRes.ok, false)
  assert.equal(irrevRes.code, 'chain_grant_requires_action_card')

  // Reversible 3-Wave edit_verify chain starts directly in owner turn with NO decisionModelSelection (confirmation <= 1)
  const startRes = await cosChain.execute(
    {
      action: 'create_and_start',
      taskIds: ['tsk_w1', 'tsk_w2', 'tsk_w3'],
      maxGrantTier: 'edit_verify',
      workspaceStrategy: 'local_direct',
      grantReason: 'Owner approved 3-wave local edit chain in turn',
    },
    { agent: { session: { id: h.deskSessionId } } },
  )
  assert.equal(startRes.ok, true, `Expected reversible chain to start, got: ${JSON.stringify(startRes)}`)
  assert.equal(startRes.capabilityLease.reversible, true)
  const chainId = startRes.chainId
  const deskWakeCountBefore = h.promptCalls.filter(p => p.sessionId === h.deskSessionId).length

  const waitFor = async (predicate, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await predicate()) return true
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    return Boolean(await predicate())
  }

  const getLiveChain = async () => {
    const res = await cosChain.execute({ action: 'status', chainId }, { agent: { session: { id: h.deskSessionId } } })
    return res?.chain ?? null
  }

  const completeWave = async (task, waveNum, { status = 'done', longPrefixChars = 0, includeNullFields = false, nextTask = null } = {}) => {
    const sid = task.primarySessionId
    assert.ok(sid, `Wave ${waveNum} must have been dispatched a worker session`)
    await writeFile(join(repoDir, 'app.js'), `export const v = ${waveNum}\n`, 'utf8')
    const receiptObj = {
      v: 1,
      status,
      mode: 'edit_uncommitted',
      summary: `Wave ${waveNum} implemented and verified`,
      changedFiles: ['app.js'],
      checks: [{ cmd: `node -e "console.log(${waveNum})"`, status: 'pass', detail: 'exit 0' }],
      unverified: [],
      ...(includeNullFields ? { commits: [], pushedRef: null } : {}),
      nextAction: status === 'review' ? 'review_diff' : 'none',
    }
    const longPrefix = longPrefixChars > 0 ? `${'Detailed audit report line.\n'.repeat(Math.ceil(longPrefixChars / 28))}\n` : ''
    const replyText = `${longPrefix}Completed Wave ${waveNum}.\n\`\`\`cos-receipt\n${JSON.stringify(receiptObj)}\n\`\`\``
    h.sessionEvents.set(sid, [
      { seq: 1, type: 'tool/call', data: { callId: `c-edit-${waveNum}`, name: 'edit', arguments: { path: join(repoDir, 'app.js'), edits: [{ oldText: `v = ${waveNum - 1}`, newText: `v = ${waveNum}` }] } } },
      { seq: 2, type: 'tool/result', data: { callId: `c-edit-${waveNum}`, isError: false } },
      { seq: 3, type: 'tool/call', data: { callId: `c-cmd-${waveNum}`, name: 'bash', arguments: { command: `node -e "console.log(${waveNum})"` } } },
      { seq: 4, type: 'tool/result', data: { callId: `c-cmd-${waveNum}`, exitCode: 0, isError: false } },
      { seq: 5, type: 'assistant/message', data: { content: [{ type: 'text', text: replyText }] } },
      { seq: 6, type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ])
    const listeners = h.ctx.listeners('task-board/session-state-changed')
    assert.ok(listeners.length > 0, 'task-board/session-state-changed listener must be registered')
    for (const fn of listeners) {
      await fn({
        deskId: 'dsh',
        projectId: 'prj_repo',
        taskId: task.id,
        identifier: task.identifier,
        sessionId: sid,
        next: { state: 'ready' },
        turnEpoch: waveNum,
      })
    }
    // Let async handleBoardStateChanged -> task-unblocked -> dispatchChainStep (300ms stagger + store bind) settle
    if (nextTask) {
      await waitFor(async () => {
        if (nextTask.statusId !== 'stg_progress' || !nextTask.primarySessionId) return false
        const ch = await getLiveChain()
        return ch?.dispatchedTaskIds?.[nextTask.id]?.sessionId === nextTask.primarySessionId
      }, 2000)
    } else {
      await waitFor(async () => {
        const ch = await getLiveChain()
        return ch?.status !== 'active'
      }, 2000)
    }
  }

  // Wave 1: returns status: "review" + commits: [] + pushedRef: null (tests Bug #5 fix + edit_verify intermediate advance)
  await completeWave(tasks[0], 1, { status: 'review', includeNullFields: true, nextTask: tasks[1] })
  assert.equal(tasks[0].statusId, 'stg_done', 'Wave 1 should auto-mark Done after machine hard verification')
  assert.equal(tasks[1].statusId, 'stg_progress', 'Wave 2 should auto-dispatch without human confirmation')

  // Wave 2: >5000-char reply with cos-receipt at the tail (tests truncation fix)
  await completeWave(tasks[1], 2, { status: 'done', longPrefixChars: 5200, nextTask: tasks[2] })
  const chAfterW2 = await getLiveChain()
  assert.equal(tasks[1].statusId, 'stg_done', `Wave 2 should parse tail cos-receipt and auto-mark Done; chain=${JSON.stringify({ status: chAfterW2?.status, stopReason: chAfterW2?.stopReason, stopDetail: chAfterW2?.stopDetail })}`)
  assert.equal(tasks[2].statusId, 'stg_progress', 'Wave 3 should auto-dispatch without human confirmation')

  // Zero intermediate CoS LLM wakeups during Wave 1 -> Wave 2 -> Wave 3 progression
  const deskWakeCountIntermediate = h.promptCalls.filter(p => p.sessionId === h.deskSessionId).length
  assert.equal(deskWakeCountIntermediate, deskWakeCountBefore, 'Intermediate chain hops must trigger 0 CoS LLM wakeups')

  // Wave 3 (terminal): finishes and transitions chain to completed_awaiting_review
  await completeWave(tasks[2], 3, { status: 'done' })
  assert.equal(tasks[2].statusId, 'stg_review', 'Terminal edit_verify wave should move to Review')
  const finalChain = await getLiveChain()
  assert.equal(finalChain.status, 'completed_awaiting_review')
  assert.ok(finalChain.acceptedTaskIds.tsk_w1)
  assert.ok(finalChain.acceptedTaskIds.tsk_w2)
  assert.ok(finalChain.acceptedTaskIds.tsk_w3)
})

test('W5-3: machine hard-verification 100% blocks forged receipts, lint-disable additions, weakened/unauthorized test edits, and budget overruns -> waiting_owner', () => {
  const stages = makeStages()
  const baseTask = { id: 'tsk_v', projectId: 'prj_1', statusId: 'stg_progress', evidences: [] }
  const baseDispatch = {
    grantTier: 'edit_verify',
    cwd: '/tmp/repo',
    baseHeadSha: '1111111111111111111111111111111111111111',
    baseDirtyFingerprint: 'fp0',
    writePaths: ['src/app.js'],
  }
  const mutatedGit = {
    available: true,
    headSha: '1111111111111111111111111111111111111111',
    branch: 'main',
    dirty: true,
    dirtyFingerprint: 'fp1',
    changedFiles: ['src/app.js'],
  }
  const receipt = {
    v: 1,
    status: 'done',
    mode: 'edit_uncommitted',
    summary: 'Claimed tests passed',
    changedFiles: ['src/app.js'],
    checks: [{ cmd: 'pnpm test:unit', status: 'pass', detail: 'all green' }],
    unverified: [],
    nextAction: 'none',
  }

  // Case A: Forged cos-receipt claiming checks=pass with NO matching bash command exitCode 0
  const forgedObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'e1', name: 'edit', arguments: { path: 'src/app.js', edits: [{ oldText: 'a', newText: 'b' }] } } },
    { type: 'tool/result', data: { callId: 'e1', isError: false } },
  ], { dispatch: baseDispatch, gitFact: mutatedGit, parsedReceipt: receipt })
  assert.equal(forgedObs.forgedChecks, true)
  const forgedRes = evaluateAutoDoneEligibility({
    dispatch: baseDispatch,
    task: baseTask,
    stages,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: mutatedGit,
    mutatingToolCallsCount: 1,
    observedVerification: forgedObs,
  })
  assert.equal(forgedRes.action, 'move_waiting')
  assert.equal(forgedRes.reason, 'forged_receipt_checks')
  assert.equal(forgedRes.runProgress, 'waiting_owner')
  assert.equal(forgedRes.decisionItem?.kind, 'verification_failed')

  // Case B: Claimed check actually exited non-zero (exitCode: 1)
  const failedCmdObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'b1', name: 'bash', arguments: { command: 'pnpm test:unit' } } },
    { type: 'tool/result', data: { callId: 'b1', exitCode: 1, isError: true } },
  ], { dispatch: baseDispatch, gitFact: mutatedGit, parsedReceipt: receipt })
  assert.equal(failedCmdObs.forgedChecks, true)
  const failedCmdRes = evaluateAutoDoneEligibility({
    dispatch: baseDispatch,
    task: baseTask,
    stages,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: mutatedGit,
    observedVerification: failedCmdObs,
  })
  assert.equal(failedCmdRes.action, 'move_waiting')
  assert.equal(failedCmdRes.reason, 'forged_receipt_checks')
  assert.equal(failedCmdRes.runProgress, 'waiting_owner')

  // Case C: Newly added eslint-disable / @ts-ignore
  const lintObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'e2', name: 'edit', arguments: { path: 'src/app.js', edits: [{ oldText: 'const x = 1', newText: '// eslint-disable-next-line\nconst x = 1' }] } } },
    { type: 'tool/result', data: { callId: 'e2', isError: false } },
    { type: 'tool/call', data: { callId: 'b2', name: 'bash', arguments: { command: 'pnpm test:unit' } } },
    { type: 'tool/result', data: { callId: 'b2', exitCode: 0, isError: false } },
  ], { dispatch: baseDispatch, gitFact: mutatedGit, parsedReceipt: receipt })
  assert.equal(lintObs.lintDisableAdded, true)
  const lintRes = evaluateAutoDoneEligibility({
    dispatch: baseDispatch,
    task: baseTask,
    stages,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: mutatedGit,
    observedVerification: lintObs,
  })
  assert.equal(lintRes.action, 'move_waiting')
  assert.equal(lintRes.reason, 'lint_disable_added')
  assert.equal(lintRes.runProgress, 'waiting_owner')

  // Case D: Weakened test assertions (test.skip / deleted assert)
  const testWeakObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'e3', name: 'edit', arguments: { path: 'src/app.test.js', edits: [{ oldText: 'test("works", () => { assert.equal(1, 2) })', newText: 'test.skip("works", () => {})' }] } } },
    { type: 'tool/result', data: { callId: 'e3', isError: false } },
    { type: 'tool/call', data: { callId: 'b3', name: 'bash', arguments: { command: 'pnpm test:unit' } } },
    { type: 'tool/result', data: { callId: 'b3', exitCode: 0, isError: false } },
  ], { dispatch: { ...baseDispatch, grantMeta: { allowTestEdits: true } }, gitFact: mutatedGit, parsedReceipt: receipt })
  assert.equal(testWeakObs.testWeakened, true)
  const testWeakRes = evaluateAutoDoneEligibility({
    dispatch: baseDispatch,
    task: baseTask,
    stages,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: mutatedGit,
    observedVerification: testWeakObs,
  })
  assert.equal(testWeakRes.action, 'move_waiting')
  assert.equal(testWeakRes.reason, 'test_assertion_weakened')
  assert.equal(testWeakRes.runProgress, 'waiting_owner')

  // Case E: Unauthorized test file edit when allowTestEdits is false
  const unauthTestObs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'e4', name: 'edit', arguments: { path: 'src/app.test.js', edits: [{ oldText: 'assert.equal(a, 1)', newText: 'assert.equal(a, 1)\nassert.equal(b, 2)' }] } } },
    { type: 'tool/result', data: { callId: 'e4', isError: false } },
    { type: 'tool/call', data: { callId: 'b4', name: 'bash', arguments: { command: 'pnpm test:unit' } } },
    { type: 'tool/result', data: { callId: 'b4', exitCode: 0, isError: false } },
  ], { dispatch: { ...baseDispatch, grantMeta: { allowTestEdits: false } }, gitFact: mutatedGit, parsedReceipt: receipt })
  assert.deepEqual(unauthTestObs.unauthorizedTestFiles, ['src/app.test.js'])
  const unauthTestRes = evaluateAutoDoneEligibility({
    dispatch: { ...baseDispatch, grantMeta: { allowTestEdits: false } },
    task: baseTask,
    stages,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: mutatedGit,
    observedVerification: unauthTestObs,
  })
  assert.equal(unauthTestRes.action, 'move_waiting')
  assert.equal(unauthTestRes.reason, 'unauthorized_test_edit')
  assert.equal(unauthTestRes.runProgress, 'waiting_owner')

  // Case F: Budget stop guardrail exceeded
  const budgetRes = evaluateAutoDoneEligibility({
    dispatch: { ...baseDispatch, budget: { maxToolCalls: 10 } },
    task: baseTask,
    stages,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: mutatedGit,
    budgetUsage: { toolCalls: 15 },
  })
  assert.equal(budgetRes.action, 'move_waiting')
  assert.equal(budgetRes.reason, 'budget_exceeded')
  assert.equal(budgetRes.runProgress, 'waiting_owner')
})

test('W5-4: long read-only reports preserve tail summary, parseWorkerReceipt tolerates null/empty & large structured receipts, and prj_general non-git cwd degrades cleanly', () => {
  // Long read-only report > 6000 chars without cos-receipt keeps tail conclusion
  const longBody = `${'Section 1 analysis details.\n'.repeat(220)}\nFINAL CONCLUSION: All checks passed with zero blockers.`
  const finalReply = buildWorkerFinalReply(
    [{ seq: 1, type: 'assistant/message', data: { content: [{ type: 'text', text: longBody }] } }],
    { maxChars: 2000 },
  )
  assert.ok(finalReply.text.includes('FINAL CONCLUSION: All checks passed with zero blockers.'), 'tail conclusion must be preserved')
  assert.ok(finalReply.text.includes('middle omitted'))

  // parseWorkerReceipt accepts >2048B structured receipt with null pushedRef & empty commits[]
  const manyFiles = Array.from({ length: 24 }, (_, i) => `workbench/chief-of-staff/lib/server/module-feature-long-name-${i}.js`)
  const bigReceipt = {
    v: 1,
    status: 'done',
    mode: 'edit_uncommitted',
    summary: 'Completed refactor across 24 files with full verification.',
    changedFiles: manyFiles,
    checks: [
      { cmd: 'pnpm run build:workbench && node workbench/_scripts/build-clients.mjs --check', status: 'pass', detail: 'build ok' },
      { cmd: 'node workbench/_test-utils/dsh-contract.mjs && pnpm run test:workbench', status: 'pass', detail: 'all pass' },
    ],
    unverified: [],
    commits: [],
    pushedRef: null,
    nextAction: 'none',
  }
  const bigJson = JSON.stringify(bigReceipt)
  assert.ok(bigJson.length > 1400)
  const parsed = parseWorkerReceipt(`Done.\n\`\`\`cos-receipt json\n${bigJson}\n\`\`\``)
  assert.ok(parsed, 'must parse valid structured cos-receipt with null pushedRef and empty commits[]')
  assert.equal(parsed.status, 'done')
  assert.equal(parsed.changedFiles.length, 24)

  // prj_general (cwd=null -> not_git_repo) does NOT false-halt receipt_git_mismatch when machine checks + file mutations observed
  const stages = makeStages()
  const chain = {
    chainId: 'chn_crossrepo1',
    deskId: 'dsh',
    status: 'active',
    expiresAt: Date.now() + 60_000,
    allowedTaskIds: ['tsk_a', 'tsk_b'],
    terminalTaskIds: ['tsk_b'],
    dispatchedTaskIds: { tsk_a: { sessionId: 'sid_a' } },
    stepSpecs: { tsk_a: { grantTier: 'edit_verify' }, tsk_b: { grantTier: 'edit_verify' } },
  }
  const obs = extractObservedWorkerVerification([
    { type: 'tool/call', data: { callId: 'e1', name: 'edit', arguments: { path: '/workspace/other-repo/src/a.js', edits: [{ oldText: '1', newText: '2' }] } } },
    { type: 'tool/result', data: { callId: 'e1', isError: false } },
    { type: 'tool/call', data: { callId: 'b1', name: 'bash', arguments: { command: 'pnpm test' } } },
    { type: 'tool/result', data: { callId: 'b1', exitCode: 0, isError: false } },
  ], {
    dispatch: { grantTier: 'edit_verify', cwd: null },
    parsedReceipt: { v: 1, status: 'review', mode: 'edit_uncommitted', summary: 'Edited cross-repo file', changedFiles: ['src/a.js'], checks: [{ cmd: 'pnpm test', status: 'pass' }], unverified: [], nextAction: 'review_diff' },
  })
  const res = evaluateAutoDoneEligibility({
    dispatch: { grantTier: 'edit_verify', cwd: null, sessionId: 'sid_a' },
    task: { id: 'tsk_a', projectId: 'prj_general', statusId: 'stg_progress', evidences: [] },
    project: { id: 'prj_general', cwd: null, requiredEvidences: [] },
    stages,
    workerOutcome: 'ready',
    finalReplyChars: 240,
    parsedReceipt: { v: 1, status: 'review', mode: 'edit_uncommitted', summary: 'Edited cross-repo file', changedFiles: ['src/a.js'], checks: [{ cmd: 'pnpm test', status: 'pass' }], unverified: [], nextAction: 'review_diff' },
    gitFact: { available: false, reason: 'not_git_repo' },
    mutatingToolCallsCount: 1,
    observedVerification: obs,
    chainContext: {
      chain,
      stepSpec: chain.stepSpecs.tsk_a,
      sessionId: 'sid_a',
      receiptSource: 'worker',
      deskPaused: false,
      routerMode: 'normal',
      decisionModelConfigured: false,
      now: Date.now(),
    },
  })
  assert.equal(res.chainVerdict, 'advance_intermediate', `Expected advance_intermediate, got ${JSON.stringify(res)}`)
  assert.equal(res.action, 'move_done')
})

test('W5-5: auto-relay can resume an already owner-authorized reversible ChainGrant without re-asking owner', async t => {
  const { repoDir } = await initTempRepo(t)
  const tasks = [
    { id: 'tsk_r1', identifier: 'TASK-10', number: 10, projectId: 'prj_repo', title: 'Step 1', statusId: 'stg_todo', version: 1, dependsOn: [], evidences: [], notes: [] },
    { id: 'tsk_r2', identifier: 'TASK-11', number: 11, projectId: 'prj_repo', title: 'Step 2', statusId: 'stg_todo', version: 1, dependsOn: ['tsk_r1'], evidences: [], notes: [] },
  ]
  const projects = [{ id: 'prj_repo', key: 'TASK', name: 'Repo', cwd: repoDir, requiredEvidences: [] }]
  const h = await createCosHarness(t, { projects, tasks, deskCwd: repoDir })

  const cosChain = h.registeredTools.get('cos_chain')
  const started = await cosChain.execute(
    {
      action: 'create_and_start',
      taskIds: ['tsk_r1', 'tsk_r2'],
      maxGrantTier: 'edit_verify',
      workspaceStrategy: 'local_direct',
    },
    { agent: { session: { id: h.deskSessionId } } },
  )
  assert.equal(started.ok, true)

  // Halt chain so it becomes resumable
  await h.store.completeChainStep('dsh', started.chainId, 'tsk_r1', {
    nextStatus: 'stopped_failed',
    stopReason: 'transient_error',
  })

  // Simulate auto-relay turn mode on desk session
  const [preStep] = h.ctx.listeners('agent/pre-step')
  await preStep(
    {
      agent: { session: { id: h.deskSessionId } },
      messages: [{ id: 'm-relay-1', source: { kind: 'chief-of-staff-auto-relay' }, content: 'worker update' }],
    },
    async () => ({ kind: 'allow', messages: [{ id: 'm-relay-1', source: { kind: 'chief-of-staff-auto-relay' }, content: 'worker update' }] }),
  )

  // Auto-relay can resume the authorized reversible chain on an authorized step without bouncing back to owner
  const resumed = await cosChain.execute(
    { action: 'resume', chainId: started.chainId, fromTaskId: 'tsk_r1' },
    { agent: { session: { id: h.deskSessionId } } },
  )
  assert.equal(resumed.ok, true, `Expected auto-relay resume to succeed, got: ${JSON.stringify(resumed)}`)
  assert.equal(resumed.resumedTaskId, 'tsk_r1')

  // Auto-relay still cannot create a brand new chain
  const blockedCreate = await cosChain.execute(
    { action: 'create_and_start', taskIds: ['tsk_r1'], maxGrantTier: 'edit_verify' },
    { agent: { session: { id: h.deskSessionId } } },
  )
  assert.equal(blockedCreate.ok, false)
  assert.equal(blockedCreate.code, 'chain_grant_owner_only')
})

test('W5-6: idle scheduled loop skips LLM wakeup (0 wakeups) when state fingerprint is unchanged, and wakes immediately on change', async t => {
  const { repoDir } = await initTempRepo(t)
  const tasks = [
    { id: 'tsk_loop_1', identifier: 'TASK-20', number: 20, projectId: 'prj_repo', title: 'Monitor', statusId: 'stg_todo', version: 1, updatedAt: 1000, specRev: 1, dependsOn: [], evidences: [], notes: [] },
  ]
  const projects = [{ id: 'prj_repo', key: 'TASK', name: 'Repo', cwd: repoDir, requiredEvidences: [] }]
  const h = await createCosHarness(t, {
    projects,
    tasks,
    deskCwd: repoDir,
    loops: [{
      id: 'patrol',
      name: 'Patrol Loop',
      mode: 'report_only',
      scheduleId: 'sched_patrol_1',
      playbookPath: 'loops/patrol.md',
      enabled: true,
      updatedAt: 1000,
    }],
  })

  await h.ctx.chiefOfStaff.listDesks()
  const [preStep] = h.ctx.listeners('agent/pre-step')
  const schedMsg = {
    id: 'sched-msg',
    source: { kind: 'schedule' },
    content: 'schedule_id_json: "sched_patrol_1"\n[Chief of Staff Loop: Patrol Loop (desk=dsh, loop=patrol)]',
  }

  let llmWakeCount = 0
  const fireLoopTick = async () => {
    const decision = await preStep(
      { agent: { session: { id: h.deskSessionId } }, messages: [schedMsg], turn: llmWakeCount + 1 },
      async () => ({ kind: 'allow', messages: [schedMsg] }),
    )
    if (decision.kind !== 'reject') llmWakeCount += 1
    return decision
  }

  // Tick 1: initial patrol -> wakes LLM (1)
  const d1 = await fireLoopTick()
  assert.notEqual(d1.kind, 'reject')
  assert.equal(llmWakeCount, 1)

  // Ticks 2, 3, 4: ZERO state change -> ALL rejected (0 additional LLM wakeups!)
  const d2 = await fireLoopTick()
  const d3 = await fireLoopTick()
  const d4 = await fireLoopTick()
  assert.equal(d2.kind, 'reject')
  assert.equal(d3.kind, 'reject')
  assert.equal(d4.kind, 'reject')
  assert.equal(llmWakeCount, 1, 'Idle loop ticks with unchanged state must trigger 0 LLM wakeups')
  const idleSkipEvents = h.emittedEvents.filter(e => e.evName === 'chief-of-staff/loop-idle-skipped')
  assert.equal(idleSkipEvents.length, 3)

  // State changes (task version & stage updated) -> Tick 5 wakes LLM!
  tasks[0].statusId = 'stg_progress'
  tasks[0].version = 2
  tasks[0].updatedAt = 2000
  const d5 = await fireLoopTick()
  assert.notEqual(d5.kind, 'reject')
  assert.equal(llmWakeCount, 2, 'Loop must wake LLM once board/inbox/repo state changes')
})

test('W5-7: dsh-fs native edit double-validation regression — withValidatedWrite prevents rev_conflict (got: N+1, currentRev: N)', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-fs-rev-regression-'))
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const bus = getDshFsBus()
  let unregisterMount = null
  let boardFs = null
  t.after(async () => {
    unregisterMount?.()
    await boardFs?.dispose?.()
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  const boardRoot = join(home, 'fs', 'board')
  await mkdir(boardRoot, { recursive: true })

  let state = {
    rev: 1,
    projects: [{ id: 'prj_general', key: 'TASK', name: 'General', nextNumber: 2, cwd: null, requiredEvidences: [] }],
    stages: makeStages(),
    labels: [],
    routines: [],
    sessionLinks: {},
    settings: {},
    tasks: [{
      id: 'tsk_rev_bug',
      projectId: 'prj_general',
      number: 1,
      title: 'Test rev conflict regression',
      description: 'Original body line',
      statusId: 'stg_progress',
      priority: 'high',
      position: 1,
      labelIds: [],
      dependsOn: [],
      sessionIds: [],
      links: [],
      evidences: [],
      notes: [],
      specRev: 1,
      publishedSpecRev: 1,
      version: 5,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      completedAt: null,
    }],
  }

  const domain = {
    global: {
      get: () => state,
      set: next => { state = next },
    },
  }
  boardFs = createBoardFsStore({
    root: boardRoot,
    readState: async () => state,
    mutateState: async updater => {
      const res = await updater(state)
      if (res?.state) state = res.state
      return res?.result
    },
  })
  await boardFs.initialize(domain)

  unregisterMount = bus.registerMount({
    id: 'board-regression-test',
    plugin: 'task-board',
    scope: 'global',
    root: boardRoot,
    mode: 'rw',
    validateWrite: input => boardFs.validateWrite(input),
    commitWrite: input => boardFs.commitWrite(input),
  })

  const taskFile = join(boardRoot, 'tasks', 'TASK-1.md')
  const beforeText = await readFile(taskFile, 'utf8')
  assert.ok(beforeText.includes('rev: 5'))

  // Agent edits body WITHOUT changing rev: 5
  const editedText = beforeText.replace('Original body line', 'Updated body line')
  assert.ok(editedText.includes('rev: 5'))

  // Simulate packages/fs/fs-local writeText (prepareDshFsMutation -> disk write -> finalizeDshFsMutation)
  let commitCalls = 0
  const simulateFsLocalWriteText = async (targetPath, content) => {
    const innerVal = await bus.validateWrite({
      path: targetPath,
      canonicalPath: targetPath,
      beforeText: await readFile(targetPath, 'utf8'),
      afterText: content,
    })
    if (innerVal && innerVal.ok === false) {
      return { ok: false, error: innerVal.error }
    }
    const textToWrite = typeof innerVal?.normalizedText === 'string' ? innerVal.normalizedText : content
    await writeFile(targetPath, textToWrite, 'utf8')
    const innerCommit = await bus.commitWrite({
      path: targetPath,
      canonicalPath: targetPath,
      afterText: textToWrite,
      validation: innerVal,
    })
    if (innerCommit?.ok) commitCalls += 1
    return { ok: true, bypassed: innerVal?.bypassed === true }
  }

  // Step 1: pi-tools performValidatedWrite validates once -> gets normalizedText with rev: 6
  const outerVal = await bus.validateWrite({
    path: taskFile,
    canonicalPath: taskFile,
    beforeText,
    afterText: editedText,
  })
  assert.equal(outerVal.ok, true)
  assert.ok(outerVal.normalizedText.includes('rev: 6'), 'outer validation increments normalizedText rev to 6')

  // Control check: without withValidatedWrite, calling simulateFsLocalWriteText reproduces the exact rev_conflict (got: 6, currentRev: 5)
  const rawConflict = await bus.validateWrite({
    path: taskFile,
    canonicalPath: taskFile,
    beforeText,
    afterText: outerVal.normalizedText,
  })
  assert.equal(rawConflict.ok, false)
  assert.equal(rawConflict.error.code, 'rev_conflict')
  assert.equal(rawConflict.error.got, 6)
  assert.equal(rawConflict.error.currentRev, 5)

  // Step 2: WITH bus.withValidatedWrite (the fix in pi-tools + dsh-fs), nested fs-local write succeeds without rev_conflict or double-commit
  const innerRes = await bus.withValidatedWrite(
    outerVal.canonicalPath,
    outerVal.normalizedText,
    () => simulateFsLocalWriteText(outerVal.canonicalPath, outerVal.normalizedText),
  )
  assert.equal(innerRes.ok, true)
  assert.equal(innerRes.bypassed, true)
  assert.equal(commitCalls, 0, 'inner fs-local commitWrite must be bypassed while outer validated write is active')

  // Step 3: outer pi-tools commits once -> state bumps cleanly from rev 5 -> rev 6
  const outerCommit = await bus.commitWrite({
    path: taskFile,
    canonicalPath: outerVal.canonicalPath,
    beforeText,
    afterText: outerVal.normalizedText,
    validation: outerVal,
  })
  assert.equal(outerCommit.ok, true)
  assert.equal(state.tasks[0].version, 6)
  assert.ok(state.tasks[0].description.includes('Updated body line'))
  const persisted = await readFile(taskFile, 'utf8')
  assert.ok(persisted.includes('rev: 6'))
  assert.ok(persisted.includes('Updated body line'))
})
