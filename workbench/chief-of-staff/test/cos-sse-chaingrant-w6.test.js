import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { RUN_PROGRESS_STATES } from '../../_shared/orchestration-contract.js'
import { apply } from '../lib/index.js'
import { EVENT_ROUTER_BRIDGE_KEY, TASK_BOARD_BRIDGE_KEY } from '../lib/server/parsers.js'
import { CHIEF_OF_STAFF_BRIDGE_KEY } from '../lib/server/paths.js'
import { projectDeskChainsView } from '../lib/state.js'
import { createCosStore } from '../lib/store.js'

function makeStages() {
  return [
    { id: 'stg_todo', name: 'Todo', category: 'unstarted', projectId: null },
    { id: 'stg_progress', name: 'In Progress', category: 'started', projectId: null },
    { id: 'stg_review', name: 'Review', category: 'started', projectId: null },
    { id: 'stg_waiting', name: 'Needs Me', category: 'started', projectId: null },
    { id: 'stg_done', name: 'Done', category: 'completed', projectId: null },
    { id: 'stg_cancelled', name: 'Cancelled', category: 'cancelled', projectId: null },
  ]
}

function createMockRes() {
  const ee = new EventEmitter()
  const chunks = []
  let statusCode = 0
  let headers = {}
  const res = {
    destroyed: false,
    writableEnded: false,
    headersSent: false,
    writeHead(code, hdrs = {}) {
      statusCode = code
      headers = { ...headers, ...hdrs }
      this.headersSent = true
    },
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v
    },
    write(chunk) {
      chunks.push(String(chunk))
      ee.emit('chunk', String(chunk))
      return true
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(String(chunk))
      this.writableEnded = true
      this.destroyed = true
      ee.emit('close')
    },
    on(ev, fn) { ee.on(ev, fn) },
    off(ev, fn) { ee.off(ev, fn) },
    close() {
      this.destroyed = true
      this.writableEnded = true
      ee.emit('close')
    },
    get statusCode() { return statusCode },
    get headers() { return headers },
    get rawText() { return chunks.join('') },
    get jsonBody() { return JSON.parse(chunks.join('') || '{}') },
    get sseEvents() {
      const blocks = chunks.join('').split('\n\n')
      const out = []
      for (const block of blocks) {
        const lines = block.split('\n').filter(Boolean)
        let event = 'message'
        let dataLine = ''
        for (const line of lines) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim()
        }
        if (dataLine) {
          try { out.push({ event, data: JSON.parse(dataLine) }) } catch {}
        }
      }
      return out
    },
  }
  return res
}

function makeReq(method, url, body = null) {
  const ee = new EventEmitter()
  const raw = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null
  const req = Object.assign(ee, {
    method,
    url,
    headers: body !== null ? { 'content-type': 'application/json' } : {},
    async *[Symbol.asyncIterator]() {
      if (raw) yield raw
    },
  })
  return req
}

async function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true
    await new Promise(r => setTimeout(r, 15))
  }
  return false
}

async function createSseHarness(t) {
  const home = await mkdtemp(join(tmpdir(), 'cos-w6-home-'))
  const savedHome = process.env.DSH_HOME
  const savedTb = globalThis[TASK_BOARD_BRIDGE_KEY]
  const savedEr = globalThis[EVENT_ROUTER_BRIDGE_KEY]
  process.env.DSH_HOME = home
  const cleanups = []
  t.after(async () => {
    for (const fn of cleanups.toReversed()) {
      if (typeof fn === 'function') await fn()
    }
    if (savedHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedHome
    if (savedTb === undefined) delete globalThis[TASK_BOARD_BRIDGE_KEY]
    else globalThis[TASK_BOARD_BRIDGE_KEY] = savedTb
    if (savedEr === undefined) delete globalThis[EVENT_ROUTER_BRIDGE_KEY]
    else globalThis[EVENT_ROUTER_BRIDGE_KEY] = savedEr
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  const store = createCosStore({ dshHome: home })
  const reg = await store.initialize()
  await store.updateRegistry({
    desks: [
      { ...reg.desks[0], activeSessionId: 'cos-sess-default' },
      {
        id: 'alpha',
        name: 'Alpha Desk',
        scope: 'projects',
        projectIds: ['prj_alpha'],
        defaultProjectId: 'prj_alpha',
        activeSessionId: 'cos-sess-alpha',
        color: '#10b981',
      },
    ],
  })

  const tasksDir = join(home, 'fs', 'board', 'tasks')
  await mkdir(tasksDir, { recursive: true })
  const stages = makeStages()
  const boardProjects = [
    { id: 'prj_general', key: 'TASK', name: 'General', cwd: home },
    { id: 'prj_alpha', key: 'ALP', name: 'Alpha', cwd: home },
  ]
  const boardTasks = [
    { id: 'tsk_a1', identifier: 'ALP-1', title: 'Alpha Step 1', projectId: 'prj_alpha', statusId: 'stg_done', rev: 1, sessionIds: ['wrk-a1'] },
    { id: 'tsk_a2', identifier: 'ALP-2', title: 'Alpha Step 2', projectId: 'prj_alpha', statusId: 'stg_progress', rev: 1, sessionIds: ['wrk-a2'] },
    { id: 'tsk_a3', identifier: 'ALP-3', title: 'Alpha Step 3', projectId: 'prj_alpha', statusId: 'stg_todo', rev: 1, sessionIds: [] },
    { id: 'tsk_d1', identifier: 'TASK-1', title: 'Default Task', projectId: 'prj_general', statusId: 'stg_todo', rev: 1, sessionIds: [] },
  ]
  for (const tk of boardTasks) {
    await writeFile(join(tasksDir, `${tk.identifier}.md`), `---\nrev: 1\nuid: ${tk.id}\nid: ${tk.identifier}\ntitle: "${tk.title}"\n---\n\n${tk.title}\n`, 'utf8')
  }

  let runtimeSessions = {
    'wrk-a2': { state: 'running', updatedAt: Date.now() },
  }
  let routerMode = 'normal'
  const boardListeners = new Set()

  globalThis[TASK_BOARD_BRIDGE_KEY] = {
    version: 1,
    getState: async () => ({ projects: boardProjects, stages, tasks: boardTasks, routines: [] }),
    getRuntimeSnapshot: async () => ({ rev: 1, sessions: runtimeSessions, idleTasks: [], dueRoutines: [] }),
    onEvent: fn => { boardListeners.add(fn); return () => boardListeners.delete(fn) },
  }
  globalThis[EVENT_ROUTER_BRIDGE_KEY] = {
    version: 1,
    getState: async () => ({ mode: routerMode }),
  }

  const routes = new Map()
  const ctxEmitter = new EventEmitter()
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    webServer: {
      register(def) {
        routes.set(def.path, def.handler)
        return () => routes.delete(def.path)
      },
    },
    connection: { register() { return () => {} } },
    sessionController: {
      async create() { return { sessionId: `sess-new-${Date.now()}` } },
      async prompt() { return { ok: true } },
    },
    workingDirectory: { get: () => home },
    systemPrompt: { register() { return () => {} }, section() { return () => {} } },
    tools: { register() { return () => {} } },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    inject() {},
    provide() {},
    get(key) {
      if (key === 'agents') return { list: () => [], get: () => null }
      if (key === 'workspaceRegistry') return { archivedSessionIds: [] }
      return null
    },
    on(event, fn) {
      ctxEmitter.on(event, fn)
      return () => ctxEmitter.off(event, fn)
    },
    emit(event, payload) {
      ctxEmitter.emit(event, payload)
    },
  }

  apply(ctx)
  const ownerPeer = { principal: { kind: 'owner' }, interactions: 'answer' }
  const callRoute = async (method, pathWithQuery, body = null) => {
    const pathname = pathWithQuery.split('?')[0]
    const handler = routes.get(pathname)
    assert.ok(handler, `route ${pathname} must be registered`)
    const req = makeReq(method, pathWithQuery, body)
    const res = createMockRes()
    await handler(req, res, ownerPeer)
    return res
  }

  return {
    home,
    routes,
    callRoute,
    ownerPeer,
    ctxEmitter,
    setRouterMode: m => {
      routerMode = m
      ctxEmitter.emit('event-router/mode-changed', { mode: m })
    },
    setRuntimeSessions: next => { runtimeSessions = next },
  }
}

test('W6 (a+c): GET /chief-of-staff/events?deskId=... streams incremental SSE patches, isolates desks, and projects live DeskView.chains', async t => {
  const h = await createSseHarness(t)

  // Seed an active 3-step ChainGrant on alpha via on-disk store before opening SSE
  const alphaStore = createCosStore({ dshHome: h.home })
  await alphaStore.upsertChain('alpha', {
    chainId: 'chn_w6_live',
    deskId: 'alpha',
    status: 'active',
    authorizedBy: 'owner',
    grantReason: 'Kora W6 E2E Chain',
    maxGrantTier: 'edit_verify',
    workspaceStrategy: 'local_direct',
    allowedTaskIds: ['tsk_a1', 'tsk_a2', 'tsk_a3'],
    activeStepTaskId: 'tsk_a2',
    dispatchedTaskIds: {
      tsk_a1: { dispatchId: 'dsp_1', sessionId: 'wrk-a1', identifier: 'ALP-1', attempt: 1 },
      tsk_a2: { dispatchId: 'dsp_2', sessionId: 'wrk-a2', identifier: 'ALP-2', attempt: 1 },
    },
    acceptedTaskIds: {
      tsk_a1: { acceptedAt: Date.now() - 5000, sessionId: 'wrk-a1', identifier: 'ALP-1', summary: 'Step 1 ok', checksPassed: 2, checksTotal: 2 },
    },
  })

  // Open filtered SSE streams for default, alpha, and global
  const sseDefault = createMockRes()
  const sseAlpha = createMockRes()
  const sseGlobal = createMockRes()
  const eventsHandler = h.routes.get('/chief-of-staff/events')
  assert.ok(eventsHandler, 'GET /chief-of-staff/events must be registered')

  await eventsHandler(makeReq('GET', '/chief-of-staff/events?deskId=default'), sseDefault, h.ownerPeer)
  await eventsHandler(makeReq('GET', '/chief-of-staff/events?deskId=alpha'), sseAlpha, h.ownerPeer)
  await eventsHandler(makeReq('GET', '/chief-of-staff/events'), sseGlobal, h.ownerPeer)

  assert.equal(sseDefault.statusCode, 200)
  assert.match(String(sseDefault.headers['content-type']), /text\/event-stream/)
  assert.ok(sseDefault.rawText.includes('retry: 2000'))

  assert.equal(sseAlpha.sseEvents.length, 1)
  assert.equal(sseAlpha.sseEvents[0].event, 'snapshot')
  assert.equal(sseAlpha.sseEvents[0].data.deskId, 'alpha')
  assert.equal(sseAlpha.sseEvents[0].data.routerMode, 'normal')

  // Verify DeskView.chains canonical RunProgress shape
  const initChains = sseAlpha.sseEvents[0].data.desk.chains
  assert.equal(initChains.length, 1)
  const ch = initChains[0]
  assert.equal(ch.chainId, 'chn_w6_live')
  assert.equal(ch.runProgress, 'running')
  assert.ok(RUN_PROGRESS_STATES.includes(ch.runProgress))
  assert.equal(ch.totalSteps, 3)
  assert.equal(ch.completedSteps, 1)
  assert.equal(ch.currentStepIndex, 2)
  assert.equal(ch.progressPct, 33)
  assert.deepEqual(ch.steps.map(s => s.runProgress), ['done', 'running', 'queued'])
  assert.equal(ch.controls.canStop, true)
  assert.equal(ch.controls.canResume, false)
  assert.equal(ch.controls.resumeFromTaskId, 'tsk_a2')

  // Stop chain via POST /chief-of-staff/chain -> mutates ONLY alpha
  const defaultBeforeEvents = sseDefault.sseEvents.length
  const stopRes = await h.callRoute('POST', '/chief-of-staff/chain', {
    deskId: 'alpha',
    action: 'stop_chain',
    chainId: 'chn_w6_live',
    reason: 'owner_clicked_stop',
  })
  assert.equal(stopRes.statusCode, 200)
  assert.equal(stopRes.jsonBody.ok, true)
  assert.equal(stopRes.jsonBody.desk.chains[0].runProgress, 'cancelled')
  assert.equal(stopRes.jsonBody.desk.chains[0].controls.canStop, false)
  assert.equal(stopRes.jsonBody.desk.chains[0].controls.canResume, true)
  assert.equal(stopRes.jsonBody.desk.chains[0].controls.resumeFromTaskId, 'tsk_a2')

  // Wait for incremental SSE patch flush
  const gotAlphaPatch = await waitFor(() => sseAlpha.sseEvents.some(e => e.event === 'patch'))
  assert.equal(gotAlphaPatch, true, 'alpha SSE stream must receive incremental desk_patch')
  const alphaPatch = sseAlpha.sseEvents.findLast(e => e.event === 'patch')
  assert.equal(alphaPatch.data.type, 'desk_patch')
  assert.equal(alphaPatch.data.deskId, 'alpha')
  assert.equal(alphaPatch.data.desk.chains[0].runProgress, 'cancelled')
  assert.equal(alphaPatch.data.desk.chains[0].controls.canResume, true)

  const gotGlobalPatch = await waitFor(() => sseGlobal.sseEvents.some(e => e.event === 'patch'))
  assert.equal(gotGlobalPatch, true, 'global SSE stream must receive desk_patch')
  const globalPatch = sseGlobal.sseEvents.findLast(e => e.event === 'patch')
  assert.deepEqual(globalPatch.data.deskIds, ['alpha'])
  assert.ok(globalPatch.data.desks.alpha)
  assert.equal(globalPatch.data.desks.default, undefined, 'untouched default desk must not be included in alpha patch')

  // Strict per-desk isolation: default stream must NOT receive alpha patch!
  assert.equal(sseDefault.sseEvents.length, defaultBeforeEvents, 'default SSE stream must not receive patches for alpha changes')

  // Event-router mode change pushes router_mode to all SSE clients without polling /event-router/state
  h.setRouterMode('quiet')
  const gotRouterMode = await waitFor(() =>
    sseDefault.sseEvents.some(e => e.event === 'router_mode' && e.data.routerMode === 'quiet')
    && sseAlpha.sseEvents.some(e => e.event === 'router_mode' && e.data.routerMode === 'quiet'),
  )
  assert.equal(gotRouterMode, true, 'all SSE streams must receive live event-router mode updates')

  // Summary endpoint works cleanly without full wiki payload
  const summaryRes = await h.callRoute('GET', '/chief-of-staff/state?summary=1')
  assert.equal(summaryRes.statusCode, 200)
  assert.equal(summaryRes.jsonBody.ok, true)
  assert.equal(summaryRes.jsonBody.routerMode, 'quiet')
  assert.ok(Array.isArray(summaryRes.jsonBody.desks))

  sseDefault.close()
  sseAlpha.close()
  sseGlobal.close()
})

test('W6 (c): single Desk mutation does not trigger rebuild of untouched Desks', async t => {
  const h = await createSseHarness(t)

  // Warm cache for both desks
  const full1 = await h.callRoute('GET', '/chief-of-staff/state')
  assert.equal(full1.statusCode, 200)
  const defaultView1 = full1.jsonBody.desks.find(v => v.desk.id === 'default')
  const alphaView1 = full1.jsonBody.desks.find(v => v.desk.id === 'alpha')
  assert.ok(defaultView1 && alphaView1)

  const bridge = globalThis[CHIEF_OF_STAFF_BRIDGE_KEY]
  const beforeCounts = bridge.getProjectionMetrics().rebuildCounts
  assert.equal(beforeCounts.default, 1)
  assert.equal(beforeCounts.alpha, 1)

  // Mutate ONLY alpha settings via POST /chief-of-staff/settings
  const mutRes = await h.callRoute('POST', '/chief-of-staff/settings', {
    deskId: 'alpha',
    autoWakePolicy: 'active_relay',
  })
  assert.equal(mutRes.statusCode, 200)

  // Fetch full state again -> ONLY alpha is rebuilt; default hits per-desk cache (0 extra rebuilds!)
  const full2 = await h.callRoute('GET', '/chief-of-staff/state')
  assert.equal(full2.statusCode, 200)
  const defaultView2 = full2.jsonBody.desks.find(v => v.desk.id === 'default')
  const alphaView2 = full2.jsonBody.desks.find(v => v.desk.id === 'alpha')
  assert.deepEqual(defaultView2, defaultView1)
  assert.equal(alphaView2.desk.autoWakePolicy, 'active_relay')

  const afterCounts = bridge.getProjectionMetrics().rebuildCounts
  assert.equal(afterCounts.default, beforeCounts.default, 'untouched default desk must NOT be rebuilt when only alpha changed')
  assert.equal(afterCounts.alpha, beforeCounts.alpha + 1, 'mutated alpha desk must be rebuilt exactly once')

  // Verify on-demand single-desk detail endpoint only computes requested desk (cache hit = 0 rebuilds)
  const alphaDetail = await h.callRoute('GET', '/chief-of-staff/desk?deskId=alpha')
  assert.equal(alphaDetail.statusCode, 200)
  assert.equal(alphaDetail.jsonBody.deskId, 'alpha')
  assert.equal(alphaDetail.jsonBody.desk.desk.autoWakePolicy, 'active_relay')
  assert.equal(bridge.getProjectionMetrics().rebuildCounts.default, beforeCounts.default)
})

test('W6 (b): CoS client source & built bundles contain zero 10s/30s setInterval polling, zero /event-router/state polling, and zero dsh:cos broadcasts', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const clientFiles = [
    'src/client.js',
    'src/client.page.js',
    'src/client.chat.js',
    'src/client.evidence.js',
    'lib/client.js',
    'lib/client.page.js',
    'lib/client.chat.js',
    'lib/client.evidence.js',
  ]
  for (const rel of clientFiles) {
    const content = readFileSync(join(root, rel), 'utf8')
    assert.equal(/\bsetInterval\s*\(/.test(content), false, `${rel} must not contain setInterval polling`)
    assert.equal(/event-router\/state/.test(content), false, `${rel} must not poll /event-router/state`)
    assert.equal(/new\s+CustomEvent\s*\(\s*['"]dsh:cos['"]\s*\)/.test(content), false, `${rel} must not broadcast global CustomEvent('dsh:cos')`)
  }
  const srcClient = readFileSync(join(root, 'src/client.js'), 'utf8')
  assert.ok(srcClient.includes('/chief-of-staff/events'), 'src/client.js must subscribe to /chief-of-staff/events via EventSource')
  assert.ok(srcClient.includes('subscribeDesk'), 'src/client.js must expose fine-grained per-desk subscription')
})

test('W6 (client runtime): EventSource incremental patches keep untouched desk refs stable, isolate subscribeDesk, and render ChainGrant progress + controls', async () => {
  const noop = () => null
  const primitives = {
    Button: function Button(props) { return props },
    Checkbox: function Checkbox(props) { return props },
    DisclosureRow: noop,
    InspectButton: noop,
    Input: noop,
    MarkdownText: noop,
    Menu: noop,
    Modal: noop,
    StateDot: function StateDot(props) { return props },
    Tag: function Tag(props) { return props },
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
  const reactStub = {
    Fragment: Symbol('Fragment'),
    memo: fn => fn,
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const off = subscribe(() => {})
      if (typeof off === 'function') off()
      return getSnapshot()
    },
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useMemo: fn => fn(),
    useRef: current => ({ current }),
    useEffect: fn => { try { fn() } catch {} },
    useCallback: fn => fn,
  }

  const esInstances = []
  class MockEventSource {
    constructor(url) {
      this.url = url
      this.closed = false
      this.listeners = new Map()
      esInstances.push(this)
    }
    addEventListener(type, fn) {
      let list = this.listeners.get(type)
      if (!list) { list = []; this.listeners.set(type, list) }
      list.push(fn)
    }
    emit(type, payload) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn({ data: JSON.stringify(payload) })
      }
    }
    close() { this.closed = true }
  }

  const fetchCalls = []
  const mockFetch = async (url, opts) => {
    fetchCalls.push({ url, opts })
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ ok: true }),
    }
  }

  const clientPath = fileURLToPath(new URL('../lib/client.js', import.meta.url))
  const baseDir = dirname(clientPath)
  let registered = null
  const vmWindow = {
    __ModuleLoader__: { load: rec => { registered = rec } },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { throw new Error('Global CustomEvent(dsh:cos) must not be dispatched') },
  }
  const chunkCache = new Map()
  const sandbox = {
    window: vmWindow,
    globalThis: { fetch: mockFetch },
    EventSource: MockEventSource,
    fetch: mockFetch,
    atob, btoa, TextDecoder, TextEncoder, URL, URLSearchParams, AbortController, Uint8Array, JSON, Date, Map, Set, WeakMap, Promise, Object, Array, Number, String, Boolean, Error, Math,
    setTimeout, clearTimeout,
  }
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), sandbox, { filename: clientPath })
  assert.ok(registered)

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
    if (id === 'react') return reactStub
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected require(${id})`)
  }
  reqFn.syncChunk = loadChunkSync
  reqFn.async = spec => Promise.resolve().then(() => loadChunkSync(spec))

  const plugin = registered.factory(reqFn)
  const cleanups = []
  const registeredSlots = new Map()
  const dicts = new Map()
  const ctx = {
    locale: {
      register: (ns, tables) => { dicts.set(ns, tables); return () => {} },
      bind: ns => key => dicts.get(ns)?.en?.[key] ?? key,
      getSnapshot: () => ({ active: 'en', revision: 1 }),
      subscribe: () => () => {},
    },
    get: () => null,
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') cleanups.push(d)
    },
    inject() {},
    slots: {
      inject(_name, fn) {
        const res = fn()
        if (res && typeof res[Symbol.iterator] === 'function') Array.from(res)
      },
      register(opts, comp) {
        registeredSlots.set(opts.name, comp)
        return () => {}
      },
    },
  }
  plugin.apply(ctx)

  const bus = vmWindow.__DSH_COS__
  assert.ok(bus && typeof bus.subscribeDesk === 'function')

  let defaultNotifies = 0
  let alphaNotifies = 0
  const offDefault = bus.subscribeDesk('default', () => { defaultNotifies += 1 })
  const offAlpha = bus.subscribeDesk('alpha', () => { alphaNotifies += 1 })

  assert.equal(esInstances.length, 1, 'must open unified EventSource on subscribe')
  assert.equal(esInstances[0].url, '/chief-of-staff/events')

  const makeDeskView = (id, chains = []) => ({
    desk: { id, name: id, color: '#6366f1', scope: 'all', paused: false, activeSessionId: `sess-${id}` },
    buckets: { needsAttention: [], running: [], ready: [], idleTasks: [], dueRoutines: [], settledDispatched: [] },
    inbox: [],
    unconsumedInbox: [],
    ownerAlertCount: 0,
    retroQueue: [],
    wiki: { root: '', path: 'index.md', rev: '', pages: [], preview: '' },
    chains,
  })

  esInstances[0].emit('snapshot', {
    type: 'snapshot',
    revision: 1,
    boardConnected: true,
    defaultDeskId: 'default',
    routerMode: 'normal',
    desks: [makeDeskView('default'), makeDeskView('alpha')],
  })
  assert.equal(defaultNotifies, 1)
  assert.equal(alphaNotifies, 1)

  const chainView = projectDeskChainsView([{
    chainId: 'chn_ui_1',
    deskId: 'alpha',
    status: 'active',
    grantReason: 'UI Chain',
    allowedTaskIds: ['t1', 't2'],
    activeStepTaskId: 't2',
    acceptedTaskIds: { t1: { acceptedAt: Date.now(), identifier: 'ALP-1' } },
    dispatchedTaskIds: { t2: { sessionId: 's2', identifier: 'ALP-2', attempt: 1 } },
  }], null, { sessions: { s2: { state: 'running' } } }, [])

  // Patch ONLY alpha -> default subscriber must NOT fire
  esInstances[0].emit('patch', {
    type: 'desk_patch',
    revision: 2,
    deskIds: ['alpha'],
    desks: { alpha: makeDeskView('alpha', chainView) },
    summary: { totalOwnerAlertCount: 0, routerMode: 'normal' },
  })
  assert.equal(defaultNotifies, 1, 'default desk subscriber must not fire on alpha-only patch')
  assert.equal(alphaNotifies, 2, 'alpha desk subscriber must fire on alpha patch')

  // Render right sidebar RadarPanelSection for alpha -> must render live ChainGrant progressbar and stop_chain button
  const collectNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) { for (const x of node) collectNodes(x, pred, out); return out }
    if (typeof node.type === 'function') {
      const rendered = node.type({ ...(node.props || {}), children: node.children })
      if (rendered && rendered !== node.props) collectNodes(rendered, pred, out)
    }
    if (pred(node)) out.push(node)
    if (Array.isArray(node.children)) {
      for (const ch of node.children) collectNodes(ch, pred, out)
    }
    return out
  }

  const RadarSlot = registeredSlots.get('conversation.session.panel.section')
  assert.ok(RadarSlot, 'RadarPanelSection slot must be registered')
  const radarTree = RadarSlot({ sessionId: 'sess-alpha', renderFactorySlot: () => null })
  const bars = collectNodes(radarTree, n => n.props?.role === 'progressbar')
  assert.equal(bars.length, 1, 'right sidebar must render ChainGrant progressbar')
  assert.equal(bars[0].props['aria-valuenow'], 50)
  const stopBtns = collectNodes(radarTree, n => n.props?.['data-chain-action'] === 'stop_chain')
  assert.equal(stopBtns.length, 1, 'right sidebar must render one-click stop_chain button')

  // Click stop_chain button -> must invoke POST /chief-of-staff/chain
  stopBtns[0].props.onClick()
  await new Promise(r => setTimeout(r, 10))
  const chainCallsAfterStop = fetchCalls.filter(c => c.url === '/chief-of-staff/chain')
  assert.equal(chainCallsAfterStop.length, 1)
  const sentBody = JSON.parse(chainCallsAfterStop[0].opts.body)
  assert.equal(sentBody.deskId, 'alpha')
  assert.equal(sentBody.action, 'stop_chain')
  assert.equal(sentBody.chainId, 'chn_ui_1')

  // Patch alpha chain to stopped_cancelled -> Main Page renders progressbar + one-click resume_chain button
  const stoppedChainView = projectDeskChainsView([{
    chainId: 'chn_ui_1',
    deskId: 'alpha',
    status: 'stopped_cancelled',
    grantReason: 'UI Chain',
    allowedTaskIds: ['t1', 't2'],
    activeStepTaskId: null,
    acceptedTaskIds: { t1: { acceptedAt: Date.now(), identifier: 'ALP-1' } },
    dispatchedTaskIds: { t2: { sessionId: 's2', identifier: 'ALP-2', attempt: 1 } },
    stopReason: 'owner_stopped',
  }], null, null, [])
  esInstances[0].emit('patch', {
    type: 'desk_patch',
    revision: 3,
    deskIds: ['alpha'],
    desks: { alpha: makeDeskView('alpha', stoppedChainView) },
    summary: { totalOwnerAlertCount: 0, routerMode: 'quiet' },
  })

  bus.openDeskPanel('alpha')
  const MainSlot = registeredSlots.get('main')
  assert.ok(MainSlot, 'main DeskMainPage slot must be registered')
  const mainTree = MainSlot({ params: { deskId: 'alpha' } })
  const mainBars = collectNodes(mainTree, n => n.props?.role === 'progressbar')
  assert.equal(mainBars.length, 1, 'main page must render ChainGrant progressbar')
  assert.equal(mainBars[0].props['aria-valuenow'], 50)
  const resumeBtns = collectNodes(mainTree, n => n.props?.['data-chain-action'] === 'resume_chain')
  assert.equal(resumeBtns.length, 1, 'main page must render one-click resume_chain button when stopped')
  resumeBtns[0].props.onClick()
  await new Promise(r => setTimeout(r, 10))
  const chainCallsAfterResume = fetchCalls.filter(c => c.url === '/chief-of-staff/chain')
  assert.equal(chainCallsAfterResume.length, 2)
  const resumeBody = JSON.parse(chainCallsAfterResume[1].opts.body)
  assert.equal(resumeBody.deskId, 'alpha')
  assert.equal(resumeBody.action, 'resume_chain')
  assert.equal(resumeBody.chainId, 'chn_ui_1')
  assert.equal(resumeBody.fromTaskId, 't2')
  assert.equal(fetchCalls.filter(c => c.url.includes('/chief-of-staff/state') || c.url.includes('event-router/state')).length, 0, 'zero full-state or event-router polling fetches')

  // Cleanup closes SSE cleanly
  offDefault()
  offAlpha()
  assert.equal(esInstances[0].closed, true)
  for (const fn of cleanups) fn()
})
