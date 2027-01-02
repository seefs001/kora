import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createCosExtensions } from '../lib/extensions.js'
import { buildUnifiedNeedsYouQueue, normalizeNeedsYouItem } from '../lib/needs-you.js'
import { CosHttpError, parseCosProposePayload } from '../lib/server/parsers.js'
import { registerCosRelayEvents } from '../lib/server/relay-events.js'
import { registerCosTools } from '../lib/server/tools.js'
import { registerCosViews } from '../lib/server/views.js'
import {
  AUTO_RELAY_MAX_CONTAINER_CALLS,
  AUTO_RELAY_MAX_VERIFY_CALLS,
  buildAutoRelayReminderText,
  COS_REPORTING_CONTRACT,
  evaluateAutoRelayToolPolicy,
  normalizeDesk,
} from '../lib/state.js'
import { createCosStore } from '../lib/store.js'

function createTempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cos-ny-step1-'))
  const store = createCosStore({ dshHome: dir })
  const cleanup = () => {
    rmSync(dir, { recursive: true, force: true })
  }
  return { dir, store, cleanup }
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'object') {
    if (typeof node.type === 'function') return textOf(node.type(node.props || {}))
    return textOf(node.children ?? node.props?.children)
  }
  return ''
}

function loadChunkModule(file, modules) {
  let registered
  const win = { __ModuleLoader__: { load: record => { registered = record } } }
  const sandbox = { window: win, globalThis: null, JSON, Date, Set, Map, Array, Object, Number, String, Boolean, Error }
  sandbox.globalThis = sandbox
  vm.runInNewContext(readFileSync(file, 'utf8'), sandbox, { filename: file })
  const require = id => {
    if (id in modules) return modules[id]
    throw new Error(`unexpected require(${id})`)
  }
  return registered.factory(require)
}

test('Step 1.1: AUTO_RELAY allows outer codemode container with bounded count while blocking inner write/control tools and enforcing verify cap', async () => {
  const cmPolicy = evaluateAutoRelayToolPolicy('codemode', {})
  assert.equal(cmPolicy.allowed, true)
  assert.equal(cmPolicy.isContainer, true)
  assert.equal(cmPolicy.isVerifyCall, false)

  assert.equal(evaluateAutoRelayToolPolicy('cos_propose', {}).allowed, true)
  assert.equal(evaluateAutoRelayToolPolicy('bash', {}).allowed, false)
  assert.equal(evaluateAutoRelayToolPolicy('edit', {}).allowed, false)
  assert.equal(evaluateAutoRelayToolPolicy('write', {}).allowed, false)
  assert.equal(evaluateAutoRelayToolPolicy('cos_dispatch', {}).allowed, false)

  const reminder = buildAutoRelayReminderText()
  assert.ok(reminder.includes('cos_propose (decision card)'), 'auto-relay reminder must hint cos_propose')
  assert.ok(COS_REPORTING_CONTRACT.systemRule.includes('cos_propose'), 'system reporting rule must prefer cos_propose')
  assert.ok(COS_REPORTING_CONTRACT.relayRule.includes('cos_propose'), 'relay reporting rule must prefer cos_propose')

  let preExecuteHandler = null
  const modeEntry = { mode: 'auto-relay', deskId: 'dsh', deliveredInboxIds: [], verifyCallCount: 0 }
  registerCosTools({
    ctx: {
      inject(_deps, fn) {
        fn({
          effect(cb) { cb() },
          on(ev, handler) { if (ev === 'tools/pre-execute') preExecuteHandler = handler; return () => {} },
          tools: { register() { return () => {} } },
        })
      },
    },
    trackedWorkersBySession: new Map(),
    pendingConsultBySession: new Map(),
    store: {},
    isWikiAuditProtectedExec: async () => false,
    getActiveTurnMode: () => modeEntry,
    resolveAutoRelayAllowedRoots: async () => [],
    validateScopedReadOnlyTool: async () => ({ ok: true }),
    registry: { desks: [normalizeDesk({ id: 'dsh', name: 'DSH', activeSessionId: 'sid-relay' })] },
    syncCosToolScopes: () => {},
  })
  assert.ok(typeof preExecuteHandler === 'function')

  const runGuard = (name, args = {}) => preExecuteHandler(
    { name, args, agent: { session: { id: 'sid-relay' } } },
    async () => ({ kind: 'allow' }),
  )

  // Outer codemode allowed up to AUTO_RELAY_MAX_CONTAINER_CALLS
  for (let i = 0; i < AUTO_RELAY_MAX_CONTAINER_CALLS; i += 1) {
    const res = await runGuard('codemode', { code: 'return await tools.cos_propose(...)' })
    assert.equal(res.kind, 'allow')
  }
  const overContainer = await runGuard('codemode', { code: 'return 1' })
  assert.equal(overContainer.kind, 'deny')
  assert.ok(overContainer.reason.includes('AUTO_RELAY_CONTAINER_BUDGET_EXCEEDED'))

  // Nested write/control tools inside codemode are still denied
  for (const deniedTool of ['bash', 'edit', 'write', 'cos_dispatch']) {
    const res = await runGuard(deniedTool, {})
    assert.equal(res.kind, 'deny', `expected ${deniedTool} to be denied in auto-relay`)
    assert.ok(res.reason.includes('AUTO_RELAY_READONLY'))
  }

  // Nested cos_propose is allowed and does not consume verify budget
  const proposeRes = await runGuard('cos_propose', { title: 'Pick plan', brief: 'Choose A or B' })
  assert.equal(proposeRes.kind, 'allow')

  // Nested verify calls still enforce AUTO_RELAY_MAX_VERIFY_CALLS
  for (let i = 0; i < AUTO_RELAY_MAX_VERIFY_CALLS; i += 1) {
    const res = await runGuard('cos_worker_inspect', { sessionId: 'w-1' })
    assert.equal(res.kind, 'allow')
  }
  const overVerify = await runGuard('cos_worker_inspect', { sessionId: 'w-1' })
  assert.equal(overVerify.kind, 'deny')
  assert.ok(overVerify.reason.includes('AUTO_RELAY_VERIFY_BUDGET_EXCEEDED'))
})

test('Step 1.2: cos_propose extends contract, persists to needs-you.json idempotently by sourceKey, broadcasts SSE, and rejects unsafe editableFields', async () => {
  const { dir, store, cleanup } = createTempStore()
  try {
    const desk = normalizeDesk({ id: 'dsh', name: 'DSH 总控', activeSessionId: 'sid-cos' })
    let revBumps = 0
    const extensions = createCosExtensions({
      ctx: { logger: {} },
      store,
      CosHttpError,
      getRegistry: () => ({ desks: [desk], defaultDeskId: 'dsh' }),
      setRegistry: () => {},
      getTaskBoard: () => null,
      ensureReady: async () => {},
      resolveTargetDesk: () => desk,
      enqueueDeskEvent: async () => ({}),
      handleDesksOp: async () => ({}),
      invalidateStateCache: () => { revBumps += 1 },
      readSessionModelSelection: async () => null,
      registerPendingConsultTurn: () => {},
      cancelPendingConsultTurn: () => {},
      isConsultSettled: () => false,
      markConsultSettled: () => {},
      isConsultSideChatSession: () => false,
      withAdoptionLock: fn => fn(),
      withDeskGuardrailLock: (_k, fn) => fn(),
      steerWorker: async () => ({ ok: true }),
      dshHome: dir,
    })

    // Reject privilege boundary fields in editableFields
    const badEditable = parseCosProposePayload({
      title: 'Unsafe edit',
      brief: 'Attempt privilege escalation',
      options: [{ id: 'a', label: 'A', editableFields: ['grantTier'] }],
    })
    assert.equal(badEditable.success, false)

    const registered = new Map()
    const relayMode = { mode: 'auto-relay', deskId: 'dsh', deliveredInboxIds: [] }
    registerCosTools({
      ctx: {
        inject(_deps, fn) {
          fn({
            effect(cb) { cb() },
            on() { return () => {} },
            tools: { register(spec) { registered.set(spec.name, spec); return () => {} } },
          })
        },
      },
      trackedWorkersBySession: new Map(),
      pendingConsultBySession: new Map(),
      store,
      extensions,
      getActiveTurnMode: () => relayMode,
      resolveTargetDesk: () => desk,
      isWikiAuditProtectedExec: async () => false,
      syncCosToolScopes: () => {},
    })

    const propose = registered.get('cos_propose')
    const first = await propose.execute({
      title: '选择发布路径',
      brief: '两套方案均已通过单测，请决定是否直接合并。',
      tradeoffs: ['方案 A 改动更小', '方案 B 可顺手清理旧分支'],
      detailsRef: { taskId: 'tsk_100', identifier: 'DSH-100' },
      sourceKey: 'decision:DSH-100',
      options: [
        {
          id: 'plan_a',
          label: '按方案 A 推进',
          summary: '仅合入 Step 1 改动',
          consequence: '不触碰历史接口，风险最低',
          recommended: true,
          editableFields: ['title', 'brief'],
          actions: [{ id: 'act_1', op: 'mark_done', taskId: 'tsk_100', label: '标记完成' }],
        },
        {
          id: 'plan_b',
          label: '纯决策：先保留在 Review',
          summary: '等待进一步人工核对',
        },
      ],
    }, { agent: { session: { id: 'sid-cos' } } })

    assert.equal(first.ok, true)
    assert.equal(first.proposed, true)
    assert.ok(first.itemId)
    assert.ok(first.cardId)
    assert.equal(first.deskId, 'dsh')
    assert.equal(first.item.sourceKey, 'decision:DSH-100')
    assert.deepEqual(first.item.tradeoffs, ['方案 A 改动更小', '方案 B 可顺手清理旧分支'])
    assert.equal(first.item.detailsRef.identifier, 'DSH-100')
    assert.equal(first.item.options[0].consequence, '不触碰历史接口，风险最低')
    assert.deepEqual(first.item.options[0].editableFields, ['title', 'brief'])
    assert.equal(relayMode.proposedInTurn, true)
    assert.ok(revBumps >= 1)

    // Idempotent upsert with same sourceKey keeps same itemId and 1 persisted record
    const second = await propose.execute({
      title: '选择发布路径（更新）',
      brief: '补充了最新验证结论。',
      sourceKey: 'decision:DSH-100',
      options: [{ id: 'plan_a', label: '按方案 A 推进', recommended: true }],
    }, { agent: { session: { id: 'sid-cos' } } })

    assert.equal(second.itemId, first.itemId)
    const persisted = await store.getNeedsYouItems('dsh')
    assert.equal(persisted.length, 1)
    assert.equal(persisted[0].title, '选择发布路径（更新）')
  } finally {
    cleanup()
  }
})

test('Step 1.3: decision resolution enforces default wake policy (pure wake, action-all-ok silent, note/failure wake, custom_reply wake) and 409 idempotency', async () => {
  const { dir, store, cleanup } = createTempStore()
  try {
    const desk = normalizeDesk({ id: 'dsh', name: 'DSH 总控', activeSessionId: 'sid-cos' })
    const deskEvents = []
    const executedOps = []
    const locks = new Map()
    const withLock = async (key, fn) => {
      const prev = locks.get(key) ?? Promise.resolve()
      let release
      const cur = new Promise(r => { release = r })
      locks.set(key, prev.then(() => cur))
      await prev
      try { return await fn() } finally { release() }
    }

    const extensions = createCosExtensions({
      ctx: { logger: {} },
      store,
      CosHttpError,
      getRegistry: () => ({ desks: [desk], defaultDeskId: 'dsh' }),
      setRegistry: () => {},
      getTaskBoard: () => null,
      ensureReady: async () => {},
      resolveTargetDesk: () => desk,
      enqueueDeskEvent: async (_deskId, ev) => { deskEvents.push(ev); return ev },
      handleDesksOp: async () => ({}),
      invalidateStateCache: () => {},
      readSessionModelSelection: async () => null,
      registerPendingConsultTurn: () => {},
      cancelPendingConsultTurn: () => {},
      isConsultSettled: () => false,
      markConsultSettled: () => {},
      isConsultSideChatSession: () => false,
      withAdoptionLock: fn => fn(),
      withDeskGuardrailLock: withLock,
      steerWorker: async () => ({ ok: true }),
      dshHome: dir,
    })

    extensions.bindActionExecutor(async ({ action }) => {
      executedOps.push(action.id)
      if (action.id === 'fail_act') throw new Error('simulated failure')
      return { ok: true, summary: `ran ${action.op}`, taskId: action.taskId || 'tsk_next', identifier: 'DSH-99' }
    })

    // Case 1: Pure decision -> wake_once
    const pureItem = await extensions.createNeedsYouItem('dsh', {
      kind: 'decision',
      title: '纯选型决策',
      summary: '选 A 还是 B',
      options: [
        { id: 'opt_a', label: '选 A', recommended: true },
        { id: 'opt_b', label: '选 B' },
      ],
    })
    const pureRes = await extensions.actOnNeedsYou({ deskId: 'dsh', itemId: pureItem.id, action: 'resolve_decision', optionId: 'opt_a' })
    assert.equal(pureRes.wokeDesk, true)
    assert.equal(pureRes.item.status, 'resolved')
    assert.equal(deskEvents.at(-1).delivery, 'wake_once')

    // Repeat resolution -> 409 already_resolved
    await assert.rejects(
      () => extensions.actOnNeedsYou({ deskId: 'dsh', itemId: pureItem.id, action: 'resolve_decision', optionId: 'opt_b' }),
      err => err?.status === 409 && err?.code === 'already_resolved',
    )

    // Case 2: Bound actions all succeed, NO note -> silent inbox write-back (wokeDesk: false)
    const silentItem = await extensions.createNeedsYouItem('dsh', {
      kind: 'decision',
      title: '一键执行成功',
      summary: '执行标记完成',
      options: [
        { id: 'go', label: '立即执行', recommended: true, actions: [{ id: 'ok_act', op: 'mark_done', taskId: 'tsk_99' }] },
      ],
    })
    const silentRes = await extensions.actOnNeedsYou({ deskId: 'dsh', itemId: silentItem.id, action: 'resolve_decision', optionId: 'go' })
    assert.equal(silentRes.wokeDesk, false)
    assert.equal(deskEvents.at(-1).delivery, 'inbox')
    assert.equal(silentRes.executionResults.length, 1)
    assert.equal(silentRes.executionResults[0].ok, true)
    assert.equal(silentRes.executionResults[0].identifier, 'DSH-99')

    // Case 3: Bound actions succeed WITH note -> wake_once
    const notedItem = await extensions.createNeedsYouItem('dsh', {
      kind: 'decision',
      title: '带备注执行',
      summary: '执行并附备注',
      options: [
        { id: 'go', label: '执行', actions: [{ id: 'ok_act_2', op: 'mark_done', taskId: 'tsk_98' }] },
      ],
    })
    const notedRes = await extensions.actOnNeedsYou({
      deskId: 'dsh',
      itemId: notedItem.id,
      action: 'resolve_decision',
      optionId: 'go',
      note: '完成后顺便检查文档',
    })
    assert.equal(notedRes.wokeDesk, true)
    assert.equal(deskEvents.at(-1).delivery, 'wake_once')

    // Case 4: Bound action fails -> wake_once & records error in executionResults
    const failItem = await extensions.createNeedsYouItem('dsh', {
      kind: 'decision',
      title: '部分失败',
      summary: '测试失败唤醒',
      options: [
        { id: 'go', label: '执行', actions: [{ id: 'fail_act', op: 'mark_done', taskId: 'tsk_97' }] },
      ],
    })
    const failRes = await extensions.actOnNeedsYou({ deskId: 'dsh', itemId: failItem.id, action: 'resolve_decision', optionId: 'go' })
    assert.equal(failRes.wokeDesk, true)
    assert.equal(deskEvents.at(-1).delivery, 'wake_once')
    assert.equal(failRes.executionResults[0].ok, false)
    assert.ok(failRes.executionResults[0].error.includes('simulated failure'))

    // Case 5: custom_reply -> wake_once
    const customItem = await extensions.createNeedsYouItem('dsh', {
      kind: 'decision',
      title: '自定义指令',
      summary: '方案都不满意',
      options: [{ id: 'a', label: 'A' }],
    })
    const customRes = await extensions.actOnNeedsYou({
      deskId: 'dsh',
      itemId: customItem.id,
      action: 'custom_reply',
      note: '改用方案 C，先只改服务端',
    })
    assert.equal(customRes.wokeDesk, true)
    assert.equal(customRes.item.status, 'resolved')
    assert.equal(customRes.item.resolution.action, 'custom_reply')
    assert.equal(deskEvents.at(-1).delivery, 'wake_once')

    // Resolved items appear in buildUnifiedNeedsYouQueue().resolved for chat echo
    const queue = buildUnifiedNeedsYouQueue({ deskId: 'dsh', storedItems: await store.getNeedsYouItems('dsh') })
    assert.equal(queue.active.length, 0)
    assert.equal(queue.resolved.length, 5)
    assert.ok(queue.resolved.some(it => it.id === silentItem.id && it.executionResults?.[0]?.identifier === 'DSH-99'))
  } finally {
    cleanup()
  }
})

test('Step 1.4: owner_decision creates host fallback when auto-relay is disabled and views.ownerAlertCount includes active needsYou without double-counting', async () => {
  const { dir, store, cleanup } = createTempStore()
  try {
    const desk = normalizeDesk({
      id: 'dsh',
      name: 'DSH 总控',
      activeSessionId: 'sid-cos',
      autoWakePolicy: 'passive_only',
    })
    const taskCompletedListeners = []
    const cosRt = {
      ctx: {
        logger: { warn: (...a) => console.warn(...a), error: (...a) => console.error(...a) },
        on(ev, fn) { if (ev === 'task-board/task-completed') taskCompletedListeners.push(fn) },
        get: () => null,
      },
      store,
      registry: { desks: [desk], defaultDeskId: 'dsh' },
      registryLoaded: true,
      closed: false,
      ensureReady: async () => {},
      getTaskBoard: () => null,
      collectDeskSchedules: async () => ({ items: [], available: false }),
      seenEventKeys: new Set(),
      sessionComboGrants: new Map(),
      workKeyBySession: new Map(),
      idleKeyBySession: new Map(),
      completedTurns: new Map(),
      autoRelayReasonsByDesk: new Map(),
      autoRelayTimersByDesk: new Map(),
      consecutiveAutoRelaysByDesk: new Map(),
      lastAutoRelayAtByDesk: new Map(),
      pendingTurnModesByRpcId: new Map(),
      activeAcpInteractionsBySession: new Map(),
      deferredAcpSettlements: new Map(),
      activeTurnMode: new Map(),
      lastQuietAtByDesk: new Map(),
      pendingConsultBySession: new Map(),
      settledConsultIds: new Set(),
      trackedWorkersBySession: new Map(),
      grantTierByInboxId: new Map(),
      deskRebuildCounts: new Map(),
      sseClients: new Set(),
      cachedFullState: null,
      bumpRuntimeMetaRev: () => {},
      getActiveTurnMode: () => null,
    }
    cosRt.extensions = createCosExtensions({
      ctx: cosRt.ctx,
      store,
      CosHttpError,
      getRegistry: () => cosRt.registry,
      setRegistry: next => { cosRt.registry = next },
      getTaskBoard: () => null,
      ensureReady: async () => {},
      resolveTargetDesk: () => desk,
      enqueueDeskEvent: async () => ({}),
      handleDesksOp: async () => ({}),
      invalidateStateCache: () => { cosRt.cachedFullState = null },
      readSessionModelSelection: async () => null,
      registerPendingConsultTurn: () => {},
      cancelPendingConsultTurn: () => {},
      isConsultSettled: () => false,
      markConsultSettled: () => {},
      isConsultSideChatSession: () => false,
      withAdoptionLock: fn => fn(),
      withDeskGuardrailLock: (_k, fn) => fn(),
      steerWorker: async () => ({ ok: true }),
      dshHome: dir,
    })

    registerCosViews(cosRt)
    registerCosRelayEvents(cosRt)

    // Persist desk in store registry so ensureReady() loads it cleanly
    await store.initialize()
    cosRt.registry = await store.updateRegistry(cur => ({
      ...cur,
      defaultDeskId: 'dsh',
      desks: [desk],
    }))
    await store.recordDispatch('dsh', {
      taskId: 'tsk_od_1',
      identifier: 'DSH-46',
      sessionId: 'sid-w1',
      title: 'Decide rollout',
    })

    assert.equal(taskCompletedListeners.length, 1)
    taskCompletedListeners[0]({
      deskId: 'dsh',
      taskId: 'tsk_od_1',
      identifier: 'DSH-46',
      title: 'Decide rollout',
      sessionId: 'sid-w1',
      workerReceipt: {
        v: 1,
        status: 'review',
        summary: 'Need owner to choose between Plan A and Plan B',
        nextAction: 'owner_decision',
      },
    })

    let stored = []
    for (let i = 0; i < 40; i += 1) {
      stored = await store.getNeedsYouItems('dsh')
      if (stored.length > 0) break
      await new Promise(r => setTimeout(r, 10))
    }
    assert.equal(stored.length, 1)
    assert.equal(stored[0].kind, 'decision')
    assert.equal(stored[0].sourceKey, 'owner_decision:tsk_od_1')

    // Calling fallback again for same taskId is idempotent
    const dup = await cosRt.ensureOwnerDecisionFallback('dsh', {
      taskId: 'tsk_od_1',
      identifier: 'DSH-46',
      workerReceipt: { nextAction: 'owner_decision', summary: 'duplicate' },
    })
    assert.equal(dup, null)
    assert.equal((await store.getNeedsYouItems('dsh')).length, 1)

    // Add a snoozed item — must NOT be counted in ownerAlertCount
    await cosRt.extensions.createNeedsYouItem('dsh', {
      kind: 'decision',
      title: 'Snoozed item',
      summary: 'Later',
      sourceKey: 'decision:snoozed',
      snoozedUntil: Date.now() + 3600_000,
    })

    // Verify views.js ownerAlertCount counts the 1 active needsYou decision item (and excludes snoozed)
    const view = await cosRt.getOrBuildDeskView(
      desk,
      { tasks: [], projects: [], stages: [] },
      { sessions: [] },
      [],
      { includeWiki: false, force: true },
    )
    assert.equal(view.needsYou.active.length, 1)
    assert.equal(view.needsYou.snoozed.length, 1)
    assert.equal(view.ownerAlertCount, 1)
  } finally {
    cleanup()
  }
})

test('Step 1.5: built client.decision-card.js renders open options and locked resolved state with downstream links from single store source', () => {
  const noop = () => null
  const h = (type, props, ...children) => ({ type, props: { ...props, children }, children })
  const ReactMock = {
    createElement: h,
    Fragment: Symbol('Fragment'),
    useState: init => [typeof init === 'function' ? init() : init, noop],
    useEffect: noop,
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useRef: cur => ({ current: cur }),
  }
  const primitives = {
    Button: ({ children, ...p }) => h('button', p, children),
    StateDot: p => h('span', { ...p, 'data-state-dot': p.status }),
    Tag: ({ children, ...p }) => h('span', { ...p, 'data-tag': 'true' }, children),
    IconCheckOutlineRegular: noop,
    IconClockOutlineRegular: noop,
    IconRightUpOutlineRegular: noop,
    IconWarningTriangleOutlineRegular: noop,
  }
  const chunkPath = fileURLToPath(new URL('../lib/client.decision-card.js', import.meta.url))
  const copyPath = fileURLToPath(new URL('../lib/client.chat-copy.js', import.meta.url))
  const mod = loadChunkModule(chunkPath, {
    react: ReactMock,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  })
  const copyMod = loadChunkModule(copyPath, {})
  const zhCopy = copyMod.CHAT_COPY.zh

  const openItem = normalizeNeedsYouItem({
    id: 'ny_card_1',
    deskId: 'dsh',
    kind: 'decision',
    status: 'open',
    title: '选择部署方案',
    summary: '两套方案均已验证，请拍板。',
    tradeoffs: ['方案 A 改动范围更小', '方案 B 会顺带升级脚本'],
    options: [
      { id: 'a', label: '按方案 A 执行', summary: '最小变更上线', consequence: '自动派发收尾任务', recommended: true, actions: [{ id: 'act1', op: 'mark_done', taskId: 'tsk_1' }] },
      { id: 'b', label: '暂缓上线', summary: '保留本地变更' },
    ],
  }, 'dsh')

  let liveSnap = {
    desks: [{ desk: { id: 'dsh' }, needsYou: { active: [openItem], snoozed: [], resolved: [] } }],
  }
  const views = mod.createDecisionCardViews({
    t: k => k,
    tf: (fn, k, vars = {}) => String(fn(k)).replace(/\{(\w+)\}/g, (_, key) => String(vars[key] ?? '')),
    isFn: v => typeof v === 'function',
    isComp: v => typeof v === 'function',
    fetchJson: async () => ({ ok: true }),
    useLocaleRev: () => 1,
    useSlice: sel => sel(liveSnap),
    getSnap: () => liveSnap,
    findViewBySession: () => null,
    syncAfterMutation: async () => {},
    openSession: noop,
    openArtifact: noop,
    openBoardTask: noop,
    toastOk: noop,
  }, {
    ct: k => zhCopy[k] ?? k,
  })

  const openTree = views.CosDecisionCard({ itemId: 'ny_card_1', deskId: 'dsh' })
  const openText = textOf(openTree)
  assert.ok(openText.includes('选择部署方案'))
  assert.ok(openText.includes('方案 A 改动范围更小'))
  assert.ok(openText.includes('推荐'))
  assert.ok(openText.includes('按推荐执行'))
  assert.ok(openText.includes('选此方案'))
  assert.ok(openText.includes('自定义指令'))
  assert.ok(openText.includes('稍后提醒'))
  assert.ok(openText.includes('暂缓'))

  // Transition store to resolved state -> card immediately renders locked echo + downstream link
  const resolvedItem = normalizeNeedsYouItem({
    ...openItem,
    status: 'resolved',
    resolvedAt: Date.now(),
    executionResults: [{ actionId: 'act1', op: 'mark_done', label: '标记完成', ok: true, taskId: 'tsk_1', identifier: 'DSH-46' }],
    resolution: { action: 'resolve_decision', optionId: 'a', optionLabel: '按方案 A 执行', wokeDesk: false, allSucceeded: true },
  }, 'dsh')
  liveSnap = {
    desks: [{ desk: { id: 'dsh' }, needsYou: { active: [], snoozed: [], resolved: [resolvedItem] } }],
  }
  const doneTree = views.CosDecisionCard({ itemId: 'ny_card_1', deskId: 'dsh' })
  const doneText = textOf(doneTree)
  assert.ok(doneText.includes('已拍板'))
  assert.ok(doneText.includes('按方案 A 执行'))
  assert.ok(doneText.includes('DSH-46'))
  assert.ok(doneText.includes('已自动执行完成'))
})
