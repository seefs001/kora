import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { apply } from '../lib/index.js'
import { collectFallbackRepoCandidates } from '../lib/server/dispatch.js'
import {
  collectOverviewBucketsForDesk,
  crossVerifyReceiptChecks,
  evaluateAutoDoneEligibility,
  extractObservedWorkerVerification,
  isShelvedStage,
  normalizeWorkerReceipt,
  resolveActionStage,
} from '../lib/state.js'
import { createCosStore } from '../lib/store.js'

const execFileAsync = promisify(execFile)

async function createTempGitRepo(rootDir, name = 'repo') {
  const repoDir = join(rootDir, name)
  await mkdir(join(repoDir, 'src'), { recursive: true })
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repoDir })
  await writeFile(join(repoDir, 'src/app.js'), 'export const x = 1\n')
  await writeFile(join(repoDir, 'unrelated.txt'), 'base\n')
  await execFileAsync('git', ['add', '.'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir })
  const headSha = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoDir })).stdout.trim()
  return { repoDir, headSha }
}

async function createRuntimeHarness(t) {
  const home = await mkdtemp(join(tmpdir(), 'cos-rc15-'))
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const cleanup = []
  t.after(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn?.()
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
    await rm(home, { recursive: true, force: true })
  })
  const emitter = new EventEmitter()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      emitter.on(event, fn)
      return () => emitter.off(event, fn)
    },
    emit(event, ...args) {
      return emitter.emit(event, ...args)
    },
    effect(fn) {
      cleanup.push(fn())
    },
    inject() {},
    systemPrompt: { section() {} },
    get(name) {
      return this[name]
    },
    webServer: { register() {} },
    provide(name, api) {
      this[name] = api
    },
  }
  return { home, ctx, emitter }
}

const STANDARD_STAGES = [
  { id: 'stg_todo', name: 'To Do', category: 'unstarted', projectId: null },
  { id: 'stg_progress', name: 'In Progress', category: 'started', projectId: null },
  { id: 'stg_waiting', name: 'Needs Me', category: 'started', projectId: null },
  { id: 'stg_review', name: 'Review', category: 'started', projectId: null },
  { id: 'stg_done', name: 'Done', category: 'completed', projectId: null },
  { id: 'stg_cancelled', name: 'Cancelled', category: 'cancelled', projectId: null },
]

// ── Fix 1 (RC-2): cross-desk ChainGrant & upstream dispatch routing on task-unblocked ──

test('Fix 1 (RC-2): findActiveChainForTaskAcrossDesks locates chain on non-paused desk and skips paused desks', async t => {
  const home = await mkdtemp(join(tmpdir(), 'cos-store-rc2-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const store = createCosStore({ dshHome: home })
  const reg0 = await store.initialize()
  const defaultDesk = reg0.desks[0]
  const reg = await store.updateRegistry({
    desks: [
      { ...defaultDesk, id: 'default', scope: 'all' },
      { id: 'paused-desk', name: 'Paused', scope: 'projects', projectIds: ['prj_general'], paused: true },
      { id: 'dsh', name: 'DSH', scope: 'projects', projectIds: ['prj_general'], paused: false },
    ],
  })
  const now = Date.now()
  await store.upsertChain('paused-desk', {
    chainId: 'chn_paused',
    deskId: 'paused-desk',
    status: 'active',
    allowedTaskIds: ['tsk_step2'],
    expiresAt: now + 60_000,
    createdAt: now,
  })
  await store.upsertChain('dsh', {
    chainId: 'chn_dsh_active',
    deskId: 'dsh',
    status: 'active',
    allowedTaskIds: ['tsk_step1', 'tsk_step2'],
    expiresAt: now + 60_000,
    createdAt: now,
  })

  const found = await store.findActiveChainForTaskAcrossDesks(reg, 'tsk_step2')
  assert.ok(found)
  assert.equal(found.desk.id, 'dsh')
  assert.equal(found.chain.chainId, 'chn_dsh_active')

  const missing = await store.findActiveChainForTaskAcrossDesks(reg, 'tsk_other')
  assert.equal(missing, null)
})

test('Fix 1 (RC-2): handleBoardTaskUnblocked routes prj_general ChainGrant and non-chain upstream dispatches to owning desk', async t => {
  const { home, ctx, emitter } = await createRuntimeHarness(t)
  const disk = createCosStore({ dshHome: home })
  const reg0 = await disk.initialize()
  const defaultDesk = reg0.desks[0]
  await disk.updateRegistry({
    desks: [
      { ...defaultDesk, id: 'default', scope: 'all', activeSessionId: 'sess-default', autoWakePolicy: 'passive_plus_urgent' },
      { id: 'dsh', name: 'DSH', scope: 'projects', projectIds: ['prj_general'], activeSessionId: 'sess-dsh', autoWakePolicy: 'passive_plus_urgent' },
    ],
  })

  const now = Date.now()
  await disk.upsertChain('dsh', {
    chainId: 'chn_dsh_rc2',
    deskId: 'dsh',
    status: 'active',
    maxGrantTier: 'read_only',
    workspaceStrategy: 'local_direct',
    allowedTaskIds: ['tsk_c1', 'tsk_c2'],
    rootTaskIds: ['tsk_c1'],
    terminalTaskIds: ['tsk_c2'],
    acceptedTaskIds: { tsk_c1: { sessionId: 'sess-c1', acceptedAt: now - 1000 } },
    expiresAt: now + 300_000,
    createdAt: now - 2000,
  })

  // Record an upstream non-chain dispatch on dsh desk for prj_general
  await disk.recordDispatch('dsh', {
    dispatchId: 'disp-up-1',
    taskId: 'tsk_up1',
    identifier: 'TASK-152',
    projectId: 'prj_general',
    sessionId: 'sess-up1',
    title: 'Upstream work',
    grantTier: 'read_only',
    createdAt: now - 5000,
    settledAt: now - 500,
  })

  const tasks = [
    { id: 'tsk_c1', number: 172, title: 'Wave 1', projectId: 'prj_general', statusId: 'stg_done', sessionIds: ['sess-c1'], version: 2, rev: 2 },
    { id: 'tsk_c2', number: 173, title: 'Wave 2', projectId: 'prj_general', statusId: 'stg_todo', dependsOn: ['tsk_c1'], sessionIds: [], version: 1, rev: 1 },
    { id: 'tsk_up1', number: 152, title: 'Upstream', projectId: 'prj_general', statusId: 'stg_done', sessionIds: ['sess-up1'], version: 2, rev: 2 },
    { id: 'tsk_down1', number: 153, title: 'Downstream', projectId: 'prj_general', statusId: 'stg_todo', dependsOn: ['tsk_up1'], sessionIds: [], version: 1, rev: 1 },
  ]
  const startedSessions = []
  const enqueuedNotices = []

  ctx.taskBoard = {
    getState: () => ({
      projects: [{ id: 'prj_general', key: 'TASK', name: 'General', cwd: null }],
      stages: STANDARD_STAGES,
      tasks,
    }),
    startTaskSession: async payload => {
      const sid = `sess-started-${startedSessions.length + 1}`
      startedSessions.push({ sid, ...payload })
      const task = tasks.find(item => item.id === payload.taskId)
      if (task) task.sessionIds.push(sid)
      return { sessionId: sid, taskId: payload.taskId, cwd: payload.cwd, useWorktree: false }
    },
    runOp: async () => ({ ok: true }),
    getRuntimeSnapshot: () => ({ sessions: {} }),
  }
  ctx.sessionController = {
    prompt: async req => {
      enqueuedNotices.push(req)
      return { accepted: true }
    },
  }
  ctx.sessions = new Map()
  ctx.agents = new Map()

  await apply(ctx)
  await ctx.chiefOfStaff.listDesks()

  // 1a. Emit task-unblocked for ChainGrant step 2 (projectId=prj_general, NO deskId)
  emitter.emit('task-board/task-unblocked', {
    taskId: 'tsk_c2',
    identifier: 'TASK-173',
    title: 'Wave 2',
    projectId: 'prj_general',
    dependsOn: ['tsk_c1'],
    completedBy: [{ id: 'tsk_c1', identifier: 'TASK-172' }],
  })
  for (let i = 0; i < 40 && startedSessions.length === 0; i += 1) {
    await new Promise(r => setTimeout(r, 25))
  }

  // Chain next-hop must dispatch on dsh desk and NEVER land in default desk inbox
  assert.equal(startedSessions.length, 1, 'ChainGrant next hop should auto-dispatch on dsh desk')
  assert.equal(startedSessions[0].taskId, 'tsk_c2')
  const defaultInboxAfterChain = await disk.getInbox('default')
  assert.equal(defaultInboxAfterChain.some(e => e.taskId === 'tsk_c2'), false)

  // 1b. Emit task-unblocked for non-chain prj_general downstream task (upstream dispatched by dsh)
  emitter.emit('task-board/task-unblocked', {
    taskId: 'tsk_down1',
    identifier: 'TASK-153',
    title: 'Downstream',
    projectId: 'prj_general',
    dependsOn: ['tsk_up1'],
    completedBy: [{ id: 'tsk_up1', identifier: 'TASK-152' }],
  })
  let dshInbox = []
  for (let i = 0; i < 40; i += 1) {
    dshInbox = await createCosStore({ dshHome: home }).getInbox('dsh')
    if (dshInbox.some(e => e.kind === 'task_unblocked' && e.taskId === 'tsk_down1')) break
    await new Promise(r => setTimeout(r, 25))
  }

  const defaultInbox = await createCosStore({ dshHome: home }).getInbox('default')
  assert.equal(dshInbox.some(e => e.kind === 'task_unblocked' && e.taskId === 'tsk_down1'), true, 'dsh desk should receive task_unblocked for its upstream dispatch')
  assert.equal(defaultInbox.some(e => e.kind === 'task_unblocked' && e.taskId === 'tsk_down1'), false, 'default desk must not hijack prj_general task_unblocked')
})

// ── Fix 2 (RC-1): codemode extraction, 512-char cmd cap, truncated prefix match, warning vs failure ──

test('Fix 2 (RC-1): normalizeWorkerReceipt retains up to 512 chars and codemode template/var/truncated checks avoid forged_receipt_checks', () => {
  const longFiles = [
    'packages/client/ui-chat/src/components/NoticeBatchView.tsx',
    'packages/client/ui-chat/src/components/ScheduleChangeRow.tsx',
    'packages/client/ui-chat/src/lib/salience.ts',
    'packages/server/runtime/src/events/classify-salience.ts',
  ].join(' ')
  const longCmd = `pnpm exec tsx scripts/run-oxlint.ts ${longFiles}`
  assert.ok(longCmd.length > 200 && longCmd.length < 512)

  const normalized = normalizeWorkerReceipt({
    v: 1,
    status: 'done',
    summary: 'Verified Wave 1.',
    mode: 'edit_uncommitted',
    changedFiles: ['packages/client/ui-chat/src/lib/salience.ts'],
    checks: [{ cmd: longCmd, status: 'pass', detail: '0 errors' }],
    unverified: [],
    nextAction: 'none',
  })
  assert.equal(normalized.checks[0].cmd, longCmd, 'check.cmd must not be truncated at 200 chars')

  // Reproduce TASK-172 exact codemode template literal + variable command + descriptive smoke label
  const events = [
    {
      type: 'tool/call',
      data: {
        callId: 'cm1',
        name: 'codemode',
        arguments: {
          code: [
            'const repo = "/home/user/work/repo"',
            'const testCmd = "pnpm --filter @dsh/ui-chat test"',
            'const r1 = await tools.bash({ command: `cd ${repo} && pnpm exec tsx scripts/run-oxlint.ts ${changedTsFiles}` })',
            'const r2 = await tools.bash({ command: testCmd })',
            'return { r1, r2 }',
          ].join('\n'),
        },
      },
    },
    {
      type: 'tool/result',
      data: {
        message: {
          source: { callId: 'cm1', toolName: 'codemode' },
          isError: false,
          content: [{ type: 'text', text: 'all passed' }],
        },
      },
    },
  ]

  const receipt = {
    v: 1,
    status: 'done',
    mode: 'edit_uncommitted',
    summary: 'Implemented salience classification.',
    changedFiles: ['packages/client/ui-chat/src/lib/salience.ts'],
    checks: [
      { cmd: `pnpm exec tsx scripts/run-oxlint.ts packages/client/ui-chat/src/components/NoticeBatchView.tsx packages/client/ui-chat/src/c…`, status: 'pass', detail: '0 errors' },
      { cmd: 'pnpm --filter @dsh/ui-chat test', status: 'pass', detail: '12 passed' },
      { cmd: 'pnpm exec tsx (Wave 1 salience smoke)', status: 'pass', detail: 'ok' },
    ],
    unverified: [],
    nextAction: 'none',
  }

  const obs = extractObservedWorkerVerification(events, {
    dispatch: { taskId: 'tsk_172', grantTier: 'edit_verify', cwd: '/home/user/work/repo', baseHeadSha: 'a'.repeat(40), baseDirtyFingerprint: 'fp0' },
    gitFact: { available: true, headSha: 'a'.repeat(40), dirty: true, dirtyFingerprint: 'fp1', changedFiles: ['packages/client/ui-chat/src/lib/salience.ts'] },
    parsedReceipt: receipt,
  })

  assert.equal(obs.matchedChecks.length, 2, 'templated+truncated cmd and variable-bound cmd must match')
  assert.deepEqual(obs.unmatchedChecks, ['pnpm exec tsx (Wave 1 salience smoke)'])
  assert.equal(obs.unmatchedCheckWarning, true)
  assert.equal(obs.forgedChecks, false, 'descriptive unmatched label alongside real passing verification must downgrade to warning')

  const chainDecision = evaluateAutoDoneEligibility({
    dispatch: { taskId: 'tsk_172', grantTier: 'edit_verify', cwd: '/home/user/work/repo', baseHeadSha: 'a'.repeat(40), baseDirtyFingerprint: 'fp0' },
    task: { id: 'tsk_172', statusId: 'stg_progress', projectId: 'prj_general', evidences: [] },
    stages: STANDARD_STAGES,
    workerOutcome: 'ready',
    finalReplyChars: 300,
    parsedReceipt: receipt,
    gitFact: { available: true, headSha: 'a'.repeat(40), dirty: true, dirtyFingerprint: 'fp1', changedFiles: ['packages/client/ui-chat/src/lib/salience.ts'] },
    mutatingToolCallsCount: 1,
    observedVerification: obs,
    chainContext: {
      chain: {
        chainId: 'chn_172',
        status: 'active',
        expiresAt: Date.now() + 60_000,
        allowedTaskIds: ['tsk_172', 'tsk_173'],
        terminalTaskIds: ['tsk_173'],
        dispatchedTaskIds: { tsk_172: { sessionId: 'sess-172' } },
      },
      sessionId: 'sess-172',
      receiptSource: 'worker',
      decisionModelConfigured: false,
    },
  })
  assert.equal(chainDecision.action, 'move_done')
  assert.equal(chainDecision.chainVerdict, 'advance_intermediate')
})

test('Fix 2 (RC-1): real non-zero exit failure and forged check without passing verification still hard-veto', () => {
  // Real non-zero exit code -> ALWAYS forgedChecks = true
  const failedVerify = crossVerifyReceiptChecks(
    [
      { cmd: 'pnpm test:unit', status: 'pass' },
      { cmd: 'pnpm lint', status: 'pass' },
    ],
    [
      { cmd: 'pnpm test:unit', isError: false, exitCode: 0, hasResult: true, ok: true },
      { cmd: 'pnpm lint', isError: true, exitCode: 1, hasResult: true, ok: false },
    ],
  )
  assert.equal(failedVerify.forgedChecks, true)
  assert.equal(failedVerify.failedObservedChecks.length, 1)

  // Only non-verification command (git status) passed, receipt claims pnpm test passed -> forgedChecks = true
  const onlyGitStatus = crossVerifyReceiptChecks(
    [{ cmd: 'pnpm test:unit', status: 'pass' }],
    [{ cmd: 'git status', isError: false, exitCode: 0, hasResult: true, ok: true }],
  )
  assert.equal(onlyGitStatus.forgedChecks, true)
  assert.equal(onlyGitStatus.unmatchedCheckWarning, false)
})

// ── Fix 3 (RC-3 & RC-4): non-chain waiting dependents force wake and block silentArchiveByJudge ──

test('Fix 3 (RC-3 & RC-4): non-chain edit_verify with waiting dependents forces CoS wake and attaches blockedDependents, and blocks silentArchiveByJudge', async t => {
  const { home, ctx, emitter } = await createRuntimeHarness(t)
  const { repoDir, headSha } = await createTempGitRepo(home, 'rc34-repo')

  const disk = createCosStore({ dshHome: home })
  const { desks: [owner] } = await disk.initialize()
  await disk.updateRegistry({
    desks: [{
      ...owner,
      activeSessionId: 'desk-session',
      autoWakePolicy: 'passive_plus_urgent',
      decisionModelSelection: { provider: 'mock', model: 'judge-1' },
    }],
  })

  const stages = [
    ...STANDARD_STAGES,
    { id: 'stg_shelved', name: '搁置', category: 'unstarted', projectId: null },
  ]
  const tasks = [
    { id: 'tsk_ev', number: 1, title: 'Edit step', projectId: 'prj_1', statusId: 'stg_progress', primarySessionId: 'sess-ev', sessionIds: ['sess-ev'], version: 1, evidences: [] },
    { id: 'tsk_dep_todo', number: 2, title: 'Waiting downstream', projectId: 'prj_1', statusId: 'stg_todo', dependsOn: ['tsk_ev'], sessionIds: [], version: 1, evidences: [] },
    { id: 'tsk_dep_shelved', number: 3, title: 'Shelved downstream', projectId: 'prj_1', statusId: 'stg_shelved', dependsOn: ['tsk_ev'], sessionIds: [], version: 1, evidences: [] },
    { id: 'tsk_ro', number: 4, title: 'RO upstream', projectId: 'prj_1', statusId: 'stg_progress', primarySessionId: 'sess-ro', sessionIds: ['sess-ro'], version: 1, evidences: [] },
    { id: 'tsk_ro_dep', number: 5, title: 'RO downstream', projectId: 'prj_1', statusId: 'stg_todo', dependsOn: ['tsk_ro'], sessionIds: [], version: 1, evidences: [] },
  ]

  // Mutate file so edit_verify sees real workspace change
  await writeFile(join(repoDir, 'src/app.js'), 'export const x = 2\n')

  await disk.recordDispatch(owner.id, {
    dispatchId: 'd-ev',
    taskId: 'tsk_ev',
    identifier: 'DP-1',
    projectId: 'prj_1',
    sessionId: 'sess-ev',
    title: 'Edit step',
    cwd: repoDir,
    grantTier: 'edit_verify',
    grantMeta: { issuedBy: 'owner_turn' },
    autoDonePolicy: 'auto',
    baseHeadSha: headSha,
    watch: 'inbox',
    createdAt: Date.now(),
  })
  await disk.recordDispatch(owner.id, {
    dispatchId: 'd-ro',
    taskId: 'tsk_ro',
    identifier: 'DP-4',
    projectId: 'prj_1',
    sessionId: 'sess-ro',
    title: 'RO upstream',
    cwd: repoDir,
    grantTier: 'read_only',
    grantMeta: { issuedBy: 'owner_turn' },
    autoDonePolicy: 'auto',
    baseHeadSha: headSha,
    baseDirty: true,
    baseDirtyFingerprint: null,
    watch: 'notify',
    createdAt: Date.now(),
  })

  const makeEvents = (mode, cmd) => [
    { type: 'tool/call', data: { callId: 'b1', name: 'bash', arguments: { command: cmd } } },
    { type: 'tool/result', data: { callId: 'b1', exitCode: 0, isError: false } },
    {
      type: 'assistant/message',
      seq: 3,
      data: {
        content: [{
          type: 'text',
          text: `Done.\n\`\`\`cos-receipt\n${JSON.stringify({
            v: 1,
            status: 'done',
            summary: 'Step complete',
            mode,
            changedFiles: mode === 'edit_uncommitted' ? ['src/app.js'] : [],
            checks: [{ cmd, status: 'pass', detail: 'ok' }],
            unverified: [],
            nextAction: 'none',
          })}\n\`\`\``,
        }],
      },
    },
  ]

  const eventsBySid = {
    'sess-ev': makeEvents('edit_uncommitted', 'node --test src/app.js'),
    'sess-ro': makeEvents('read_only', 'node --test src/app.js'),
  }
  const notices = []

  ctx.taskBoard = {
    getState: () => ({
      projects: [{ id: 'prj_1', key: 'DP', name: 'Demo', cwd: repoDir }],
      stages,
      tasks,
    }),
    runOp: async op => {
      if (op.action === 'update_task') {
        const task = tasks.find(item => item.id === op.taskId)
        if (task) {
          task.statusId = op.statusId
          task.version += 1
        }
      }
      return { result: { ok: true } }
    },
    acknowledgeSession() {},
    getRuntimeSnapshot: () => ({ sessions: {} }),
  }
  ctx.sessions = new Map([
    ['sess-ev', { id: 'sess-ev', header: { cwd: repoDir }, snapshotEvents: () => eventsBySid['sess-ev'] }],
    ['sess-ro', { id: 'sess-ro', header: { cwd: repoDir }, snapshotEvents: () => eventsBySid['sess-ro'] }],
  ])
  ctx.agents = new Map()
  ctx.llm = {
    async prepareCall(cfg) {
      return {
        config: cfg,
        async *stream() {
          yield {
            type: 'text-delta',
            index: 0,
            text: JSON.stringify({
              receipt: null,
              vetoAutoDone: false,
              vetoReason: null,
              relayDecision: 'silent_archive',
              relayReason: 'Completed cleanly',
            }),
          }
        },
      }
    },
  }
  ctx.sessionController = {
    prompt: async req => {
      notices.push(req)
      return { accepted: true }
    },
  }

  await apply(ctx)
  await ctx.chiefOfStaff.listDesks()

  const waitForInbox = async pred => {
    for (let i = 0; i < 60; i += 1) {
      const entries = await createCosStore({ dshHome: home }).getInbox(owner.id)
      if (pred(entries)) return entries
      await new Promise(r => setTimeout(r, 25))
    }
    return createCosStore({ dshHome: home }).getInbox(owner.id)
  }

  // 3a: edit_verify moves to stg_review with watch='inbox' + passive_plus_urgent -> MUST wake with blockedDependents=['DP-2'] (excluding shelved DP-3)
  emitter.emit('task-board/session-state-changed', {
    deskId: owner.id,
    taskId: 'tsk_ev',
    identifier: 'DP-1',
    projectId: 'prj_1',
    sessionId: 'sess-ev',
    next: { state: 'ready' },
    audience: 'coordinator_only',
    ts: Date.now(),
  })

  const inbox1 = await waitForInbox(entries => entries.some(e => e.taskId === 'tsk_ev'))
  const evEntry = inbox1.find(e => e.taskId === 'tsk_ev')
  assert.ok(evEntry, 'edit_verify entry should be recorded')
  assert.equal(evEntry.autoStageTransition?.to, 'stg_review')
  assert.deepEqual(evEntry.blockedDependents, ['DP-2'])
  assert.match(evEntry.summary, /blockedDependents=DP-2/)
  assert.notEqual(evEntry.relayOutcome, 'not_requested', 'watch=inbox must not swallow wake when waiting dependents exist')

  // 3b: read_only moves to stg_done, judge returns silent_archive, waiting dependent DP-5 exists -> silentArchiveByJudge must be blocked
  // Reset dirty file so read_only sees clean unchanged repo
  await writeFile(join(repoDir, 'src/app.js'), 'export const x = 1\n')
  emitter.emit('task-board/session-state-changed', {
    deskId: owner.id,
    taskId: 'tsk_ro',
    identifier: 'DP-4',
    projectId: 'prj_1',
    sessionId: 'sess-ro',
    next: { state: 'ready' },
    audience: 'coordinator_only',
    ts: Date.now() + 1,
  })

  const inbox2 = await waitForInbox(entries => entries.some(e => e.taskId === 'tsk_ro'))
  const roEntry = inbox2.find(e => e.taskId === 'tsk_ro')
  assert.ok(roEntry, 'read_only entry should be recorded')
  assert.deepEqual(roEntry.blockedDependents, ['DP-5'])
  assert.notEqual(roEntry.relayOutcome, 'quiet', 'silentArchiveByJudge must be suppressed when non-chain task has waiting dependents')
})

// ── Fix 4 (RC-5): dispatch-time repoCwd resolution & cross-repo fallback stepWritePaths protection ──

test('Fix 4 (RC-5): dispatch resolves fallback repoCwd and captures git baseline digests when explicitCwd is non-git', async t => {
  const { home, ctx } = await createRuntimeHarness(t)
  const { repoDir, headSha } = await createTempGitRepo(home, 'target-repo')
  // Create a pre-existing unrelated dirty file in the target repo
  await writeFile(join(repoDir, 'unrelated.txt'), 'dirty-before-dispatch\n')

  const boardProjects = [
    { id: 'prj_general', key: 'TASK', name: 'General', cwd: null },
    { id: 'prj_target', key: 'TGT', name: 'Target', cwd: repoDir },
  ]
  const cands = collectFallbackRepoCandidates({
    boardState: { projects: boardProjects },
    targetDesk: { id: 'default', projectIds: ['prj_general'], defaultProjectId: null },
    writePaths: ['src/**'],
    explicitCwd: home,
  })
  assert.equal(cands[0], repoDir)

  const tasks = [
    { id: 'tsk_rc5', number: 179, title: 'Fix in target repo', projectId: 'prj_general', statusId: 'stg_todo', sessionIds: [], version: 1, rev: 1 },
  ]
  const disk = createCosStore({ dshHome: home })
  const { desks: [owner] } = await disk.initialize()
  await disk.updateRegistry({
    desks: [{ ...owner, cwd: null }],
  })

  ctx.taskBoard = {
    getState: () => ({
      projects: boardProjects,
      stages: STANDARD_STAGES,
      tasks,
    }),
    startTaskSession: async payload => {
      const sid = 'sess-rc5'
      tasks[0].sessionIds.push(sid)
      return { sessionId: sid, taskId: payload.taskId, cwd: payload.cwd, useWorktree: false }
    },
    runOp: async () => ({ ok: true }),
    getRuntimeSnapshot: () => ({ sessions: {} }),
  }
  ctx.sessionController = {
    prompt: async () => ({ accepted: true }),
  }
  ctx.sessions = new Map()
  ctx.agents = new Map()

  await apply(ctx)
  await ctx.chiefOfStaff.dispatchTask({
    deskId: owner.id,
    taskId: 'tsk_rc5',
    grantTier: 'edit_verify',
    writePaths: ['src/**'],
    brief: 'Update src/app.js',
  })

  const dispatches = await disk.getDispatches(owner.id)
  const rec = dispatches.find(d => d.taskId === 'tsk_rc5')
  assert.ok(rec, 'dispatch record should be persisted')
  assert.equal(rec.repoCwd, repoDir, 'repoCwd should resolve to matching registered git project')
  assert.equal(rec.baseHeadSha, headSha, 'baseHeadSha should be captured from resolved repoCwd')
  assert.ok(rec.baseDirtyFingerprint, 'baseDirtyFingerprint should be captured')
  assert.ok(rec.baseDirtyFileDigests?.['unrelated.txt'], 'pre-existing dirty file digest should be recorded at dispatch time')
})

test('Fix 4 (RC-5): cross-repo fallback without baseDirtyFileDigests validates stepWritePaths via observedMutatedPaths instead of unrelated dirty files', () => {
  const baseChainContext = {
    chain: {
      chainId: 'chn_rc5',
      status: 'active',
      expiresAt: Date.now() + 60_000,
      allowedTaskIds: ['tsk_1', 'tsk_2'],
      terminalTaskIds: ['tsk_2'],
      dispatchedTaskIds: { tsk_1: { sessionId: 'sess-1' } },
      stepSpecs: { tsk_1: { writePaths: ['workbench/chief-of-staff/lib/**'] } },
    },
    stepSpec: { writePaths: ['workbench/chief-of-staff/lib/**'] },
    sessionId: 'sess-1',
    receiptSource: 'worker',
    decisionModelConfigured: false,
    baseDirtyFileDigests: null,
  }
  const fallbackGitFact = {
    available: true,
    resolvedFrom: '/tmp/deepseek-harness',
    headSha: 'b'.repeat(40),
    dirty: true,
    dirtyFingerprint: 'fp-fallback',
    changedFiles: ['packages/unrelated/foo.ts', 'workbench/chief-of-staff/lib/state.js'],
    dirtyFiles: [' M packages/unrelated/foo.ts', ' M workbench/chief-of-staff/lib/state.js'],
  }
  const receipt = {
    v: 1,
    status: 'done',
    mode: 'edit_uncommitted',
    summary: 'Edited state.js only.',
    changedFiles: ['workbench/chief-of-staff/lib/state.js'],
    checks: [{ cmd: 'node --test workbench/chief-of-staff/test/client.test.js', status: 'pass' }],
    unverified: [],
    nextAction: 'none',
  }

  // Case A: worker only edited file inside stepWritePaths -> must NOT trigger chain_write_paths_violation
  const okDecision = evaluateAutoDoneEligibility({
    dispatch: { taskId: 'tsk_1', grantTier: 'edit_verify', cwd: '/tmp/desk-non-git', writePaths: ['workbench/chief-of-staff/lib/**'] },
    task: { id: 'tsk_1', statusId: 'stg_progress', projectId: 'prj_general', evidences: [] },
    stages: STANDARD_STAGES,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: fallbackGitFact,
    mutatingToolCallsCount: 1,
    observedVerification: {
      forgedChecks: false,
      hasObservedPassingCheck: true,
      observedMutatedPaths: ['/tmp/deepseek-harness/workbench/chief-of-staff/lib/state.js'],
      unauthorizedTestFiles: [],
    },
    chainContext: baseChainContext,
  })
  assert.equal(okDecision.action, 'move_done')
  assert.equal(okDecision.chainVerdict, 'advance_intermediate')

  // Case B: worker actually edited a file outside stepWritePaths -> MUST trigger chain_write_paths_violation
  const oobDecision = evaluateAutoDoneEligibility({
    dispatch: { taskId: 'tsk_1', grantTier: 'edit_verify', cwd: '/tmp/desk-non-git', writePaths: ['workbench/chief-of-staff/lib/**'] },
    task: { id: 'tsk_1', statusId: 'stg_progress', projectId: 'prj_general', evidences: [] },
    stages: STANDARD_STAGES,
    workerOutcome: 'ready',
    finalReplyChars: 200,
    parsedReceipt: receipt,
    gitFact: fallbackGitFact,
    mutatingToolCallsCount: 1,
    observedVerification: {
      forgedChecks: false,
      hasObservedPassingCheck: true,
      observedMutatedPaths: ['/tmp/deepseek-harness/packages/core/hack.ts'],
      unauthorizedTestFiles: [],
    },
    chainContext: baseChainContext,
  })
  assert.equal(oobDecision.reason, 'chain_write_paths_violation')
  assert.deepEqual(oobDecision.outOfBoundsFiles, ['packages/core/hack.ts'])
})

// ── Fix 5 (TASK-175): stg_shelved CoS guards (cancel_task anti-hijack + radar silencing) ──

test('Fix 5 (TASK-175): resolveActionStage cancel_task prefers stg_cancelled over stg_shelved and skips shelved-only', () => {
  assert.equal(isShelvedStage({ id: 'stg_shelved', name: '搁置', category: 'cancelled' }), true)
  assert.equal(isShelvedStage({ id: 'stg_custom', name: 'Shelved', category: 'unstarted' }), true)
  assert.equal(isShelvedStage({ id: 'stg_cancelled', name: 'Cancelled', category: 'cancelled' }), false)

  const stagesShelvedFirst = [
    { id: 'stg_shelved', name: '搁置', category: 'cancelled', projectId: null },
    { id: 'stg_cancelled', name: 'Cancelled', category: 'cancelled', projectId: null },
  ]
  const resolved = resolveActionStage({ op: 'cancel_task' }, { projectId: 'prj_general' }, stagesShelvedFirst)
  assert.equal(resolved?.id, 'stg_cancelled')

  const shelvedOnly = [
    { id: 'stg_shelved', name: '搁置', category: 'cancelled', projectId: null },
  ]
  const noHijack = resolveActionStage({ op: 'cancel_task' }, { projectId: 'prj_general' }, shelvedOnly)
  assert.equal(noHijack, null)
})

test('Fix 5 (TASK-175): collectOverviewBucketsForDesk silences stg_shelved across unstarted, started, and cancelled categories', () => {
  const desk = { id: 'default', scope: 'all', projectIds: [] }
  const registry = { defaultDeskId: 'default', desks: [desk] }

  for (const shelvedCat of ['unstarted', 'started', 'cancelled']) {
    const stages = [
      { id: 'stg_done', name: 'Done', category: 'completed', projectId: null },
      { id: 'stg_shelved', name: '搁置', category: shelvedCat, projectId: null },
    ]
    const boardState = {
      projects: [{ id: 'prj_general', key: 'TASK', name: 'General', cwd: null }],
      stages,
      tasks: [
        { id: 'tsk_done_dep', number: 1, title: 'Dep', projectId: 'prj_general', statusId: 'stg_done', sessionIds: [], updatedAt: 100 },
        { id: 'tsk_sh_attn', number: 2, title: 'Shelved attn', projectId: 'prj_general', statusId: 'stg_shelved', sessionIds: ['s-attn'], updatedAt: 200 },
        { id: 'tsk_sh_ready', number: 3, title: 'Shelved ready', projectId: 'prj_general', statusId: 'stg_shelved', sessionIds: ['s-ready'], updatedAt: 200 },
        { id: 'tsk_sh_idle', number: 4, title: 'Shelved idle', projectId: 'prj_general', statusId: 'stg_shelved', sessionIds: [], dependsOn: ['tsk_done_dep'], updatedAt: 200 },
        { id: 'tsk_sh_review', number: 5, title: 'Shelved linked idle', projectId: 'prj_general', statusId: 'stg_shelved', sessionIds: ['s-idle'], updatedAt: 200 },
      ],
    }
    const runtimeSnapshot = {
      sessions: {
        's-attn': { state: 'needs_attention', reason: 'question', updatedAt: 300 },
        's-ready': { state: 'ready', updatedAt: 300 },
        's-idle': { state: 'idle', updatedAt: 300 },
      },
    }

    const buckets = collectOverviewBucketsForDesk(desk, registry, boardState, runtimeSnapshot)
    assert.equal(buckets.needsAttention.length, 0, `category=${shelvedCat}: needsAttention must stay silent`)
    assert.equal(buckets.ready.length, 0, `category=${shelvedCat}: ready must stay silent`)
    assert.equal(buckets.awaitingReview.length, 0, `category=${shelvedCat}: awaitingReview must stay silent`)
    assert.equal(buckets.idleTasks.length, 0, `category=${shelvedCat}: idleTasks must stay silent`)
    assert.equal(buckets.unblockedTodo.length, 0, `category=${shelvedCat}: unblockedTodo must stay silent`)
  }
})
