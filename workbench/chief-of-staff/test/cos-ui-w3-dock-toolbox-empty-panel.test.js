import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

function createStatefulReact() {
  const states = new Map()
  const memos = new Map()
  const refs = new Map()
  let activeComp = ''
  let hookIdx = 0
  const pendingEffects = []
  const nextKey = () => `${activeComp}#${hookIdx++}`

  const react = {
    Fragment: Symbol('Fragment'),
    memo: fn => fn,
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter(v => v != null && v !== false && v !== true)
      const nextProps = props ? { ...props } : {}
      if (flat.length > 0 && nextProps.children === undefined) {
        nextProps.children = flat.length === 1 ? flat[0] : flat
      }
      return { type, props: nextProps, children: flat }
    },
    useState(init) {
      const k = nextKey()
      if (!states.has(k)) states.set(k, typeof init === 'function' ? init() : init)
      return [states.get(k), v => states.set(k, typeof v === 'function' ? v(states.get(k)) : v)]
    },
    useMemo(fn, deps) {
      const k = nextKey()
      const prev = memos.get(k)
      if (prev && Array.isArray(deps) && Array.isArray(prev.deps)
        && deps.length === prev.deps.length
        && deps.every((d, i) => Object.is(d, prev.deps[i]))) {
        return prev.val
      }
      const val = fn()
      memos.set(k, { val, deps })
      return val
    },
    useRef(init) {
      const k = nextKey()
      if (!refs.has(k)) refs.set(k, { current: init })
      return refs.get(k)
    },
    useCallback(fn) { return fn },
    useEffect(fn) { pendingEffects.push(fn) },
    useLayoutEffect(fn) { pendingEffects.push(fn) },
    useId() { return `id_${nextKey()}` },
    useSyncExternalStore(sub, getSnap) {
      const k = nextKey()
      if (!refs.has(k)) {
        const unsub = typeof sub === 'function' ? sub(() => {}) : null
        refs.set(k, { current: unsub })
      }
      return getSnap()
    },
  }

  function renderTree(node, path = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((c, i) => renderTree(c, `${path}[${i}]`))
    if (typeof node === 'object') {
      if (typeof node.type === 'function') {
        const prevComp = activeComp
        const prevIdx = hookIdx
        activeComp = `${path}:${node.type.name || 'anon'}`
        hookIdx = 0
        try {
          const out = node.type(node.props ?? {})
          return renderTree(out, `${activeComp}>`)
        } finally {
          activeComp = prevComp
          hookIdx = prevIdx
        }
      }
      if (node.type === react.Fragment) return renderTree(node.children ?? node.props?.children ?? null, path)
      const kids = node.children ?? (node.props?.children !== undefined ? [node.props.children] : [])
      return { ...node, children: kids.map((c, i) => renderTree(c, `${path}/${i}`)) }
    }
    return node
  }

  function flushEffects() {
    while (pendingEffects.length > 0) {
      const fn = pendingEffects.shift()
      try { fn() } catch {}
    }
  }

  return {
    react,
    renderTree,
    flushEffects,
    clear() {
      states.clear()
      memos.clear()
      refs.clear()
      pendingEffects.length = 0
    },
  }
}

const primitives = new Proxy({}, {
  get(_target, prop) {
    if (prop === '__esModule') return true
    if (prop === 'writeClipboard') return async () => {}
    if (prop === 'focusWithoutRing') return () => {}
    if (prop === 'Button') return ({ children, ...p }) => ({ type: 'button', props: p, children: [children] })
    if (prop === 'Menu') return ({ anchor, children, ...p }) => ({ type: 'Menu', props: p, children: [anchor, children] })
    if (prop === 'Modal') return ({ open, children, footer, ...p }) => (open ? { type: 'Modal', props: p, children: [children, footer] } : null)
    if (prop === 'Tooltip' || prop === 'HoverCard' || prop === 'HoverCardGroup') return ({ children }) => children ?? null
    if (prop === 'Tag' || prop === 'TextShimmer') return ({ children, ...p }) => ({ type: 'span', props: p, children: [children] })
    if (prop === 'StateDot') return p => ({ type: 'StateDot', props: p, children: [] })
    if (prop === 'Checkbox') return ({ label, ...p }) => ({ type: 'Checkbox', props: p, children: [label] })
    if (prop === 'Input') return p => ({ type: 'input', props: p, children: [] })
    if (prop === 'DisclosureRow') return ({ children, collapsedContent, ...p }) => ({ type: 'DisclosureRow', props: p, children: [collapsedContent, children] })
    return p => ({ type: String(prop), props: p ?? {}, children: p?.children ? [p.children] : [] })
  },
})

function collectNodes(node, pred, out = []) {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  if (node.children) collectNodes(node.children, pred, out)
  return out
}

function collectText(node, out = []) {
  if (node == null || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out)
    return out
  }
  if (typeof node === 'object') {
    if (node.children) collectText(node.children, out)
    else if (node.props?.children) collectText(node.props.children, out)
  }
  return out
}

function loadWorkbenchModule(entryPath, reactObj, extraGlobals = {}) {
  const dir = dirname(entryPath)
  const chunkCache = new Map()
  const loadChunk = rel => {
    const abs = join(dir, rel)
    if (chunkCache.has(abs)) return chunkCache.get(abs)
    const mod = loadWorkbenchModule(abs, reactObj, extraGlobals)
    chunkCache.set(abs, mod)
    return mod
  }
  const req = id => {
    if (id === 'react') return reactObj
    if (id === 'react-dom') return { createPortal: el => el }
    if (id === '@deepseek-ai/dsh-client-ui-primitives' || id === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error(`Unexpected module request: ${id}`)
  }
  req.syncChunk = rel => loadChunk(rel)
  req.async = async rel => loadChunk(rel)

  let registered = null
  const win = {
    __ModuleLoader__: { load: record => { registered = record } },
    location: { origin: 'http://127.0.0.1:3080', pathname: '/', search: '' },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    setTimeout,
    clearTimeout,
    ...extraGlobals.window,
  }
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: req,
    console,
    URL,
    URLSearchParams,
    AbortController,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    atob,
    btoa,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail } },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: fn => setTimeout(fn, 0),
    cancelAnimationFrame: id => clearTimeout(id),
    window: win,
    document: { hidden: false, addEventListener() {}, removeEventListener() {}, querySelector: () => null },
    fetch: extraGlobals.fetch ?? (async () => ({ ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' })),
    ...extraGlobals.globals,
  }
  sandbox.globalThis = sandbox
  const code = readFileSync(entryPath, 'utf8')
  vm.runInNewContext(code, sandbox, { filename: entryPath })
  if (registered && typeof registered.factory === 'function') {
    return registered.factory(req)
  }
  const exported = sandbox.module.exports?.default ?? sandbox.module.exports
  if (typeof exported?.apply === 'function') return exported.apply(req)
  return exported
}

function createLocaleStub(active = 'zh') {
  const dicts = new Map()
  return {
    getSnapshot: () => ({ active, revision: 1 }),
    subscribe: () => () => {},
    define(ns, map) { dicts.set(ns, map); return () => {} },
    register(a, b, c) {
      if (typeof c === 'object' && c) {
        const entry = dicts.get(b) ?? {}
        entry[a] = c
        dicts.set(b, entry)
      } else {
        dicts.set(a, b)
      }
      return () => {}
    },
    bind(ns) {
      return (key, params) => {
        const entry = dicts.get(ns)?.[active]?.[key] ?? dicts.get(ns)?.en?.[key] ?? key
        if (!params || typeof entry !== 'string') return entry
        return entry.replace(/\{(\w+)\}/g, (_m, k) => (params[k] !== undefined ? String(params[k]) : `{${k}}`))
      }
    },
  }
}

function createSlotHarness(locale = createLocaleStub('zh')) {
  const slots = new Map()
  const cleanups = []
  const ctx = {
    locale,
    get: () => null,
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d); return () => {} },
    inject() {},
    slots: {
      inject(_name, fn) {
        const res = fn()
        if (res && typeof res[Symbol.iterator] === 'function') Array.from(res)
      },
      register(opts, comp) {
        const key = opts.id ? `${opts.name}:${opts.id}` : (opts.key ? `${opts.name}:${opts.key}` : opts.name)
        slots.set(key, { opts, comp })
        return () => {}
      },
    },
  }
  return { ctx, slots, cleanups }
}

const wbRoot = fileURLToPath(new URL('../..', import.meta.url))

test('W3-1: CoS ComposerDock emits readable title & priority 60 when active, returns null when idle; RadarPanelSection hides when empty & orders 3 core buckets', () => {
  const { react, renderTree } = createStatefulReact()
  const chatMod = loadWorkbenchModule(join(wbRoot, 'chief-of-staff/lib/client.chat.js'), react)
  const dict = {
    attn: '等你处理',
    ready: '待确认',
    run: '进行中',
    wiki: '知识库',
    idle: '待命',
    due: '到期',
    retQ: '待回顾',
    settled: '已处理',
    chStop: '停止',
    chFallbackTitle: '多步任务（{n} 步）',
  }
  const t = k => dict[k] ?? k
  const tf = (fn, k, p = {}) => String(fn(k) ?? k).replace(/\{(\w+)\}/g, (_, key) => String(p[key] ?? ''))

  let deskView = {
    desk: { id: 'dsh', name: 'DSH 总控', activeSessionId: 'sess-cos-w3', paused: false },
    buckets: { needsAttention: [], running: [], ready: [], awaitingReview: [], idleTasks: [], dueRoutines: [], settledDispatched: [] },
    needsYou: { active: [], snoozed: [], counts: { total: 0, snoozed: 0 } },
    chains: [],
    retroQueue: [],
    wiki: { pages: [] },
  }

  const locale = createLocaleStub('zh')
  const noop = () => null
  const views = chatMod.createChatViews({
    t,
    tf,
    trLookup: (fn, prefix, suffix) => (suffix ? fn(`${prefix}${suffix}`) : ''),
    stageLabel: (_tr, s) => s || '',
    reviewDetail: (_tr, r) => r.identifier || '',
    retroDetail: () => '',
    relTime: () => '',
    deskAlertStats: () => ({ blocked: 0, unread: 0, urgentInbox: 0, hasWarning: false }),
    fetchJson: async () => ({}),
    wrapTip: (_tip, el) => el,
    colorDot: () => null,
    isFn: v => typeof v === 'function',
    isComp: v => typeof v === 'function',
    isStr: v => typeof v === 'string' && v.length > 0,
    clippedText: s => s,
    btn: (p, ...c) => react.createElement('button', p, ...c),
    panelRow: p => react.createElement('div', { 'data-panel-row': p?.title || '' }, p?.title || ''),
    IconCompass: noop,
    IconShift: noop,
    IconBoardMini: noop,
    IconChevronUpOutlineRegular: noop,
    IconCloseOutlineRegular: noop,
    useLocaleRev: () => 1,
    useSlice: sel => sel({ desks: [deskView], busy: false, defaultDeskId: 'dsh', allBoardStages: [] }),
    getSnap: () => ({ desks: [deskView], busy: false, defaultDeskId: 'dsh', allBoardStages: [] }),
    findViewBySession: (s, sid) => s.desks.find(d => d.desk.activeSessionId === sid) ?? null,
    refresh: () => Promise.resolve(),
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

  // 1. Idle ComposerDock returns null completely.
  assert.equal(renderTree(react.createElement(views.ComposerDockBody, {
    sessionId: 'sess-cos-w3', deskId: 'dsh', running: [], activeChains: [],
  })), null)

  // 2. Active chain ComposerDock carries single-active dock metadata & readable task-group title.
  const activeDock = renderTree(react.createElement(views.ComposerDockBody, {
    sessionId: 'sess-cos-w3',
    deskId: 'dsh',
    running: [],
    activeChains: [{
      chainId: 'chn_secret_99',
      title: 'Kora UI/UX 改造',
      lifecycle: 'active',
      status: 'active',
      completedSteps: 2,
      totalSteps: 4,
      progressPct: 50,
      controls: { canStop: true },
    }],
  }))
  assert.equal(activeDock.props['data-input-dock-id'], 'chief-of-staff')
  assert.equal(activeDock.props['data-input-dock-priority'], '60')
  assert.equal(activeDock.props['data-input-dock-label'], 'Kora UI/UX 改造')
  assert.equal(activeDock.props['data-input-dock-count'], '2/4')
  const dockText = collectText(activeDock).join(' ')
  assert.ok(dockText.includes('Kora UI/UX 改造'))
  assert.equal(dockText.includes('chn_secret_99'), false)

  // 3. Empty RadarPanelSection returns null (no empty placeholder, no wiki: 0 shell).
  assert.equal(renderTree(react.createElement(views.RadarPanelSection, {
    sessionId: 'sess-cos-w3',
    renderFactorySlot: () => null,
  })), null)

  // 4. Live RadarPanelSection renders 3 core mental buckets in order: 等你处理 -> 待确认 -> 进行中, with wiki folded.
  deskView = {
    ...deskView,
    buckets: {
      needsAttention: [{ taskId: 'tsk_1', identifier: 'TASK-1', title: '需要拍板', reason: 'approval', sessionId: 's1' }],
      ready: [{ taskId: 'tsk_2', identifier: 'TASK-2', title: '待验收项', reviewStatus: 'ready', sessionId: 's2' }],
      awaitingReview: [],
      running: [{ taskId: 'tsk_3', identifier: 'TASK-3', title: '正在执行项', stage: 'In Progress', sessionId: 's3' }],
      idleTasks: [{ taskId: 'tsk_4', title: 'Idle noise' }],
      dueRoutines: [],
      settledDispatched: [],
    },
    wiki: { pages: [{ path: 'index.md' }, { path: 'decisions/a.md' }] },
  }
  const liveRadar = renderTree(react.createElement(views.RadarPanelSection, {
    sessionId: 'sess-cos-w3',
    renderFactorySlot: (_slot, props) => react.createElement('button', { 'data-fold-label': props.label }, props.label),
  }))
  const liveText = collectText(liveRadar).join(' | ')
  const idxAttn = liveText.indexOf('等你处理')
  const idxConfirm = liveText.indexOf('待确认')
  const idxRun = liveText.indexOf('进行中')
  assert.ok(idxAttn >= 0 && idxConfirm > idxAttn && idxRun > idxConfirm, `expected 等你处理 -> 待确认 -> 进行中 order, got: ${liveText}`)
  assert.equal(liveText.includes('Idle noise'), false)
  // Wiki is folded behind a fold trigger rather than expanded as a full panelRow on first screen.
  const wikiFold = collectNodes(liveRadar, n => typeof n.props?.['data-fold-label'] === 'string' && n.props['data-fold-label'].includes('知识库'))
  assert.equal(wikiFold.length, 1)
})

test('W3-2: all 6 dock/toolbox plugins declare deterministic dock priorities & toolbox tiers in built artifacts', () => {
  // Verify real built client artifacts (lib/client.js) carry the W3 metadata contracts for all 6 plugins.
  const checks = [
    { file: 'annotations/lib/client.js', needles: ['data-input-dock-id', '"annotations"', 'data-input-dock-priority', '"85"'] },
    { file: 'prompt-optimizer/lib/client.js', needles: ['data-input-dock-id', '"prompt-optimizer"', 'data-input-dock-priority', '"90"', '"65"'] },
    { file: 'roles/lib/client.js', needles: ['data-input-toolbox-id', '"roles"', 'data-input-toolbox-tier', '"secondary"'] },
    { file: 'prompt-shortcut/lib/client.js', needles: ['data-input-toolbox-id', '"prompt-shortcut"', 'data-input-toolbox-tier', '"overflow"'] },
    { file: 'cheat-sheet/lib/client.js', needles: ['data-input-dock-id', '"cheat-sheet"', 'data-input-dock-priority', '"25"', 'data-input-toolbox-id', 'data-input-toolbox-tier', '"overflow"'] },
    { file: 'auto-review-model/lib/client.js', needles: ['data-input-toolbox-id', '"auto-review-model"', 'data-input-toolbox-tier', '"overflow"'] },
  ]
  for (const { file, needles } of checks) {
    const code = readFileSync(join(wbRoot, file), 'utf8')
    for (const needle of needles) {
      const alt = needle.startsWith('"') ? `'${needle.slice(1, -1)}'` : needle
      assert.ok(code.includes(needle) || code.includes(alt), `${file} must declare ${needle}`)
    }
  }

  // Runtime render check for prompt-shortcut FallbackLauncher toolbox wrapper
  const { react, renderTree } = createStatefulReact()
  const { ctx, slots } = createSlotHarness()
  const psPlugin = loadWorkbenchModule(join(wbRoot, 'prompt-shortcut/lib/client.js'), react)
  psPlugin.apply(ctx)
  const launcherSlot = slots.get('conversation.input.left:prompt-shortcut')
  assert.ok(launcherSlot, 'prompt-shortcut registers conversation.input.left')
  const launcherTree = renderTree(react.createElement(launcherSlot.comp, {
    sessionId: 'sess-w3',
    t: k => (k === 'title' ? '快捷片段' : k),
    inputActions: { captureInsertion: () => ({ start: 0, end: 0 }) },
  }))
  const tbNode = collectNodes(launcherTree, n => n.props?.['data-input-toolbox-id'] === 'prompt-shortcut')
  assert.equal(tbNode.length, 1)
  assert.equal(tbNode[0].props['data-input-toolbox-tier'], 'overflow')
})

test('W3-3: right-panel plugins (task-board, github-panel, herdr, cheat-sheet) strictly return null when inactive', async () => {
  // 1. task-board: returns null when unbound and hosted in SessionPanel (docked or overlay)
  {
    const { react, renderTree } = createStatefulReact()
    const { ctx, slots } = createSlotHarness()
    const tbFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        rev: 1,
        capabilities: { generate: true },
        state: {
          version: 1,
          rev: 1,
          projects: [{ id: 'prj_1', key: 'DSH', name: 'DSH', cwd: '/repo', nextNumber: 2, version: 1 }],
          stages: [{ id: 'stg_1', projectId: null, name: 'Todo', category: 'unstarted', position: 0, version: 1 }],
          labels: [],
          tasks: [],
          sessionLinks: {},
        },
      }),
    })
    const tbPlugin = loadWorkbenchModule(join(wbRoot, 'task-board/lib/client.js'), react, { fetch: tbFetch })
    tbPlugin.apply(ctx)
    const tbSection = slots.get('conversation.session.panel.section:task-board')
    assert.ok(tbSection)
    assert.equal(renderTree(react.createElement(tbSection.comp, { sessionId: 'sess-empty', presentation: 'docked' })), null)
    assert.equal(renderTree(react.createElement(tbSection.comp, { sessionId: 'sess-empty', presentation: 'overlay' })), null)
  }

  // 2. github-panel: returns null when linked & ready with zero PRs/issues/linked/mentions/release, or idle with zero links
  {
    for (const scenario of [
      { authState: 'ready', linked: true, remote: { host: 'github.com', owner: 'acme', repo: 'demo', fullName: 'acme/demo', url: 'https://github.com/acme/demo' }, repo: { fullName: 'acme/demo', stars: 42 }, pullRequests: [], pullRequestsTotal: 0, issues: [], issuesTotal: 0, linkedItems: [], mentions: [], latestRelease: null },
      { authState: 'idle', linked: true, remote: { host: 'github.com', owner: 'acme', repo: 'demo', fullName: 'acme/demo', url: 'https://github.com/acme/demo' }, pullRequests: [], issues: [], linkedItems: [], mentions: [] },
    ]) {
      const { react, renderTree, flushEffects } = createStatefulReact()
      const { ctx, slots } = createSlotHarness()
      const ghFetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, ...scenario }) })
      const ghPlugin = loadWorkbenchModule(join(wbRoot, 'github-panel/lib/client.js'), react, { fetch: ghFetch })
      ghPlugin.apply(ctx)
      const ghSection = slots.get('conversation.session.panel.section:github')
      const ghActions = slots.get('conversation.session.panel.section.actions:github')
      assert.ok(ghSection && ghActions)
      // Trigger initial mount + fetch hydration
      renderTree(react.createElement(ghSection.comp, { sessionId: 'sess-gh-empty', t: k => k, renderFactorySlot: () => null }))
      flushEffects()
      await new Promise(r => setTimeout(r, 15))
      const rendered = renderTree(react.createElement(ghSection.comp, { sessionId: 'sess-gh-empty', t: k => k, renderFactorySlot: () => null }))
      const actions = renderTree(react.createElement(ghActions.comp, { sessionId: 'sess-gh-empty', t: k => k }))
      assert.equal(rendered, null, `github-panel must return null for empty authState=${scenario.authState}`)
      assert.equal(actions, null, `github-panel actions must return null for empty authState=${scenario.authState}`)
    }
  }

  // 3. herdr: returns null when zero live terminals AND when stage section has zero bound/nearby terminals
  {
    const { react, renderTree } = createStatefulReact()
    const { ctx, slots } = createSlotHarness()
    const herdrPlugin = loadWorkbenchModule(join(wbRoot, 'herdr/lib/client.js'), react)
    herdrPlugin.apply(ctx)
    const herdrSection = slots.get('conversation.session.panel.section:herdr')
    assert.ok(herdrSection)
    assert.equal(renderTree(react.createElement(herdrSection.comp, { sessionId: 'sess-no-term' })), null)

    const stageMod = loadWorkbenchModule(join(wbRoot, 'herdr/lib/client.stage.js'), react)
    const stageSnap = {
      coreStatus: 'ready',
      isReady: true,
      bridgeStatus: 'ready',
      liveTerminals: [{ addr: 'local:other', labels: { 'dsh.session': 'other-session' }, cwd: '/unrelated' }],
    }
    const stageViews = stageMod.createStageViews({
      store: {
        subscribe: () => () => {},
        getSnapshot: () => stageSnap,
        rpc: async () => ({}),
        dockInRightSidebar: () => {},
        toast: () => {},
        openInStage: () => {},
      },
      useT: () => k => k,
      getLang: () => 'zh',
      useIsDark: () => false,
      helpers: {
        normalizePath: p => p || '',
        terminalCandidatePaths: term => (term.cwd ? [term.cwd] : []),
        pathBelongsToRoot: (c, r) => Boolean(r && c.startsWith(r)),
        statusWord: () => '',
        statusDetail: () => '',
        statusDotClass: () => '',
        terminalTitle: term => term.addr,
      },
    })
    assert.equal(renderTree(react.createElement(stageViews.SessionPanelSection, { sessionId: 'sess-no-match', cwd: '/repo/kora' })), null)
  }

  // 4. cheat-sheet: empty SessionPanelSection & SessionPanelActions both return null
  {
    const { react, renderTree } = createStatefulReact()
    const { ctx, slots } = createSlotHarness()
    const csPlugin = loadWorkbenchModule(join(wbRoot, 'cheat-sheet/lib/client.js'), react)
    csPlugin.apply(ctx)
    const csSection = slots.get('conversation.session.panel.section:cheat-sheet')
    const csActions = slots.get('conversation.session.panel.section.actions:cheat-sheet')
    assert.ok(csSection && csActions)
    assert.equal(renderTree(react.createElement(csSection.comp, { sessionId: 'sess-empty-cs' })), null)
    assert.equal(renderTree(react.createElement(csActions.comp, { sessionId: 'sess-empty-cs' })), null)
  }
})
