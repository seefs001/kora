import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { guardPrimitives } from '../../_test-utils/dsh-contract.mjs'

const CLIENT_LIB = fileURLToPath(new URL('../lib/client.js', import.meta.url))
const CHAT_LIB = fileURLToPath(new URL('../lib/client.chat.js', import.meta.url))

function createStatefulReact() {
  const instances = new Map()
  let currentKey = 'root'

  function getInst(key) {
    let inst = instances.get(key)
    if (!inst) {
      inst = { states: [], refs: [], effects: [], sIdx: 0, rIdx: 0, eIdx: 0 }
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
      const prevKey = currentKey
      currentKey = key
      const inst = getInst(key)
      inst.sIdx = 0
      inst.rIdx = 0
      inst.eIdx = 0
      try {
        return fn()
      } finally {
        currentKey = prevKey
      }
    },
    flushEffects(key) {
      const keys = key ? [key] : [...instances.keys()]
      for (const k of keys) {
        const inst = instances.get(k)
        if (!inst) continue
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
        return {
          type,
          props: props ?? {},
          children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false),
        }
      },
      cloneElement(el, props) {
        return { ...el, props: { ...el.props, ...props } }
      },
      useState(init) {
        const inst = getInst(currentKey)
        const i = inst.sIdx++
        if (!(i in inst.states)) inst.states[i] = typeof init === 'function' ? init() : init
        return [
          inst.states[i],
          next => {
            inst.states[i] = typeof next === 'function' ? next(inst.states[i]) : next
          },
        ]
      },
      useRef(init) {
        const inst = getInst(currentKey)
        const i = inst.rIdx++
        if (!(i in inst.refs)) inst.refs[i] = { current: init }
        return inst.refs[i]
      },
      useMemo(fn) {
        return fn()
      },
      useEffect(fn, deps) {
        const inst = getInst(currentKey)
        const i = inst.eIdx++
        const prev = inst.effects[i]
        if (!prev) {
          inst.effects[i] = { fn, deps, dirty: true, cleanup: undefined }
        } else if (deps === undefined || depsChanged(prev.deps, deps)) {
          prev.fn = fn
          prev.deps = deps
          prev.dirty = true
        }
      },
      useId() {
        return `gh-id-${currentKey}`
      },
      useSyncExternalStore(_sub, getSnap) {
        return getSnap()
      },
    },
  }
}

function makeChatPrimitives() {
  return guardPrimitives({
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
}

function makeClientPrimitives() {
  return guardPrimitives({
    Button: function Button(p) { return { type: 'Button', props: p } },
    CodeBlock: function CodeBlock(p) { return { type: 'CodeBlock', props: p } },
    DisclosureRow: function DisclosureRow(p) { return { type: 'DisclosureRow', props: p } },
    HoverCard: function HoverCard(p) { return { type: 'HoverCard', props: p } },
    HoverCardGroup: function HoverCardGroup(p) { return { type: 'HoverCardGroup', props: p } },
    InspectButton: function InspectButton(p) { return { type: 'InspectButton', props: p } },
    Menu: function Menu(p) { return { type: 'Menu', props: p } },
    ReferenceChip: function ReferenceChip(p) { return { type: 'ReferenceChip', props: p } },
    StateDot: function StateDot(p) { return { type: 'StateDot', props: p } },
    Tag: function Tag(p) { return { type: 'Tag', props: p } },
    TextShimmer: function TextShimmer(p) { return { type: 'TextShimmer', props: p } },
    Tooltip: function Tooltip(p) { return { type: 'Tooltip', props: p } },
    writeClipboard: async () => true,
    IconBranchOutlineRegular: () => null,
    IconCheckCircleOutlineRegular: () => null,
    IconChecklistOutlineRegular: () => null,
    IconChevronDownOutlineRegular: () => null,
    IconCloseOutlineRegular: () => null,
    IconCopyOutlineRegular: () => null,
    IconEllipsisOutlineRegular: () => null,
    IconEyeOffOutlineRegular: () => null,
    IconGoalOutlineRegular: () => null,
    IconLinkOutlineRegular: () => null,
    IconPinOutlineRegular: () => null,
    IconPlusOutlineRegular: () => null,
    IconRefreshOutlineRegular: () => null,
    IconRightUpOutlineRegular: () => null,
    IconSparkleRegular: () => null,
    IconWarningTriangleOutlineRegular: () => null,
  })
}

function loadChatSandbox(react, opts = {}) {
  let registered = null
  const winListeners = new Map()
  const timers = new Map()
  let nextTimerId = 1

  const fakeSetTimeout = opts.manualTimers
    ? (fn, ms) => {
      const id = nextTimerId++
      timers.set(id, { fn, ms })
      return id
    }
    : (opts.immediateTimers ? (fn => { fn(); return nextTimerId++ }) : setTimeout)
  const fakeClearTimeout = opts.manualTimers
    ? id => { timers.delete(id) }
    : (opts.immediateTimers ? (() => {}) : clearTimeout)

  const sandbox = {
    window: {
      __ModuleLoader__: { load: rec => { registered = rec } },
      matchMedia: () => ({ matches: false }),
      addEventListener(name, fn) {
        const set = winListeners.get(name) ?? new Set()
        set.add(fn)
        winListeners.set(name, set)
      },
      removeEventListener(name, fn) {
        winListeners.get(name)?.delete(fn)
      },
      dispatchEvent(ev) {
        for (const fn of winListeners.get(ev?.type) ?? []) fn(ev)
      },
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    fetch: opts.fetch ?? (async () => ({ ok: true, json: async () => ({ ok: true, value: { mode: 'auto', entities: {} } }) })),
    AbortController,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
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
    Date,
    ...(opts.IntersectionObserver ? { IntersectionObserver: opts.IntersectionObserver } : {}),
  }
  vm.runInNewContext(readFileSync(CHAT_LIB, 'utf8'), sandbox, { filename: CHAT_LIB })
  assert.ok(registered, 'client.chat.js should register via __ModuleLoader__')

  const prims = makeChatPrimitives()
  const mod = registered.factory(id => {
    if (id === 'react') return react
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return prims
    throw new Error(`unexpected require(${id})`)
  })
  return {
    mod,
    meta: registered.meta(),
    sandbox,
    timers,
    runTimersByOrder() {
      const sorted = [...timers.entries()].sort((a, b) => a[1].ms - b[1].ms)
      timers.clear()
      for (const [, t] of sorted) t.fn()
    },
    runShortestTimer() {
      if (!timers.size) return false
      const [id, t] = [...timers.entries()].sort((a, b) => a[1].ms - b[1].ms)[0]
      timers.delete(id)
      t.fn()
      return true
    },
  }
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
    return expandTree(node.type({ ...node.props, children: node.children }))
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

describe('W3 client.js slot registration and allowedHosts synchronous filtering', () => {
  it('registers markdownLink/markdownInline/turnTail slots and filters non-GitHub hosts synchronously', async () => {
    const hookHost = createStatefulReact()
    let registered = null
    const winListeners = new Map()
    const fetchedUrls = []
    let resolveConfigFetch

    const sandbox = {
      window: {
        __ModuleLoader__: { load: rec => { registered = rec } },
        matchMedia: () => ({ matches: false }),
        addEventListener(name, fn) {
          const set = winListeners.get(name) ?? new Set()
          set.add(fn)
          winListeners.set(name, set)
        },
        removeEventListener(name, fn) {
          winListeners.get(name)?.delete(fn)
        },
        dispatchEvent(ev) {
          for (const fn of winListeners.get(ev?.type) ?? []) fn(ev)
        },
      },
      document: { hidden: false, addEventListener() {}, removeEventListener() {} },
      fetch(url) {
        fetchedUrls.push(String(url))
        if (String(url) === 'github-panel/config') {
          return new Promise(resolve => { resolveConfigFetch = resolve })
        }
        return Promise.resolve({ ok: true, json: async () => ({ ok: true, value: {} }) })
      },
      AbortController,
      setTimeout,
      clearTimeout,
      URL, JSON, Map, Set, RegExp, Number, String, Boolean, Array, Object, Math, Date,
    }
    vm.runInNewContext(readFileSync(CLIENT_LIB, 'utf8'), sandbox, { filename: CLIENT_LIB })
    assert.ok(registered, 'client.js should register via __ModuleLoader__')

    let asyncChatLoads = 0
    const req = id => {
      if (id === 'react') return hookHost.react
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return makeClientPrimitives()
      throw new Error(`unexpected require(${id})`)
    }
    req.async = async chunk => {
      if (chunk === './client.chat.js') asyncChatLoads += 1
      return {}
    }

    const plugin = registered.factory(req)
    const disposers = []
    const registeredSlots = new Map()
    const activeLinkRules = []
    const activeInlineRules = []
    const activeUserRules = []

    const ctx = {
      locale: {
        getSnapshot: () => ({ active: 'zh' }),
        subscribe: () => () => {},
        register: () => () => {},
        bind: () => k => k,
      },
      effect(fn) { disposers.push(fn) },
      get() { return null },
      slots: {
        inject(_name, fn) {
          const out = fn()
          if (out && typeof out[Symbol.iterator] === 'function') Array.from(out)
        },
        register(opts, comp) {
          registeredSlots.set(`${opts.name}:${opts.key ?? opts.id}`, { opts, comp })
          return () => {}
        },
      },
      inject(deps, cb) {
        if (deps.includes('uiConversation')) {
          cb({
            effect(fn) { disposers.push(fn) },
            uiConversation: {
              markdownLink: {
                register(rule) {
                  activeLinkRules.push(rule)
                  return () => {
                    const idx = activeLinkRules.indexOf(rule)
                    if (idx >= 0) activeLinkRules.splice(idx, 1)
                  }
                },
              },
              markdownInline: {
                register(rule) {
                  activeInlineRules.push(rule)
                  return () => {
                    const idx = activeInlineRules.indexOf(rule)
                    if (idx >= 0) activeInlineRules.splice(idx, 1)
                  }
                },
              },
              userText: {
                register(rule) {
                  activeUserRules.push(rule)
                  return () => {
                    const idx = activeUserRules.indexOf(rule)
                    if (idx >= 0) activeUserRules.splice(idx, 1)
                  }
                },
              },
            },
          })
        }
      },
    }

    plugin.apply(ctx)

    // Slot registrations
    assert.ok(registeredSlots.has('conversation.chat.markdown.link:github-link'), 'must register conversation.chat.markdown.link')
    assert.ok(registeredSlots.has('conversation.chat.markdown.inline:github-ref'), 'must register conversation.chat.markdown.inline')
    assert.ok(registeredSlots.has('conversation.chat.turnTail:github-chat-cards'), 'must register conversation.chat.turnTail')
    assert.equal(activeLinkRules.length, 1)
    assert.equal(activeInlineRules.length, 1)
    assert.deepEqual([...activeInlineRules[0].sources], ['text'])
    const bareTokens = activeInlineRules[0].match('see QuantumNous/new-api#8923 and GHSA-2222-3333-4444')
    assert.equal(bareTokens.length, 2, 'markdownInline should match bare owner/repo#num and GHSA when github.com is allowed')
    assert.equal(bareTokens[0].kind, 'github-ref')
    assert.equal(bareTokens[1].kind, 'github-ref')

    // Default allowedHosts = ['github.com'] synchronously filters non-GitHub domains
    assert.equal(
      activeLinkRules[0].match({ href: 'https://github.com/QuantumNous/new-api/pull/8923', text: '#8923', imageOnly: false })?.kind,
      'github-link',
    )
    assert.equal(
      activeLinkRules[0].match({ href: 'https://github.com/QuantumNous/new-api/commit/abcdef1', text: 'abcdef1', imageOnly: false })?.kind,
      'github-link',
    )
    assert.equal(
      activeLinkRules[0].match({ href: 'https://github.com/QuantumNous/new-api/pull/8923', text: '', imageOnly: true }),
      undefined,
      'image-only markdown links must not be hijacked',
    )
    assert.equal(
      activeLinkRules[0].match({ href: 'https://gitlab.com/org/repo/pull/1', text: '#1', imageOnly: false }),
      undefined,
      'non-GitHub host must be rejected synchronously',
    )
    assert.equal(
      activeLinkRules[0].match({ href: 'https://ghe.internal/org/repo/pull/5', text: '#5', imageOnly: false }),
      undefined,
      'unlisted GHE host must be rejected before config sync',
    )

    // TurnChatTailSlot must NOT trigger chat chunk load on disallowed host links
    const turnSlot = registeredSlots.get('conversation.chat.turnTail:github-chat-cards').comp
    const disallowedSnap = {
      locations: { getTurn: () => ['n1'] },
      nodes: new Map([['n1', { kind: 'assistant-step', data: { blocks: [{ kind: 'text', text: 'See https://example.com/org/repo/issues/99' }] } }]]),
    }
    const turnOut = hookHost.render('turn-disallowed', () => turnSlot({
      sessionId: 's1',
      turn: { turn: 1, status: 'closed' },
      useChat: sel => sel(disallowedSnap),
    }))
    hookHost.flushEffects('turn-disallowed')
    assert.equal(turnOut, null)
    assert.equal(asyncChatLoads, 0, 'disallowed host in turn must not load client.chat.js')

    // Config sync adds GHE host dynamically and updates rules
    assert.ok(fetchedUrls.includes('github-panel/config'), 'client.js should sync allowedHosts from github-panel/config')
    resolveConfigFetch({
      ok: true,
      json: async () => ({ ok: true, value: { hosts: ['github.com', 'ghe.internal'], chatPreviewMode: 'auto' } }),
    })
    await new Promise(resolve => setImmediate(resolve))

    assert.equal(
      activeLinkRules[0].match({ href: 'https://ghe.internal/org/repo/pull/5', text: '#5', imageOnly: false })?.kind,
      'github-link',
      'synced GHE host should immediately match in markdownLink rule',
    )
    assert.equal(
      activeLinkRules[0].match({ href: 'https://evil.example/org/repo/pull/5', text: '#5', imageOnly: false }),
      undefined,
    )

    // Dynamic config-changed event removing github.com filters inline shorthand too
    sandbox.window.dispatchEvent({ type: 'dsh-github-panel:config-changed', detail: { hosts: ['ghe.internal'] } })
    assert.equal(activeInlineRules[0].match('see QuantumNous/new-api#8923').length, 0)
    assert.equal(activeLinkRules[0].match({ href: 'https://github.com/QuantumNous/new-api/pull/8923', text: '#8923', imageOnly: false }), undefined)

    for (const d of disposers) d?.()
  })
})

describe('W3 EntityStore TTL, LRU 512, allowedHosts, and IntersectionObserver P0/P1', () => {
  it('expires cached entities after TTL and refreshes on next request, while enforcing allowedHosts and LRU 512', async () => {
    const hookHost = createStatefulReact()
    let nowMs = 1_000_000
    const fetchCalls = []
    let prState = 'OPEN'

    const { mod } = loadChatSandbox(hookHost.react, {
      immediateTimers: true,
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body)
        fetchCalls.push(body.refs.map(r => r.key))
        const entities = {}
        for (const r of body.refs) {
          entities[r.key] = {
            key: r.key,
            kind: 'pr',
            host: r.host,
            owner: r.owner,
            repo: r.repo,
            fullName: r.fullName,
            number: r.number,
            title: `PR #${r.number}`,
            state: prState,
            url: r.url,
          }
        }
        return { ok: true, json: async () => ({ ok: true, value: { mode: 'auto', entities } }) }
      },
    })

    const store = mod.createStore({
      now: () => nowMs,
      entityTtlMs: 60_000,
      allowedHosts: ['github.com'],
    })

    try {
      // Disallowed host must never reach fetch
      const disallowedRef = {
        key: 'item:gitlab.com/org/repo#9',
        kind: 'pr',
        host: 'gitlab.com',
        owner: 'org',
        repo: 'repo',
        fullName: 'org/repo',
        number: 9,
        url: 'https://gitlab.com/org/repo/pull/9',
      }
      store.request('s1', [disallowedRef])
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(fetchCalls.length, 0, 'disallowed host must not send resolve request')

      // Allowed ref fetches and caches within TTL
      const ref1 = mod.extractRefsFromText('https://github.com/acme/app/pull/1')[0]
      store.request('s1', [ref1])
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(fetchCalls.length, 1)
      assert.equal(store.get('s1', ref1.key)?.state, 'OPEN')

      // Within TTL: no second fetch
      nowMs += 30_000
      store.request('s1', [ref1])
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(fetchCalls.length, 1, 'valid TTL entry must be served from cache without refetch')

      // Past TTL: entry expires and next request refreshes with new state
      nowMs += 40_000
      assert.equal(store.get('s1', ref1.key), null, 'expired entry must return null')
      prState = 'MERGED'
      store.request('s1', [ref1])
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(fetchCalls.length, 2, 'expired entry must trigger TTL refresh')
      assert.equal(store.get('s1', ref1.key)?.state, 'MERGED')

      // LRU 512 bound: insert 520 refs while touching #1 so #1 stays hot and oldest untouched (#2) evicts
      const bulkRefs = []
      for (let i = 2; i <= 520; i += 1) {
        bulkRefs.push({
          key: `item:github.com/acme/app#${i}`,
          kind: 'pr',
          host: 'github.com',
          owner: 'acme',
          repo: 'app',
          fullName: 'acme/app',
          number: i,
          url: `https://github.com/acme/app/pull/${i}`,
        })
      }
      store.request('s1', bulkRefs.slice(0, 250))
      await new Promise(resolve => setImmediate(resolve))
      // Touch ref #1 so it becomes MRU
      assert.equal(store.get('s1', ref1.key)?.number, 1)
      store.request('s1', bulkRefs.slice(250))
      await new Promise(resolve => setImmediate(resolve))

      assert.equal(store.get('s1', ref1.key)?.number, 1, 'recently accessed LRU entry #1 must be retained')
      assert.equal(store.get('s1', 'item:github.com/acme/app#2'), null, 'oldest untouched entry beyond 512 cap must be evicted')
      assert.equal(store.get('s1', 'item:github.com/acme/app#520')?.number, 520, 'newest entry must be retained')
    } finally {
      store.dispose()
    }
  })

  it('dispatches IntersectionObserver P0 visible refs before P1 offscreen refs', async () => {
    const hookHost = createStatefulReact()
    const batches = []
    let ioCallback = null
    class FakeIntersectionObserver {
      constructor(cb) { ioCallback = cb }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    const { mod, runShortestTimer } = loadChatSandbox(hookHost.react, {
      manualTimers: true,
      IntersectionObserver: FakeIntersectionObserver,
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body)
        batches.push(body.refs.map(r => r.number))
        const entities = {}
        for (const r of body.refs) {
          entities[r.key] = { key: r.key, kind: 'pr', host: r.host, owner: r.owner, repo: r.repo, fullName: r.fullName, number: r.number, title: `PR #${r.number}`, state: 'OPEN', url: r.url }
        }
        return { ok: true, json: async () => ({ ok: true, value: { mode: 'auto', entities } }) }
      },
    })

    const store = mod.createStore({ batchMs: 50, p1BatchMs: 180 })
    try {
      const elOff1 = { id: 'off1' }
      const elOff2 = { id: 'off2' }
      const elVis = { id: 'vis' }
      const rOff1 = mod.extractRefsFromText('https://github.com/acme/app/pull/101')[0]
      const rOff2 = mod.extractRefsFromText('https://github.com/acme/app/pull/102')[0]
      const rVis = mod.extractRefsFromText('https://github.com/acme/app/pull/201')[0]

      store.observe(elOff1, 's1', [rOff1])
      store.observe(elOff2, 's1', [rOff2])
      store.observe(elVis, 's1', [rVis])
      assert.equal(batches.length, 0, 'should wait for IntersectionObserver classification')

      ioCallback([
        { target: elOff1, isIntersecting: false },
        { target: elOff2, isIntersecting: false },
        { target: elVis, isIntersecting: true },
      ])

      // Shortest timer is P0 (50ms) -> visible ref #201 resolves first
      assert.equal(runShortestTimer(), true)
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(batches, [[201]], 'P0 viewport-visible ref must flush before P1 offscreen refs')

      // Next timer is P1 (180ms) -> offscreen refs #101, #102 resolve second
      assert.equal(runShortestTimer(), true)
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(batches, [[201], [101, 102]], 'P1 background refs should flush after P0 completes')
    } finally {
      store.dispose()
    }
  })
})

describe('W3 GitHubInlineLink dual form, 348px HoverCard, and graceful fallback', () => {
  it('renders no HoverCard or spinner on miss or 1Password cooldown, keeping clean native anchor', async () => {
    for (const scenario of ['miss', 'cooldown']) {
      const hookHost = createStatefulReact()
      const { mod } = loadChatSandbox(hookHost.react, {
        immediateTimers: true,
        fetch: async () => ({
          ok: true,
          json: async () => ({ ok: true, value: { mode: 'auto', cooldown: scenario === 'cooldown', entities: {} } }),
        }),
      })
      const views = mod.createChatViews({
        openExternal() {},
        copyText() {},
        insertReference() {},
        getInputActions: () => null,
        readLocale: () => 'zh',
        subscribeLocale: () => () => {},
        formatAgo: v => v,
        LazyChecksDrawer: null,
        t: k => k,
      })
      try {
        const defaultAnchor = { type: 'a', props: { href: 'https://github.com/acme/app/pull/999', 'data-native': '1' }, children: ['#999'] }
        const renderLink = () => expandTree(hookHost.render(`link-${scenario}`, () => views.GitHubInlineLink({
          sessionId: 's1',
          href: 'https://github.com/acme/app/pull/999',
          text: '#999',
          children: ['#999'],
          imageOnly: false,
          defaultAnchor,
        })))

        renderLink()
        hookHost.flushEffects(`link-${scenario}`)
        await new Promise(resolve => setImmediate(resolve))

        const settled = renderLink()
        const hoverCards = []
        const dots = []
        walkTree(settled, n => {
          if (typeof n.type === 'function' && n.type.name === 'HoverCard') hoverCards.push(n)
          if (typeof n.type === 'function' && n.type.name === 'StateDot') dots.push(n)
        })
        assert.equal(hoverCards.length, 0, `${scenario} must not mount an empty HoverCard`)
        assert.equal(dots.length, 0, `${scenario} must not mount any spinner StateDot`)
        assert.equal(settled.props?.['data-native'], '1', `${scenario} must fall back directly to clean native anchor`)
      } finally {
        views.dispose()
      }
    }
  })

  it('renders short pill vs long text icon forms and 348px theme HoverCard with quick action buttons', async () => {
    const hookHost = createStatefulReact()
    const entity = {
      key: 'item:github.com/quantumnous/new-api#8923',
      kind: 'pr',
      host: 'github.com',
      owner: 'QuantumNous',
      repo: 'new-api',
      fullName: 'QuantumNous/new-api',
      number: 8923,
      title: 'feat(chat): support 348px incremental HoverCard and conflict indicator',
      state: 'OPEN',
      isDraft: false,
      mergeable: 'CONFLICTING',
      mergeStateStatus: 'DIRTY',
      additions: 142,
      deletions: 18,
      changedFiles: 5,
      author: 'octocat',
      headRefName: 'feat/hover-348',
      baseRefName: 'main',
      checksState: 'SUCCESS',
      reviewDecision: 'APPROVED',
      updatedAt: '5m ago',
      url: 'https://github.com/QuantumNous/new-api/pull/8923',
    }
    const { mod } = loadChatSandbox(hookHost.react, {
      immediateTimers: true,
      fetch: async () => ({
        ok: true,
        json: async () => ({ ok: true, value: { mode: 'auto', entities: { [entity.key]: entity } } }),
      }),
    })
    const openedExternal = []
    const openedDetail = []
    const views = mod.createChatViews({
      openExternal: url => openedExternal.push(url),
      copyText() {},
      insertReference() {},
      getInputActions: () => null,
      openItemDetail: (item, sid) => openedDetail.push({ key: item.key, sid }),
      readLocale: () => 'zh',
      subscribeLocale: () => () => {},
      formatAgo: v => v,
      LazyChecksDrawer: null,
      t: k => k,
    })

    try {
      const ref = mod.extractRefsFromText(entity.url)[0]
      views.store.request('s1', [ref])
      await new Promise(resolve => setImmediate(resolve))

      // Short pill form (#8923)
      const pillTree = expandTree(hookHost.render('pill', () => views.GitHubInlineLink({
        sessionId: 's1',
        href: entity.url,
        text: '#8923',
        children: ['#8923'],
        imageOnly: false,
      })))
      const pillHover = []
      let pillAnchor = null
      const actionBtns = {}
      walkTree(pillTree, n => {
        if (typeof n.type === 'function' && n.type.name === 'HoverCard') pillHover.push(n)
        if (n.type === 'a' && n.props?.['data-ghc-inline']) pillAnchor = n
        if (n.type === 'button' && n.props?.['data-ghc-action']) actionBtns[n.props['data-ghc-action']] = n
      })

      assert.equal(pillAnchor?.props?.['data-ghc-inline'], 'pill')
      assert.equal(pillHover.length, 1)
      assert.equal(pillHover[0].props.inline, true)
      assert.equal(pillHover[0].props.surface, 'theme')
      assert.equal(pillHover[0].props.style?.['--dsh-hover-card-inline-width'], '348px')

      const hoverText = collectText(pillHover[0].props.content).join(' ')
      assert.ok(hoverText.includes(entity.title), '348px inline HoverCard should show full title')
      assert.ok(hoverText.includes('@octocat'), '348px inline HoverCard should show author')
      assert.ok(hoverText.includes('+142'), '348px inline HoverCard should show additions')
      assert.ok(hoverText.includes('-18'), '348px inline HoverCard should show deletions')
      assert.ok(hoverText.includes('CI 通过'), '348px inline HoverCard should show CI summary')
      assert.ok(hoverText.includes('已批准'), '348px inline HoverCard should show review decision')
      assert.ok(hoverText.includes('冲突'), '348px inline HoverCard should show conflict marker')
      assert.ok(hoverText.includes('5m ago'), '348px inline HoverCard should show updated time')
      assert.ok(actionBtns['open-github'], 'HoverCard should include GitHub 打开 action button')
      assert.ok(actionBtns['open-panel'], 'HoverCard should include 右栏展开 action button')

      actionBtns['open-github'].props.onClick({ preventDefault() {}, stopPropagation() {} })
      actionBtns['open-panel'].props.onClick({ preventDefault() {}, stopPropagation() {} })
      assert.deepEqual(openedExternal, [entity.url])
      assert.deepEqual(openedDetail, [{ key: entity.key, sid: 's1' }])

      // Long text link form
      const longTree = expandTree(hookHost.render('long', () => views.GitHubInlineLink({
        sessionId: 's1',
        href: entity.url,
        text: '查看 348px 增量 Hover 卡与冲突标记 PR',
        children: ['查看 348px 增量 Hover 卡与冲突标记 PR'],
        imageOnly: false,
      })))
      let longAnchor = null
      walkTree(longTree, n => {
        if (n.type === 'a' && n.props?.['data-ghc-inline']) longAnchor = n
      })
      assert.equal(longAnchor?.props?.['data-ghc-inline'], 'long')
      assert.ok(collectText(longAnchor).join(' ').includes('查看 348px 增量 Hover 卡与冲突标记 PR'))
    } finally {
      views.dispose()
    }
  })
})

describe('W3 GitHubTurnTailCard dedup (1-3 inline) and 39-item adaptive summary/filter/scroll', () => {
  it('returns null when 1-3 turn refs are all rendered inline, and reappears when unmounted', async () => {
    const hookHost = createStatefulReact()
    const entities = {}
    const urls = []
    for (let i = 1; i <= 3; i += 1) {
      const url = `https://github.com/acme/app/pull/${i}`
      urls.push(url)
      entities[`item:github.com/acme/app#${i}`] = {
        key: `item:github.com/acme/app#${i}`,
        kind: 'pr',
        host: 'github.com',
        owner: 'acme',
        repo: 'app',
        fullName: 'acme/app',
        number: i,
        title: `PR #${i}`,
        state: 'OPEN',
        url,
      }
    }

    const { mod } = loadChatSandbox(hookHost.react, {
      immediateTimers: true,
      fetch: async () => ({ ok: true, json: async () => ({ ok: true, value: { mode: 'auto', entities } }) }),
    })
    const views = mod.createChatViews({
      openExternal() {},
      copyText() {},
      insertReference() {},
      getInputActions: () => null,
      readLocale: () => 'zh',
      subscribeLocale: () => () => {},
      formatAgo: v => v,
      LazyChecksDrawer: null,
      t: k => k,
    })

    try {
      const text = urls.map((u, idx) => `[#${idx + 1}](${u})`).join(' ')
      const refs = mod.extractRefsFromText(text)
      views.store.request('s1', refs)
      await new Promise(resolve => setImmediate(resolve))

      // Mount all 3 inline links and run effects so store.markInline registers them
      for (let i = 0; i < 3; i += 1) {
        hookHost.render(`inline-${i}`, () => views.GitHubInlineLink({
          sessionId: 's1',
          href: urls[i],
          text: `#${i + 1}`,
          children: [`#${i + 1}`],
        }))
        hookHost.flushEffects(`inline-${i}`)
      }

      const snapshot = {
        locations: { getTurn: () => ['n1'] },
        nodes: new Map([['n1', { kind: 'assistant-step', data: { blocks: [{ kind: 'text', text }] } }]]),
      }
      const deduped = hookHost.render('tail', () => views.GitHubTurnTailCard({
        sessionId: 's1',
        turn: { turn: 1, status: 'closed' },
        useChat: sel => sel(snapshot),
      }))
      assert.equal(deduped, null, 'Turn-tail must return null when all 1-3 items are inline-rendered')

      // Unmount one inline link -> Turn-tail should render again
      hookHost.unmount('inline-2')
      const restored = expandTree(hookHost.render('tail', () => views.GitHubTurnTailCard({
        sessionId: 's1',
        turn: { turn: 1, status: 'closed' },
        useChat: sel => sel(snapshot),
      })))
      assert.ok(restored, 'Turn-tail should reappear if not all 1-3 items are inline-rendered')
    } finally {
      views.dispose()
    }
  })

  it('summarizes all 39 items (no 16-item cap), supports up to 100 refs, filters conflicts accurately, and styles 280px scroll', async () => {
    const hookHost = createStatefulReact()
    const entities = {}
    const lines = []

    // 33 PRs (29 OPEN incl. #1 & #2 conflicting, 4 MERGED) + 6 OPEN Issues = 39 total items
    for (let i = 1; i <= 33; i += 1) {
      const url = `https://github.com/QuantumNous/new-api/pull/${i}`
      lines.push(`[#${i}](${url})`)
      const isMerged = i > 29
      const isConflict = i === 1 || i === 2
      entities[`item:github.com/quantumnous/new-api#${i}`] = {
        key: `item:github.com/quantumnous/new-api#${i}`,
        kind: 'pr',
        host: 'github.com',
        owner: 'QuantumNous',
        repo: 'new-api',
        fullName: 'QuantumNous/new-api',
        number: i,
        title: `PR #${i}${isConflict ? ' (conflict)' : ''}`,
        state: isMerged ? 'MERGED' : 'OPEN',
        mergeable: isConflict ? 'CONFLICTING' : 'MERGEABLE',
        mergeStateStatus: isConflict ? 'DIRTY' : 'CLEAN',
        url,
      }
    }
    for (let j = 101; j <= 106; j += 1) {
      const url = `https://github.com/QuantumNous/new-api/issues/${j}`
      lines.push(`[#${j}](${url})`)
      entities[`item:github.com/quantumnous/new-api#${j}`] = {
        key: `item:github.com/quantumnous/new-api#${j}`,
        kind: 'issue',
        host: 'github.com',
        owner: 'QuantumNous',
        repo: 'new-api',
        fullName: 'QuantumNous/new-api',
        number: j,
        title: `Issue #${j}`,
        state: 'OPEN',
        url,
      }
    }

    const { mod, meta } = loadChatSandbox(hookHost.react, {
      immediateTimers: true,
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body)
        const out = {}
        for (const r of body.refs) if (entities[r.key]) out[r.key] = entities[r.key]
        return { ok: true, json: async () => ({ ok: true, value: { mode: 'auto', entities: out } }) }
      },
    })

    // Also verify extraction cap is 100 (not 16)
    const manyText = Array.from({ length: 105 }, (_, i) => `https://github.com/acme/app/pull/${i + 1}`).join(' ')
    assert.equal(mod.extractRefsFromText(manyText).length, 100, 'default extractRefsFromText cap should be 100')

    const views = mod.createChatViews({
      openExternal() {},
      copyText() {},
      insertReference() {},
      getInputActions: () => null,
      readLocale: () => 'zh',
      subscribeLocale: () => () => {},
      formatAgo: v => v,
      LazyChecksDrawer: null,
      t: k => k,
    })

    try {
      const text = lines.join(' ')
      const refs = mod.extractRefsFromText(text)
      assert.equal(refs.length, 39)
      views.store.request('s1', refs)
      await new Promise(resolve => setImmediate(resolve))

      const snapshot = {
        locations: { getTurn: () => ['n1'] },
        nodes: new Map([['n1', { kind: 'assistant-step', data: { blocks: [{ kind: 'text', text }] } }]]),
      }
      const renderTail = () => expandTree(hookHost.render('tail-39', () => views.GitHubTurnTailCard({
        sessionId: 's1',
        turn: { turn: 1, status: 'closed' },
        useChat: sel => sel(snapshot),
      })))

      // Collapsed by default: single-line summary covering all 39 items
      const collapsed = renderTail()
      let toggleBtn = null
      let listUl = null
      walkTree(collapsed, n => {
        if (n.type === 'button' && n.props?.className === 'ghc-h') toggleBtn = n
        if (n.type === 'ul') listUl = n
      })
      assert.ok(toggleBtn, 'collapsed turn-tail should render summary toggle button')
      assert.equal(toggleBtn.props['aria-expanded'], false, '4+ items must collapse by default')
      assert.equal(listUl, null, 'collapsed turn-tail must not mount full list')

      const sumText = collectText(toggleBtn).join(' ')
      assert.ok(sumText.includes('33 个 PR'), `summary should report 33 PRs, got: ${sumText}`)
      assert.ok(sumText.includes('6 个 Issue'), `summary should report 6 Issues, got: ${sumText}`)
      assert.ok(sumText.includes('35 开启'), `summary should report 35 open, got: ${sumText}`)
      assert.ok(sumText.includes('4 已合并'), `summary should report 4 merged, got: ${sumText}`)
      assert.ok(sumText.includes('2 冲突'), `summary should report 2 conflicts, got: ${sumText}`)

      // Expand -> all 39 rows visible + filter tabs + 280px scroll stylesheet
      toggleBtn.props.onClick()
      const expanded = renderTail()
      const rowsAll = []
      const filterBtns = {}
      let expandedUl = null
      walkTree(expanded, n => {
        if (n.type === 'ul' && n.props?.className === 'ghc-l') expandedUl = n
        if (n.type === 'button' && n.props?.className === 'ghc-r') rowsAll.push(n)
        if (n.type === 'button' && n.props?.['data-ghc-filter']) filterBtns[n.props['data-ghc-filter']] = n
      })
      assert.equal(rowsAll.length, 39, 'expanded turn-tail must render all 39 items without 16-item truncation')
      assert.equal(expandedUl?.props?.['data-ghc-scrollable'], 'true')
      assert.ok(filterBtns.all && filterBtns.pr && filterBtns.issue && filterBtns.open && filterBtns.merged && filterBtns.conflict, 'must expose all/pr/issue/open/merged/conflict filter buttons')

      const cssText = meta.stylesheets['client.chat.css'].text()
      assert.ok(cssText.includes('max-height:280px;overflow-y:auto'), 'expanded list must enforce max-height: 280px internal scroll')

      // Click "冲突" filter -> exact 2 conflicting PRs (#1 and #2)
      filterBtns.conflict.props.onClick()
      const filtered = renderTail()
      const conflictRows = []
      walkTree(filtered, n => {
        if (n.type === 'button' && n.props?.className === 'ghc-r') conflictRows.push(n)
      })
      assert.equal(conflictRows.length, 2, 'conflict filter must show exactly the 2 conflicting PRs')
      const conflictLabels = conflictRows.map(r => r.props['aria-label'])
      assert.ok(conflictLabels.some(l => l.includes('QuantumNous/new-api#1')))
      assert.ok(conflictLabels.some(l => l.includes('QuantumNous/new-api#2')))

      // Click "已合并" filter -> exact 4 merged PRs
      filterBtns.merged.props.onClick()
      const mergedTree = renderTail()
      const mergedRows = []
      walkTree(mergedTree, n => {
        if (n.type === 'button' && n.props?.className === 'ghc-r') mergedRows.push(n)
      })
      assert.equal(mergedRows.length, 4, 'merged filter must show exactly the 4 merged PRs')
    } finally {
      views.dispose()
    }
  })
})
