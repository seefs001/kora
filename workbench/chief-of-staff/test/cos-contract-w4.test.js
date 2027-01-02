import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildCosProposeParametersSchema,
  COS_ACTION_OPS,
  COS_CANONICAL_TOOL_NAMES,
  COS_LEGACY_TOOL_NAMES,
  COS_SEAT_HIDDEN_TOOLS,
} from '../../_shared/cos-action-contract.js'
import { checkCosActionContract, runDshContractChecks } from '../../_test-utils/dsh-contract.mjs'
import { loadClient } from '../../_test-utils/load-client.js'
import { DelegationHub } from '../../acp-workbench/lib/delegation.js'
import * as stateMod from '../lib/state.js'
import { cosActionDetailsSchema } from '../lib/server/parsers.js'
import { registerCosTools } from '../lib/server/tools.js'
import { registerCosViews } from '../lib/server/views.js'

const {
  BOT_QUIET_MARKER,
  buildAutoRelayReminderText,
  buildCoSSystemPrompt,
  COS_REPORTING_CONTRACT,
  formatRelayWorkerUpdateBlock,
  normalizeDesk,
  normalizeDispatchDefaults,
  parseWorkerReceipt,
} = stateMod

test('W4: single-source COS_ACTION_OPS passes 3-end contract gate and parses chain ops', () => {
  for (const op of ['start_chain', 'stop_chain', 'resume_chain']) {
    assert.ok(COS_ACTION_OPS.includes(op), `COS_ACTION_OPS must include ${op}`)
  }
  const cosViolations = checkCosActionContract()
  assert.deepEqual(cosViolations, [], `Expected zero CoS 3-end violations, got: ${cosViolations.join('; ')}`)
  const full = runDshContractChecks()
  assert.equal(full.ok, true, `dsh-contract failed: ${full.violations.join('; ')}`)

  const parsedStart = cosActionDetailsSchema.safeParse({
    deskId: 'dsh',
    actions: [{
      id: 'c1',
      op: 'start_chain',
      label: 'Run W4-W5 chain',
      taskIds: ['TASK-153', 'TASK-154'],
      maxGrantTier: 'edit_verify',
      workspaceStrategy: 'local_direct',
      ttlMinutes: 120,
    }],
  })
  assert.equal(parsedStart.success, true)
  assert.deepEqual(parsedStart.data.actions[0].taskIds, ['TASK-153', 'TASK-154'])

  const parsedStop = cosActionDetailsSchema.safeParse({
    actions: [{ id: 'c2', op: 'stop_chain', chainId: 'chn_abc12345', reason: 'owner_pause' }],
  })
  assert.equal(parsedStop.success, true)

  const parsedResume = cosActionDetailsSchema.safeParse({
    actions: [{ id: 'c3', op: 'resume_chain', chainId: 'chn_abc12345', fromTaskId: 'TASK-154', ttlMinutes: 60 }],
  })
  assert.equal(parsedResume.success, true)

  const badChain = cosActionDetailsSchema.safeParse({
    actions: [{ id: 'c4', op: 'stop_chain', chainId: 'invalid' }],
  })
  assert.equal(badChain.success, false)
})

test('W4: buildCoSSystemPrompt is <= 3500 chars, static-cache-safe, and dead AUTO_WAKE_MAX_CONSECUTIVE is removed', () => {
  assert.equal('AUTO_WAKE_MAX_CONSECUTIVE' in stateMod, false, 'AUTO_WAKE_MAX_CONSECUTIVE dead constant must be removed')

  const deskA = normalizeDesk({
    id: 'dsh',
    name: 'DSH 总控',
    scope: 'projects',
    dispatchDefaults: normalizeDispatchDefaults({
      watch: 'notify',
      useWorktree: true,
      branchPrefix: 'feat/wave-a',
      maxConcurrentWorkers: 3,
      defaultEngine: 'claude-code',
    }),
    loops: [{ id: 'nightly', mode: 'autonomy_l2', enabled: true, playbookPath: 'loops/nightly.md' }],
  })
  const deskB = normalizeDesk({
    id: 'dsh',
    name: 'DSH 总控',
    scope: 'projects',
    dispatchDefaults: normalizeDispatchDefaults({
      watch: 'inbox',
      useWorktree: false,
      branchPrefix: 'fix/wave-b',
      maxConcurrentWorkers: 1,
      defaultEngine: 'codex',
    }),
    loops: [{ id: 'patrol', mode: 'report_only', enabled: false, playbookPath: 'loops/patrol.md' }],
  })

  const promptA = buildCoSSystemPrompt({ desk: deskA, wikiRoot: '~/.dsh/fs/board/chief-of-staff/desks/dsh/wiki', actionCardsAvailable: true })
  const promptB = buildCoSSystemPrompt({ desk: deskB, wikiRoot: '~/.dsh/fs/board/chief-of-staff/desks/dsh/wiki', actionCardsAvailable: true })

  assert.ok(promptA.length <= 3500, `buildCoSSystemPrompt length ${promptA.length} exceeds 3500 chars`)
  assert.equal(promptA, promptB, 'Volatile loops/dispatchDefaults must not mutate static system prompt prefix')
  assert.equal(promptA.includes('spawn_agent'), false, 'buildCoSSystemPrompt must not contain spawn_agent negative bans')
  assert.equal(promptA.includes('```action-card'), false, 'buildCoSSystemPrompt must not inline action-card JSON encyclopedia')
  assert.equal(promptA.includes('cos_propose'), true, 'buildCoSSystemPrompt should point to cos_propose')
})

test('W4: cos-receipt supports ruledOut[] normalization and relay formatting', () => {
  const receipt = parseWorkerReceipt([
    'Done.',
    '```cos-receipt',
    JSON.stringify({
      v: 1,
      status: 'done',
      mode: 'edit_uncommitted',
      summary: 'Completed W4 cleanup.',
      changedFiles: ['workbench/_shared/cos-action-contract.js'],
      ruledOut: ['dsh-plugins retired repo', 'legacy action-card schema rewrite', 'dsh-plugins retired repo'],
      checks: [{ cmd: 'pnpm run build:workbench', status: 'pass', detail: 'ok' }],
      unverified: [],
      nextAction: 'none',
    }),
    '```',
  ].join('\n'))

  assert.ok(receipt)
  assert.deepEqual(receipt.ruledOut, ['dsh-plugins retired repo', 'legacy action-card schema rewrite'])

  const block = formatRelayWorkerUpdateBlock({
    identifier: 'TASK-153',
    workerReceipt: receipt,
    workerOutcome: 'ready',
  })
  assert.ok(block.includes('ruledOut: dsh-plugins retired repo; legacy action-card schema rewrite'))
})

function validateCosReportingPromptText(text, { kind }) {
  const errors = []
  if (typeof text !== 'string' || !text.trim()) return ['empty prompt text']
  if (/reply\s+in\s+1[-–]2\s+sentences/i.test(text)) {
    errors.push('forbids legacy dense "Reply in 1-2 sentences" constraint')
  }
  if (/1[-–]2\s+sentences[^\n.]*(owner\s+choices|options|decisions)/i.test(text)) {
    errors.push('must not cram owner choices/decisions into 1-2 sentences')
  }
  if (!/1[-–]2\s+short\s+lines/i.test(text)) {
    errors.push('must keep plain status sync concise (1-2 short lines)')
  }
  if (!text.includes(COS_REPORTING_CONTRACT.decisionDivider)) {
    errors.push('must require "---" divider before standalone decision options')
  }
  if (!/blank[- ]line/i.test(text) || !/numbered\s+option/i.test(text)) {
    errors.push('must require blank-line separation and standalone numbered options for decisions')
  }
  if (!/recommended/i.test(text)) {
    errors.push('must mark the recommended option in decision reports')
  }
  if (!text.includes(BOT_QUIET_MARKER)) {
    errors.push(`must preserve exact ${BOT_QUIET_MARKER} for quiet turns`)
  }
  if (kind === 'system') {
    if (!/never\s+pack\s+conclusion/i.test(text)) {
      errors.push('system prompt must forbid cramming conclusion/context/options into one paragraph')
    }
    if (!/never\s+duplicate\s+proposed\s+card\s+items/i.test(text)) {
      errors.push('system prompt must forbid duplicating proposed card items in prose')
    }
    if (!/commit\s+hashes/i.test(text)) {
      errors.push('system prompt must guide plain-language status without raw internal jargon/paths/hashes')
    }
  }
  return errors
}

test('W4: merged auto-relay boilerplate shrinks >= 60% from 2030-char baseline', () => {
  const hooksPath = fileURLToPath(new URL('../lib/server/hooks.js', import.meta.url))
  const relayPath = fileURLToPath(new URL('../lib/server/relay-events.js', import.meta.url))
  const deskLifecyclePath = fileURLToPath(new URL('../lib/server/desk-lifecycle.js', import.meta.url))
  const hooksSrc = readFileSync(hooksPath, 'utf8')
  const relaySrc = readFileSync(relayPath, 'utf8')
  const deskLifecycleSrc = readFileSync(deskLifecyclePath, 'utf8')

  assert.equal(relaySrc.includes('Read-only relay. Do not control workers'), false, 'relay-events.js must not duplicate hook relay rules')
  assert.equal(/const\s+buildAutoRelayReminderText\b/.test(hooksSrc), false, 'hooks.js must import shared buildAutoRelayReminderText from state.js instead of duplicating it')
  assert.ok(hooksSrc.includes('buildAutoRelayReminderText(activeMode)'), 'hooks.js must call shared buildAutoRelayReminderText(activeMode)')
  assert.equal(hooksSrc.includes('Reply in 1-2 sentences'), false, 'hooks.js must not hardcode legacy dense 1-2 sentence relay rule')
  assert.equal(deskLifecycleSrc.includes('Reply in 1-2 sentences'), false, 'desk-lifecycle.js must not hardcode legacy dense 1-2 sentence relay rule')
  assert.ok(deskLifecycleSrc.includes('COS_REPORTING_CONTRACT.relayRule'), 'desk-lifecycle.js L3 relay must delegate to COS_REPORTING_CONTRACT.relayRule')

  const relayHeader = '[CoS Relay: DSH 总控 (dsh)]'
  const reminder = buildAutoRelayReminderText()
  const combined = relayHeader.length + reminder.length
  const reduction = 1 - combined / 2030
  assert.ok(reminder.includes('Read-only CoS relay'), 'shared buildAutoRelayReminderText should emit unified relay reminder')
  assert.ok(reduction >= 0.6, `Expected >= 60% auto-relay reduction, got ${(reduction * 100).toFixed(1)}% (${combined} chars)`)
})

test('W4/TASK-176: single-source layered reporting contract aligns system + relay prompts and rejects dense single-paragraph regressions', () => {
  const desk = normalizeDesk({ id: 'dsh', name: 'DSH 总控', scope: 'projects' })
  const systemPrompt = buildCoSSystemPrompt({
    desk,
    wikiRoot: '~/.dsh/fs/board/chief-of-staff/desks/dsh/wiki',
    actionCardsAvailable: true,
  })
  const relayReminder = buildAutoRelayReminderText()
  const l2RelayReminder = buildAutoRelayReminderText({ dispatchGrant: { allowedProjects: ['DSH'] } })
  const terminalReminder = buildAutoRelayReminderText({ requireTerminalReceipt: true })

  // 1. Live system + relay prompts both come from COS_REPORTING_CONTRACT and satisfy layered-whitespace rules
  assert.ok(systemPrompt.includes(COS_REPORTING_CONTRACT.systemRule), 'buildCoSSystemPrompt must embed COS_REPORTING_CONTRACT.systemRule')
  assert.ok(relayReminder.includes(COS_REPORTING_CONTRACT.relayRule), 'buildAutoRelayReminderText must embed COS_REPORTING_CONTRACT.relayRule')
  assert.deepEqual(validateCosReportingPromptText(systemPrompt, { kind: 'system' }), [])
  assert.deepEqual(validateCosReportingPromptText(relayReminder, { kind: 'relay' }), [])
  assert.ok(l2RelayReminder.includes('Active L2 grant additionally permits bounded cos_dispatch'))
  assert.ok(l2RelayReminder.includes(COS_REPORTING_CONTRACT.relayRule))
  assert.ok(terminalReminder.includes(`do NOT reply ${BOT_QUIET_MARKER}; emit a 1-line receipt`))

  // 2. Prove the contract validator fails on the real historical dense-paragraph prompts (commit 4532104288)
  const legacySystemRule = '6. **Concise Output**: Reply in 1-2 sentences with outcome plus decision-relevant exceptions or owner choices. Omit routine check/file lists and never duplicate proposed card items in prose. On quiet background turns with nothing for the owner, reply exact `NO_REPLY`.'
  const legacyHooksRelayRule = 'Reply in 1-2 sentences (exceptions/owner choices only), or exact NO_REPLY if nothing needs the owner.'
  const legacyDeskLifecycleRule = '[Authorization: L3 Read-only] Tools that dispatch workers or mutate files are blocked in this single read-only relay turn. Reply in 1-2 sentences with only what requires owner attention (do not repeat action-card items in prose), or reply exact `NO_REPLY`.'

  const sysLegacyErrors = validateCosReportingPromptText(legacySystemRule, { kind: 'system' })
  assert.ok(sysLegacyErrors.length >= 4, `Expected legacy system rule to fail layered contract, got: ${sysLegacyErrors.join('; ')}`)
  assert.ok(sysLegacyErrors.some(e => e.includes('1-2 sentences')))
  assert.ok(sysLegacyErrors.some(e => e.includes('---')))

  const hooksLegacyErrors = validateCosReportingPromptText(legacyHooksRelayRule, { kind: 'relay' })
  assert.ok(hooksLegacyErrors.length >= 3, `Expected legacy hooks relay rule to fail layered contract, got: ${hooksLegacyErrors.join('; ')}`)
  assert.ok(hooksLegacyErrors.some(e => e.includes('1-2 sentences')))

  const deskLifecycleLegacyErrors = validateCosReportingPromptText(legacyDeskLifecycleRule, { kind: 'relay' })
  assert.ok(deskLifecycleLegacyErrors.length >= 3, `Expected legacy desk-lifecycle rule to fail layered contract, got: ${deskLifecycleLegacyErrors.join('; ')}`)
  assert.ok(deskLifecycleLegacyErrors.some(e => e.includes('---')))
})

test('W4: active CoS desk seat hides spawn_agent and acp-workbench host bridge omits spawn_agent guidance', () => {
  const desk = normalizeDesk({ id: 'dsh', name: 'DSH 总控', activeSessionId: 'session-cos-seat' })
  const cosRt = {
    ctx: { get: () => null },
    registry: { desks: [desk] },
    registryLoaded: true,
    closed: false,
    store: {},
    activeTurnMode: new Map(),
    pendingTurnModesByRpcId: new Map(),
    pendingConsultBySession: new Map(),
    settledConsultIds: new Set(),
    consecutiveAutoRelaysByDesk: new Map(),
    lastAutoRelayAtByDesk: new Map(),
    lastQuietAtByDesk: new Map(),
    autoRelayTimersByDesk: new Map(),
    trackedWorkersBySession: new Map(),
    dispatchedSessionIds: new Map(),
    runDispatchCountByDesk: new Map(),
    runDispatchCountBySession: new Map(),
    completedTurns: new Map(),
    lastBoardSummaryByDesk: new Map(),
    lastWorkerProgressByDesk: new Map(),
    lastInboxSeenAtByDesk: new Map(),
    lastDeltaKeyBySession: new Map(),
    newTaskIdempotency: new Map(),
    prWatchController: null,
  }
  registerCosViews(cosRt)

  const applied = []
  const disposed = []
  const makeAgent = sid => ({
    session: { id: sid, header: { origin: 'user' } },
    ctx: {
      tools: {
        restrict(filter) {
          applied.push({ sid, filter })
          return () => disposed.push({ sid, filter })
        },
      },
    },
  })

  const seatAgent = makeAgent('session-cos-seat')
  const regularAgent = makeAgent('session-regular')
  cosRt.syncCosToolScopeForAgent(seatAgent)
  cosRt.syncCosToolScopeForAgent(regularAgent)

  assert.deepEqual(applied.find(a => a.sid === 'session-cos-seat')?.filter, { deny: COS_SEAT_HIDDEN_TOOLS })
  assert.ok(applied.find(a => a.sid === 'session-regular')?.filter.deny.includes('cos_dispatch'))

  // Releasing seat restores spawn_agent
  desk.activeSessionId = null
  cosRt.syncCosToolScopeForAgent(seatAgent)
  assert.ok(disposed.some(d => d.sid === 'session-cos-seat' && d.filter.deny.includes('spawn_agent')))

  // ACP DelegationHub respects hidden spawn_agent
  const hubHidden = new DelegationHub({
    ctx: {
      agents: { get: () => seatAgent },
      get: name => (name === 'tools' ? { get: () => undefined } : null),
    },
    manager: { store: { providers: new Map() } },
  }, () => false)
  const hiddenBridge = hubHidden.buildHostBridgePrompt({ native: { sessionId: 'session-cos-seat' }, providerId: 'claude-code' })
  assert.equal(hiddenBridge.includes('spawn_agent'), false, 'ACP bridge prompt must omit spawn_agent when hidden on CoS seat')

  const hubVisible = new DelegationHub({
    ctx: {
      agents: { get: () => regularAgent },
      get: name => (name === 'tools' ? { get: toolName => (toolName === 'spawn_agent' ? { name: 'spawn_agent' } : undefined) } : null),
    },
    manager: { store: { providers: new Map() } },
  }, () => false)
  const visibleBridge = hubVisible.buildHostBridgePrompt({ native: { sessionId: 'session-regular' }, providerId: 'claude-code' })
  assert.equal(visibleBridge.includes('spawn_agent'), true, 'ACP bridge prompt keeps spawn_agent on non-CoS sessions')
})

test('W4: cos_dispatch <= 3.0KB, tools converged into cos_manage, and cos_propose validates & proposes actions', async () => {
  const registered = new Map()
  const routedCalls = []
  const desk = normalizeDesk({ id: 'dsh', name: 'DSH 总控', activeSessionId: 'sid-1' })
  registerCosTools({
    ctx: {
      inject(_deps, fn) {
        fn({
          effect(cb) { cb() },
          on() { return () => {} },
          tools: {
            register(spec) {
              registered.set(spec.name, spec)
              return () => {}
            },
          },
        })
      },
    },
    trackedWorkersBySession: new Map(),
    pendingConsultBySession: new Map(),
    store: {},
    resolveTargetDesk: () => desk,
    syncCosToolScopes() {},
    syncCosToolScopeForAgent() {},
    clearAllCosToolRestrictions() {},
    extensions: {
      manageSubscription: async (args) => { routedCalls.push(['subscribe', args]); return { ok: true, subscriptions: [] } },
      adoptSessionIntoDesk: async (args) => { routedCalls.push(['adopt_session', args]); return { ok: true } },
      proposeDesk: async (args) => { routedCalls.push(['propose_desk', args]); return { ok: true } },
    },
    prWatchController: {
      managePrWatch: async (args) => { routedCalls.push(['pr_watch', args]); return { ok: true, watches: [] } },
    },
  })

  for (const name of COS_CANONICAL_TOOL_NAMES) {
    assert.ok(registered.has(name), `Expected canonical tool ${name} to be registered`)
  }
  for (const legacy of COS_LEGACY_TOOL_NAMES) {
    assert.equal(registered.has(legacy), false, `Converged legacy tool ${legacy} should not be separately registered`)
  }

  const dispatchSpec = registered.get('cos_dispatch')
  const dispatchBytes = Buffer.byteLength(JSON.stringify({
    name: dispatchSpec.name,
    description: dispatchSpec.description,
    parameters: dispatchSpec.parameters,
  }))
  assert.ok(dispatchBytes <= 3072, `cos_dispatch schema ${dispatchBytes}B exceeds 3.0KB (3072B)`)

  const proposeSpec = registered.get('cos_propose')
  assert.deepEqual(
    proposeSpec.parameters.properties.actions.items.properties.op.enum,
    buildCosProposeParametersSchema().properties.actions.items.properties.op.enum,
  )
  const proposed = await proposeSpec.execute({
    title: 'Launch W4-W5 chain',
    brief: 'Approve deterministic serial execution for W4 and W5.',
    actions: [{ id: 'a1', op: 'start_chain', taskIds: ['TASK-153', 'TASK-154'], maxGrantTier: 'edit_verify' }],
  }, { agent: { session: { id: 'sid-1' } } })
  assert.equal(proposed.ok, true)
  assert.equal(proposed.proposed, true)
  assert.equal(proposed.actions[0].op, 'start_chain')
  assert.equal(proposed.actionCard.action, 'cos_action')

  const manageSpec = registered.get('cos_manage')
  await manageSpec.execute({ domain: 'subscribe', action: 'list' }, { agent: { session: { id: 'sid-1' } } })
  await manageSpec.execute({ domain: 'pr_watch', action: 'list' }, { agent: { session: { id: 'sid-1' } } })
  await manageSpec.execute({ domain: 'adopt_session', payload: { sessionId: 's-ext' } }, { agent: { session: { id: 'sid-1' } } })
  await manageSpec.execute({ domain: 'propose_desk', payload: { name: 'Infra' } }, { agent: { session: { id: 'sid-1' } } })
  assert.deepEqual(routedCalls.map(c => c[0]), ['subscribe', 'pr_watch', 'adopt_session', 'propose_desk'])
})

test('W4: built client registers cos_chain, cos_propose, and cos_manage toolviews cleanly', () => {
  const noop = () => null
  const primitives = {
    Button: noop, Checkbox: noop, DisclosureRow: noop, InspectButton: noop, Input: noop,
    MarkdownText: noop, Menu: noop, Modal: noop, StateDot: noop, Tag: noop, TextShimmer: noop,
    Toast: { success: noop, error: noop }, Tooltip: noop,
    IconCheckOutlineRegular: noop, IconChevronDownOutlineRegular: noop, IconChevronRightOutlineRegular: noop,
    IconClockOutlineRegular: noop, IconCloseOutlineRegular: noop, IconCodeOutlineRegular: noop,
    IconCopyOutlineRegular: noop, IconEditOutlineRegular: noop, IconEllipsisOutlineRegular: noop,
    IconNewChatOutlineRegular: noop, IconPauseOutlineRegular: noop, IconPlayOutlineRegular: noop,
    IconPlusOutlineRegular: noop, IconRightUpOutlineRegular: noop, IconSparkleRegular: noop,
    IconTrashOutlineRegular: noop, IconWarningTriangleOutlineRegular: noop,
  }
  const clientPath = fileURLToPath(new URL('../lib/client.js', import.meta.url))
  const { plugin } = loadClient(clientPath, {
    react: { createElement: (type, props, ...children) => ({ type, props, children }), useState: init => [init, noop], useEffect: noop, useMemo: fn => fn(), useRef: c => ({ current: c }), useCallback: fn => fn, useSyncExternalStore: (_s, g) => g(), Fragment: Symbol('Fragment') },
    '@deepseek-ai/dsh-client-ui-primitives': primitives,
  })
  const registered = []
  plugin.apply({
    locale: { register: () => noop, bind: () => k => k, getSnapshot: () => ({ active: 'en', revision: 1 }), subscribe: () => noop },
    get: () => null,
    effect: fn => fn(),
    inject: () => {},
    slots: {
      inject(_name, fn) { const r = fn(); if (r && typeof r[Symbol.iterator] === 'function') Array.from(r) },
      register(opts, component) { registered.push({ opts, component }) },
    },
  })
  const toolViews = new Set(registered.filter(r => r.opts.name === 'tool.call.toolview').map(r => r.opts.key))
  for (const key of ['cos_chain', 'cos_propose', 'cos_manage', 'cos_dispatch']) {
    assert.ok(toolViews.has(key), `Expected client to register CosToolRow for ${key}`)
  }
})
