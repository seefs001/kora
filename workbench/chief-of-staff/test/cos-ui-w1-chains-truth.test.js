import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { apply } from '../lib/index.js'
import { EVENT_ROUTER_BRIDGE_KEY, TASK_BOARD_BRIDGE_KEY } from '../lib/server/parsers.js'
import { CHIEF_OF_STAFF_BRIDGE_KEY } from '../lib/server/paths.js'
import { isChainSettledOnBoard, projectDeskChainsView } from '../lib/state.js'
import { createCosStore } from '../lib/store.js'

function createStatefulReact() {
  let cursor = 0
  const states = []
  return {
    reset() { cursor = 0 },
    clear() { cursor = 0; states.length = 0 },
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter(v => v !== null && v !== undefined && v !== false && v !== true)
      return { type, props: props || {}, children: flat }
    },
    Fragment: Symbol.for('react.fragment'),
    memo: fn => fn,
    useState(init) {
      const idx = cursor++
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init
      return [states[idx], val => { states[idx] = typeof val === 'function' ? val(states[idx]) : val }]
    },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useRef: init => ({ current: init }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  }
}

function renderTree(node, depth = 0) {
  if (node == null || typeof node === 'boolean' || depth > 50) return node
  if (Array.isArray(node)) return node.map(x => renderTree(x, depth + 1))
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    const rendered = node.type({ ...(node.props || {}), children: node.children })
    if (rendered === node.props) return node
    return renderTree(rendered, depth + 1)
  }
  if (Array.isArray(node.children)) {
    return { ...node, children: node.children.map(ch => renderTree(ch, depth + 1)) }
  }
  return node
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const x of node) collectNodes(x, pred, out); return out }
  if (pred(node)) out.push(node)
  if (Array.isArray(node.children)) {
    for (const ch of node.children) collectNodes(ch, pred, out)
  }
  return out
}

function collectText(node, out = []) {
  if (node == null || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const x of node) collectText(x, out); return out }
  if (typeof node === 'object' && Array.isArray(node.children)) {
    for (const ch of node.children) collectText(ch, out)
  }
  return out
}

function makeRealBoardFixture() {
  const projects = [{ id: 'prj_general', key: 'TASK', name: 'General', color: '#7c3aed' }]
  const stages = [
    { id: 'stg_todo', name: 'Todo', category: 'unstarted', projectId: null },
    { id: 'stg_progress', name: 'In Progress', category: 'started', projectId: null },
    { id: 'stg_review', name: 'Review', category: 'started', projectId: null },
    { id: 'stg_waiting', name: 'Needs Me', category: 'started', projectId: null },
    { id: 'stg_done', name: 'Done', category: 'completed', projectId: null },
    { id: 'stg_cancelled', name: 'Cancelled', category: 'cancelled', projectId: null },
  ]
  // Note: raw boardState.tasks records have projectId + number and NO precomputed identifier field!
  const tasks = [
    { id: 'tsk_kora_150', projectId: 'prj_general', number: 150, statusId: 'stg_done', title: '[Kora 重构 W1] 提示词上下文止血删减、dsh-fs 静动分离与 Skill 按域暴露' },
    { id: 'tsk_kora_151', projectId: 'prj_general', number: 151, statusId: 'stg_done', title: '[Kora 重构 W2] 宿主三层 Prompt 编译器、权威 InjectionManifest 与缓存断点对齐' },
    { id: 'tsk_kora_152', projectId: 'prj_general', number: 152, statusId: 'stg_done', title: '[Kora 重构 W3] 统一事件总线与增量投影框架' },
    { id: 'tsk_kora_153', projectId: 'prj_general', number: 153, statusId: 'stg_done', title: '[Kora 重构 W4] CoS 单一契约与提示词瘦身' },
    { id: 'tsk_kora_154', projectId: 'prj_general', number: 154, statusId: 'stg_done', title: '[Kora 重构 W5] 宿主确定性护栏与自主边界' },
    { id: 'tsk_kora_155', projectId: 'prj_general', number: 155, statusId: 'stg_done', title: '[Kora 重构 W6] CoS 状态同步去轮询与 ChainGrant 实时可视化' },
    { id: 'tsk_kora_156', projectId: 'prj_general', number: 156, statusId: 'stg_done', title: '[Kora 重构 W7] 对话内 UI 入口收敛与 client.chat.js 瘦身' },
    { id: 'tsk_kora_157', projectId: 'prj_general', number: 157, statusId: 'stg_done', title: '[Kora 重构 W8] 全仓集成回归、端到端行为实测与最终指标核验' },
    { id: 'tsk_ui_160', projectId: 'prj_general', number: 160, statusId: 'stg_progress', title: '[Kora UI/UX W1] 根治截图 4 大烧心点：连续任务真相投影、僵尸链退场与待确认计数归一' },
    { id: 'tsk_ui_161', projectId: 'prj_general', number: 161, statusId: 'stg_todo', title: '[Kora UI/UX W2] 人话词典落地、L1-L4 按钮降级与对话主流减噪' },
    { id: 'tsk_ui_162', projectId: 'prj_general', number: 162, statusId: 'stg_todo', title: '[Kora UI/UX W3] 输入区单活 Dock 仲裁、底栏工具箱收敛与右栏空态隐藏' },
    { id: 'tsk_ui_163', projectId: 'prj_general', number: 163, statusId: 'stg_todo', title: '[Kora UI/UX W4] 左侧栏 3 核心+折叠抽屉与全仓收口验真' },
  ]
  return { projects, stages, tasks, routines: [] }
}

function makeRealChainsFixture(deskId = 'dsh') {
  return [
    {
      chainId: 'chn_a00efc131f2b4f',
      deskId,
      status: 'stopped_failed',
      authorizedBy: 'owner_turn_judged',
      grantReason: 'Owner explicitly instructed in this turn: create all tasks with dependencies, fix all issues from TASK-147 and TASK-148 per recommendations, keep uncommitted changes locally.',
      createdAt: 1798744184362,
      expiresAt: 1798800983787,
      updatedAt: 1798786709370,
      maxGrantTier: 'edit_verify',
      workspaceStrategy: 'local_direct',
      allowedTaskIds: [
        'tsk_kora_150', 'tsk_kora_151', 'tsk_kora_152', 'tsk_kora_153',
        'tsk_kora_154', 'tsk_kora_155', 'tsk_kora_156', 'tsk_kora_157',
      ],
      activeStepTaskId: null,
      dispatchedTaskIds: { tsk_kora_150: { sessionId: 'sess-w1', attempt: 1 } },
      acceptedTaskIds: {},
      stopReason: 'manual_stage_override',
    },
    {
      chainId: 'chn_d4825b52d49544',
      deskId,
      status: 'stopped_cancelled',
      authorizedBy: 'owner_turn_judged',
      grantReason: 'Owner explicitly re-confirmed full autonomous chain execution without asking for confirmation.',
      createdAt: 1798745689853,
      expiresAt: 1798800983787,
      updatedAt: 1798786818809,
      maxGrantTier: 'edit_verify',
      workspaceStrategy: 'local_direct',
      allowedTaskIds: [
        'tsk_kora_151', 'tsk_kora_152', 'tsk_kora_153',
        'tsk_kora_154', 'tsk_kora_155', 'tsk_kora_156', 'tsk_kora_157',
      ],
      activeStepTaskId: null,
      dispatchedTaskIds: { tsk_kora_151: { sessionId: 'sess-w2', attempt: 1 } },
      acceptedTaskIds: {},
      stopReason: 'Stale chain revived after restart; TASK-151..TASK-157 are already completed (stg_done).',
    },
    {
      chainId: 'chn_f6433203003148',
      deskId,
      status: 'active',
      authorizedBy: 'owner_turn_judged',
      grantReason: 'Kora UI/UX 极简冷静工作台重构（W1-W4）',
      createdAt: 1798788180033,
      expiresAt: 1798802580033,
      updatedAt: 1798788180205,
      maxGrantTier: 'edit_verify',
      workspaceStrategy: 'local_direct',
      allowedTaskIds: [
        'tsk_ui_160', 'tsk_ui_161', 'tsk_ui_162', 'tsk_ui_163',
      ],
      activeStepTaskId: 'tsk_ui_160',
      dispatchedTaskIds: { tsk_ui_160: { sessionId: 'sess-160', attempt: 1, identifier: 'TASK-160' } },
      acceptedTaskIds: {},
      stopReason: null,
    },
  ]
}

test('W1-1: projectDeskChainsView resolves projectKeyById identifiers, human titles, dual-source 8/8 counts, 5-state convergence & >=50% overlap dedup', () => {
  const board = makeRealBoardFixture()
  const rawChains = makeRealChainsFixture()

  // (a) Single legacy 8-step chain whose tasks are all stg_done on board -> 8/8, superseded_done, canResume:false, zero tsk_/chn_/Owner explicitly
  const singleLegacy = projectDeskChainsView([rawChains[0]], board, null, [])
  assert.equal(singleLegacy.length, 1)
  const c8 = singleLegacy[0]
  assert.equal(c8.status, 'superseded_done')
  assert.equal(c8.lifecycle, 'ended')
  assert.equal(c8.runProgress, 'done')
  assert.equal(c8.completedSteps, 8)
  assert.equal(c8.totalSteps, 8)
  assert.equal(c8.progressPct, 100)
  assert.equal(c8.controls.canResume, false)
  assert.equal(c8.controls.canStop, false)
  assert.equal(c8.controls.resumeFromTaskId, null)
  assert.equal(c8.title.includes('Owner explicitly'), false)
  assert.equal(/chn_|tsk_/i.test(c8.title), false)
  assert.ok(c8.title.includes('TASK-150') && c8.title.includes('TASK-157'), `expected readable title, got ${c8.title}`)
  assert.deepEqual(
    c8.steps.map(s => s.identifier),
    ['TASK-150', 'TASK-151', 'TASK-152', 'TASK-153', 'TASK-154', 'TASK-155', 'TASK-156', 'TASK-157'],
  )
  assert.ok(c8.steps.every(s => s.runProgress === 'done'))
  assert.ok(c8.steps.every(s => !/^tsk_/i.test(s.identifier) && !/^tsk_/i.test(s.title)))

  // (b) Full real chains.json (3 chains): 2 overlapping (>=50%) inactive chains dedup to 1 newest ended record; active chain stays active
  const fullProjected = projectDeskChainsView(rawChains, board, null, [])
  assert.equal(fullProjected.length, 2, 'overlapping inactive chains (>=50%) must fold older into newest')
  const [active, ended] = fullProjected
  assert.equal(active.chainId, 'chn_f6433203003148')
  assert.equal(active.lifecycle, 'active')
  assert.equal(active.controls.canStop, true)
  assert.equal(active.controls.canResume, false)
  assert.deepEqual(active.steps.map(s => s.identifier), ['TASK-160', 'TASK-161', 'TASK-162', 'TASK-163'])
  assert.equal(/chn_|tsk_/i.test(active.title), false)

  assert.equal(ended.chainId, 'chn_d4825b52d49544')
  assert.equal(ended.status, 'superseded_done')
  assert.equal(ended.lifecycle, 'ended')
  assert.equal(ended.completedSteps, 7)
  assert.equal(ended.totalSteps, 7)
  assert.equal(ended.progressPct, 100)
  assert.equal(ended.controls.canResume, false)
  assert.equal(ended.foldedCount, 1)
  assert.deepEqual(ended.foldedChainIds, ['chn_a00efc131f2b4f'])
  assert.equal(ended.title.includes('Owner explicitly'), false)

  // (c) Missing board task with raw tsk_* UID never leaks raw UID
  const orphanProjected = projectDeskChainsView([{
    chainId: 'chn_orphan_1',
    deskId: 'dsh',
    status: 'stopped_failed',
    grantReason: 'Owner explicitly said run orphan steps',
    allowedTaskIds: ['tsk_missing_aaa', 'tsk_missing_bbb'],
    dispatchedTaskIds: {},
    acceptedTaskIds: {},
  }], { projects: [], stages: [], tasks: [] }, null, [])
  assert.equal(orphanProjected.length, 1)
  assert.equal(orphanProjected[0].lifecycle, 'halted')
  assert.equal(orphanProjected[0].title.includes('Owner explicitly'), false)
  assert.equal(/chn_|tsk_/i.test(orphanProjected[0].title), false)
  assert.deepEqual(orphanProjected[0].steps.map(s => s.identifier), ['#1', '#2'])
})

test('W1-2: server restart reconciliation converges settled legacy chains, blocks resume, and POST /chief-of-staff/chain clear_ended archives ended + folded chains', async t => {
  const prevHome = process.env.DSH_HOME
  const prevTb = globalThis[TASK_BOARD_BRIDGE_KEY]
  const prevEr = globalThis[EVENT_ROUTER_BRIDGE_KEY]
  const prevCos = globalThis[CHIEF_OF_STAFF_BRIDGE_KEY]
  const home = await mkdtemp(join(tmpdir(), 'cos-w1-server-'))
  process.env.DSH_HOME = home
  const cleanups = []
  t.after(async () => {
    for (const fn of cleanups.splice(0).toReversed()) {
      try { fn() } catch {}
    }
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevTb === undefined) delete globalThis[TASK_BOARD_BRIDGE_KEY]
    else globalThis[TASK_BOARD_BRIDGE_KEY] = prevTb
    if (prevEr === undefined) delete globalThis[EVENT_ROUTER_BRIDGE_KEY]
    else globalThis[EVENT_ROUTER_BRIDGE_KEY] = prevEr
    if (prevCos === undefined) delete globalThis[CHIEF_OF_STAFF_BRIDGE_KEY]
    else globalThis[CHIEF_OF_STAFF_BRIDGE_KEY] = prevCos
    await rm(home, { recursive: true, force: true })
  })

  const boardState = makeRealBoardFixture()
  const store = createCosStore({ home })
  await store.initialize()
  const rawChains = makeRealChainsFixture('default')
  assert.equal(isChainSettledOnBoard(rawChains[0], boardState).allSettled, true)
  assert.equal(isChainSettledOnBoard(rawChains[0], boardState).completedCount, 8)
  for (const ch of rawChains) {
    await store.upsertChain('default', ch)
  }

  let dispatchedSessions = 0
  const boardListeners = new Set()
  globalThis[TASK_BOARD_BRIDGE_KEY] = {
    version: 1,
    getState: async () => boardState,
    getRuntimeSnapshot: async () => ({ rev: 1, sessions: {}, idleTasks: [], dueRoutines: [] }),
    onEvent: fn => { boardListeners.add(fn); return () => boardListeners.delete(fn) },
    hydrateDispatchedMeta: async () => 0,
  }
  globalThis[EVENT_ROUTER_BRIDGE_KEY] = {
    version: 1,
    getState: async () => ({ mode: 'normal' }),
  }

  const routes = new Map()
  const ctxEmitter = new EventEmitter()
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    webServer: {
      register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path) },
    },
    connection: { register() { return () => {} } },
    sessionController: {
      async create() { dispatchedSessions += 1; return { sessionId: `sess-new-${dispatchedSessions}` } },
      async prompt() { return { ok: true } },
    },
    workingDirectory: { get: () => home },
    systemPrompt: { register() { return () => {} }, section() { return () => {} } },
    tools: { register() { return () => {} } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    inject() {},
    provide() {},
    get(key) {
      if (key === 'agents') return { list: () => [], get: () => null }
      if (key === 'workspaceRegistry') return { archivedSessionIds: [] }
      return null
    },
    on(event, fn) { ctxEmitter.on(event, fn); return () => ctxEmitter.off(event, fn) },
    emit(event, payload) { ctxEmitter.emit(event, payload) },
  }
  apply(ctx)

  const ownerPeer = { principal: { kind: 'owner' }, interactions: 'answer' }
  const callRoute = async (method, pathWithQuery, body = null) => {
    const pathname = pathWithQuery.split('?')[0]
    const handler = routes.get(pathname)
    assert.ok(handler, `route ${pathname} must be registered`)
    const payload = body !== null ? Buffer.from(JSON.stringify(body)) : null
    const req = {
      method,
      url: pathWithQuery,
      headers: { 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() {
        if (payload) yield payload
      },
    }
    let statusCode = 200
    let rawBody = ''
    const res = {
      writeHead(code) { statusCode = code },
      setHeader() {},
      end(chunk) { if (chunk) rawBody += String(chunk) },
    }
    await handler(req, res, ownerPeer)
    return { statusCode, jsonBody: rawBody ? JSON.parse(rawBody) : null }
  }

  // Startup ensureReady reconciles settled chains -> persisted as superseded_done, zero zombie dispatch
  const deskRes = await callRoute('GET', '/chief-of-staff/desk?deskId=default')
  assert.equal(deskRes.statusCode, 200)
  assert.equal(dispatchedSessions, 0, 'restart must never revive or dispatch settled legacy chains')

  const chainsFile = join(home, 'fs', 'board', 'chief-of-staff', 'desks', 'default', 'chains.json')
  const persisted = JSON.parse(readFileSync(chainsFile, 'utf8'))
  assert.equal(persisted.find(c => c.chainId === 'chn_a00efc131f2b4f')?.status, 'superseded_done')
  assert.equal(persisted.find(c => c.chainId === 'chn_d4825b52d49544')?.status, 'superseded_done')
  assert.equal(persisted.find(c => c.chainId === 'chn_f6433203003148')?.status, 'active')

  // Even a task_unblocked board event for a done task never wakes settled chains
  for (const listener of boardListeners) {
    listener({ type: 'task_unblocked', payload: { taskId: 'tsk_kora_152', identifier: 'TASK-152', projectId: 'prj_general' } })
  }
  await new Promise(r => setTimeout(r, 20))
  assert.equal(dispatchedSessions, 0)

  // Resuming a settled chain is blocked with 409 chain_already_completed
  const resumeLegacy = await callRoute('POST', '/chief-of-staff/chain', {
    deskId: 'default',
    action: 'resume_chain',
    chainId: 'chn_a00efc131f2b4f',
  })
  assert.equal(resumeLegacy.statusCode, 409)
  assert.equal(resumeLegacy.jsonBody.code, 'chain_already_completed')

  // POST /chief-of-staff/chain action=clear_ended archives BOTH ended chain and its folded sibling, leaving active chain intact!
  const clearRes = await callRoute('POST', '/chief-of-staff/chain', {
    deskId: 'default',
    action: 'clear_ended',
  })
  assert.equal(clearRes.statusCode, 200)
  assert.equal(clearRes.jsonBody.ok, true)
  assert.equal(clearRes.jsonBody.archivedCount, 2)
  assert.equal(clearRes.jsonBody.desk.chains.length, 1)
  assert.equal(clearRes.jsonBody.desk.chains[0].chainId, 'chn_f6433203003148')
})

test('W1-3: rendered UI (Right Sidebar + Standalone Page + Dock) has zero tsk_/chn_/Owner explicitly, moves 8/8 ended chain to bottom collapsed drawer with zero primary resume button, and enforces 当前进展 + 待确认 1:1 parity', async () => {
  const react = createStatefulReact()
  const noop = () => null
  const primitives = {
    Button: function Button(props) { return { type: 'button', props, children: [props.children].flat(Infinity).filter(v => v != null && v !== false && v !== true) } },
    Checkbox: function Checkbox(props) { return { type: 'input', props, children: [] } },
    DisclosureRow: noop,
    InspectButton: noop,
    Input: noop,
    MarkdownText: noop,
    Menu: noop,
    Modal: noop,
    StateDot: function StateDot(props) { return { type: 'span', props, children: [] } },
    Tag: function Tag(props) { return { type: 'span', props, children: [props.children].flat(Infinity).filter(v => v != null && v !== false && v !== true) } },
    TextShimmer: noop,
    Toast: { success: noop, error: noop },
    Tooltip: noop,
    IconCheckOutlineRegular: noop,
    IconChevronDownOutlineRegular: noop,
    IconChevronRightOutlineRegular: noop,
    IconChevronUpOutlineRegular: noop,
    IconClockOutlineRegular: noop,
    IconCloseOutlineRegular: noop,
    IconCodeOutlineRegular: noop,
    IconCopyOutlineRegular: noop,
    IconEditOutlineRegular: noop,
    IconEllipsisOutlineRegular: noop,
    IconFolderOpenOutlineRegular: noop,
    IconNewChatOutlineRegular: noop,
    IconPauseOutlineRegular: noop,
    IconPinFillRegular: noop,
    IconPinOutlineRegular: noop,
    IconPlayOutlineRegular: noop,
    IconPlusOutlineRegular: noop,
    IconRightUpOutlineRegular: noop,
    IconSettingsOutlineRegular: noop,
    IconSparkleRegular: noop,
    IconTrashOutlineRegular: noop,
    IconWarningTriangleOutlineRegular: noop,
  }

  class MockEventSource {
    constructor() { this.listeners = new Map(); this.closed = false }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn) }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) }
    close() { this.closed = true }
    emit(type, data) { for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify(data) }) }
  }
  const esList = []
  const fetchCalls = []
  const mockFetch = async (url, opts) => {
    fetchCalls.push({ url, opts })
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) }
  }

  const clientPath = fileURLToPath(new URL('../lib/client.js', import.meta.url))
  const baseDir = dirname(clientPath)
  let registered = null
  const vmWindow = { __ModuleLoader__: { load: rec => { registered = rec } }, addEventListener() {}, removeEventListener() {} }
  const chunkCache = new Map()
  const sandbox = {
    window: vmWindow,
    globalThis: { fetch: mockFetch },
    EventSource: class extends MockEventSource { constructor(u) { super(u); esList.push(this) } },
    fetch: mockFetch,
    atob, btoa, TextDecoder, TextEncoder, URL, URLSearchParams, AbortController, Uint8Array, JSON, Date, Map, Set, WeakMap, Promise, Object, Array, Number, String, Boolean, Error, Math,
    setTimeout, clearTimeout,
  }
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), sandbox, { filename: clientPath })

  const loadChunkSync = spec => {
    const fileName = spec.slice(2)
    if (chunkCache.has(fileName)) return chunkCache.get(fileName)
    let chunkReg = null
    const chunkWin = { __ModuleLoader__: { load: rec => { chunkReg = rec } } }
    vm.runInNewContext(readFileSync(join(baseDir, fileName), 'utf8'), { ...sandbox, window: chunkWin }, { filename: join(baseDir, fileName) })
    const out = chunkReg.factory(reqFn)
    chunkCache.set(fileName, out)
    return out
  }
  const reqFn = id => {
    if (id === 'react') return react
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected require(${id})`)
  }
  reqFn.syncChunk = loadChunkSync
  reqFn.async = spec => Promise.resolve().then(() => loadChunkSync(spec))

  const zhDicts = new Map()
  const registeredSlots = new Map()
  const slotMeta = new Map()
  const cleanups = []
  const ctx = {
    locale: {
      register: (ns, tables) => { zhDicts.set(ns, tables); return () => {} },
      bind: ns => key => zhDicts.get(ns)?.zh?.[key] ?? key,
      getSnapshot: () => ({ active: 'zh', revision: 1 }),
      subscribe: () => () => {},
    },
    get: () => null,
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    inject() {},
    slots: {
      inject(_name, fn) { const r = fn(); if (r && typeof r[Symbol.iterator] === 'function') Array.from(r) },
      register(opts, comp) { registeredSlots.set(opts.name, comp); slotMeta.set(opts.name, opts); return () => {} },
    },
  }
  registered.factory(reqFn).apply(ctx)
  const bus = vmWindow.__DSH_COS__
  const off = bus.subscribeDesk('dsh', () => {})

  // Verify right sidebar section label is "当前进展" (not "席位态势")
  const panelSectionLabel = slotMeta.get('conversation.session.panel.section')?.label?.()
  assert.equal(panelSectionLabel, '当前进展')

  // Build real chains scenario: 1 active (TASK-160..163), 1 legacy 8/8 all-done (chn_a00efc131f2b4f), 1 halted (stopped_failed with open tasks)
  const board = makeRealBoardFixture()
  const rawChains = makeRealChainsFixture('dsh')
  const haltedChain = {
    chainId: 'chn_halted_live',
    deskId: 'dsh',
    status: 'stopped_failed',
    grantReason: 'Owner explicitly instructed halted test chain',
    createdAt: 1798788000000,
    updatedAt: 1798788050000,
    allowedTaskIds: ['tsk_ui_161', 'tsk_ui_162'],
    activeStepTaskId: 'tsk_ui_161',
    dispatchedTaskIds: { tsk_ui_161: { sessionId: 'sess-err', attempt: 1 } },
    acceptedTaskIds: {},
    stopReason: 'verification_failed',
  }
  const projectedChains = projectDeskChainsView([rawChains[0], rawChains[2], haltedChain], board, null, [])

  const deskView = {
    desk: { id: 'dsh', name: 'DSH 总控', activeSessionId: 'sess-cos-dsh', paused: false },
    inbox: [],
    unconsumedInbox: [],
    subscriptions: [],
    needsYou: { active: [], snoozed: [], counts: { total: 0, snoozed: 0 } },
    chains: projectedChains,
    buckets: {
      needsAttention: [],
      running: [],
      ready: [
        { taskId: 'tsk_r1', identifier: 'TASK-158', title: '编译与重启 Web 服务', stage: 'Review', reviewStatus: 'ready', updatedAt: Date.now() },
        { taskId: 'tsk_r2', identifier: 'TASK-159', title: 'UI/UX 全盘梳理', stage: 'Review', reviewStatus: 'ready', updatedAt: Date.now() },
      ],
      awaitingReview: [
        { taskId: 'tsk_v1', identifier: 'TASK-164', title: '边界条件核对', stage: 'Review', reviewStatus: 'verify', updatedAt: Date.now() },
      ],
      idleTasks: [],
      dueRoutines: [],
      settledDispatched: [],
    },
    retroQueue: [],
    wiki: { pages: [] },
  }

  esList[0].emit('snapshot', {
    type: 'snapshot',
    revision: 1,
    boardConnected: true,
    defaultDeskId: 'dsh',
    routerMode: 'normal',
    desks: [deskView],
  })

  // 1. Right Sidebar top bar (RadarPanelActions) & body (RadarPanelSection)
  react.clear()
  const ActionsSlot = registeredSlots.get('conversation.session.panel.section.actions')
  const actionsTree = renderTree(ActionsSlot({ sessionId: 'sess-cos-dsh' }))
  const actionsText = collectText(actionsTree).join(' ')
  assert.ok(actionsText.includes('3 待确认'), `top bar must show 3 待确认, got: ${actionsText}`)
  assert.equal(/待验收|可验收|待核实|待复核/.test(actionsText), false)

  react.clear()
  const RadarSlot = registeredSlots.get('conversation.session.panel.section')
  const radarTree = renderTree(RadarSlot({ sessionId: 'sess-cos-dsh', renderFactorySlot: () => null }))
  const radarText = collectText(radarTree).join(' ')

  // Zero raw UIDs & zero English Owner explicitly dump
  assert.equal(/\btsk_[A-Za-z0-9_-]+\b/i.test(radarText), false, `radar leaked tsk_ UID: ${radarText}`)
  assert.equal(/\bchn_[A-Za-z0-9_-]+\b/i.test(radarText), false, `radar leaked chn_ UID: ${radarText}`)
  assert.equal(radarText.includes('Owner explicitly'), false, `radar leaked English grantReason: ${radarText}`)

  // Unified 待确认 1:1 count parity (top bar 3 === below list 3) + sub-labels 结果确认 / 疑问核对
  const confirmListNodes = collectNodes(radarTree, n => n.props?.['data-cos-confirm-list'] === 'dsh')
  assert.equal(confirmListNodes.length, 1, 'must render one unified 待确认 section')
  assert.equal(confirmListNodes[0].props['data-cos-confirm-count'], '3')
  const confirmItems = collectNodes(radarTree, n => Boolean(n.props?.['data-cos-confirm-item']))
  assert.equal(confirmItems.length, 3, '待确认 list length must equal top bar count 3')
  assert.ok(radarText.includes('待确认'))
  assert.ok(radarText.includes('结果确认'))
  assert.ok(radarText.includes('疑问核对'))
  assert.equal(/待验收|可验收|待核实|待复核/.test(radarText), false, `legacy review terms must not appear: ${radarText}`)

  // Active chain shows progress bar + current step (TASK-160) + next step (TASK-161), full step timeline stays collapsed until clicked, and outline 暂停 button
  assert.ok(radarText.includes('TASK-160') && radarText.includes('TASK-161'))
  assert.equal(collectNodes(radarTree, n => String(n.props?.className || '').includes('cos-ch-step-row')).length, 0, 'full step timeline must be collapsed by default')
  const pvRows = collectNodes(radarTree, n => String(n.props?.className || '').includes('cos-ch-pv-row'))
  assert.equal(pvRows.length, 2, 'active chain default view must show current + next step only')
  const stopBtns = collectNodes(radarTree, n => n.props?.['data-chain-action'] === 'stop_chain')
  assert.equal(stopBtns.length, 1)
  assert.equal(stopBtns[0].props.variant, 'outline')

  // Clicking steps toggle on active chain expands all 4 steps
  const stepsToggle = collectNodes(radarTree, n => n.props?.['data-chain-steps-toggle'] === 'chn_f6433203003148')
  assert.equal(stepsToggle.length, 1)
  stepsToggle[0].props.onClick()
  react.reset()
  const radarStepsOpen = renderTree(RadarSlot({ sessionId: 'sess-cos-dsh', renderFactorySlot: () => null }))
  assert.equal(collectNodes(radarStepsOpen, n => String(n.props?.className || '').includes('cos-ch-step-row')).length, 4)
  // Collapse back before testing ended drawer
  collectNodes(radarStepsOpen, n => n.props?.['data-chain-steps-toggle'] === 'chn_f6433203003148')[0].props.onClick()
  react.reset()
  const radarAfterCollapse = renderTree(RadarSlot({ sessionId: 'sess-cos-dsh', renderFactorySlot: () => null }))

  // Halted chain renders compact alert strip with secondary 查看原因 toggle
  const whyBtns = collectNodes(radarAfterCollapse, n => n.props?.['data-chain-action'] === 'toggle_reason')
  assert.equal(whyBtns.length, 1)
  assert.equal(whyBtns[0].props.variant, 'outline')

  // Ended 8/8 chain is NOT in main list, sits collapsed at bottom 最近已结束（1） with zero primary resume button!
  const endedToggle = collectNodes(radarAfterCollapse, n => n.props?.['data-cos-chains-ended-toggle'] === 'dsh')
  assert.equal(endedToggle.length, 1)
  assert.ok(collectText(endedToggle[0]).join('').includes('最近已结束（1）'))
  assert.equal(collectNodes(radarAfterCollapse, n => n.props?.['data-chain-action'] === 'resume_chain').length, 0)
  assert.equal(collectNodes(radarAfterCollapse, n => n.props?.variant === 'primary' && String(n.props?.['data-chain-action'] || '')).length, 0)

  // Expand 最近已结束（1） -> shows 8/8 & readable title, zero resume_chain button, zero Owner explicitly
  endedToggle[0].props.onClick()
  react.reset()
  const radarExpanded = renderTree(RadarSlot({ sessionId: 'sess-cos-dsh', renderFactorySlot: () => null }))
  const expandedText = collectText(radarExpanded).join(' ')
  assert.ok(expandedText.includes('8/8'), `expanded ended drawer must show 8/8, got: ${expandedText}`)
  assert.equal(expandedText.includes('0/8'), false)
  assert.equal(expandedText.includes('Owner explicitly'), false)
  assert.equal(expandedText.includes('续跑链'), false)
  assert.equal(collectNodes(radarExpanded, n => n.props?.['data-chain-action'] === 'resume_chain').length, 0)

  // Clicking 清除 invokes POST /chief-of-staff/chain action=clear_ended
  const clearBtn = collectNodes(radarExpanded, n => n.props?.['data-chain-action'] === 'clear_ended')
  assert.equal(clearBtn.length, 1)
  clearBtn[0].props.onClick()
  await new Promise(r => setTimeout(r, 10))
  const clearCall = fetchCalls.find(c => c.url === '/chief-of-staff/chain')
  assert.ok(clearCall)
  assert.equal(JSON.parse(clearCall.opts.body).action, 'clear_ended')

  // 2. ComposerDock also never leaks Owner explicitly or raw chainId
  react.clear()
  const DockSlot = registeredSlots.get('conversation.input.dock')
  const dockTree = renderTree(DockSlot({ sessionId: 'sess-cos-dsh' }))
  const dockText = collectText(dockTree).join(' ')
  assert.equal(dockText.includes('Owner explicitly'), false)
  assert.equal(/chn_|tsk_/i.test(dockText), false)
  assert.ok(dockText.includes('Kora UI/UX'))

  // 3. Standalone DeskMainPage uses same shared ChainList, zero primary resume button, zero raw UIDs
  react.clear()
  bus.openDeskPanel('dsh')
  const MainSlot = registeredSlots.get('main')
  const mainTree = renderTree(MainSlot({ params: { deskId: 'dsh' } }))
  const mainText = collectText(mainTree).join(' ')
  assert.equal(/\btsk_[A-Za-z0-9_-]+\b/i.test(mainText), false)
  assert.equal(/\bchn_[A-Za-z0-9_-]+\b/i.test(mainText), false)
  assert.equal(mainText.includes('Owner explicitly'), false)
  assert.equal(collectNodes(mainTree, n => n.props?.variant === 'primary' && String(n.props?.['data-chain-action'] || '')).length, 0)

  off()
  for (const fn of cleanups) fn()
})