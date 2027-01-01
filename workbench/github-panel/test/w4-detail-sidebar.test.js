import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { guardPrimitives } from '../../_test-utils/dsh-contract.mjs'

const PKG_JSON = fileURLToPath(new URL('../package.json', import.meta.url))
const CLIENT_LIB = fileURLToPath(new URL('../lib/client.js', import.meta.url))
const CHAT_LIB = fileURLToPath(new URL('../lib/client.chat.js', import.meta.url))
const DETAIL_LIB = fileURLToPath(new URL('../lib/client.detail.js', import.meta.url))

function createStatefulReact() {
  const instances = new Map()
  let currentKey = 'root'

  function getInst(key) {
    let inst = instances.get(key)
    if (!inst) {
      inst = { states: [], refs: [], effects: [], memos: [], sIdx: 0, rIdx: 0, eIdx: 0, mIdx: 0 }
      instances.set(key, inst)
    }
    return inst
  }

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true
    for (let i = 0; i < next.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true
    }
    return false
  }

  return {
    render(key, fn) {
      currentKey = key
      const inst = getInst(key)
      inst.sIdx = 0
      inst.rIdx = 0
      inst.eIdx = 0
      inst.mIdx = 0
      return fn()
    },
    flushEffects(key) {
      const targets = key ? [instances.get(key)].filter(Boolean) : [...instances.values()]
      for (const inst of targets) {
        for (const rec of inst.effects) {
          if (!rec.dirty) continue
          rec.dirty = false
          if (typeof rec.cleanup === 'function') {
            rec.cleanup()
            rec.cleanup = undefined
          }
          rec.cleanup = rec.fn()
        }
      }
    },
    unmount(key) {
      const inst = instances.get(key)
      if (!inst) return
      for (const rec of inst.effects) {
        if (typeof rec.cleanup === 'function') rec.cleanup()
      }
      instances.delete(key)
    },
    react: {
      Fragment: Symbol.for('react.fragment'),
      createElement(type, props, ...children) {
        const flat = children.flat(Infinity).filter(v => v !== null && v !== undefined && v !== false)
        return { $$el: true, type, props: props ?? {}, children: flat }
      },
      useState(init) {
        const inst = getInst(currentKey)
        const idx = inst.sIdx++
        if (idx >= inst.states.length) {
          inst.states.push(typeof init === 'function' ? init() : init)
        }
        const setState = val => {
          inst.states[idx] = typeof val === 'function' ? val(inst.states[idx]) : val
        }
        return [inst.states[idx], setState]
      },
      useRef(init) {
        const inst = getInst(currentKey)
        const idx = inst.rIdx++
        if (idx >= inst.refs.length) inst.refs.push({ current: init })
        return inst.refs[idx]
      },
      useMemo(fn, deps) {
        const inst = getInst(currentKey)
        const idx = inst.mIdx++
        const prev = inst.memos[idx]
        if (!prev || depsChanged(prev.deps, deps)) {
          const val = fn()
          inst.memos[idx] = { deps, val }
          return val
        }
        return prev.val
      },
      useCallback(fn, deps) {
        const inst = getInst(currentKey)
        const idx = inst.mIdx++
        const prev = inst.memos[idx]
        if (!prev || depsChanged(prev.deps, deps)) {
          inst.memos[idx] = { deps, val: fn }
          return fn
        }
        return prev.val
      },
      useEffect(fn, deps) {
        const inst = getInst(currentKey)
        const idx = inst.eIdx++
        const prev = inst.effects[idx]
        if (!prev) {
          inst.effects[idx] = { fn, deps, dirty: true, cleanup: undefined }
        } else if (depsChanged(prev.deps, deps)) {
          prev.fn = fn
          prev.deps = deps
          prev.dirty = true
        }
      },
      useId() { return 'w4-id' },
      useSyncExternalStore(_sub, getSnap) { return getSnap() },
    },
  }
}

function createPrimitives() {
  const mk = name => function Prim(props) { return { $$prim: name, props } }
  return guardPrimitives({
    Button: mk('Button'),
    CodeBlock: mk('CodeBlock'),
    DisclosureRow: mk('DisclosureRow'),
    HoverCard: mk('HoverCard'),
    HoverCardGroup: mk('HoverCardGroup'),
    InspectButton: mk('InspectButton'),
    Menu: mk('Menu'),
    Modal: mk('Modal'),
    ReferenceChip: mk('ReferenceChip'),
    StateDot: mk('StateDot'),
    Tag: mk('Tag'),
    TextShimmer: mk('TextShimmer'),
    Tooltip: mk('Tooltip'),
    writeClipboard: async () => true,
    IconBranchOutlineRegular: mk('IconBranch'),
    IconCheckCircleOutlineRegular: mk('IconCheckCircle'),
    IconChecklistOutlineRegular: mk('IconChecklist'),
    IconChevronDownOutlineRegular: mk('IconChevronDown'),
    IconCloseOutlineRegular: mk('IconClose'),
    IconCopyOutlineRegular: mk('IconCopy'),
    IconEllipsisOutlineRegular: mk('IconEllipsis'),
    IconEyeOffOutlineRegular: mk('IconEyeOff'),
    IconFilesDiffOutlineRegular: mk('IconFilesDiff'),
    IconGoalOutlineRegular: mk('IconGoal'),
    IconLinkOutlineRegular: mk('IconLink'),
    IconPinOutlineRegular: mk('IconPin'),
    IconPlusOutlineRegular: mk('IconPlus'),
    IconQuoteOutlineRegular: mk('IconQuote'),
    IconRefreshOutlineRegular: mk('IconRefresh'),
    IconRightUpOutlineRegular: mk('IconRightUp'),
    IconShieldOutlineRegular: mk('IconShield'),
    IconSparkleRegular: mk('IconSparkle'),
    IconWarningTriangleOutlineRegular: mk('IconWarning'),
  })
}

function createSandbox(extraGlobals = {}) {
  const loadedByChunk = new Map()
  let lastLoaded = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          lastLoaded = spec
          loadedByChunk.set(spec.chunk ?? 'main', spec)
        },
      },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      open() {},
      innerWidth: 1440,
      ...extraGlobals.window,
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {}, ...extraGlobals.document },
    URL,
    URLSearchParams,
    AbortController,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    fetch: extraGlobals.fetch ?? (async () => ({ ok: true, status: 200, json: async () => ({ ok: true, value: {} }) })),
    setTimeout,
    clearTimeout,
    Promise,
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    JSON,
    Error,
    ...extraGlobals.globals,
  }
  const ctx = vm.createContext(sandbox)
  return {
    sandbox,
    load(filePath, react, primitives, requireExtra = {}) {
      lastLoaded = null
      vm.runInContext(readFileSync(filePath, 'utf8'), ctx, { filename: filePath })
      const loaded = lastLoaded
      assert.ok(loaded && typeof loaded.factory === 'function', `Module ${filePath} must call __ModuleLoader__.load`)
      const req = id => {
        if (id === 'react') return react
        if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
        throw new Error(`Unexpected require: ${id}`)
      }
      Object.assign(req, requireExtra)
      return { spec: loaded, exports: loaded.factory(req), sandbox }
    },
  }
}

function loadChunkModule(filePath, react, primitives, extraGlobals = {}, requireExtra = {}) {
  return createSandbox(extraGlobals).load(filePath, react, primitives, requireExtra)
}

function renderDeep(host, prefix, comp, props) {
  const isPrim = fn => typeof fn === 'function' && fn.name === 'Prim'
  function expand(node, path) {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((item, idx) => expand(item, `${path}[${idx}]`))
    if (node.$$el && typeof node.type === 'function' && !isPrim(node.type)) {
      const rendered = host.render(path, () => node.type({ ...node.props, children: node.children }))
      return expand(rendered, `${path}>`)
    }
    if (node.$$el) {
      return {
        ...node,
        props: node.props
          ? {
              ...node.props,
              ...(node.props.anchor ? { anchor: expand(node.props.anchor, `${path}:anchor`) } : {}),
              ...(node.props.content ? { content: expand(node.props.content, `${path}:content`) } : {}),
              ...(node.props.footer ? { footer: expand(node.props.footer, `${path}:footer`) } : {}),
            }
          : {},
        children: Array.isArray(node.children) ? node.children.map((c, idx) => expand(c, `${path}.${idx}`)) : node.children,
      }
    }
    return node
  }
  const root = host.render(prefix, () => comp(props))
  return expand(root, `${prefix}:root`)
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  if (node.props) {
    if (node.props.anchor) findAll(node.props.anchor, pred, out)
    if (node.props.content) findAll(node.props.content, pred, out)
    if (node.props.footer) findAll(node.props.footer, pred, out)
    if (node.props.children) findAll(node.props.children, pred, out)
  }
  if (Array.isArray(node.children)) {
    for (const ch of node.children) findAll(ch, pred, out)
  }
  return out
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'object') {
    const parts = []
    if (node.props?.children) parts.push(textOf(node.props.children))
    if (Array.isArray(node.children)) parts.push(textOf(node.children))
    return parts.filter(Boolean).join(' ')
  }
  return ''
}

function makePr(num, extra = {}) {
  return {
    key: `item:github.com/octo/app#${num}`,
    kind: 'pr',
    host: 'github.com',
    owner: 'octo',
    repo: 'app',
    fullName: 'octo/app',
    number: num,
    title: `PR #${num} feature`,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    author: 'alice',
    headRefName: `feat/${num}`,
    baseRefName: 'main',
    additions: 42,
    deletions: 7,
    changedFiles: 3,
    labels: [{ name: 'w4', color: '0e8a16' }],
    updatedAt: '2027-01-01T09:00:00Z',
    url: `https://github.com/octo/app/pull/${num}`,
    ...extra,
  }
}

function makeIssue(num, extra = {}) {
  return {
    key: `item:github.com/octo/app#${num}`,
    kind: 'issue',
    host: 'github.com',
    owner: 'octo',
    repo: 'app',
    fullName: 'octo/app',
    number: num,
    title: `Issue #${num} report`,
    state: 'OPEN',
    author: 'bob',
    labels: [{ name: 'bug', color: 'd73a4a' }],
    updatedAt: '2027-01-01T08:00:00Z',
    url: `https://github.com/octo/app/issues/${num}`,
    ...extra,
  }
}

function mountClientPlugin(opts = {}) {
  const withSidebarRight = opts.withSidebarRight ?? true
  const innerWidth = opts.innerWidth ?? 1440
  const mountedSession = 'mountedSession' in opts ? opts.mountedSession : 's1'
  const openContentThrows = opts.openContentThrows ?? false
  const fetchImpl = opts.fetchImpl
  const host = createStatefulReact()
  const primitives = createPrimitives()
  const slotMap = new Map()
  const registeredTabs = new Map()
  const openContentCalls = []
  const openedTabsByKey = new Map()
  let detailLoads = 0
  let chatLoads = 0

  const shared = createSandbox({ window: { innerWidth }, fetch: fetchImpl })
  const chatMod = shared.load(CHAT_LIB, host.react, primitives)
  const detailMod = shared.load(DETAIL_LIB, host.react, primitives)

  const sidebarRightTabs = withSidebarRight ? {
    register(def) {
      registeredTabs.set(def.kind, def)
      return () => registeredTabs.delete(def.kind)
    },
    get(kind) { return registeredTabs.get(kind) },
  } : undefined

  const sidebarRight = withSidebarRight ? {
    mounted: { getSnapshot: () => mountedSession },
    openContent(kind, content, options = {}) {
      if (openContentThrows) throw new Error('sidebarRight unavailable')
      const reuseKey = options.key ?? `rand-${openContentCalls.length}`
      const tabKey = `${kind}:${reuseKey}`
      const existing = openedTabsByKey.get(tabKey)
      const tab = existing ?? { tabId: `tab-${openedTabsByKey.size + 1}`, kind, key: reuseKey, openCount: 0 }
      tab.openCount += 1
      tab.content = content
      openedTabsByKey.set(tabKey, tab)
      openContentCalls.push({ kind, content, options, tabId: tab.tabId })
    },
  } : undefined

  const clientMod = shared.load(
    CLIENT_LIB,
    host.react,
    primitives,
    {
      syncChunk(path) {
        if (path === './client.chat.js') { chatLoads += 1; return chatMod.exports }
        if (path === './client.detail.js') { detailLoads += 1; return detailMod.exports }
        return null
      },
      async(path) {
        if (path === './client.chat.js') { chatLoads += 1; return Promise.resolve(chatMod.exports) }
        if (path === './client.detail.js') { detailLoads += 1; return Promise.resolve(detailMod.exports) }
        return Promise.reject(new Error(`unknown chunk ${path}`))
      },
    },
  )

  const effects = []
  const ctx = {
    locale: {
      register() { return () => {} },
      bind: () => k => k,
      subscribe: () => () => {},
      getSnapshot: () => ({ active: 'zh' }),
    },
    slots: {
      inject(_name, fn) {
        const res = fn()
        if (res && typeof res[Symbol.iterator] === 'function') {
          for (const _ of res) {}
        }
        return () => {}
      },
      register(meta, comp) {
        const key = meta.key ? `${meta.name}:${meta.key}` : `${meta.name}:${meta.id ?? 'default'}`
        slotMap.set(key, { meta, comp })
        return () => slotMap.delete(key)
      },
    },
    effect(fn) {
      const dispose = fn()
      effects.push(dispose)
      return dispose
    },
    get(name) {
      if (name === 'sidebarRight') return sidebarRight
      if (name === 'sidebarRightTabs') return sidebarRightTabs
      return undefined
    },
    inject(deps, cb) {
      const scope = { effect: fn => ctx.effect(fn) }
      if (deps.includes('sidebarRightTabs') && sidebarRightTabs) {
        scope.sidebarRightTabs = sidebarRightTabs
        cb(scope)
      }
      if (deps.includes('uiConversation')) {
        scope.uiConversation = {
          userText: { register: () => () => {} },
          markdownLink: { register: () => () => {} },
          markdownInline: { register: () => () => {} },
        }
        cb(scope)
      }
    },
    sidebarRight,
    sidebarRightTabs,
  }

  clientMod.exports.apply(ctx)

  return {
    host,
    primitives,
    slotMap,
    registeredTabs,
    openContentCalls,
    openedTabsByKey,
    sandbox: clientMod.sandbox,
    getDetailLoads: () => detailLoads,
    getChatLoads: () => chatLoads,
    dispose: () => { for (const d of effects) if (typeof d === 'function') d() },
  }
}

describe('W4 GitHub right sidebar detail tab & graceful degradation', () => {
  it('declares ui-sidebar-right inject in package.json and keeps client.detail.js as an independent lazy chunk', () => {
    const pkg = JSON.parse(readFileSync(PKG_JSON, 'utf8'))
    assert.ok(
      pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-sidebar-right'),
      'package.json dsh.client.inject must include @deepseek-ai/dsh-client-ui-sidebar-right',
    )

    const mainCode = readFileSync(CLIENT_LIB, 'utf8')
    const detailCode = readFileSync(DETAIL_LIB, 'utf8')
    assert.ok(detailCode.includes('client.detail.js'), 'lib/client.detail.js must declare its lazy chunk name')
    assert.ok(detailCode.includes('client.detail.css'), 'lib/client.detail.js must carry its own stylesheet')
    assert.ok(detailCode.includes('github-panel/item-detail'), 'lib/client.detail.js must consume /github-panel/item-detail')
    assert.ok(!mainCode.includes('github-panel/item-detail'), 'lib/client.js must not inline detail view endpoint logic')
    assert.ok(!mainCode.includes('ghd-files'), 'lib/client.js must not inline detail view CSS/DOM')
  })

  it('registers github-item tab, routes inline pill / Hover button / Turn-tail row / User chip to sidebarRight.openContent with reuse key, and lazy-loads client.detail.js on tab mount', async () => {
    const pr101 = makePr(101)
    const pr202 = makePr(202, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    const issue303 = makeIssue(303)
    const resolveFetch = async url => {
      if (String(url).includes('github-panel/resolve')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            value: {
              entities: {
                [pr101.key]: pr101,
                [pr202.key]: pr202,
                [issue303.key]: issue303,
              },
            },
          }),
        }
      }
      if (String(url).includes('github-panel/item-detail')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            value: {
              kind: 'pr',
              detail: { ...pr202, body: 'PR body', files: [{ path: 'src/a.js', additions: 5, deletions: 1, changeType: 'MODIFIED' }] },
              reviews: { reviews: [], threads: [] },
              checks: { summary: { total: 1, passed: 1, failed: 0, pending: 0 }, checks: [{ name: 'ci', conclusion: 'success' }] },
            },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, value: { hosts: ['github.com'] } }) }
    }

    const env = mountClientPlugin({ withSidebarRight: true, innerWidth: 1440, fetchImpl: resolveFetch })

    // client.detail.js must NOT load eagerly at plugin startup.
    assert.equal(env.getDetailLoads(), 0, 'client.detail.js must stay lazy until right sidebar tab mounts')
    assert.ok(env.registeredTabs.has('github-item'), 'github-item tab type must be registered')
    assert.ok(env.slotMap.has('sidebar.right.pane.tab:github-item'), 'sidebar.right.pane.tab slot must be registered')
    assert.ok(env.slotMap.has('sidebar.right.pane.tab.title:github-item'), 'sidebar.right.pane.tab.title slot must be registered')

    const InlineSlot = env.slotMap.get('conversation.chat.markdown.link:github-link').comp
    const TurnTailSlot = env.slotMap.get('conversation.chat.turnTail:github-chat-cards').comp
    const UserSlot = env.slotMap.get('conversation.user.text.node:github-chat-ref').comp

    // 1. Trigger inline pill mount + resolve (render twice so lazy client.chat.js mounts GitHubInlineLink, then resolves)
    renderDeep(env.host, 'inline101', InlineSlot, {
      sessionId: 's1',
      href: pr101.url,
      text: '#101',
      defaultAnchor: { $$anchor: true },
    })
    env.host.flushEffects()
    renderDeep(env.host, 'inline101', InlineSlot, {
      sessionId: 's1',
      href: pr101.url,
      text: '#101',
      defaultAnchor: { $$anchor: true },
    })
    env.host.flushEffects()
    await new Promise(r => setTimeout(r, 80))

    const inlineTree = renderDeep(env.host, 'inline101', InlineSlot, {
      sessionId: 's1',
      href: pr101.url,
      text: '#101',
      defaultAnchor: { $$anchor: true },
    })
    const pillAnchor = findAll(inlineTree, n => n.type === 'a' && n.props?.['data-ghc-inline'] === 'pill')[0]
    assert.ok(pillAnchor, 'resolved inline link should render rich pill')
    pillAnchor.props.onClick({ preventDefault() {}, button: 0 })

    assert.equal(env.openContentCalls.length, 1)
    assert.equal(env.openContentCalls[0].kind, 'github-item')
    assert.equal(env.openContentCalls[0].content.entity.number, 101)
    assert.equal(env.openContentCalls[0].options.key, 'github-item')
    assert.equal(env.openedTabsByKey.size, 1)

    // 2. Click HoverCard top "右栏展开" button -> reuses same tab
    const hoverCard = findAll(inlineTree, n => n.type === env.primitives.HoverCard)[0]
    assert.ok(hoverCard, 'resolved inline pill should attach HoverCard')
    const expandBtn = findAll(hoverCard.props.content, n => n.type === 'button' && n.props?.['data-ghc-action'] === 'open-panel')[0]
    assert.ok(expandBtn, 'HoverCard should provide right-sidebar expand button')
    expandBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })

    assert.equal(env.openContentCalls.length, 2)
    assert.equal(env.openContentCalls[1].kind, 'github-item')
    assert.equal(env.openContentCalls[1].options.key, 'github-item')
    assert.equal(env.openContentCalls[1].tabId, env.openContentCalls[0].tabId, 'Hover expand must reuse same tab')

    // 3. Turn-tail row click -> routes PR #202 to same reused right-sidebar tab
    const turnText = `Check ${pr101.url} and ${pr202.url} and ${issue303.url}`
    const turnState = {
      locations: { getTurn: n => (n === 1 ? ['n1'] : []) },
      nodes: new Map([['n1', { kind: 'assistant-step', data: { blocks: [{ kind: 'text', text: turnText }] } }]]),
    }
    const useChat = sel => sel(turnState)
    renderDeep(env.host, 'turn1', TurnTailSlot, { sessionId: 's1', turn: { turn: 1, status: 'closed' }, useChat })
    env.host.flushEffects()
    await new Promise(r => setTimeout(r, 80))

    let turnTree = renderDeep(env.host, 'turn1', TurnTailSlot, { sessionId: 's1', turn: { turn: 1, status: 'closed' }, useChat })
    const expandTurnBtn = findAll(turnTree, n => n.type === 'button' && n.props?.className === 'ghc-h')[0]
    if (expandTurnBtn) {
      expandTurnBtn.props.onClick()
      turnTree = renderDeep(env.host, 'turn1', TurnTailSlot, { sessionId: 's1', turn: { turn: 1, status: 'closed' }, useChat })
    }
    const row202 = findAll(turnTree, n => n.type === 'button' && n.props?.className === 'ghc-r' && textOf(n).includes('#202'))[0]
    assert.ok(row202, 'Turn-tail card should list PR #202 row')
    row202.props.onClick()

    assert.equal(env.openContentCalls.length, 3)
    assert.equal(env.openContentCalls[2].kind, 'github-item')
    assert.equal(env.openContentCalls[2].content.entity.number, 202)
    assert.equal(env.openContentCalls[2].options.key, 'github-item')
    assert.equal(env.openContentCalls[2].tabId, env.openContentCalls[0].tabId, 'Turn-tail click must reuse same tab')
    assert.equal(env.openedTabsByKey.size, 1, 'All clicks must reuse one github-item tab')

    // 4. User chip click -> routes Issue #303 to same reused tab
    renderDeep(env.host, 'user303', UserSlot, {
      sessionId: 's1',
      node: { data: { label: 'octo/app#303', raw: issue303.url } },
      raw: issue303.url,
    })
    env.host.flushEffects()
    await new Promise(r => setTimeout(r, 80))
    const userTree = renderDeep(env.host, 'user303', UserSlot, {
      sessionId: 's1',
      node: { data: { label: 'octo/app#303', raw: issue303.url } },
      raw: issue303.url,
    })
    const chip = findAll(userTree, n => n.type === env.primitives.ReferenceChip)[0]
    assert.ok(chip && typeof chip.props.onActivate === 'function', 'User chip should be interactive')
    chip.props.onActivate()
    assert.equal(env.openContentCalls.length, 4)
    assert.equal(env.openContentCalls[3].content.entity.number, 303)
    assert.equal(env.openContentCalls[3].tabId, env.openContentCalls[0].tabId)

    // 5. Mounting DetailTabBody lazily loads client.detail.js and renders DetailTabTitle
    const DetailTabBody = env.slotMap.get('sidebar.right.pane.tab:github-item').comp
    const DetailTabTitle = env.slotMap.get('sidebar.right.pane.tab.title:github-item').comp
    const useTabInfo = () => ({ tab: { navigation: { params: { entity: pr202, sessionId: 's1' } }, signal: new AbortController().signal, actions: { bindCommands: () => () => {} } } })

    const titleTree = renderDeep(env.host, 'tabTitle', DetailTabTitle, { useTabInfo })
    assert.ok(textOf(titleTree).includes('octo/app#202'), 'DetailTabTitle should display entity identifier')

    renderDeep(env.host, 'tabBody', DetailTabBody, { useTabInfo })
    env.host.flushEffects()
    assert.equal(env.getDetailLoads(), 1, 'Mounting DetailTabBody should lazily load client.detail.js once')

    env.dispose()
  })

  it('gracefully degrades to EntityModal when sidebarRight is absent, viewport is narrow, or session surface is unmounted', async () => {
    const pr101 = makePr(101)
    const resolveFetch = async url => {
      if (String(url).includes('github-panel/resolve')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, value: { entities: { [pr101.key]: pr101 } } }) }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, value: { hosts: ['github.com'] } }) }
    }

    async function mountResolvedInline(env, key) {
      const Inline = env.slotMap.get('conversation.chat.markdown.link:github-link').comp
      const props = { sessionId: 's1', href: pr101.url, text: '#101', defaultAnchor: {} }
      renderDeep(env.host, key, Inline, props)
      env.host.flushEffects()
      renderDeep(env.host, key, Inline, props)
      env.host.flushEffects()
      await new Promise(r => setTimeout(r, 80))
      return {
        render: () => renderDeep(env.host, key, Inline, props),
      }
    }

    // Case A: No sidebarRight service at all -> falls back to EntityModal
    const noRight = mountClientPlugin({ withSidebarRight: false, fetchImpl: resolveFetch })
    const nr = await mountResolvedInline(noRight, 'nr1')
    let nrTree = nr.render()
    const nrPill = findAll(nrTree, n => n.type === 'a' && n.props?.['data-ghc-inline'] === 'pill')[0]
    assert.ok(nrPill, 'resolved inline link must render pill without sidebarRight')
    nrPill.props.onClick({ preventDefault() {}, button: 0 })

    nrTree = nr.render()
    const modal = findAll(nrTree, n => n.type === noRight.primitives.Modal && n.props?.open === true)[0]
    assert.ok(modal, 'Clicking inline pill without sidebarRight must degrade cleanly to EntityModal')
    noRight.dispose()

    // Case B: Narrow viewport (< 768px) -> bypasses sidebarRight.openContent and opens EntityModal
    const narrow = mountClientPlugin({ withSidebarRight: true, innerWidth: 640, fetchImpl: resolveFetch })
    const nw = await mountResolvedInline(narrow, 'nw1')
    let nwTree = nw.render()
    const nwPill = findAll(nwTree, n => n.type === 'a' && n.props?.['data-ghc-inline'] === 'pill')[0]
    assert.ok(nwPill)
    nwPill.props.onClick({ preventDefault() {}, button: 0 })
    assert.equal(narrow.openContentCalls.length, 0, 'Narrow viewport must not open right sidebar')

    nwTree = nw.render()
    assert.ok(
      findAll(nwTree, n => n.type === narrow.primitives.Modal && n.props?.open === true).length === 1,
      'Narrow viewport must degrade to EntityModal',
    )
    narrow.dispose()

    // Case C: sidebarRight.mounted.getSnapshot() === undefined -> degrades to EntityModal
    const unmounted = mountClientPlugin({ withSidebarRight: true, innerWidth: 1440, mountedSession: undefined, fetchImpl: resolveFetch })
    const um = await mountResolvedInline(unmounted, 'um1')
    let umTree = um.render()
    findAll(umTree, n => n.type === 'a' && n.props?.['data-ghc-inline'] === 'pill')[0].props.onClick({ preventDefault() {}, button: 0 })
    assert.equal(unmounted.openContentCalls.length, 0)
    umTree = um.render()
    assert.ok(findAll(umTree, n => n.type === unmounted.primitives.Modal && n.props?.open === true).length === 1)
    unmounted.dispose()
  })

  it('client.detail.js consumes /github-panel/item-detail, renders 4 structured sections with partial degradation, and wires footer quick actions', async () => {
    const host = createStatefulReact()
    const primitives = createPrimitives()
    const fetchedUrls = []
    const openedUrls = []
    const copiedTexts = []
    let boundRefresh = null

    const fetchImpl = async url => {
      fetchedUrls.push(String(url))
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          value: {
            kind: 'pr',
            detail: {
              ...makePr(202, {
                mergeable: 'CONFLICTING',
                mergeStateStatus: 'DIRTY',
                reviewDecision: 'CHANGES_REQUESTED',
                body: 'Detailed PR overview body.',
                filesCount: 2,
                files: [
                  { path: 'workbench/github-panel/src/client.detail.js', additions: 120, deletions: 0, changeType: 'ADDED' },
                  { path: 'workbench/github-panel/src/client.js', additions: 18, deletions: 2, changeType: 'MODIFIED' },
                ],
                commentsCount: 1,
                comments: [{ author: 'carol', body: 'Looks good once conflict is resolved.', createdAt: '2027-01-01T09:30:00Z' }],
              }),
            },
            reviews: {
              reviews: [{ author: 'dave', state: 'CHANGES_REQUESTED', body: 'Please rebase main', submittedAt: '2027-01-01T09:20:00Z' }],
              threadsTotal: 1,
              threads: [{ isResolved: false, isOutdated: false, path: 'src/client.js', line: 42, comments: [{ author: 'dave', body: 'Use reuse key' }] }],
            },
            reviewsError: 'Partial review thread timeout',
            checks: {
              summary: { total: 2, passed: 1, failed: 1, pending: 0 },
              checks: [
                { id: 1, name: 'build', conclusion: 'success', title: 'Build OK' },
                { id: 2, name: 'unit-tests', conclusion: 'failure', title: '1 test failed', detailsUrl: 'https://github.com/octo/app/runs/2', logTail: 'FAIL test.spec.ts' },
              ],
            },
          },
        }),
      }
    }

    const { exports: detailExports } = loadChunkModule(DETAIL_LIB, host.react, primitives)
    const { buildItemDetailUrl } = detailExports
    assert.ok(buildItemDetailUrl(makePr(202), 's1', false).includes('include=reviews%2Cchecks'))
    assert.ok(buildItemDetailUrl(makeIssue(303), 's1', false).includes('kind=issue'))
    assert.ok(buildItemDetailUrl({ kind: 'commit', host: 'github.com', owner: 'octo', repo: 'app', sha: 'abcdef1234567' }, 's1').includes('sha=abcdef1234567'))
    assert.ok(buildItemDetailUrl({ kind: 'advisory', host: 'github.com', ghsaId: 'GHSA-jfh8-c2jp-5v3q' }, 's1').includes('ghsaId=GHSA-jfh8-c2jp-5v3q'))

    const { GitHubItemDetailView } = detailExports.createDetailView({
      openExternal: u => openedUrls.push(u),
      copyText: u => copiedTexts.push(u),
      readLocale: () => 'zh',
      subscribeLocale: () => () => {},
      formatAgo: s => s,
      fetchImpl,
    })

    const pr202 = makePr(202, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })
    const tabInfo = {
      tab: {
        signal: new AbortController().signal,
        actions: { bindCommands(cmds) { boundRefresh = cmds.refresh; return () => { boundRefresh = null } } },
      },
    }

    host.render('detail1', () => GitHubItemDetailView({ item: pr202, sessionId: 's1', tabInfo }))
    host.flushEffects('detail1')
    await new Promise(r => setTimeout(r, 20))

    assert.equal(fetchedUrls.length, 1)
    assert.ok(fetchedUrls[0].startsWith('github-panel/item-detail?'))
    assert.ok(!fetchedUrls[0].includes('refresh=1'))

    const tree = host.render('detail1', () => GitHubItemDetailView({ item: pr202, sessionId: 's1', tabInfo }))
    const overviewSec = findAll(tree, n => n.props?.['data-ghd-section'] === 'overview')[0]
    const diffSec = findAll(tree, n => n.props?.['data-ghd-section'] === 'diff')[0]
    const reviewsSec = findAll(tree, n => n.props?.['data-ghd-section'] === 'reviews')[0]
    const checksSec = findAll(tree, n => n.props?.['data-ghd-section'] === 'checks')[0]
    assert.ok(overviewSec && diffSec && reviewsSec && checksSec, 'All 4 structured sections must render')

    assert.ok(textOf(tree).includes('存在冲突'), 'Conflict badge must be displayed')
    assert.ok(textOf(overviewSec).includes('Detailed PR overview body.'), 'Overview must render PR body')
    assert.ok(textOf(diffSec).includes('client.detail.js'), 'Diff section must list changed files')
    assert.ok(textOf(reviewsSec).includes('Please rebase main'), 'Reviews section must render reviews')
    assert.ok(textOf(reviewsSec).includes('Partial review thread timeout'), 'Reviews section must surface partial degradation warning')

    // Expand CheckRow child components inside Checks section
    const checkRows = findAll(checksSec, n => typeof n.type === 'function' && n.props?.check)
    assert.equal(checkRows.length, 2, 'Checks section must render both check items')
    const renderedChecks = checkRows.map((row, idx) => host.render(`ck-${idx}`, () => row.type(row.props)))
    assert.ok(renderedChecks.some(r => textOf(r).includes('unit-tests')), 'Checks section must render checks')
    const logToggle = findAll(renderedChecks[1], n => n.type === 'button' && textOf(n).includes('日志'))[0]
    assert.ok(logToggle, 'Failed check with logTail should render log toggle button')
    logToggle.props.onClick()
    const expandedCheck = host.render('ck-1', () => checkRows[1].type(checkRows[1].props))
    assert.ok(textOf(expandedCheck).includes('FAIL test.spec.ts'), 'Clicking log toggle should reveal logTail')
    const detailsBtn = findAll(expandedCheck, n => n.type === 'button' && textOf(n).includes('详情'))[0]
    assert.ok(detailsBtn, 'Check with detailsUrl should render external details button')
    detailsBtn.props.onClick()
    assert.deepEqual(openedUrls, ['https://github.com/octo/app/runs/2'])
    openedUrls.length = 0

    // Footer quick actions: Open on GitHub / Copy link / Refresh
    const openBtn = findAll(tree, n => n.props?.['data-ghd-action'] === 'open')[0]
    const copyBtn = findAll(tree, n => n.props?.['data-ghd-action'] === 'copy')[0]
    const refreshBtn = findAll(tree, n => n.props?.['data-ghd-action'] === 'refresh')[0]
    assert.ok(openBtn && copyBtn && refreshBtn, 'Footer must include Open, Copy, and Refresh buttons')

    openBtn.props.onClick()
    copyBtn.props.onClick()
    assert.deepEqual(openedUrls, [pr202.url])
    assert.deepEqual(copiedTexts, [pr202.url])

    refreshBtn.props.onClick()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(fetchedUrls.length, 2)
    assert.ok(fetchedUrls[1].includes('refresh=1'), 'Refresh button must request refresh=1')

    assert.equal(typeof boundRefresh, 'function', 'Tab command refresh must be bound')
    boundRefresh()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(fetchedUrls.length, 3)
    assert.ok(fetchedUrls[2].includes('refresh=1'))
  })
})
