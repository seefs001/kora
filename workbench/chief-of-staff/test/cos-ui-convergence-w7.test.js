import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { loadClient } from '../../_test-utils/load-client.js'

function loadClientInSandbox(file, modules, extraGlobals = {}) {
  let registered
  const baseDir = dirname(file)
  const chunkCache = new Map()
  const win = {
    __ModuleLoader__: { load: record => { registered = record } },
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 800,
    ...(extraGlobals.window || {}),
  }
  const sandbox = {
    ...extraGlobals,
    window: win,
    globalThis: null,
    atob, btoa, TextDecoder, TextEncoder, URL, URLSearchParams, AbortController, Uint8Array, JSON, Date,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    cancelAnimationFrame: id => clearTimeout(id),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(readFileSync(file, 'utf8'), sandbox, { filename: file })
  const loadChunkSync = spec => {
    const fileName = spec.slice(2)
    if (chunkCache.has(fileName)) return chunkCache.get(fileName)
    let chunkReg
    const prevLoad = win.__ModuleLoader__.load
    win.__ModuleLoader__.load = record => { chunkReg = record }
    vm.runInNewContext(readFileSync(join(baseDir, fileName), 'utf8'), sandbox, { filename: join(baseDir, fileName) })
    win.__ModuleLoader__.load = prevLoad
    const exports = chunkReg.factory(require)
    chunkCache.set(fileName, exports)
    return exports
  }
  const require = id => {
    if (id in modules) return modules[id]
    throw new Error(`unexpected require(${id})`)
  }
  require.syncChunk = loadChunkSync
  require.async = spec => Promise.resolve().then(() => loadChunkSync(spec))
  return { id: registered.id, plugin: registered.factory(require), sandbox }
}

const noop = () => null
const primitives = {
  Button: function Button(props) { return props },
  Checkbox: function Checkbox(props) { return props },
  DisclosureRow: noop,
  HoverCard: noop,
  HoverCardGroup: noop,
  InspectButton: noop,
  Input: noop,
  MarkdownText: noop,
  Menu: noop,
  MenuSurface: function MenuSurface(props) { return { type: 'div', props: {}, children: props.children } },
  Modal: noop,
  StateDot: function StateDot(props) { return props },
  Tag: function Tag(props) { return props },
  TextShimmer: noop,
  Toast: { success: noop, error: noop },
  Tooltip: function Tooltip(props) { return { type: 'div', props: {}, children: props.children } },
  isBehindModal: () => false,
  IconAlarmClockOutlineRegular: noop,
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
  IconNewChatOutlineRegular: noop,
  IconPauseOutlineRegular: noop,
  IconPlayOutlineRegular: noop,
  IconPlusOutlineRegular: noop,
  IconRightUpOutlineRegular: noop,
  IconSparkleRegular: noop,
  IconTrashOutlineRegular: noop,
  IconWarningTriangleOutlineRegular: noop,
}

function createStatefulReact() {
  const hookStates = new Map()
  let activeComp = 'root'
  let hookIdx = 0
  const pendingEffects = []
  const react = {
    Fragment: Symbol('Fragment'),
    memo: fn => fn,
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const off = subscribe(() => {})
      if (typeof off === 'function') off()
      return getSnapshot()
    },
    useState: init => {
      const key = `${activeComp}:${hookIdx++}`
      if (!hookStates.has(key)) hookStates.set(key, typeof init === 'function' ? init() : init)
      const setter = next => {
        const cur = hookStates.get(key)
        hookStates.set(key, typeof next === 'function' ? next(cur) : next)
      }
      return [hookStates.get(key), setter]
    },
    useMemo: (fn, deps) => {
      const key = `${activeComp}:memo:${hookIdx++}`
      const prev = hookStates.get(key)
      const same = prev && Array.isArray(deps) && Array.isArray(prev.deps)
        && deps.length === prev.deps.length && deps.every((v, i) => Object.is(v, prev.deps[i]))
      if (same) return prev.value
      const value = fn()
      hookStates.set(key, { deps, value })
      return value
    },
    useRef: current => {
      const key = `${activeComp}:ref:${hookIdx++}`
      if (!hookStates.has(key)) hookStates.set(key, { current })
      return hookStates.get(key)
    },
    useEffect: (fn, deps) => {
      const key = `${activeComp}:eff:${hookIdx++}`
      const prev = hookStates.get(key)
      const same = prev && Array.isArray(deps) && Array.isArray(prev.deps)
        && deps.length === prev.deps.length && deps.every((v, i) => Object.is(v, prev.deps[i]))
      if (!same) {
        hookStates.set(key, { deps })
        pendingEffects.push(fn)
      }
    },
    useLayoutEffect: () => {},
    useCallback: fn => {
      hookIdx++
      return fn
    },
    useId: () => `id-${hookIdx++}`,
  }
  const renderTree = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 40) return node
    if (Array.isArray(node)) return node.map(c => renderTree(c, depth + 1))
    if (
      typeof node.type === 'function'
      && node.type !== primitives.Button
      && node.type !== primitives.Checkbox
      && node.type !== primitives.StateDot
      && node.type !== primitives.Tag
    ) {
      activeComp = `${node.type.name || 'anon'}:${depth}:${node.props?.key ?? ''}`
      hookIdx = 0
      const out = node.type({ ...(node.props || {}), children: node.children })
      return renderTree(out, depth + 1)
    }
    return { ...node, children: (node.children ?? []).map(c => renderTree(c, depth + 1)) }
  }
  return { react, renderTree, pendingEffects }
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const c of node) collectNodes(c, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  for (const c of node.children ?? []) collectNodes(c, pred, out)
  return out
}

function collectText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(collectText).join(' ')
  return (node.children ?? []).map(collectText).join(' ')
}

function createLocaleStub() {
  const dicts = new Map()
  return {
    register(ns, tables) {
      dicts.set(ns, tables)
      return () => {}
    },
    bind(ns) {
      return key => dicts.get(ns)?.en?.[key] ?? key
    },
    getSnapshot: () => ({ active: 'en', revision: 1 }),
    subscribe: () => () => {},
  }
}

test('W7-1: client.chat.js line & bundle budgets, extracted copy chunk, and cross-plugin DOM/legacy hygiene', () => {
  const chatSrcPath = fileURLToPath(new URL('../src/client.chat.js', import.meta.url))
  const chatCopyPath = fileURLToPath(new URL('../src/client.chat-copy.js', import.meta.url))
  const chatBlocksPath = fileURLToPath(new URL('../src/client.chat-blocks.js', import.meta.url))
  const chatLibPath = fileURLToPath(new URL('../lib/client.chat.js', import.meta.url))
  const erNoticeSrcPath = fileURLToPath(new URL('../../event-router/src/client.notice.js', import.meta.url))
  const erNoticeLibPath = fileURLToPath(new URL('../../event-router/lib/client.notice.js', import.meta.url))
  const tbClientSrcPath = fileURLToPath(new URL('../../task-board/src/client.js', import.meta.url))

  assert.equal(existsSync(chatCopyPath), true, 'client.chat-copy.js must exist')
  assert.equal(existsSync(chatBlocksPath), true, 'client.chat-blocks.js must exist')

  const chatSrc = readFileSync(chatSrcPath, 'utf8')
  const chatLines = chatSrc.split('\n').length
  assert.ok(chatLines <= 3500, `src/client.chat.js must be <= 3500 lines, got ${chatLines}`)

  const chatLibBytes = statSync(chatLibPath).size
  assert.ok(chatLibBytes <= 150 * 1024, `lib/client.chat.js must be <= 150 KiB (153600 B), got ${chatLibBytes} B`)

  const copySrc = readFileSync(chatCopyPath, 'utf8')
  assert.ok(copySrc.includes('CHAT_COPY'), 'client.chat-copy.js must export CHAT_COPY')
  assert.equal(chatSrc.includes('BOARD_MUTATING_ACTIONS'), false, 'deprecated BOARD_MUTATING_ACTIONS whitelist removed')

  const erNoticeSrc = readFileSync(erNoticeSrcPath, 'utf8')
  const erNoticeLib = readFileSync(erNoticeLibPath, 'utf8')
  assert.equal(/querySelectorAll|querySelector\b/.test(erNoticeSrc), false, 'event-router/src/client.notice.js must not use DOM querySelectorAll/querySelector avoidance hacks')
  assert.equal(/querySelectorAll|querySelector\b/.test(erNoticeLib), false, 'event-router/lib/client.notice.js must not contain DOM querySelectorAll/querySelector hacks')

  const tbClientSrc = readFileSync(tbClientSrcPath, 'utf8')
  assert.equal(tbClientSrc.includes("'dsh:cos'"), false, 'task-board/src/client.js must not rely on removed dsh:cos event')
})

test('W7-2: unified DecisionItem leaves irreversible items unchecked by default with explicit boundary warning', async () => {
  const { react, renderTree, pendingEffects } = createStatefulReact()
  const chatPath = fileURLToPath(new URL('../lib/client.chat.js', import.meta.url))
  const { plugin: chatMod } = loadClient(chatPath, {
    react,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  })
  assert.equal(typeof chatMod.isDecisionItemIrreversible, 'function')
  assert.equal(typeof chatMod.normalizeDecisionItem, 'function')

  // Domain model contract checks
  assert.equal(chatMod.isDecisionItemIrreversible({ op: 'dispatch', grantTier: 'edit_verify' }), false)
  assert.equal(chatMod.isDecisionItemIrreversible({ op: 'dispatch', grantTier: 'edit_commit_push' }), true)
  assert.equal(chatMod.isDecisionItemIrreversible({ op: 'dispatch', irreversible: true }), true)
  assert.equal(chatMod.isDecisionItemIrreversible({ op: 'pr_merge' }), true)
  assert.equal(chatMod.isDecisionItemIrreversible({ kind: 'grant_request', grant: { grantTier: 'edit_commit' } }), true)
  const normNy = chatMod.normalizeDecisionItem({ id: 'ny-1', kind: 'pr_action', title: 'Merge PR #42' }, 'needs_you')
  assert.equal(normNy.irreversible, true)
  assert.equal(normNy.defaultChecked, false)

  const locale = createLocaleStub()
  const desk = { id: 'dsh', name: 'DSH 总控', dispatchDefaults: { useWorktree: true } }
  const snap = {
    loaded: true,
    desks: [{ desk, inbox: [], dispatches: [], needsAttention: [] }],
    defaultDeskId: 'dsh',
    sessionMap: new Map(),
    allBoardProjects: [{ id: 'prj_1', key: 'DSH', name: 'dsh', cwd: '/repo/dsh' }],
    allBoardStages: [],
    projectClaimMap: {},
    availableEngines: null,
  }
  const displayItems = Object.fromEntries(['rev1', 'irrev1', 'irrev2'].map(id => [id, {
    current: { v: 1, kind: 'task', deskId: 'dsh', projectId: 'prj_1', projectName: 'dsh', title: `Item ${id}`, isNew: true, useWorktree: true },
    first: { v: 1, kind: 'task', deskId: 'dsh', projectId: 'prj_1', projectName: 'dsh', title: `Item ${id}`, isNew: true, useWorktree: true },
    token: `tok-${id}`,
  }]))

  const views = chatMod.createChatViews({
    t: k => k,
    tf: (fn, key, vars = {}) => String(fn(key)).replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? '')),
    trLookup: (fn, prefix, suffix) => (suffix ? fn(`${prefix}${suffix}`) : ''),
    stageLabel: (_tr, s) => s,
    relTime: () => '',
    fetchJson: async url => (url === '/chief-of-staff/action-displays'
      ? { cards: { 'card-irrev': { deskId: 'dsh', items: displayItems }, 'card-single': { deskId: 'dsh', items: { irrev1: displayItems.irrev1 } } } }
      : {}),
    wrapTip: (_tip, el) => el,
    colorDot: () => null,
    isFn: v => typeof v === 'function',
    isComp: v => typeof v === 'function',
    isStr: v => typeof v === 'string' && v.length > 0,
    clippedText: s => s,
    btn: (p, ...c) => react.createElement(primitives.Button, p, ...c),
    panelRow: p => react.createElement('div', { 'data-panel-row': p?.title || '' }, p?.title || ''),
    IconCompass: noop,
    IconShift: noop,
    IconBoardMini: noop,
    IconChevronUpOutlineRegular: noop,
    IconCloseOutlineRegular: noop,
    useLocaleRev: () => 1,
    useSlice: selector => selector(snap),
    getSnap: () => snap,
    findViewBySession: () => null,
    refresh: () => Promise.resolve(),
    loadModelCatalog: () => Promise.resolve(null),
    openSession: () => {},
    openArtifact: () => {},
    openBoard: () => {},
    openBoardTask: () => {},
    openBoardRoutine: () => {},
    openDeskPanel: () => {},
    openDeskChat: () => {},
    registerChatLocale: (ns, tables) => locale.register(ns, tables),
    bindChatLocale: ns => locale.bind(ns),
  })

  const props = {
    sessionId: 'lead-1',
    proposal: {
      cardId: 'card-irrev',
      details: {
        deskId: 'dsh',
        actions: [
          { id: 'rev1', op: 'dispatch', label: 'Local edit', title: 'Local edit', projectId: 'prj_1', recommended: true },
          { id: 'irrev1', op: 'dispatch', label: 'Push branch', title: 'Push branch', projectId: 'prj_1', grantTier: 'edit_commit_push', recommended: true },
          { id: 'irrev2', op: 'dispatch', label: 'External write', title: 'External write', projectId: 'prj_1', irreversible: true, recommended: true, boundaryNote: 'Publishes external release' },
        ],
      },
    },
    act: async () => ({ status: 'settled' }),
  }

  renderTree(react.createElement(views.CosActionCardBody, props))
  for (const eff of pendingEffects.splice(0)) eff()
  await new Promise(r => setTimeout(r, 10))
  const tree = renderTree(react.createElement(views.CosActionCardBody, props))

  const checkboxes = collectNodes(tree, n => n.type === primitives.Checkbox)
  assert.equal(checkboxes.length, 3)
  assert.equal(checkboxes[0].props.checked, true, 'reversible recommended item is checked by default')
  assert.equal(checkboxes[1].props.checked, false, 'edit_commit_push irreversible item MUST be unchecked by default')
  assert.equal(checkboxes[2].props.checked, false, 'explicit irreversible:true item MUST be unchecked by default even with recommended:true')

  const decisionRows = collectNodes(tree, n => n.type === 'li' && n.props['data-decision-item'])
  assert.equal(decisionRows.length, 3)
  assert.equal(decisionRows[0].props['data-decision-irreversible'], 'false')
  assert.equal(decisionRows[1].props['data-decision-irreversible'], 'true')
  assert.equal(decisionRows[2].props['data-decision-irreversible'], 'true')

  const warnNotes = collectNodes(tree, n => n.props?.className === 'cos-di-warn').map(collectText)
  assert.equal(warnNotes.length, 2, 'both irreversible rows render explicit boundary callouts')
  assert.ok(warnNotes.some(t => t.includes('Publishes external release')))

  // Single irreversible item MUST also force explicit checkbox unchecked
  const singleProps = {
    sessionId: 'lead-1',
    proposal: {
      cardId: 'card-single',
      details: {
        deskId: 'dsh',
        actions: [
          { id: 'irrev1', op: 'dispatch', label: 'Push branch', title: 'Push branch', projectId: 'prj_1', irreversible: true, recommended: true },
        ],
      },
    },
    act: async () => ({ status: 'settled' }),
  }
  renderTree(react.createElement(views.CosActionCardBody, singleProps))
  for (const eff of pendingEffects.splice(0)) eff()
  await new Promise(r => setTimeout(r, 10))
  const singleTree = renderTree(react.createElement(views.CosActionCardBody, singleProps))
  const singleCheckboxes = collectNodes(singleTree, n => n.type === primitives.Checkbox)
  assert.equal(singleCheckboxes.length, 1, 'single irreversible action must render explicit opt-in checkbox')
  assert.equal(singleCheckboxes[0].props.checked, false, 'single irreversible action must start unchecked')
})

test('W7-3: CoS ComposerDock hides heavy inbox/subs when idle and renders 1-line progress bar only when active; RadarPanelSection drops stacked noise lists', () => {
  const { react, renderTree } = createStatefulReact()
  const chatPath = fileURLToPath(new URL('../lib/client.chat.js', import.meta.url))
  const { plugin: chatMod } = loadClient(chatPath, {
    react,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  })
  const locale = createLocaleStub()
  let deskPanelOpened = null

  const deskView = {
    desk: { id: 'dsh', name: 'DSH 总控', activeSessionId: 'sess-cos-1', paused: false },
    unconsumedInbox: [{ id: 'inb-1', kind: 'turn_ready', title: 'Old inbox noise' }],
    subscriptions: [{ id: 'sub-1', status: 'active', label: 'Old sub pill' }],
    needsYou: {
      active: [{ id: 'ny-grant-1', kind: 'grant_request', title: 'Approve git push', summary: 'Needs push', grant: { grantTier: 'edit_commit_push', unlocks: 'push' }, refs: { taskId: 't-push' } }],
      snoozed: [],
      counts: { total: 1, snoozed: 0, grant_request: 1, decision: 0, pr_action: 0, fyi: 0 },
    },
    chains: [{
      chainId: 'chn_w7',
      grantReason: 'Kora W7 Chain',
      runProgress: 'running',
      progressPct: 66,
      completedSteps: 2,
      totalSteps: 3,
      steps: [],
      controls: { canStop: true, canResume: false },
    }],
    buckets: {
      needsAttention: [],
      running: [{ taskId: 't-run-1', sessionId: 'sess-w1', identifier: 'DSH-156', title: 'Slim client.chat.js', stage: 'In Progress' }],
      ready: [],
      awaitingReview: [],
      idleTasks: [{ taskId: 't-idle-1', identifier: 'DSH-10', title: 'Noise idle task' }],
      dueRoutines: [{ routineId: 'rt-1', title: 'Noise due routine', cadenceDays: 1 }],
      settledDispatched: [{ taskId: 't-done-1', sessionId: 's-done', identifier: 'DSH-9', title: 'Noise settled task', stage: 'Done' }],
    },
    retroQueue: [{ id: 'ret-1', title: 'Noise retro item' }],
    wiki: { pages: [{ path: 'index.md' }] },
  }

  const snap = {
    loaded: true,
    busy: false,
    desks: [deskView],
    defaultDeskId: 'dsh',
    sessionMap: new Map([['sess-cos-1', { deskId: 'dsh' }]]),
    allBoardProjects: [],
    allBoardStages: [],
    projectClaimMap: {},
    availableEngines: null,
  }

  const views = chatMod.createChatViews({
    t: k => k,
    tf: (fn, key, vars = {}) => String(fn(key)).replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? '')),
    trLookup: (fn, prefix, suffix) => (suffix ? fn(`${prefix}${suffix}`) : ''),
    stageLabel: (_tr, s) => s,
    reviewDetail: () => '',
    retroDetail: () => '',
    relTime: () => '',
    deskAlertStats: () => ({ blocked: 0, unread: 1, urgentInbox: 0, hasWarning: false }),
    fetchJson: async () => ({}),
    wrapTip: (_tip, el) => el,
    colorDot: () => null,
    isFn: v => typeof v === 'function',
    isComp: v => typeof v === 'function',
    isStr: v => typeof v === 'string' && v.length > 0,
    clippedText: s => s,
    btn: (p, ...c) => react.createElement(primitives.Button, p, ...c),
    panelRow: p => react.createElement('div', { 'data-panel-row': p?.title || '' }, p?.title || ''),
    IconCompass: noop,
    IconShift: noop,
    IconBoardMini: noop,
    IconChevronUpOutlineRegular: noop,
    IconCloseOutlineRegular: noop,
    useLocaleRev: () => 1,
    useSlice: selector => selector(snap),
    getSnap: () => snap,
    findViewBySession: (s, sid) => (sid === 'sess-cos-1' ? s.desks[0] : null),
    refresh: () => Promise.resolve(),
    openSession: () => {},
    openArtifact: () => {},
    openBoard: () => {},
    openBoardTask: () => {},
    openBoardRoutine: () => {},
    openDeskPanel: id => { deskPanelOpened = id },
    openDeskChat: () => {},
    registerChatLocale: (ns, tables) => locale.register(ns, tables),
    bindChatLocale: ns => locale.bind(ns),
  })

  // 1. ComposerDockBody returns null when no active runs or chains (even if inbox/subs existed)
  const idleDock = renderTree(react.createElement(views.ComposerDockBody, {
    sessionId: 'sess-cos-1', deskId: 'dsh', running: [], activeChains: [], busy: false,
  }))
  assert.equal(idleDock, null, 'ComposerDockBody must hide completely when idle')

  // 2. ComposerDockBody renders 1-line progress bar when active chain is running
  const activeDock = renderTree(react.createElement(views.ComposerDockBody, {
    sessionId: 'sess-cos-1', deskId: 'dsh', running: deskView.buckets.running, activeChains: deskView.chains, busy: false,
  }))
  assert.equal(activeDock.props['data-cos-dock-mode'], 'chain')
  assert.equal(collectNodes(activeDock, n => n.props?.role === 'progressbar').length, 1)
  assert.equal(collectNodes(activeDock, n => n.props?.['data-chain-action'] === 'stop_chain').length, 1)

  // 3. RadarPanelSection renders DecisionItem + Chains + Running, omits stacked idle/due/retro/settled rows
  const radarTree = renderTree(react.createElement(views.RadarPanelSection, {
    sessionId: 'sess-cos-1',
    renderFactorySlot: () => null,
  }))
  const radarText = collectText(radarTree)
  assert.ok(radarText.includes('Approve git push'), 'renders NeedsYou DecisionItem')
  assert.ok(radarText.includes('Kora W7 Chain'), 'renders active ChainGrant')
  assert.ok(radarText.includes('Slim client.chat.js'), 'renders running task')
  assert.equal(radarText.includes('Noise idle task'), false, 'omits stacked idleTasks list')
  assert.equal(radarText.includes('Noise due routine'), false, 'omits stacked dueRoutines list')
  assert.equal(radarText.includes('Noise retro item'), false, 'omits stacked retroQueue list')
  assert.equal(radarText.includes('Noise settled task'), false, 'omits stacked settledDispatched list')

  const nyDecisionCards = collectNodes(radarTree, n => n.props?.['data-decision-source'] === 'needs_you')
  assert.equal(nyDecisionCards.length, 1)
  assert.equal(nyDecisionCards[0].props['data-decision-irreversible'], 'true')

  const moreBtn = collectNodes(radarTree, n => n.props?.['data-cos-radar-more'] === 'dsh')
  assert.equal(moreBtn.length, 1, 'shows compact collapsed link to Desk detail page for secondary counts')
  moreBtn[0].props.onClick()
  assert.equal(deskPanelOpened, 'dsh')
})

test('W7-4: cross-plugin dedup — task-board hides ComposerDock/panel on active CoS seat & event-router suppresses CoS-owned DecisionItems in NoticeDock', async () => {
  const cosListeners = new Set()
  const activeCosSeatId = 'sess-cos-live'
  const fakeCosBus = {
    version: 6,
    subscribe: fn => { cosListeners.add(fn); return () => cosListeners.delete(fn) },
    isActiveSession: sid => sid === activeCosSeatId,
    isNoticeHandledByActiveSeat: (sid, notice) => sid === activeCosSeatId && (
      notice.entityRef?.taskId === 'tsk_owned' || notice.id === 'dec_owned' || notice.source === 'chief-of-staff'
    ),
  }

  // 1. Verify task-board ComposerDock + SessionPanelSection hide when session is an active CoS seat,
  //    even when task-board has a hydrated task bound to that session!
  const tbPath = fileURLToPath(new URL('../../task-board/lib/client.js', import.meta.url))
  const tbReact = createStatefulReact()
  const tbFetch = async () => ({
    ok: true,
    json: async () => ({
      projects: [{ id: 'prj_1', key: 'DSH', name: 'DSH' }],
      stages: [{ id: 'stg_1', name: 'In Progress', category: 'started', color: '#3b82f6' }],
      tasks: [{
        id: 'tsk_1', number: 156, projectId: 'prj_1', statusId: 'stg_1', title: 'Bound task',
        primarySessionId: activeCosSeatId, sessionIds: [activeCosSeatId], priority: 'high', version: 1,
      }],
    }),
  })
  const { plugin: tbPlugin } = loadClientInSandbox(tbPath, {
    react: tbReact.react,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  }, { window: { __DSH_COS__: fakeCosBus }, fetch: tbFetch })
  const tbSlots = new Map()
  const tbCleanups = []
  tbPlugin.apply({
    locale: createLocaleStub(),
    get: () => null,
    effect(fn) { const d = fn(); if (typeof d === 'function') tbCleanups.push(d) },
    inject() {},
    slots: {
      inject(_name, fn) { const r = fn(); if (r && typeof r[Symbol.iterator] === 'function') Array.from(r) },
      register(opts, comp) { tbSlots.set(opts.name, comp); return () => {} },
    },
  })
  const TbComposerDock = tbSlots.get('conversation.composer.dock')
  const TbSessionPanel = tbSlots.get('conversation.session.panel.section')
  assert.ok(TbComposerDock, 'task-board registers conversation.composer.dock')
  assert.ok(TbSessionPanel, 'task-board registers conversation.session.panel.section')

  tbReact.renderTree(tbReact.react.createElement(TbComposerDock, { sessionId: activeCosSeatId }))
  for (const eff of tbReact.pendingEffects.splice(0)) eff()
  await new Promise(r => setTimeout(r, 15))
  const tbDockOnCos = tbReact.renderTree(tbReact.react.createElement(TbComposerDock, { sessionId: activeCosSeatId }))
  assert.equal(tbDockOnCos, null, 'task-board ComposerDock must hide on active CoS seat even when bound to a task')
  const tbPanelOnCos = tbReact.renderTree(tbReact.react.createElement(TbSessionPanel, { sessionId: activeCosSeatId, renderFactorySlot: () => null }))
  assert.equal(tbPanelOnCos, null, 'task-board SessionPanelSection must hide on active CoS seat')
  for (const d of tbCleanups) d()

  // 2. Verify event-router NoticeDockHost suppresses DecisionItems handled by active CoS seat
  const erPath = fileURLToPath(new URL('../../event-router/lib/client.js', import.meta.url))
  const erReact = createStatefulReact()
  const mockNotices = [
    { id: 'dec_owned', type: 'owner.notice', source: 'chief-of-staff', severity: 'critical', title: 'Owned CoS decision', summary: 'In CoS sidebar', entityRef: { kind: 'task', taskId: 'tsk_owned' } },
    { id: 'n_other', type: 'session.attention', source: 'event-router', severity: 'warning', title: 'Unrelated session alert', summary: 'Other session', entityRef: { kind: 'session', sessionId: 'sess-other' } },
  ]
  const erFetch = async url => {
    if (String(url).includes('event-router/notices')) {
      return { ok: true, json: async () => ({ items: mockNotices, mode: 'normal', quietHoursActive: false }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  }
  const { plugin: erPlugin } = loadClientInSandbox(erPath, {
    react: erReact.react,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  }, { window: { __DSH_COS__: fakeCosBus }, fetch: erFetch })
  const erSlots = new Map()
  const erCleanups = []
  erPlugin.apply({
    locale: createLocaleStub(),
    get: name => (name === 'sessions' ? { activeSessionId: { getSnapshot: () => activeCosSeatId, subscribe: () => () => {} } } : null),
    effect(fn) { const d = fn(); if (typeof d === 'function') erCleanups.push(d) },
    inject() {},
    slots: {
      inject(_name, fn) { const r = fn(); if (r && typeof r[Symbol.iterator] === 'function') Array.from(r) },
      register(opts, comp) { erSlots.set(opts.id || opts.name, comp); return () => {} },
    },
  })
  const NoticeDockHost = erSlots.get('event-router.notice-dock')
  assert.ok(NoticeDockHost, 'event-router registers NoticeDockHost')

  erReact.renderTree(erReact.react.createElement(NoticeDockHost, { usePanelInfo: sel => sel({ activePanelId: null }) }))
  for (const eff of erReact.pendingEffects.splice(0)) eff()
  await new Promise(r => setTimeout(r, 20))
  const dockTree = erReact.renderTree(erReact.react.createElement(NoticeDockHost, { usePanelInfo: sel => sel({ activePanelId: null }) }))
  const dockText = collectText(dockTree)
  assert.equal(dockText.includes('Owned CoS decision'), false, 'CoS-owned DecisionItem must NOT duplicate in NoticeDock')
  assert.ok(dockText.includes('Unrelated session alert'), 'Unrelated alert still renders in NoticeDock')
  for (const d of erCleanups) d()
})
