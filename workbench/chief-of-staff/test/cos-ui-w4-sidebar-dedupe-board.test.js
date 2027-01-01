import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..', '..')
const WB = join(REPO, 'workbench')

function createStatefulReact() {
  const states = new Map()
  const memos = new Map()
  const refs = new Map()
  let activeComp = ''
  let hookIdx = 0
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
    useEffect() {},
    useLayoutEffect() {},
    useId() { return `id_${nextKey()}` },
    useSyncExternalStore(_sub, getSnap) { return getSnap() },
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

  return { react, renderTree }
}

const primitives = new Proxy({}, {
  get(_target, prop) {
    if (prop === '__esModule') return true
    if (prop === 'writeClipboard') return async () => {}
    if (prop === 'focusWithoutRing') return () => {}
    if (prop === 'isBehindModal') return () => false
    if (prop === 'Button') return ({ children, ...p }) => ({ type: 'button', props: p, children: [children] })
    if (prop === 'Menu') return ({ anchor, children, items, ...p }) => ({ type: 'Menu', props: { ...p, items }, children: [anchor, children] })
    if (prop === 'MenuSurface') return ({ children, ...p }) => ({ type: 'div', props: p, children: Array.isArray(children) ? children : [children] })
    if (prop === 'Modal') return ({ open, children, footer, ...p }) => (open ? { type: 'Modal', props: p, children: [children, footer] } : null)
    if (prop === 'Tooltip' || prop === 'HoverCard' || prop === 'HoverCardGroup') return ({ children }) => children ?? null
    if (prop === 'SegmentedTabs') return p => ({ type: 'SegmentedTabs', props: p, children: [] })
    if (prop === 'Input') return p => ({ type: 'input', props: p, children: [] })
    if (prop === 'StateDot') return p => ({ type: 'StateDot', props: p, children: [] })
    if (prop === 'Switch') return p => ({ type: 'Switch', props: p, children: [] })
    if (prop === 'Toast') return p => ({ type: 'Toast', props: p, children: [] })
    if (prop === 'RiskConfirmation' || prop === 'ImageLightbox') return () => null
    if (prop === 'ShortcutKeys') return p => ({ type: 'kbd', props: p, children: [] })
    return p => ({ type: String(prop), props: p ?? {}, children: [] })
  },
})

function loadBuiltModule(filePath, react, extraMods = {}) {
  const src = readFileSync(filePath, 'utf8')
  let loaded = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) { loaded = mod },
      },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      innerWidth: 1280,
      innerHeight: 800,
    },
    document: { visibilityState: 'visible', hasFocus: () => true, addEventListener() {}, removeEventListener() {} },
    navigator: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Blob,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(src, sandbox, { filename: filePath })
  assert.ok(loaded && typeof loaded.factory === 'function', `Failed to load ${filePath}`)
  const req = id => {
    if (id === 'react') return react
    if (id === 'react-dom') return { createPortal: n => n }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    if (extraMods[id]) return extraMods[id]
    throw new Error(`Unexpected require("${id}") in ${filePath}`)
  }
  return { mod: loaded.factory(req), sandbox }
}

function walk(node, visit) {
  if (node == null || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const c of node) walk(c, visit); return }
  visit(node)
  if (Array.isArray(node.children)) { for (const c of node.children) walk(c, visit) }
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (typeof node === 'object') return collectText(node.children ?? node.props?.children)
  return ''
}

test('W4-1: all 12 workbench + built-in sidebar.panellist registrations have zero order conflicts and exact 3 primary / 9 secondary tiers', () => {
  const expectedWorkbench = [
    ['session-groups', 21, 'secondary'],
    ['workspace-manager', 22, 'secondary'],
    ['herdr', 24, 'secondary'],
    ['chief-of-staff', 34, 'primary'],
    ['task-board', 35, 'primary'],
    ['artifacts', 36, 'primary'],
    ['roles', 40, 'secondary'],
    ['cheat-sheet', 42, 'secondary'],
    ['event-router', 44, 'secondary'],
    ['paseo-hub', 45, 'secondary'],
    ['acp-workbench', 46, 'secondary'],
    ['config-backup', 90, 'secondary'],
  ]

  const builtinFiles = [
    ['ui-plugin-manager', join(REPO, 'packages/client/ui-plugin-manager/src/client/index.ts')],
    ['ui-schedule', join(REPO, 'packages/client/ui-schedule/src/client/index.ts')],
    ['ui-machines', join(REPO, 'packages/client/ui-machines/src/client/index.ts')],
    ['client-ui-forge', join(REPO, 'packages/experimental/client-ui-forge/src/client/review-page/review-mount.ts')],
  ]

  const seenOrders = new Map()
  for (const [name, filePath] of builtinFiles) {
    const src = readFileSync(filePath, 'utf8')
    const idx = src.indexOf("sidebar.panellist'")
    assert.ok(idx > -1, `Missing sidebar.panellist in ${name}`)
    const slice = src.slice(idx, idx + 280)
    const m = /order:\s*(\d+)/.exec(slice)
    assert.ok(m, `Missing order in ${name}`)
    const order = Number(m[1])
    assert.equal(seenOrders.has(order), false, `Duplicate order ${order} between ${seenOrders.get(order)} and ${name}`)
    seenOrders.set(order, name)
  }

  let primaryCount = 0
  let secondaryCount = 0
  for (const [plugin, expectedOrder, expectedTier] of expectedWorkbench) {
    const srcPath = join(WB, plugin, 'src', 'client.js')
    const builtPath = join(WB, plugin, 'lib', 'client.js')
    const src = readFileSync(srcPath, 'utf8')
    const built = readFileSync(builtPath, 'utf8')
    const idx = src.indexOf("sidebar.panellist'")
    assert.ok(idx > -1, `Missing sidebar.panellist in ${plugin}`)
    const slice = src.slice(idx, idx + 320)
    const orderMatch = /order:\s*(\d+)/.exec(slice)
    const tierMatch = /tier:\s*'(primary|secondary)'/.exec(slice)
    assert.ok(orderMatch, `Missing order in ${plugin}`)
    assert.ok(tierMatch, `Missing tier in ${plugin}`)
    const order = Number(orderMatch[1])
    const tier = tierMatch[1]
    assert.equal(order, expectedOrder, `${plugin} order mismatch`)
    assert.equal(tier, expectedTier, `${plugin} tier mismatch`)
    assert.equal(seenOrders.has(order), false, `Duplicate order ${order} between ${seenOrders.get(order)} and ${plugin}`)
    seenOrders.set(order, plugin)
    assert.match(built, new RegExp(`tier:["']${expectedTier}["']`), `Built ${plugin}/lib/client.js missing tier:${expectedTier}`)
    if (tier === 'primary') primaryCount += 1
    else secondaryCount += 1
  }

  assert.equal(primaryCount, 3)
  assert.equal(secondaryCount, 9)
  assert.equal(seenOrders.size, 16)
})

test('W4-2: cross-channel notice dedupe silences same-source CoS notices in active seat while keeping cross-session critical alerts', async () => {
  const { react, renderTree } = createStatefulReact()
  const { mod: noticeMod } = loadBuiltModule(join(WB, 'event-router', 'lib', 'client.notice.js'), react)
  assert.equal(typeof noticeMod.filterNoticesForActiveSeat, 'function')

  // Mount real chief-of-staff client.js with a hydrated active seat view (needsYou + ready + awaitingReview + chain)
  const cosDeskView = {
    desk: { id: 'desk_dsh', name: 'DSH 总控', activeSessionId: 'sess-cos-active', paused: false },
    needsYou: {
      active: [{ id: 'ny_1', title: '确认方案', refs: { taskId: 'tsk_ny', identifier: 'TASK-201', sessionId: 'sess-worker-ny' } }],
    },
    buckets: {
      needsAttention: [{ taskId: 'tsk_attn', identifier: 'TASK-202', sessionId: 'sess-worker-attn' }],
      ready: [{ taskId: 'tsk_ready', identifier: 'TASK-203', sessionId: 'sess-worker-ready' }],
      awaitingReview: [{ taskId: 'tsk_rev', identifier: 'TASK-204', sessionId: 'sess-worker-rev' }],
      running: [],
    },
    chains: [{ chainId: 'chn_active', status: 'active', activeStepTaskId: 'tsk_step1', steps: [{ taskId: 'tsk_step2', identifier: 'TASK-205' }] }],
    unconsumedInbox: [],
  }

  const { mod: cosPlugin, sandbox: cosSandbox } = loadBuiltModule(join(WB, 'chief-of-staff', 'lib', 'client.js'), react)
  cosSandbox.fetch = async url => {
    if (String(url).includes('chief-of-staff/state')) {
      return { ok: true, json: async () => ({ ok: true, desks: [cosDeskView], projectClaimMap: {}, dispatchedSessions: {} }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  }
  const cosCtx = {
    slots: { inject: () => () => {}, register: () => () => {}, entriesOfSlot: () => [] },
    locale: { register: () => () => {}, subscribe: () => () => {}, bind: () => k => k, active: 'zh', t: k => k },
    commands: { register: () => () => {} },
    effect: () => () => {},
    inject: () => {},
    get: () => null,
  }
  cosPlugin.apply(cosCtx)
  const cosBus = cosSandbox.window.__DSH_COS__
  assert.ok(cosBus && typeof cosBus.isNoticeHandledByActiveSeat === 'function')
  await cosBus.refresh()
  assert.equal(cosBus.isActiveSession('sess-cos-active'), true)
  assert.equal(cosBus.isActiveSession('sess-other'), false)

  const notices = [
    // 1. Same-desk CoS warning -> silenced in active seat
    { id: 'n1', source: 'chief-of-staff', type: 'cos.desk.alert', severity: 'warning', title: 'DSH 待处理', entityRef: { kind: 'desk', id: 'desk_dsh' } },
    // 2. Task in buckets.ready (待确认) -> silenced in active seat
    { id: 'n2', source: 'task-board', type: 'board.task.ready', severity: 'warning', title: 'TASK-203 待确认', entityRef: { kind: 'task', taskId: 'tsk_ready', identifier: 'TASK-203' } },
    // 3. Task in needsYou.active matched via dedupeKey -> silenced in active seat
    { id: 'n3', source: 'event-router', type: 'session.attention.open', severity: 'warning', dedupeKey: 'task:TASK-201', title: '需要确认', entityRef: { kind: 'task', id: 'x' } },
    // 4. Task in awaitingReview -> silenced in active seat
    { id: 'n4', source: 'task-board', type: 'board.task.review', severity: 'info', title: 'TASK-204 核对', entityRef: { kind: 'task', identifier: 'TASK-204' } },
    // 5. Cross-session critical approval from another unrelated session -> MUST NOT be silenced!
    { id: 'n5', source: 'acp-workbench', type: 'grok.act.approval_required', severity: 'critical', title: '其他会话高危审批', entityRef: { kind: 'session', sessionId: 'sess-unrelated-critical' } },
    // 6. Another desk's critical alert -> MUST NOT be silenced!
    { id: 'n6', source: 'chief-of-staff', type: 'cos.desk.alert', severity: 'critical', title: '其他席位紧急告警', entityRef: { kind: 'desk', id: 'desk_other', deskId: 'desk_other' } },
    // 7. forceShow notice -> MUST NOT be silenced!
    { id: 'n7', source: 'chief-of-staff', type: 'owner.notice', severity: 'warning', forceShow: true, title: '强制提醒', entityRef: { kind: 'desk', id: 'desk_dsh' } },
  ]

  const inActiveSeat = noticeMod.filterNoticesForActiveSeat(notices, {
    activePanelId: null,
    activeSessionId: 'sess-cos-active',
    focused: true,
    cosBus,
  })
  assert.deepEqual(inActiveSeat.map(n => n.id), ['n5', 'n6', 'n7'])

  // When all notices are same-source CoS notices in active seat, NoticeDock returns null
  const dockWhenAllSilenced = renderTree(react.createElement(noticeMod.NoticeDock, {
    notices: notices.slice(0, 4),
    mode: 'normal',
    quietHoursActive: false,
    activePanelId: null,
    activeSessionId: 'sess-cos-active',
    focused: true,
    cosBus,
    locale: 'zh',
    onAction: async () => {},
  }))
  assert.equal(dockWhenAllSilenced, null)

  // Outside active CoS seat (e.g., viewing task-board panel), CoS notices remain visible
  const onBoardPanel = noticeMod.filterNoticesForActiveSeat(notices.slice(0, 4), {
    activePanelId: 'task-board',
    activeSessionId: 'sess-cos-active',
    focused: true,
    cosBus,
  })
  assert.equal(onBoardPanel.length, 4)
})

test('W4-3: task-board header converges view options into single View menu, merges Needs You pill, reduces controls >= 40%, and keeps 1280px/768px single-row', () => {
  const { react, renderTree } = createStatefulReact()
  const { mod: boardMod } = loadBuiltModule(join(WB, 'task-board', 'lib', 'client.board.js'), react)
  assert.equal(typeof boardMod.createBoardPage, 'function')

  const state = {
    projects: [
      { id: 'prj_a', key: 'DSH', name: 'DSH', color: '#4f46e5', nextNumber: 4 },
      { id: 'prj_b', key: 'OPS', name: 'OPS', color: '#0ea5e9', nextNumber: 2 },
    ],
    stages: [
      { id: 'stg_prog', projectId: null, name: 'In Progress', category: 'started', color: '#2563eb', position: 1 },
      { id: 'stg_waiting', projectId: null, name: 'Needs Me', category: 'started', color: '#d97706', position: 2 },
      { id: 'stg_done', projectId: null, name: 'Done', category: 'completed', color: '#16a34a', position: 3 },
    ],
    labels: [],
    routines: [],
    tasks: [
      // Task 1: both waiting stage AND live needs_attention -> must be counted ONCE!
      { id: 't1', projectId: 'prj_a', number: 1, title: 'Overlap waiting + attn', statusId: 'stg_waiting', priority: 'high', labelIds: [], sessionIds: ['s1'], position: 1, createdAt: 1, updatedAt: 1 },
      // Task 2: live ready in started stage -> counted once
      { id: 't2', projectId: 'prj_a', number: 2, title: 'Live ready task', statusId: 'stg_prog', priority: 'medium', labelIds: [], sessionIds: ['s2'], position: 2, createdAt: 2, updatedAt: 2 },
      // Task 3: waiting stage only -> counted once
      { id: 't3', projectId: 'prj_b', number: 1, title: 'Waiting stage only', statusId: 'stg_waiting', priority: 'low', labelIds: [], sessionIds: [], position: 3, createdAt: 3, updatedAt: 3 },
    ],
    settings: {},
  }
  const runtime = {
    s1: { state: 'needs_attention', reason: 'approval' },
    s2: { state: 'ready' },
  }
  const snap = {
    state,
    runtime,
    loading: false,
    error: null,
    selectedTaskId: null,
    pendingTaskRef: null,
    navTarget: null,
    navSeq: 0,
    capabilities: { canManageStages: true },
  }
  const store = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refresh: async () => {},
    selectTask: () => {},
    consumePendingTask: () => {},
    consumeNavTarget: () => {},
    operate: async () => ({ ok: true }),
  }
  const { BoardPage } = boardMod.createBoardPage({
    store,
    ctx: (() => {
      const dicts = new Map()
      return {
        get: () => null,
        slots: { entriesOfSlot: () => [] },
        locale: {
          active: 'zh',
          getSnapshot: () => ({ active: 'zh' }),
          register(ns, a, b) {
            const cur = dicts.get(ns) ?? {}
            if (typeof a === 'string' && b && typeof b === 'object') {
              dicts.set(ns, { ...cur, [a]: { ...cur[a], ...b } })
            } else if (a && typeof a === 'object') {
              dicts.set(ns, { ...cur, ...a })
            }
            return () => {}
          },
          subscribe: () => () => {},
          bind(ns) {
            return (k, vars) => {
              let s = dicts.get(ns)?.zh?.[k] ?? dicts.get(ns)?.en?.[k] ?? k
              if (vars) for (const [vk, vv] of Object.entries(vars)) s = s.replaceAll(`{${vk}}`, String(vv))
              return s
            }
          },
        },
      }
    })(),
    locale: { active: 'zh', subscribe: () => () => {} },
    navigateSession: () => {},
    openSession: () => {},
    renderBack: () => null,
  })
  const tree = renderTree(react.createElement(BoardPage, {}))
  let headerNode = null
  walk(tree, n => { if (n.type === 'header' && n.props?.className === 'tbp-top') headerNode = n })
  assert.ok(headerNode, 'Missing <header class="tbp-top">')

  // Count top-level interactive controls inside header (buttons, inputs, SegmentedTabs)
  const headerControls = []
  let attnPillCount = 0
  let needsYouPill = null
  let viewMenuNode = null
  let scopeMenuBtn = null
  let moreMenuBtn = null

  walk(headerNode, n => {
    if (n.type === 'button') {
      headerControls.push(n)
      if (n.props?.className?.includes('tbp-attn-pill')) attnPillCount += 1
      if (n.props?.['data-board-needs-you'] === 'true') needsYouPill = n
      if (n.props?.['data-board-scope-menu'] === 'true') scopeMenuBtn = n
      if (n.props?.['data-board-more-menu'] === 'true') moreMenuBtn = n
    } else if (n.type === 'input' || n.type === 'SegmentedTabs') {
      headerControls.push(n)
    } else if (n.type === 'Menu' && Array.isArray(n.props?.items)) {
      if (n.props.items.some(it => it.id === 'group:stage')) viewMenuNode = n
    }
  })

  // 1. Unified Needs You pill (zero duplicate tbp-attn-pill; deduplicated count = 3 across overlapping t1 + t2 + t3)
  assert.equal(attnPillCount, 0, 'Duplicate tbp-attn-pill must be eliminated')
  assert.ok(needsYouPill, 'Unified 等你处理 pill must render')
  assert.match(collectText(needsYouPill), /等你处理 \(3\)/)

  // 2. Single View menu converges group / swimlane / sort / compact mode
  assert.ok(viewMenuNode, 'Unified 视图 popover menu must exist')
  const viewIds = new Set(viewMenuNode.props.items.map(it => it.id))
  for (const required of ['group:stage', 'group:priority', 'swim:none', 'swim:project', 'sort:manual', 'sort:due', 'toggle:compact']) {
    assert.ok(viewIds.has(required), `View menu missing ${required}`)
  }
  assert.ok(scopeMenuBtn, 'Single scope dropdown must exist')
  assert.ok(moreMenuBtn, 'Single overflow actions menu must exist')

  // 3. Top-level control count <= 8 (baseline pre-W4 was 16 collapsed / 20 expanded => >= 50% reduction, well above >= 40%)
  assert.ok(headerControls.length <= 8, `Expected <= 8 top-level header controls, got ${headerControls.length}`)

  // 4. CSS guarantees 1280px and 768px single-row non-wrapping (wrapping only at <= 640px)
  const stylesSrc = readFileSync(join(WB, 'task-board', 'src', 'board', 'client.styles.js'), 'utf8')
  assert.match(stylesSrc, /\.tbp-row-head\{[^}]*flex-wrap:nowrap/)
  assert.match(stylesSrc, /\.tbp-row-tools\{[^}]*flex-wrap:nowrap/)
  assert.match(stylesSrc, /\.tbp-controls\{[^}]*flex-wrap:nowrap/)
  assert.doesNotMatch(stylesSrc, /@container \(max-width:960px\)\{\.tbp-row-head/)
  const mq768Idx = stylesSrc.indexOf('@media (max-width:768px){')
  const mq640Idx = stylesSrc.indexOf('@media (max-width:640px){')
  assert.ok(mq768Idx > -1 && mq640Idx > mq768Idx, 'Expected @media (max-width:640px) after @media (max-width:768px)')
  const mq768Block = stylesSrc.slice(mq768Idx, mq640Idx)
  assert.doesNotMatch(mq768Block, /\.tbp-row-head\{display:grid/, '768px must NOT wrap .tbp-row-head into 2 rows')
  assert.doesNotMatch(mq768Block, /\.tbp-controls\{[^}]*flex:0 0 100%/, '768px must NOT wrap .tbp-controls onto a new row')
})
