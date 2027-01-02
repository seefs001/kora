import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { guardPrimitives } from '../../_test-utils/dsh-contract.mjs'
import {
  createGhAuthMonitor,
  SIGN_PROMOTE_MS,
  SILENT_PROMOTE_MS,
} from '../lib/gh-auth-monitor.js'

const AUTH_LIB = fileURLToPath(new URL('../lib/client.auth.js', import.meta.url))

function createStatefulReact() {
  const states = []
  const refs = []
  const effects = []
  let stateIdx = 0
  let refIdx = 0
  let effectIdx = 0
  let pendingEffects = []

  const depsChanged = (prev, next) => {
    if (!prev || !next || prev.length !== next.length) return true
    for (let i = 0; i < next.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true
    }
    return false
  }

  const react = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false),
      }
    },
    useState(init) {
      const i = stateIdx++
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init
      const setState = next => {
        states[i] = typeof next === 'function' ? next(states[i]) : next
      }
      return [states[i], setState]
    },
    useRef(init) {
      const i = refIdx++
      if (!(i in refs)) refs[i] = { current: init }
      return refs[i]
    },
    useCallback(fn) {
      return fn
    },
    useMemo(fn) {
      return fn()
    },
    useEffect(fn, deps) {
      const i = effectIdx++
      const prev = effects[i]
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ i, fn, deps })
      }
    },
  }

  return {
    react,
    render(Comp, props) {
      stateIdx = 0
      refIdx = 0
      effectIdx = 0
      pendingEffects = []
      const tree = Comp(props)
      for (const eff of pendingEffects) {
        effects[eff.i]?.cleanup?.()
        const cleanup = eff.fn()
        effects[eff.i] = { deps: eff.deps, cleanup: typeof cleanup === 'function' ? cleanup : null }
      }
      return tree
    },
    cleanupAll() {
      for (const eff of effects) eff?.cleanup?.()
    },
  }
}

function createPrefStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: key => { map.delete(key) },
    dump: () => Object.fromEntries(map),
  }
}

function loadAuthChunk(react, storage, nowRef = { value: 1_700_000_000_000 }) {
  let registered = null
  const timers = []
  const FakeDate = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [nowRef.value]))
    }
    static now() {
      return nowRef.value
    }
  }
  const sandbox = {
    window: {
      __ModuleLoader__: { load: rec => { registered = rec } },
      innerWidth: 1280,
      innerHeight: 800,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    },
    document: {
      hidden: false,
      hasFocus: () => true,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    localStorage: storage,
    globalThis: null,
    Date: FakeDate,
    setTimeout(fn, ms) {
      const id = timers.length + 1
      timers.push({ id, fn, ms, cleared: false })
      return id
    },
    clearTimeout(id) {
      const entry = timers.find(t => t.id === id)
      if (entry) entry.cleared = true
    },
    setInterval(fn, ms) {
      const id = timers.length + 1
      timers.push({ id, fn, ms, interval: true, cleared: false })
      return id
    },
    clearInterval(id) {
      const entry = timers.find(t => t.id === id)
      if (entry) entry.cleared = true
    },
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
  sandbox.globalThis = sandbox
  sandbox.__DSH_CLIENT_PREFS_API__ = storage

  vm.runInNewContext(readFileSync(AUTH_LIB, 'utf8'), sandbox, { filename: AUTH_LIB })
  assert.ok(registered, 'client.auth.js should register via __ModuleLoader__')

  const prims = guardPrimitives({
    Button: function Button(p) { return { type: 'Button', props: p } },
    Modal: function Modal(p) { return { type: 'Modal', props: p } },
    StateDot: function StateDot(p) { return { type: 'StateDot', props: p } },
    Tag: function Tag(p) { return { type: 'Tag', props: p } },
    Toast: function Toast(p) { return { type: 'Toast', props: p } },
    Tooltip: function Tooltip(p) { return { type: 'Tooltip', props: p, children: [p.children] } },
    IconChevronLeftOutlineRegular: function IconChevronLeft(p) { return { type: 'IconChevronLeft', props: p } },
    IconChevronRightOutlineRegular: function IconChevronRight(p) { return { type: 'IconChevronRight', props: p } },
    IconCloseOutlineRegular: function IconClose(p) { return { type: 'IconClose', props: p } },
    IconRefreshOutlineRegular: function IconRefresh(p) { return { type: 'IconRefresh', props: p } },
    IconShieldOutlineRegular: function IconShield(p) { return { type: 'IconShield', props: p } },
    IconWarningOutlineRegular: function IconWarning(p) { return { type: 'IconWarning', props: p } },
  })

  const mod = registered.factory(id => {
    if (id === 'react') return react
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return prims
    throw new Error(`Unexpected require: ${id}`)
  })
  return { mod, prims, timers }
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  if (Array.isArray(node.children)) collectNodes(node.children, pred, out)
  if (node.props?.children) collectNodes(node.props.children, pred, out)
  return out
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  return [
    ...(Array.isArray(node.children) ? node.children : []),
    ...(node.props?.children ? [node.props.children] : []),
  ].map(textOf).join('')
}

function findByClass(tree, cls) {
  return collectNodes(tree, n => typeof n.props?.className === 'string' && n.props.className.split(/\s+/).includes(cls))
}

function findActivityToasts(tree) {
  return collectNodes(tree, n => typeof n.type === 'function' && Boolean(n.props?.toast) && typeof n.props?.onDone === 'function')
}

describe('gh-auth-monitor promotion thresholds (Scheme B)', () => {
  it('raises SILENT_PROMOTE_MS to 2800ms and SIGN_PROMOTE_MS to 800ms while promoting authExpected immediately', async () => {
    assert.equal(SILENT_PROMOTE_MS, 2800)
    assert.equal(SIGN_PROMOTE_MS, 800)

    const dir = await mkdtemp(join(tmpdir(), 'gh-auth-mon-'))
    const runtimeDir = join(dir, 'runtime')
    await mkdir(runtimeDir, { recursive: true })
    const monitor = createGhAuthMonitor({ stateDir: dir })

    try {
      const now = Date.now()
      // 1) Regular gh api at 2200ms (< 2800ms) stays running_silent
      await writeFile(join(runtimeDir, 'p1.json'), JSON.stringify({
        ownerPid: process.pid,
        daemonPid: process.pid,
        updatedAt: now,
        active: {
          requestId: 'req-fast-gh',
          caller: 'DSH',
          cmdSummary: 'gh api graphql',
          startedAt: now - 2200,
          authExpected: false,
        },
        queue: [],
      }))
      let snap = await monitor.refresh()
      assert.equal(snap.phase, 'running_silent')
      assert.equal(snap.running[0]?.promoted, false)

      // 2) Regular gh api at 2900ms (>= 2800ms) promotes
      await writeFile(join(runtimeDir, 'p1.json'), JSON.stringify({
        ownerPid: process.pid,
        daemonPid: process.pid,
        updatedAt: now,
        active: {
          requestId: 'req-slow-gh',
          caller: 'DSH',
          cmdSummary: 'gh api graphql',
          startedAt: now - 2900,
          authExpected: false,
        },
        queue: [],
      }))
      snap = await monitor.refresh()
      assert.equal(snap.phase, 'authorizing')
      assert.equal(snap.running[0]?.promoted, true)

      // 3) op-ssh-sign without authExpected at 400ms (< 800ms) stays silent; at 900ms promotes
      await writeFile(join(runtimeDir, 'p1.json'), JSON.stringify({
        ownerPid: process.pid,
        daemonPid: process.pid,
        updatedAt: now,
        active: {
          requestId: 'req-sign-fast',
          caller: 'DSH',
          cmdSummary: 'op-ssh-sign -Y sign',
          startedAt: now - 400,
          authExpected: false,
        },
        queue: [],
      }))
      snap = await monitor.refresh()
      assert.equal(snap.phase, 'running_silent')
      assert.equal(snap.running[0]?.promoted, false)

      await writeFile(join(runtimeDir, 'p1.json'), JSON.stringify({
        ownerPid: process.pid,
        daemonPid: process.pid,
        updatedAt: now,
        active: {
          requestId: 'req-sign-wait',
          caller: 'DSH',
          cmdSummary: 'op-ssh-sign -Y sign',
          startedAt: now - 900,
          authExpected: false,
        },
        queue: [],
      }))
      snap = await monitor.refresh()
      assert.equal(snap.phase, 'authorizing')
      assert.equal(snap.running[0]?.promoted, true)

      // 4) op-ssh-sign with authExpected=true promotes immediately even at 0ms
      await writeFile(join(runtimeDir, 'p1.json'), JSON.stringify({
        ownerPid: process.pid,
        daemonPid: process.pid,
        updatedAt: now,
        active: {
          requestId: 'req-sign-expected',
          caller: 'DSH',
          cmdSummary: 'op-ssh-sign -Y sign',
          startedAt: now,
          authExpected: true,
        },
        queue: [],
      }))
      snap = await monitor.refresh()
      assert.equal(snap.phase, 'authorizing')
      assert.equal(snap.running[0]?.promoted, true)
    } finally {
      monitor.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('client.auth.js Scheme B severity tiers, 5-min cooldown & Fail-Open', () => {
  it('classifies L0 routine/cooldown, L1 first/recovery, and L2 Fail-Open with 15s dedupe', () => {
    const { react } = createStatefulReact()
    const storage = createPrefStorage()
    const { mod } = loadAuthChunk(react, storage)
    const { classifyAuthResults, SUCCESS_COOLDOWN_MS, L2_DEDUPE_MS } = mod

    const t0 = 1_700_000_000_000
    const state = {
      seen: { since: t0, ids: new Set() },
      lastBlockedWindow: 0,
      lastSuccessFeedbackAt: 0,
      recoveryPending: false,
      l2Dedupe: new Map(),
    }

    // Fast background gh api (1900ms, not visible) -> L0 silent
    const fastBg = classifyAuthResults(
      [{ id: 'r1', ts: t0 + 1000, status: 'succeeded', durationMs: 1900, wasVisible: false, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: t0 + 1000 },
    )
    assert.equal(fastBg.level, 'L0')
    assert.equal(state.lastSuccessFeedbackAt, 0)

    // First real wait (wasVisible=true) -> L1 in-place feedback & starts 5-min cooldown
    const firstReal = classifyAuthResults(
      [{ id: 'r2', ts: t0 + 5000, status: 'succeeded', durationMs: 3200, wasVisible: true, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: t0 + 5000 },
    )
    assert.equal(firstReal.level, 'L1')
    assert.equal(firstReal.item.id, 'r2')
    assert.equal(state.lastSuccessFeedbackAt, t0 + 5000)

    // Repeated succeeded within 5-minute cooldown (even if wasVisible=true) -> L0 silent
    const withinCooldown = classifyAuthResults(
      [{ id: 'r3', ts: t0 + 60_000, status: 'succeeded', durationMs: 3800, wasVisible: true, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: t0 + 60_000 },
    )
    assert.equal(withinCooldown.level, 'L0')

    // After 5-minute cooldown expires -> L1 again
    const afterCooldown = classifyAuthResults(
      [{ id: 'r4', ts: t0 + 5000 + SUCCESS_COOLDOWN_MS + 1000, status: 'succeeded', durationMs: 3100, wasVisible: true, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: t0 + 5000 + SUCCESS_COOLDOWN_MS + 1000 },
    )
    assert.equal(afterCooldown.level, 'L1')
    assert.equal(afterCooldown.item.id, 'r4')

    // L2 auth_failed inside 5-min cooldown -> Fail-Open L2 & resets cooldown / marks recoveryPending
    const failTs = t0 + 5000 + SUCCESS_COOLDOWN_MS + 10_000
    const failed1 = classifyAuthResults(
      [{ id: 'r5', ts: failTs, status: 'auth_failed', durationMs: 1200, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: failTs, cooldownUntilMs: failTs + 60_000, cooldownActive: true },
    )
    assert.equal(failed1.level, 'L2')
    assert.equal(failed1.item.status, 'auth_failed')
    assert.equal(state.recoveryPending, true)
    assert.equal(state.lastSuccessFeedbackAt, 0)

    // Duplicate same status + caller within 15s -> deduped (L0)
    const failedDup = classifyAuthResults(
      [{ id: 'r6', ts: failTs + 4000, status: 'auth_failed', durationMs: 1100, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: failTs + 4000 },
    )
    assert.equal(failedDup.level, 'L0')

    // Same status + caller after 15s -> L2 emits again
    const failedLater = classifyAuthResults(
      [{ id: 'r7', ts: failTs + L2_DEDUPE_MS + 500, status: 'auth_failed', durationMs: 1100, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: failTs + L2_DEDUPE_MS + 500 },
    )
    assert.equal(failedLater.level, 'L2')

    // Recovery succeeded (even fast 1200ms) -> L1 recovery confirmation
    const recovered = classifyAuthResults(
      [{ id: 'r8', ts: failTs + L2_DEDUPE_MS + 2000, status: 'succeeded', durationMs: 1200, wasVisible: false, caller: 'DSH', cmdSummary: 'gh api graphql' }],
      state,
      { now: failTs + L2_DEDUPE_MS + 2000 },
    )
    assert.equal(recovered.level, 'L1')
    assert.equal(state.recoveryPending, false)

    // Non-zero exit 'failed' inside cooldown -> L2 Fail-Open
    const execFail = classifyAuthResults(
      [{ id: 'r9', ts: failTs + L2_DEDUPE_MS + 5000, status: 'failed', durationMs: 900, caller: 'DSH', cmdSummary: 'gh pr view' }],
      state,
      { now: failTs + L2_DEDUPE_MS + 5000 },
    )
    assert.equal(execFail.level, 'L2')
    assert.equal(execFail.item.status, 'failed')
  })

  it('persists collapse preference, opens popover on single badge click, and toggles single display mode in popover header', () => {
    const hook = createStatefulReact()
    const storage = createPrefStorage()
    const nowRef = { value: 1_700_000_000_000 }
    const { mod } = loadAuthChunk(hook.react, storage, nowRef)
    const { GhAuthOverlay, PREF_KEY } = mod

    const baseProps = {
      modalOpen: false,
      setModalOpen: () => {},
      locale: 'zh-CN',
      resolveSessionTitle: () => 'Test Session',
      onRetryOverview: async () => true,
      onClearCooldown: async () => true,
    }

    const runningSnap = {
      now: nowRef.value,
      phase: 'authorizing',
      running: [{
        requestId: 'act-1',
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
        startedAt: nowRef.value - 3100,
        deadlineAt: nowRef.value + 30_000,
        promoted: true,
      }],
      queue: [],
      cooldown: { active: false, untilMs: 0, blockedCount: 0 },
      lastOutcome: null,
      recent: [],
    }

    // 1) Initial expanded pill
    let tree = hook.render(GhAuthOverlay, { ...baseProps, snapshot: runningSnap })
    assert.equal(findByClass(tree, 'ghp-auth-pill').length, 1)
    assert.equal(findByClass(tree, 'ghp-auth-badge').length, 0)

    // 2) Click collapse button -> persists defaultCollapsed: true
    const collapseBtn = collectNodes(tree, n => n.type === 'button' && n.props?.['aria-label'] === '折叠为角标')[0]
    assert.ok(collapseBtn, 'expected collapse button on expanded pill')
    collapseBtn.props.onClick()

    const saved = JSON.parse(storage.getItem(PREF_KEY))
    assert.equal(saved.defaultCollapsed, true)

    // Re-render -> now collapsed corner badge
    tree = hook.render(GhAuthOverlay, { ...baseProps, snapshot: runningSnap })
    assert.equal(findByClass(tree, 'ghp-auth-badge').length, 1)
    assert.equal(findByClass(tree, 'ghp-auth-pill').length, 0)

    // 3) Idle then new request arrives -> MUST stay collapsed (no memory amnesia)
    tree = hook.render(GhAuthOverlay, {
      ...baseProps,
      snapshot: { ...runningSnap, phase: 'idle', running: [] },
    })
    tree = hook.render(GhAuthOverlay, {
      ...baseProps,
      snapshot: {
        ...runningSnap,
        running: [{ ...runningSnap.running[0], requestId: 'act-2' }],
      },
    })
    assert.equal(findByClass(tree, 'ghp-auth-badge').length, 1)
    assert.equal(findByClass(tree, 'ghp-auth-pill').length, 0)

    // 4) Single-click collapsed badge -> directly opens anchored Popover without expanding to pill
    const badge = findByClass(tree, 'ghp-auth-badge')[0]
    badge.props.onClick()
    tree = hook.render(GhAuthOverlay, {
      ...baseProps,
      snapshot: {
        ...runningSnap,
        running: [{ ...runningSnap.running[0], requestId: 'act-2' }],
      },
    })
    assert.equal(findByClass(tree, 'ghp-auth-badge').length, 1)
    assert.equal(findByClass(tree, 'ghp-auth-popover').length, 1)
    assert.equal(findByClass(tree, 'ghp-auth-pop-mode').length, 1)
    assert.equal(findByClass(tree, 'ghp-auth-pop-foot').length, 0, 'duplicate footer pref row should be removed')

    // 5) Toggle "固定展开" inside Popover -> persists defaultCollapsed: false & switches to pill while keeping Popover open
    const pinBtn = collectNodes(tree, n => n.type === 'button' && textOf(n) === '固定展开')[0]
    assert.ok(pinBtn, 'expected 固定展开 button in Popover top bar')
    pinBtn.props.onClick()
    assert.equal(JSON.parse(storage.getItem(PREF_KEY)).defaultCollapsed, false)

    tree = hook.render(GhAuthOverlay, {
      ...baseProps,
      snapshot: {
        ...runningSnap,
        running: [{ ...runningSnap.running[0], requestId: 'act-2' }],
      },
    })
    assert.equal(findByClass(tree, 'ghp-auth-pill').length, 1)
    assert.equal(findByClass(tree, 'ghp-auth-popover').length, 1)
    hook.cleanupAll()
  })

  it('renders L1 in-place soft green badge (no top Toast) when collapsed, suppresses L0, and Fail-Opens L2 + slow auth', () => {
    const hook = createStatefulReact()
    const nowRef = { value: 1_700_000_000_000 }
    const storage = createPrefStorage({
      'dsh-github-panel:auth-notice:prefs.v1': JSON.stringify({ version: 1, corner: 'tr', defaultCollapsed: true }),
    })
    const { mod, timers } = loadAuthChunk(hook.react, storage, nowRef)
    const { GhAuthOverlay } = mod

    const baseProps = {
      modalOpen: false,
      setModalOpen: () => {},
      locale: 'zh-CN',
      resolveSessionTitle: () => 'Test Session',
      onRetryOverview: async () => true,
      onClearCooldown: async () => true,
    }

    // Seed initial snapshot so seenRef is initialized
    const initSnap = {
      now: nowRef.value,
      phase: 'idle',
      running: [],
      queue: [],
      cooldown: { active: false, untilMs: 0, blockedCount: 0 },
      lastOutcome: null,
      recent: [],
    }
    hook.render(GhAuthOverlay, { ...baseProps, snapshot: initSnap })

    // 1) L1 first real wait succeeded while collapsed -> in-place green badge, NO pill expansion, NO top Toast
    nowRef.value += 4000
    const l1Snap = {
      ...initSnap,
      now: nowRef.value,
      lastOutcome: {
        requestId: 'ok-1',
        status: 'succeeded',
        durationMs: 3600,
        wasVisible: true,
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
        finishedAt: nowRef.value,
      },
      recent: [{
        id: 'ok-1',
        ts: nowRef.value,
        status: 'succeeded',
        durationMs: 3600,
        wasVisible: true,
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
      }],
    }
    // Effect sets successFeedback state; next render reflects it
    hook.render(GhAuthOverlay, { ...baseProps, snapshot: l1Snap })
    let tree = hook.render(GhAuthOverlay, { ...baseProps, snapshot: l1Snap })
    const wraps = findByClass(tree, 'ghp-auth-wrap')
    assert.equal(wraps.length, 1)
    assert.equal(wraps[0].props['data-feedback'], 'success')
    assert.equal(findByClass(tree, 'ghp-auth-badge').length, 1)
    assert.ok(findByClass(tree, 'ghp-auth-badge')[0].props.className.includes('is-success'))
    assert.equal(findByClass(tree, 'ghp-auth-pill').length, 0, 'collapsed L1 must not expand to pill')
    assert.equal(findActivityToasts(tree).length, 0, 'L1 must never emit top Toast')

    // 1b) After L1 hold timer expires, repeated succeeded within 5-min cooldown -> L0 completely silent (no badge, no Toast)
    for (const t of timers.filter(e => !e.interval && !e.cleared)) t.fn()
    tree = hook.render(GhAuthOverlay, { ...baseProps, snapshot: l1Snap })
    assert.equal(findByClass(tree, 'ghp-auth-wrap').length, 0, 'L1 corner feedback should fade out after holdMs')

    nowRef.value += 15_000
    const l0Snap = {
      ...initSnap,
      now: nowRef.value,
      lastOutcome: {
        requestId: 'ok-2',
        status: 'succeeded',
        durationMs: 3600,
        wasVisible: true,
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
        finishedAt: nowRef.value,
      },
      recent: [{
        id: 'ok-2',
        ts: nowRef.value,
        status: 'succeeded',
        durationMs: 3600,
        wasVisible: true,
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
      }],
    }
    hook.render(GhAuthOverlay, { ...baseProps, snapshot: l0Snap })
    tree = hook.render(GhAuthOverlay, { ...baseProps, snapshot: l0Snap })
    assert.equal(findByClass(tree, 'ghp-auth-wrap').length, 0, 'L0 within 5-min cooldown must not flash corner badge')
    assert.equal(findActivityToasts(tree).length, 0, 'L0 within 5-min cooldown must not emit top Toast')

    // 2) L2 auth_failed + cooldown while collapsed -> Fail-Open top Toast + urgent corner badge
    nowRef.value += 10_000
    const l2Snap = {
      ...initSnap,
      now: nowRef.value,
      phase: 'cooldown',
      cooldown: {
        active: true,
        untilMs: nowRef.value + 45_000,
        remainingSec: 45,
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        blockedCount: 0,
      },
      lastOutcome: {
        requestId: 'err-1',
        status: 'auth_failed',
        durationMs: 1200,
        wasVisible: false,
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
        finishedAt: nowRef.value,
      },
      recent: [{
        id: 'err-1',
        ts: nowRef.value,
        status: 'auth_failed',
        durationMs: 1200,
        wasVisible: false,
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
      }],
    }
    hook.render(GhAuthOverlay, { ...baseProps, snapshot: l2Snap })
    tree = hook.render(GhAuthOverlay, { ...baseProps, snapshot: l2Snap })
    assert.equal(findActivityToasts(tree).length, 1, 'L2 must Fail-Open emit top Toast even when collapsed')
    assert.equal(findActivityToasts(tree)[0].props.toast.kind, 'warn')
    assert.equal(findByClass(tree, 'ghp-auth-badge').length, 1)
    assert.ok(findByClass(tree, 'ghp-auth-badge')[0].props.className.includes('is-urgent'))

    // 3) Slow authorization >= 15s while collapsed -> Fail-Open top Toast + urgent dot
    nowRef.value += 60_000
    const slowSnap = {
      ...initSnap,
      now: nowRef.value,
      phase: 'authorizing',
      running: [{
        requestId: 'slow-1',
        caller: 'DSH',
        cmdSummary: 'gh api graphql',
        action: { kind: 'gh-api-read', risk: 'read', displayCmd: 'gh api graphql' },
        startedAt: nowRef.value - 16_000,
        deadlineAt: nowRef.value + 44_000,
        promoted: true,
      }],
    }
    hook.render(GhAuthOverlay, { ...baseProps, snapshot: slowSnap })
    for (const t of timers.filter(e => e.interval && !e.cleared)) t.fn()
    hook.render(GhAuthOverlay, { ...baseProps, snapshot: slowSnap })
    tree = hook.render(GhAuthOverlay, { ...baseProps, snapshot: slowSnap })
    const slowToasts = findActivityToasts(tree)
    assert.equal(slowToasts.length, 1, 'slow auth >= 15s must Fail-Open emit top Toast even when collapsed')
    assert.match(slowToasts[0].props.toast.text, /授权等待较久/)
    assert.ok(findByClass(tree, 'ghp-auth-dot')[0].props.className.includes('is-urgent'))
    hook.cleanupAll()
  })
})
