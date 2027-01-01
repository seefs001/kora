import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { guardPrimitives } from '../../_test-utils/dsh-contract.mjs'

const CHAT_LIB = fileURLToPath(new URL('../lib/client.chat.js', import.meta.url))
const CHEAT_SRC = fileURLToPath(new URL('../../cheat-sheet/src/client.js', import.meta.url))
const HERDR_SRC = fileURLToPath(new URL('../../herdr/src/client.js', import.meta.url))
const ROUTER_NOTICE_SRC = fileURLToPath(new URL('../../event-router/src/client.notice.js', import.meta.url))

function createHookReact() {
  const states = []
  const refs = []
  let stateIdx = 0
  let refIdx = 0
  return {
    reset() {
      stateIdx = 0
      refIdx = 0
    },
    react: {
      Fragment: Symbol.for('react.fragment'),
      createElement(type, props, ...children) {
        return { type, props: props ?? {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false) }
      },
      cloneElement(el, props) {
        return { ...el, props: { ...el.props, ...props } }
      },
      useState(init) {
        const i = stateIdx++
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init
        return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
      },
      useRef(init) {
        const i = refIdx++
        if (!(i in refs)) refs[i] = { current: init }
        return refs[i]
      },
      useMemo(fn) { return fn() },
      useEffect() {},
      useId() { return 'gh-test-id' },
      useSyncExternalStore(_sub, getSnap) { return getSnap() },
    },
  }
}

function loadChatChunk(react) {
  let registered = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load: rec => { registered = rec } },
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
      removeEventListener() {},
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, value: { entities: {} } }) }),
    AbortController,
    setTimeout,
    clearTimeout,
    URL,
    JSON,
    Map,
    Set,
    RegExp,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Math,
  }
  vm.runInNewContext(readFileSync(CHAT_LIB, 'utf8'), sandbox, { filename: CHAT_LIB })
  assert.ok(registered, 'client.chat.js should register via __ModuleLoader__')

  const prims = guardPrimitives({
    Button: function Button(p) { return { type: 'Button', props: p } },
    HoverCard: function HoverCard(p) { return { type: 'HoverCard', props: p } },
    HoverCardGroup: function HoverCardGroup(p) { return { type: 'HoverCardGroup', props: p } },
    Modal: function Modal(p) { return { type: 'Modal', props: p } },
    ReferenceChip: function ReferenceChip(p) { return { type: 'ReferenceChip', props: p } },
    StateDot: function StateDot(p) { return { type: 'StateDot', props: p } },
    IconChevronDownOutlineRegular: () => null,
    IconCopyOutlineRegular: () => null,
    IconLinkOutlineRegular: () => null,
    IconQuoteOutlineRegular: () => null,
    IconRightUpOutlineRegular: () => null,
    IconShieldOutlineRegular: () => null,
    IconWarningTriangleOutlineRegular: () => null,
  })

  const mod = registered.factory(id => {
    if (id === 'react') return react
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return prims
    throw new Error(`unexpected require(${id})`)
  })
  return { mod, meta: registered.meta(), prims }
}

function expandTree(node) {
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    const fnName = node.type.name
    if (fnName === 'HoverCard' || fnName === 'StateDot' || fnName === 'Modal' || fnName === 'Button' || fnName === 'ReferenceChip') {
      const expandedProps = { ...node.props }
      if ('anchor' in expandedProps) expandedProps.anchor = expandTree(expandedProps.anchor)
      if ('content' in expandedProps) expandedProps.content = expandTree(expandedProps.content)
      if ('footer' in expandedProps) expandedProps.footer = expandTree(expandedProps.footer)
      return { ...node, props: expandedProps, children: (node.children ?? []).map(expandTree) }
    }
    if (fnName === 'HoverCardGroup') {
      return { ...node, children: (node.children ?? []).map(expandTree) }
    }
    const rendered = node.type({ ...node.props, children: node.children })
    return expandTree(rendered)
  }
  return { ...node, children: (node.children ?? []).map(expandTree) }
}

function walkTree(node, visit) {
  if (!node || typeof node !== 'object') return
  visit(node)
  if (node.props) {
    if (node.props.anchor && typeof node.props.anchor === 'object') walkTree(node.props.anchor, visit)
    if (node.props.content && typeof node.props.content === 'object') walkTree(node.props.content, visit)
    if (node.props.footer && typeof node.props.footer === 'object') walkTree(node.props.footer, visit)
  }
  for (const child of node.children ?? []) {
    if (Array.isArray(child)) child.forEach(c => walkTree(c, visit))
    else walkTree(child, visit)
  }
}

function collectText(node, out = []) {
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (!node || typeof node !== 'object') return out
  for (const child of node.children ?? []) collectText(child, out)
  return out
}

async function renderCardWithEntity(entity, locale = 'zh') {
  const hookHost = createHookReact()
  const { mod, meta } = loadChatChunk(hookHost.react)
  const resolvedKey = entity.key
  const views = mod.createChatViews({
    openExternal() {},
    copyText() {},
    insertReference() {},
    getInputActions: () => null,
    readLocale: () => locale,
    subscribeLocale: () => () => {},
    formatAgo: v => v,
    LazyChecksDrawer: null,
    t: k => k,
  })
  // Seed store via fetch mock by overriding global fetch inside createStore's sandbox? Simpler: load chunk with custom fetch!
  views.dispose()

  let registered = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load: rec => { registered = rec } },
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
      removeEventListener() {},
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    fetch: async () => ({
      ok: true,
      json: async () => ({ ok: true, value: { mode: 'auto', entities: { [resolvedKey]: entity } } }),
    }),
    AbortController,
    setTimeout: fn => { fn(); return 1 },
    clearTimeout() {},
    URL, JSON, Map, Set, RegExp, Number, String, Boolean, Array, Object, Math,
  }
  vm.runInNewContext(readFileSync(CHAT_LIB, 'utf8'), sandbox, { filename: CHAT_LIB })
  const prims = guardPrimitives({
    Button: function Button(p) { return { type: 'Button', props: p } },
    HoverCard: function HoverCard(p) { return { type: 'HoverCard', props: p } },
    HoverCardGroup: function HoverCardGroup(p) { return { type: 'HoverCardGroup', props: p } },
    Modal: function Modal(p) { return { type: 'Modal', props: p } },
    ReferenceChip: function ReferenceChip(p) { return { type: 'ReferenceChip', props: p } },
    StateDot: function StateDot(p) { return { type: 'StateDot', props: p } },
    IconChevronDownOutlineRegular: () => null,
    IconCopyOutlineRegular: () => null,
    IconLinkOutlineRegular: () => null,
    IconQuoteOutlineRegular: () => null,
    IconRightUpOutlineRegular: () => null,
    IconShieldOutlineRegular: () => null,
    IconWarningTriangleOutlineRegular: () => null,
  })
  const mod2 = registered.factory(id => {
    if (id === 'react') return hookHost.react
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return prims
    throw new Error(`unexpected require(${id})`)
  })
  const views2 = mod2.createChatViews({
    openExternal() {},
    copyText() {},
    insertReference() {},
    getInputActions: () => null,
    readLocale: () => locale,
    subscribeLocale: () => () => {},
    formatAgo: v => v,
    LazyChecksDrawer: null,
    t: k => k,
  })

  const refUrl = entity.url || `https://github.com/${entity.fullName}/pull/${entity.number}`
  const ref = mod2.extractRefsFromText(refUrl)[0]
  views2.store.request('sess-1', [ref])
  await new Promise(resolve => setImmediate(resolve))

  const snapshot = {
    locations: { getTurn: () => ['n1'] },
    nodes: new Map([['n1', { kind: 'assistant-step', data: { blocks: [{ kind: 'text', text: refUrl }] } }]]),
  }
  const renderNow = () => {
    hookHost.reset()
    return expandTree(views2.GitHubTurnTailCard({
      sessionId: 'sess-1',
      turn: { turn: 1, status: 'closed' },
      useChat: sel => sel(snapshot),
    }))
  }
  const tree = renderNow()
  return { tree, renderNow, views: views2, cssText: meta.stylesheets['client.chat.css'].text() }
}

describe('github-panel chat preview UI & status semantics', () => {
  it('renders merged PR with compact theme HoverCard, non-redundant incremental content, and no pending spinner dot', async () => {
    const entity = {
      key: 'item:github.com/quantumnous/new-api#8933',
      kind: 'pr',
      host: 'github.com',
      owner: 'QuantumNous',
      repo: 'new-api',
      fullName: 'QuantumNous/new-api',
      number: 8933,
      title: 'fix(payment): 支持 Epay RSA 跳过下单响应验签并新增保存前支付链接探测',
      state: 'MERGED',
      isDraft: false,
      additions: 537,
      deletions: 26,
      changedFiles: 8,
      author: 'seefs001',
      headRefName: 'fix/epay-rsa-create-verify-probe',
      baseRefName: 'main',
      checksState: 'PENDING',
      reviewDecision: 'APPROVED',
      url: 'https://github.com/QuantumNous/new-api/pull/8933',
    }
    const { tree, renderNow, views, cssText } = await renderCardWithEntity(entity, 'zh')
    try {
      const hoverCards = []
      const rowDots = []
      let rowBtn = null
      walkTree(tree, n => {
        if (typeof n.type === 'function' && n.type.name === 'HoverCard') hoverCards.push(n)
        if (typeof n.type === 'function' && n.type.name === 'StateDot') rowDots.push(n)
        if (n.type === 'button' && n.props?.className === 'ghc-r') rowBtn = n
      })

      assert.equal(hoverCards.length, 1, 'should mount compact HoverCard when incremental details exist')
      assert.notEqual(hoverCards[0].props.variant, 'preview', 'must not use full-width variant=preview')
      assert.equal(hoverCards[0].props.surface, 'theme')
      assert.equal(hoverCards[0].props.grouped, true)

      // No ongoing/pending hollow spinner dot on a MERGED PR
      assert.equal(rowDots.length, 0, 'merged PR must not render any CI StateDot in row or hover when checksState is stale PENDING')

      // Hover content must carry incremental info without duplicating row title, diffstat, or merged pill
      const hoverText = collectText(hoverCards[0].props.content).join(' ')
      assert.ok(hoverText.includes('QuantumNous/new-api'), 'hover should show full repo name')
      assert.ok(hoverText.includes('@seefs001'), 'hover should show author')
      assert.ok(hoverText.includes('fix/epay-rsa-create-verify-probe'), 'hover should show branch')
      assert.ok(hoverText.includes('已批准'), 'hover should show review decision')
      assert.ok(!hoverText.includes(entity.title), 'hover must not duplicate full title already visible in row')
      assert.ok(!hoverText.includes('+537 -26'), 'hover must not duplicate diffstat already visible in row')
      assert.ok(!hoverText.includes('CI 运行中'), 'hover must not show stale CI Running on merged PR')

      // Portaled CSS tokens must be scoped to .ghc,.ghc-hv,.ghm-b
      assert.ok(cssText.includes('.ghc,.ghc-hv,.ghm-b{'), 'CSS theme custom properties must cover portaled HoverCard and Modal')

      // Clicking row opens EntityModal; modal also suppresses stale PENDING CI on merged PR
      assert.ok(rowBtn, 'row button should exist')
      rowBtn.props.onClick()
      const withModal = renderNow()
      const modals = []
      const modalDots = []
      walkTree(withModal, n => {
        if (typeof n.type === 'function' && n.type.name === 'Modal') modals.push(n)
        if (typeof n.type === 'function' && n.type.name === 'StateDot') modalDots.push(n)
      })
      assert.equal(modals.length, 1, 'clicking row should open EntityModal')
      assert.equal(modalDots.length, 0, 'merged PR modal must not render ongoing spinner for stale PENDING checks')
      const modalText = collectText(modals[0]).join(' ')
      assert.ok(!modalText.includes('CI 运行中'), 'merged PR modal must not claim CI is running')
    } finally {
      views.dispose()
    }
  })

  it('shows live CI StateDot on OPEN PRs and skips HoverCard when entity has no incremental details', async () => {
    const openPr = {
      key: 'item:github.com/acme/app#42',
      kind: 'pr',
      host: 'github.com',
      owner: 'acme',
      repo: 'app',
      fullName: 'acme/app',
      number: 42,
      title: 'feat: live checks',
      state: 'OPEN',
      isDraft: false,
      additions: 12,
      deletions: 3,
      checksState: 'FAILURE',
      url: 'https://github.com/acme/app/pull/42',
    }
    const { tree, views } = await renderCardWithEntity(openPr, 'en')
    try {
      const rowDots = []
      const hoverCards = []
      walkTree(tree, n => {
        if (typeof n.type === 'function' && n.type.name === 'HoverCard') hoverCards.push(n)
        if (typeof n.type === 'function' && n.type.name === 'StateDot') rowDots.push(n)
      })
      assert.equal(hoverCards.length, 1, 'open PR with failing CI has incremental CI status for hover')
      assert.ok(rowDots.some(d => d.props.state === 'error'), 'open PR with FAILURE checksState should render error StateDot')
    } finally {
      views.dispose()
    }

    const sparseIssue = {
      key: 'item:github.com/acme/app#77',
      kind: 'issue',
      host: 'github.com',
      owner: 'acme',
      repo: 'app',
      fullName: 'acme/app',
      number: 77,
      title: 'Sparse issue',
      state: 'OPEN',
      url: 'https://github.com/acme/app/issues/77',
    }
    const sparseRes = await renderCardWithEntity(sparseIssue, 'en')
    try {
      const hoverCards = []
      walkTree(sparseRes.tree, n => {
        if (typeof n.type === 'function' && n.type.name === 'HoverCard') hoverCards.push(n)
      })
      assert.equal(hoverCards.length, 0, 'sparse entity with no incremental metadata must not mount a redundant HoverCard')
    } finally {
      sparseRes.views.dispose()
    }
  })

  it('enforces cross-plugin status semantics and right-panel flex overflow guards', () => {
    const cheatSrc = readFileSync(CHEAT_SRC, 'utf8')
    assert.ok(cheatSrc.includes('.dcs-sp-item>:first-child{flex:1 1 auto;min-width:0}'), 'cheat-sheet must constrain HoverCard wrapper inside flex row')
    assert.ok(cheatSrc.includes('.dcs-sp-item{display:flex;align-items:center;gap:4px;border-radius:var(--dsw-radius-sm,8px);min-width:0;max-width:100%;overflow:hidden}'))

    const herdrSrc = readFileSync(HERDR_SRC, 'utf8')
    assert.ok(herdrSrc.includes("if (word === 'error' || word === 'lost') return 'hrd-dot hrd-dot-error'"), 'herdr must distinguish error/lost from amber warn')
    assert.ok(herdrSrc.includes('.hrd-dot-error{background:var(--dsw-alias-state-error-primary)}'))

    const routerNoticeSrc = readFileSync(ROUTER_NOTICE_SRC, 'utf8')
    assert.ok(!routerNoticeSrc.includes('edge: 10'), 'event-router must pass size (not invalid edge prop) to StateDot')
    assert.ok(routerNoticeSrc.includes('size: 10'))
  })
})
