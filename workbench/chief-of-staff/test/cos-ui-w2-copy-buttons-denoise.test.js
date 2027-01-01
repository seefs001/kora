import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const RAW_TECH_UID_RE = /\b(?:tsk|stg|chn|prj)_[a-z0-9]+\b/i
const RAW_REV_RE = /\brev\s+\d+\b/i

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
    useSyncExternalStore(sub, getSnap) {
      const k = nextKey()
      if (!refs.has(k)) {
        const unsub = typeof sub === 'function' ? sub(() => {}) : null
        refs.set(k, { current: unsub })
      }
      return getSnap()
    },
  }

  const renderTree = (node, depth = 0, path = 'r') => {
    if (!node || typeof node !== 'object' || depth > 50) return node
    if (Array.isArray(node)) return node.map((c, i) => renderTree(c, depth + 1, `${path}.${i}`))
    if (typeof node.type === 'function' && !node.type.__primitive) {
      activeComp = `${node.type.name || 'anon'}:${path}`
      hookIdx = 0
      const out = node.type(node.props)
      return renderTree(out, depth + 1, `${path}>`)
    }
    return {
      ...node,
      children: (node.children ?? []).map((c, i) => renderTree(c, depth + 1, `${path}.${i}`)),
    }
  }

  const flushEffects = async () => {
    for (const eff of pendingEffects.splice(0)) {
      const ret = eff()
      if (typeof ret === 'function') { /* ignore cleanup in test */ }
    }
    await new Promise(r => setTimeout(r, 15))
  }

  return { react, renderTree, flushEffects }
}

function makePrimitives() {
  const prim = (name, tag = 'div') => {
    const fn = function Primitive(props) {
      return { type: tag, props, children: [props.children].flat(Infinity).filter(v => v != null && v !== false && v !== true) }
    }
    fn.__primitive = name
    return fn
  }
  const noop = () => null
  const Button = prim('Button', 'button')
  const Checkbox = prim('Checkbox', 'input')
  const Tag = prim('Tag', 'span')
  const StateDot = prim('StateDot', 'span')
  const Modal = function Modal(props) {
    if (props.open === false) return null
    return {
      type: 'dialog',
      props,
      children: [props.title, props.children, props.footer].flat(Infinity).filter(v => v != null && v !== false && v !== true),
    }
  }
  Modal.__primitive = 'Modal'
  const DisclosureRow = function DisclosureRow(props) {
    return {
      type: 'div',
      props,
      children: [props.title, props.collapsedContent, props.headerAccessory, props.open ? props.children : null]
        .flat(Infinity).filter(v => v != null && v !== false && v !== true),
    }
  }
  const Menu = function Menu(props) {
    return {
      type: 'div',
      props,
      children: [props.anchor].flat(Infinity).filter(v => v != null && v !== false && v !== true),
    }
  }
  Menu.__primitive = 'Menu'
  const MenuSurface = prim('MenuSurface', 'div')
  const Tooltip = function Tooltip(props) {
    return { type: 'span', props, children: [props.children].flat(Infinity).filter(v => v != null && v !== false && v !== true) }
  }
  Tooltip.__primitive = 'Tooltip'
  const MarkdownText = function MarkdownText(props) {
    return { type: 'div', props, children: [props.text].filter(Boolean) }
  }
  MarkdownText.__primitive = 'MarkdownText'

  return {
    Button, Checkbox, Tag, StateDot, Modal, DisclosureRow, Menu, MenuSurface, Tooltip, MarkdownText,
    InspectButton: noop, Input: noop, TextShimmer: noop,
    Toast: { success: noop, error: noop },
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
  if (node.type === 'dialog' || node.type?.__primitive === 'Modal') {
    const parts = [node.props?.title, ...(node.children ?? []), node.props?.footer]
    return parts.map(collectText).join(' ')
  }
  return (node.children ?? []).map(collectText).join(' ')
}

function loadChunk(filePath, deps, extraGlobals = {}) {
  const baseDir = dirname(filePath)
  const chunkCache = new Map()
  let registered = null
  const vmWindow = {
    __ModuleLoader__: { load: rec => { registered = rec } },
    addEventListener() {},
    removeEventListener() {},
    location: { origin: 'http://localhost:3080' },
    ...(extraGlobals.window ?? {}),
  }
  const req = id => {
    if (Object.hasOwn(deps, id)) return deps[id]
    throw new Error(`Missing module ${id}`)
  }
  req.syncChunk = name => {
    const clean = String(name).replace(/^\.\//, '')
    if (chunkCache.has(clean)) return chunkCache.get(clean)
    let sub = null
    const prev = vmWindow.__ModuleLoader__.load
    vmWindow.__ModuleLoader__.load = rec => { sub = rec }
    try {
      vm.runInContext(readFileSync(join(baseDir, clean), 'utf8'), ctx, { filename: clean })
    } finally {
      vmWindow.__ModuleLoader__.load = prev
    }
    const exports = sub.factory(req)
    chunkCache.set(clean, exports)
    return exports
  }
  req.chunk = async name => req.syncChunk(name)
  const ctx = vm.createContext({
    window: vmWindow,
    globalThis: { fetch: extraGlobals.fetch ?? (async () => ({ ok: true, json: async () => ({}) })) },
    fetch: extraGlobals.fetch ?? (async () => ({ ok: true, json: async () => ({}) })),
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, console,
    navigator: { clipboard: { writeText: async () => {} } },
    HTMLElement: class HTMLElement {},
    Element: class Element {},
    ...extraGlobals,
  })
  ctx.window = vmWindow
  ctx.globalThis.window = vmWindow
  vm.runInContext(readFileSync(filePath, 'utf8'), ctx, { filename: filePath })
  assert.ok(registered?.factory, `module ${filePath} must register factory`)
  return { plugin: registered.factory(req), req, vmWindow }
}

function createZhLocaleStub() {
  const dicts = new Map()
  return {
    getSnapshot: () => ({ active: 'zh', language: 'zh', locale: 'zh-CN' }),
    subscribe: () => () => {},
    register(ns, langOrTables, maybeTable) {
      if (typeof langOrTables === 'string') {
        const cur = dicts.get(ns) ?? {}
        dicts.set(ns, { ...cur, [langOrTables]: maybeTable })
      } else if (langOrTables && typeof langOrTables === 'object') {
        dicts.set(ns, langOrTables)
      }
      return () => {}
    },
    bind(ns) {
      return key => dicts.get(ns)?.zh?.[key] ?? dicts.get(ns)?.en?.[key] ?? key
    },
  }
}

function buildCosChatHarness(overrides = {}) {
  const { react, renderTree, flushEffects } = createStatefulReact()
  const primitives = makePrimitives()
  const chatPath = fileURLToPath(new URL('../lib/client.chat.js', import.meta.url))
  const clientPath = fileURLToPath(new URL('../lib/client.js', import.meta.url))
  const locale = createZhLocaleStub()

  // Load main client.js once just to register its ZH dictionary
  const mainMod = loadChunk(clientPath, {
    react,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  })
  let registeredNs = 'dsh-chief-of-staff'
  const regLocale = {
    ...locale,
    register(ns, langOrTables, maybeTable) {
      registeredNs = ns
      return locale.register(ns, langOrTables, maybeTable)
    },
  }
  mainMod.plugin.apply({
    locale: regLocale,
    get: () => null,
    effect: () => {},
    inject: () => {},
    slots: { register: () => () => {}, inject: () => {} },
  })
  const tr = locale.bind(registeredNs)

  const { plugin: chatMod } = loadChunk(chatPath, {
    react,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  })

  const copied = []
  const openedTasks = []
  const openedSessions = []
  const desk = {
    id: 'dsh',
    name: 'DSH 总控',
    cwd: '/repo/dsh',
    dispatchDefaults: { useWorktree: true },
  }
  const snap = {
    loaded: true,
    desks: [{
      desk,
      buckets: {
        needsAttention: [],
        running: [{ taskId: 'tsk_abc12345', identifier: 'TASK-161', title: '人话词典落地', projectId: 'prj_general', projectName: 'General', stage: 'In Progress', statusId: 'stg_prog', sessionId: 'sess-worker-1', state: 'running' }],
        ready: [],
        awaitingReview: [],
        idleTasks: [],
        unblockedTodo: [],
        settledDispatched: [],
      },
      chains: [],
      inbox: [],
    }],
    defaultDeskId: 'dsh',
    sessionMap: new Map(),
    allBoardProjects: [{ id: 'prj_general', key: 'TASK', name: '通用项目', cwd: '/repo/dsh' }],
    allBoardStages: [
      { id: 'stg_prog', name: 'In Progress', category: 'started' },
      { id: 'stg_review', name: 'Review', category: 'started' },
      { id: 'stg_done', name: 'Done', category: 'completed' },
    ],
    projectClaimMap: {},
    availableEngines: null,
  }

  const views = chatMod.createChatViews({
    t: tr,
    tf: (fn, key, vars = {}) => String(fn(key)).replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? '')),
    trLookup: (fn, prefix, suffix) => (suffix ? fn(`${prefix}${suffix}`) : ''),
    stageLabel: (_tr, s) => s,
    reviewDetail: (_tr, r) => r.title || '',
    relTime: () => '',
    extractToolText: block => (Array.isArray(block?.content) ? block.content.map(c => c.text).join('\n') : (block?.text ?? '')),
    fetchJson: overrides.fetchJson ?? (async () => ({ cards: {} })),
    wrapTip: (_tip, el) => el,
    colorDot: () => null,
    isFn: v => typeof v === 'function',
    isComp: v => typeof v === 'function',
    isStr: v => typeof v === 'string' && v.length > 0,
    clippedText: (_cls, txt) => react.createElement('span', null, txt),
    btn: (p, ...c) => react.createElement(primitives.Button, p, ...c),
    panelRow: p => react.createElement('div', null, p?.title || ''),
    copyIdText: async text => { copied.push(text); return true },
    toastOk: () => {},
    toastErr: () => {},
    IconCompass: () => null,
    IconShift: () => null,
    IconBoardMini: () => null,
    useLocaleRev: () => 0,
    useSlice: sel => sel(snap),
    getSnap: () => snap,
    findViewBySession: () => snap.desks[0],
    syncAfterMutation: async () => {},
    refresh: async () => {},
    runTaskAction: async () => {},
    runRoutineNow: async () => {},
    stopChain: async () => {},
    resumeChain: async () => {},
    archiveEndedChains: async () => {},
    archiveChain: async () => {},
    loadModelCatalog: async () => null,
    stagesForProject: s => s,
    deskAlertStats: () => ({ blocked: 0, unread: 0 }),
    openSession: sid => openedSessions.push(sid),
    openArtifact: () => {},
    openBoardTask: target => openedTasks.push(target),
    openBoardRoutine: () => {},
    openDeskPanel: () => {},
    openDeskChat: () => {},
    registerChatLocale: (ns, tables) => locale.register(ns, tables),
    bindChatLocale: ns => locale.bind(ns),
  })

  return { react, primitives, views, renderTree, flushEffects, copied, openedTasks, openedSessions, tr }
}

test('W2-1: Expanded ActionCard, CosDispatchContextBar, and CosToolView leak zero raw UIDs, rev N, grantReason, or autonomy_l2; adRefs replaced by human links + copy debug button', async () => {
  const displayItems = {
    a1: {
      current: {
        v: 1, kind: 'task', id: 'tsk_abc12345', taskId: 'tsk_abc12345', identifier: 'TASK-161',
        deskId: 'dsh', projectId: 'prj_general', projectName: '通用项目',
        title: '落地人话词典', statusId: 'stg_prog', targetStatusId: 'stg_review', useWorktree: true,
      },
      first: {
        v: 1, kind: 'task', id: 'tsk_abc12345', taskId: 'tsk_abc12345', identifier: 'TASK-161',
        deskId: 'dsh', projectId: 'prj_general', projectName: '通用项目',
        title: '落地人话词典', statusId: 'stg_prog', targetStatusId: 'stg_review', useWorktree: true,
      },
      token: 'tok-a1',
    },
    a2: {
      current: { v: 1, kind: 'desk', id: 'dsh', deskId: 'dsh', name: 'DSH 总控' },
      first: { v: 1, kind: 'desk', id: 'dsh', deskId: 'dsh', name: 'DSH 总控' },
      token: 'tok-a2',
    },
    a3: {
      current: { v: 1, kind: 'loop', id: 'lp_1', loopId: 'lp_1', name: '夜间巡检', targetProjectNames: ['通用项目'] },
      first: { v: 1, kind: 'loop', id: 'lp_1', loopId: 'lp_1', name: '夜间巡检', targetProjectNames: ['通用项目'] },
      token: 'tok-a3',
    },
  }
  const h = buildCosChatHarness({
    fetchJson: async url => (url === '/chief-of-staff/action-displays'
      ? { cards: { 'card-w2': { deskId: 'dsh', items: displayItems } } }
      : {}),
  })

  // 1) ActionCard with dispatch (grantTier + grantReason + raw IDs), start_chain (chn_* + tsk_* + grantReason), upsert_loop (autonomy_l2 + prj_*)
  const cardProps = {
    sessionId: 'lead-w2',
    proposal: {
      cardId: 'card-w2',
      details: {
        deskId: 'dsh',
        actions: [
          {
            id: 'a1', op: 'dispatch', label: '派发 W2 改造', title: '落地人话词典',
            taskId: 'tsk_abc12345', identifier: 'TASK-161', projectId: 'prj_general',
            grantTier: 'edit_verify', grantReason: 'Owner explicitly approved local edit grantReason text',
            useWorktree: true, recommended: true,
          },
          {
            id: 'a2', op: 'start_chain', label: '执行多步任务',
            chainId: 'chn_9988aabb', taskIds: ['tsk_abc12345', 'TASK-162'],
            maxGrantTier: 'edit_verify', workspaceStrategy: 'local_direct', ttlMinutes: 60,
            grantReason: 'Owner explicitly approved chain grantReason text',
            recommended: false,
          },
          {
            id: 'a3', op: 'upsert_loop', label: '更新夜间巡检',
            loopId: 'nightly', mode: 'autonomy_l2', cron: '0 3 * * *',
            allowedProjects: ['prj_general'], enabled: true, recommended: false,
          },
        ],
      },
    },
    decision: {
      cardId: 'card-w2',
      phase: 'pending',
      data: { deskId: 'dsh', results: { a1: { sessionId: 'sess-worker-1', taskId: 'tsk_abc12345', identifier: 'TASK-161' } } },
    },
    act: async () => ({ status: 'settled' }),
  }

  let tree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, cardProps))
  await h.flushEffects()
  tree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, cardProps))

  const expandBtns = collectNodes(tree, n => n.type === 'button' && n.props?.['data-cos-expand'])
  assert.equal(expandBtns.length, 3, 'all 3 action rows have expand buttons')
  for (const btn of expandBtns) btn.props.onClick({ stopPropagation() {} })
  tree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, cardProps))

  const expandedPanels = collectNodes(tree, n => n.props?.['data-cos-expanded'])
  assert.equal(expandedPanels.length, 3, 'all 3 action rows expanded')
  const expandedText = collectText(tree)
  assert.equal(RAW_TECH_UID_RE.test(expandedText), false, `Expanded ActionCard leaked raw UID: ${expandedText}`)
  assert.equal(RAW_REV_RE.test(expandedText), false, `Expanded ActionCard leaked rev N: ${expandedText}`)
  assert.equal(expandedText.includes('grantReason'), false, `Expanded ActionCard leaked grantReason: ${expandedText}`)
  assert.equal(expandedText.includes('autonomy_l2'), false, `Expanded ActionCard leaked autonomy_l2: ${expandedText}`)
  assert.equal(expandedText.includes('原始引用'), false, 'adRefs row must be removed')
  assert.ok(expandedText.includes('可改代码'), `grantTier must use human consequence language (可改代码), got: ${expandedText}`)
  assert.ok(expandedText.includes('自动预查'), `autonomy_l2 must map to 人话 自动预查, got: ${expandedText}`)
  assert.ok(expandedText.includes('查看任务'), `human task link must be present, got: ${expandedText}`)
  assert.ok(expandedText.includes('打开原会话'), `human session link must be present, got: ${expandedText}`)
  assert.ok(expandedText.includes('复制调试信息'), `secondary copy debug button must be available, got: ${expandedText}`)

  const copyBtns = collectNodes(tree, n => n.props?.['data-cos-copy-debug'])
  assert.ok(copyBtns.length >= 1, 'copy debug button rendered in expanded panel')
  await copyBtns[0].props.onClick({ stopPropagation() {} })
  assert.ok(h.copied[0]?.includes('tsk_abc12345'), 'clicking copy debug copies underlying debug IDs on demand')

  // 2) CosDispatchContextBar expanded
  const dcRaw = [
    '[Desk shared context]',
    'Desk: DSH 总控 (dsh)',
    'Shared Wiki: ~/.dsh/fs/board/chief-of-staff/desks/dsh/wiki/index.md',
    '',
    '[Task binding]',
    JSON.stringify({
      dispatchId: '5d274077-3257-418e-9a48-dcfff3e4675a',
      boundTask: { uid: 'tsk_myco13y45wpcf8', id: 'TASK-161', rev: 4 },
      inputs: [{ uid: 'tsk_myco13x48d6of1', id: 'TASK-160', rev: 6 }],
      grantTier: 'edit_verify',
      capabilities: ['read', 'edit', 'verify'],
      writeScope: 'Edit local files for tsk_myco13y45wpcf8 in chn_7777aaaa rev 4',
      targetStage: 'stg_review',
    }),
  ].join('\n')

  let dcTree = h.renderTree(h.react.createElement(h.views.CosDispatchContextBar, { raw: dcRaw, sessionId: 'lead-w2' }))
  const dcToggle = collectNodes(dcTree, n => n.type === 'button' && n.props?.className === 'cos-dc-bar')[0]
  assert.ok(dcToggle, 'CosDispatchContextBar toggle exists')
  dcToggle.props.onClick()
  dcTree = h.renderTree(h.react.createElement(h.views.CosDispatchContextBar, { raw: dcRaw, sessionId: 'lead-w2' }))

  const dcText = collectText(dcTree)
  assert.equal(RAW_TECH_UID_RE.test(dcText), false, `CosDispatchContextBar leaked raw UID: ${dcText}`)
  assert.equal(RAW_REV_RE.test(dcText), false, `CosDispatchContextBar leaked rev N: ${dcText}`)
  assert.equal(dcText.includes('grantTier'), false, `CosDispatchContextBar leaked grantTier: ${dcText}`)
  assert.equal(dcText.includes('autonomy_l2'), false, `CosDispatchContextBar leaked autonomy_l2: ${dcText}`)
  assert.ok(dcText.includes('可改代码'), `CosDispatchContextBar must express grant in consequence wording: ${dcText}`)
  assert.ok(dcText.includes('TASK-161'), 'CosDispatchContextBar preserves readable task identifier')

  // 3) CosToolRow expanded for cos_overview, cos_chain, cos_dispatch, cos_propose
  const toolCases = [
    {
      toolName: 'cos_overview',
      expectedTitle: '查看当前进展',
      block: {
        kind: 'tool-result',
        call: { argsRaw: JSON.stringify({ deskId: 'dsh' }) },
        content: [{ type: 'text', text: JSON.stringify({ ok: true, desk: { id: 'dsh', name: 'DSH 总控' }, buckets: { needsAttention: [{ id: 'tsk_1' }], running: [], ready: [{ id: 'tsk_2' }] } }) }],
      },
    },
    {
      toolName: 'cos_chain',
      expectedTitle: '多步任务',
      block: {
        kind: 'tool-result',
        call: { argsRaw: JSON.stringify({ action: 'start', chainId: 'chn_4455ccdd', taskIds: ['tsk_abc12345'] }) },
        content: [{
          type: 'text',
          text: JSON.stringify({
            ok: true,
            chain: {
              chainId: 'chn_4455ccdd',
              title: 'Kora UI/UX 重构',
              status: 'active',
              grantReason: 'Owner explicitly approved grantReason',
              steps: [{ taskId: 'tsk_abc12345', identifier: 'TASK-161', status: 'running' }],
            },
          }),
        }],
      },
    },
    {
      toolName: 'cos_dispatch',
      expectedTitle: '派发任务',
      block: {
        kind: 'tool-result',
        call: { argsRaw: JSON.stringify({ taskId: 'tsk_abc12345', grantTier: 'edit_commit_push', grantReason: 'secret grantReason' }) },
        content: [{
          type: 'text',
          text: JSON.stringify({
            ok: true, taskId: 'tsk_abc12345', identifier: 'TASK-161', title: '人话词典落地',
            grantTier: 'edit_commit_push', sessionId: 'sess-worker-1',
          }),
        }],
      },
    },
    {
      toolName: 'cos_propose',
      expectedTitle: '发起确认提案',
      block: {
        kind: 'tool-result',
        call: { argsRaw: JSON.stringify({ title: '提交 tsk_abc12345 方案', actions: [{ op: 'dispatch', label: '处理 tsk_abc12345' }] }) },
        content: [{ type: 'text', text: JSON.stringify({ ok: true, title: '提交 tsk_abc12345 方案', actions: [{ op: 'dispatch', label: '处理 tsk_abc12345' }] }) }],
      },
    },
  ]

  for (const tc of toolCases) {
    const toolTree = h.renderTree(h.react.createElement(h.views.CosToolRow, {
      toolName: tc.toolName,
      phase: 'settled',
      block: tc.block,
      sessionId: 'lead-w2',
      useDisclosure: () => ({ expanded: true, toggle: () => {} }),
    }))
    const toolText = collectText(toolTree)
    assert.ok(toolText.includes(tc.expectedTitle), `Tool ${tc.toolName} must show human title "${tc.expectedTitle}", got: ${toolText}`)
    assert.equal(RAW_TECH_UID_RE.test(toolText), false, `CosToolRow(${tc.toolName}) leaked raw UID: ${toolText}`)
    assert.equal(RAW_REV_RE.test(toolText), false, `CosToolRow(${tc.toolName}) leaked rev N: ${toolText}`)
    assert.equal(toolText.includes('grantReason'), false, `CosToolRow(${tc.toolName}) leaked grantReason: ${toolText}`)
    assert.equal(toolText.includes('autonomy_l2'), false, `CosToolRow(${tc.toolName}) leaked autonomy_l2: ${toolText}`)
    assert.equal(/读取席位态势|链式授权|ChainGrant/.test(toolText), false, `CosToolRow(${tc.toolName}) leaked legacy jargon: ${toolText}`)
  }
})

test('W2-2: Strict L1-L4 button hierarchy — every card/modal has <= 1 primary button and high-risk/retry/delete/merge/push/chain-control actions are NEVER primary', async () => {
  const displayItems = {
    safe1: { current: { v: 1, kind: 'task', id: 'tsk_1', identifier: 'TASK-1', title: 'Safe local edit', projectId: 'prj_general', projectName: '通用项目' }, first: { v: 1, kind: 'task', id: 'tsk_1', identifier: 'TASK-1', title: 'Safe local edit', projectId: 'prj_general', projectName: '通用项目' }, token: 't1' },
    push1: { current: { v: 1, kind: 'task', id: 'tsk_2', identifier: 'TASK-2', title: 'Commit and push', projectId: 'prj_general', projectName: '通用项目' }, first: { v: 1, kind: 'task', id: 'tsk_2', identifier: 'TASK-2', title: 'Commit and push', projectId: 'prj_general', projectName: '通用项目' }, token: 't2' },
    merge1: { current: { v: 1, kind: 'pr', repo: 'acme/app', prNumber: 42, headSha: 'a'.repeat(40), mergeMethod: 'squash' }, first: { v: 1, kind: 'pr', repo: 'acme/app', prNumber: 42, headSha: 'a'.repeat(40), mergeMethod: 'squash' }, token: 't3' },
    del1: { current: { v: 1, kind: 'loop', id: 'lp_1', loopId: 'lp_1', name: 'Old loop' }, first: { v: 1, kind: 'loop', id: 'lp_1', loopId: 'lp_1', name: 'Old loop' }, token: 't4' },
    stop1: { current: { v: 1, kind: 'desk', id: 'dsh', deskId: 'dsh', name: 'DSH' }, first: { v: 1, kind: 'desk', id: 'dsh', deskId: 'dsh', name: 'DSH' }, token: 't5' },
  }
  const h = buildCosChatHarness({
    fetchJson: async url => (url === '/chief-of-staff/action-displays'
      ? {
          cards: {
            'card-mixed': { deskId: 'dsh', items: displayItems },
            'card-highrisk': { deskId: 'dsh', items: { push1: displayItems.push1 } },
            'card-del': { deskId: 'dsh', items: { del1: displayItems.del1 } },
            'card-stop': { deskId: 'dsh', items: { stop1: displayItems.stop1 } },
          },
        }
      : {}),
  })

  // Case A: Mixed ActionCard with safe dispatch + high-risk PR merge + failed item retry
  const mixedProps = {
    sessionId: 'lead-w2',
    proposal: {
      cardId: 'card-mixed',
      details: {
        deskId: 'dsh',
        actions: [
          { id: 'safe1', op: 'dispatch', label: '安全本地改动', title: 'Safe local edit', projectId: 'prj_general', grantTier: 'edit_verify', recommended: true },
          { id: 'push1', op: 'dispatch', label: '提交并推送', title: 'Commit and push', projectId: 'prj_general', grantTier: 'edit_commit_push', recommended: true },
          { id: 'merge1', op: 'pr_merge', label: '合入 PR #42', repo: 'acme/app', number: 42, mergeMethod: 'squash', expectedHeadSha: 'a'.repeat(40) },
        ],
      },
    },
    decision: {
      cardId: 'card-mixed',
      phase: 'partial',
      data: { deskId: 'dsh', results: { push1: { ok: false, error: 'Push rejected' } } },
    },
    act: async () => ({ status: 'settled' }),
  }
  let mixedTree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, mixedProps))
  await h.flushEffects()
  mixedTree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, mixedProps))

  const allBtns = collectNodes(mixedTree, n => n.type === 'button' || n.type?.__primitive === 'Button')
  const primaryBtns = allBtns.filter(b => b.props?.variant === 'primary')
  assert.ok(primaryBtns.length <= 1, `ActionCard must have <= 1 primary button, got ${primaryBtns.length}`)
  // High-risk PR merge button must NOT be primary
  const mergeBtn = allBtns.find(b => collectText(b).includes('确认合入'))
  assert.ok(mergeBtn, 'PR merge button must render')
  assert.notEqual(mergeBtn.props.variant, 'primary', 'PR merge button must NOT be primary')
  // Per-row retry button must NOT be primary
  const retryBtn = allBtns.find(b => b.props?.['data-cos-retry'])
  assert.ok(retryBtn, 'Retry button must render for failed item')
  assert.notEqual(retryBtn.props.variant, 'primary', 'Retry button must NOT be primary')
  // Irreversible edit_commit_push item must be unchecked by default
  const checkboxes = collectNodes(mixedTree, n => n.type?.__primitive === 'Checkbox' || n.type === 'input')
  assert.equal(checkboxes[0].props.checked, true, 'safe recommended item checked by default')
  assert.equal(checkboxes[1].props.checked, false, 'edit_commit_push irreversible item unchecked by default')

  // Case B: Card selecting high-risk irreversible action (edit_commit_push) downgrades execute button from primary -> outline
  const hrProps = {
    sessionId: 'lead-w2',
    proposal: {
      cardId: 'card-highrisk',
      details: {
        deskId: 'dsh',
        actions: [
          { id: 'push1', op: 'dispatch', label: '提交并推送', title: 'Commit and push', projectId: 'prj_general', grantTier: 'edit_commit_push', recommended: true },
        ],
      },
    },
    act: async () => ({ status: 'settled' }),
  }
  let hrTree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, hrProps))
  await h.flushEffects()
  hrTree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, hrProps))
  const hrCb = collectNodes(hrTree, n => n.type?.__primitive === 'Checkbox' || n.type === 'input')[0]
  assert.equal(hrCb.props.checked, false, 'single irreversible action unchecked by default')
  hrCb.props.onChange(true)
  hrTree = h.renderTree(h.react.createElement(h.views.CosActionCardBody, hrProps))
  const hrPrimaries = collectNodes(hrTree, n => n.props?.variant === 'primary')
  assert.equal(hrPrimaries.length, 0, 'executing edit_commit_push irreversible action must NOT use primary button')

  // Case C: Destructive delete_loop & stop_chain actions also never use primary
  for (const [cardId, action] of [
    ['card-del', { id: 'del1', op: 'delete_loop', label: '删除循环', loopId: 'lp_1' }],
    ['card-stop', { id: 'stop1', op: 'stop_chain', label: '暂停多步任务', chainId: 'chn_11223344' }],
  ]) {
    const p = { sessionId: 'lead-w2', proposal: { cardId, details: { deskId: 'dsh', actions: [action] } }, act: async () => ({ status: 'settled' }) }
    let t = h.renderTree(h.react.createElement(h.views.CosActionCardBody, p))
    await h.flushEffects()
    t = h.renderTree(h.react.createElement(h.views.CosActionCardBody, p))
    assert.equal(collectNodes(t, n => n.props?.variant === 'primary').length, 0, `${action.op} must NOT render a primary button`)
  }
})

test('W2-3: Event Router NoticeDock hides normal push-channel technical tags, shows warning only on failure, and cross-plugin Chinese dictionary unifies 等你处理 / 待确认', async () => {
  const { react, renderTree, flushEffects } = createStatefulReact()
  const primitives = makePrimitives()
  const erPath = fileURLToPath(new URL('../../event-router/lib/client.js', import.meta.url))
  const locale = createZhLocaleStub()

  const noticesNormal = [
    { id: 'n1', type: 'session.attention', source: 'event-router', severity: 'warning', title: '任务审批阻塞', summary: '等待你确认改动', barkStatus: 'accepted', barkMirrored: true, entityRef: { kind: 'session', sessionId: 's1' } },
    { id: 'n2', type: 'board.attention', source: 'task-board', severity: 'warning', title: '构建需要拍板', summary: '请决定发布窗口', barkStatus: 'pending', barkEtaAt: Date.now() + 25000, entityRef: { kind: 'task', id: 'tsk_1' } },
    { id: 'n3', type: 'herdr.attention', source: 'herdr', severity: 'warning', title: '终端等待输入', summary: '确认密码提示', deliveryPolicy: 'dsh_only', entityRef: { kind: 'terminal', address: 'main' } },
  ]
  const noticesWithFailure = [
    ...noticesNormal,
    { id: 'n4', type: 'session.error', source: 'event-router', severity: 'critical', title: '推送告警测试', summary: '手机通道异常', barkStatus: 'failed', entityRef: { kind: 'session', sessionId: 's2' } },
  ]
  let currentNotices = noticesNormal

  const erFetch = async url => {
    if (String(url).includes('event-router/notices')) {
      return { ok: true, json: async () => ({ items: currentNotices, mode: 'normal', quietHoursActive: false }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  }

  const { plugin: erPlugin } = loadChunk(erPath, {
    react,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  }, { fetch: erFetch })

  const slots = new Map()
  const cleanups = []
  erPlugin.apply({
    locale,
    get: () => null,
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    inject() {},
    slots: {
      inject(_name, fn) { const r = fn(); if (r && typeof r[Symbol.iterator] === 'function') Array.from(r) },
      register(opts, comp) { slots.set(opts.id || opts.name, comp); return () => {} },
    },
  })
  const NoticeDockHost = slots.get('event-router.notice-dock')
  assert.ok(NoticeDockHost, 'NoticeDockHost registered')

  // Normal state: zero technical channel tags (仅 DSH / 已推手机 / s 后推手机) + unified title 等你处理
  renderTree(react.createElement(NoticeDockHost, { usePanelInfo: sel => sel({ activePanelId: null }) }))
  await flushEffects()
  const normalTree = renderTree(react.createElement(NoticeDockHost, { usePanelInfo: sel => sel({ activePanelId: null }) }))
  const normalText = collectText(normalTree)
  assert.ok(normalText.includes('等你处理'), `NoticeDock header must use unified 等你处理, got: ${normalText}`)
  assert.equal(/仅\s*DSH|已推手机|\d+s\s*后推手机|DSH only|Phone sent/.test(normalText), false, `Normal notice dock leaked channel tags: ${normalText}`)
  assert.equal(normalText.includes('推手机失败'), false, 'No failure warning when no delivery failed')

  // Failure state: renders lightweight 推手机失败 warning without reintroducing normal tags
  currentNotices = [noticesWithFailure[3]]
  const { react: react2, renderTree: renderTree2, flushEffects: flush2 } = createStatefulReact()
  const { plugin: erPlugin2 } = loadChunk(erPath, {
    react: react2,
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  }, { fetch: erFetch })
  const slots2 = new Map()
  erPlugin2.apply({
    locale: createZhLocaleStub(),
    get: () => null,
    effect() {},
    inject() {},
    slots: {
      inject(_name, fn) { const r = fn(); if (r && typeof r[Symbol.iterator] === 'function') Array.from(r) },
      register(opts, comp) { slots2.set(opts.id || opts.name, comp); return () => {} },
    },
  })
  const DockFail = slots2.get('event-router.notice-dock')
  renderTree2(react2.createElement(DockFail, { usePanelInfo: sel => sel({ activePanelId: null }) }))
  await flush2()
  const failTree = renderTree2(react2.createElement(DockFail, { usePanelInfo: sel => sel({ activePanelId: null }) }))
  const failText = collectText(failTree)
  assert.ok(failText.includes('推手机失败'), `Failed bark delivery must surface lightweight warning, got: ${failText}`)
  assert.equal(/仅\s*DSH|已推手机|\d+s\s*后推手机/.test(failText), false)
  for (const d of cleanups) d()

  // Cross-plugin Chinese dictionary alignment check
  const tbZhSrc = readFileSync(fileURLToPath(new URL('../../task-board/src/board/client.i18n-zh.js', import.meta.url)), 'utf8')
  assert.equal(/待关注|需要我|待我处理/.test(tbZhSrc), false, 'task-board zh dictionary must converge 待关注/需要我/待我处理 into 等你处理')
  assert.ok(tbZhSrc.includes("needsAttention: '等你处理 ({n})'"))
  assert.ok(tbZhSrc.includes("needsMePill: '等你处理 ({n})'"))

  const erPageI18nSrc = readFileSync(fileURLToPath(new URL('../../event-router/src/page/i18n.js', import.meta.url)), 'utf8')
  assert.equal(/仅 DSH 消息窗|待关注|需要我|待我处理|待验收|可验收|待核实|待复核/.test(erPageI18nSrc), false, 'event-router page i18n must drop legacy jargon')

  const cosClientSrc = readFileSync(fileURLToPath(new URL('../src/client.js', import.meta.url)), 'utf8')
  assert.equal(/待我处理|待验收|可验收|待核实|待复核|席位态势/.test(cosClientSrc), false, 'chief-of-staff client.js must drop legacy jargon')
})
