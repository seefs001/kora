import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildContextReport, diffManifestSteps } from '../lib/context-report.js'

const ROOT = resolve(import.meta.dirname, '..')

test('D9: skill-context.js removes regex <system-reminder> reparsing/rewriting hack', () => {
  const src = readFileSync(resolve(ROOT, 'lib/skill-context.js'), 'utf8')
  assert.equal(src.includes('rebuildRuntimeContextText'), false)
  assert.equal(src.includes('CLOSING_REMINDER_RE'), false)
  assert.equal(src.includes('escapeClosingReminder'), false)
  assert.ok(src.includes("name: section"))
  assert.ok(src.includes("tier: 'session-header'"))
})

test('(d) /context report consumes authoritative request/manifest across 4 tiers and computes adjacent-step prefix diff', () => {
  const manifestStep1 = {
    turn: 1,
    step: 1,
    staticPrefixHash: 'static-hash-v1',
    fullPrefixHash: 'full-hash-v1',
    workspaceHash: 'static-hash-v1',
    entries: [
      {
        id: 'system:harness:identity',
        owner: 'harness:identity',
        tier: 'immutable-global',
        bytes: 48,
        estimatedTokens: 12,
        contentHash: 'h-sys',
        placement: 'system',
        cacheStatus: 'cached',
      },
      {
        id: 'tools:schemas',
        owner: 'tool-registry',
        tier: 'immutable-global',
        bytes: 400,
        estimatedTokens: 100,
        contentHash: 'h-tools',
        placement: 'tools',
        cacheStatus: 'cached',
      },
      {
        id: 'context:dsh-fs:contracts',
        owner: 'dsh-fs:contracts',
        tier: 'workspace-static',
        bytes: 1600,
        estimatedTokens: 400,
        contentHash: 'h-dshfs',
        placement: 'user-prefix',
        cacheStatus: 'cached',
      },
      {
        id: 'msg:agent-instructions',
        owner: 'agent-instructions',
        tier: 'workspace-static',
        bytes: 2000,
        estimatedTokens: 500,
        contentHash: 'h-agents-v1',
        placement: 'user-prefix',
        cacheStatus: 'cached',
      },
      {
        id: 'context:dsh-fs:session',
        owner: 'dsh-fs:session',
        tier: 'session-header',
        bytes: 320,
        estimatedTokens: 80,
        contentHash: 'h-sess',
        placement: 'user-prefix',
        cacheStatus: 'uncached',
        bustReason: 'first-turn',
      },
      {
        id: 'msg:user',
        owner: 'user',
        tier: 'volatile-tail',
        bytes: 40,
        estimatedTokens: 10,
        contentHash: 'h-u1',
        placement: 'user-tail',
        cacheStatus: 'uncached',
        bustReason: 'volatile',
      },
    ],
  }

  const manifestStep2 = {
    turn: 2,
    step: 1,
    staticPrefixHash: 'static-hash-v2',
    fullPrefixHash: 'full-hash-v2',
    workspaceHash: 'static-hash-v2',
    entries: [
      manifestStep1.entries[0],
      manifestStep1.entries[1],
      manifestStep1.entries[2],
      {
        ...manifestStep1.entries[3],
        bytes: 2200,
        estimatedTokens: 550,
        contentHash: 'h-agents-v2',
        cacheStatus: 'busted',
        bustReason: 'prefix-changed',
      },
      {
        ...manifestStep1.entries[4],
        cacheStatus: 'busted',
        bustReason: 'prefix-changed',
      },
      {
        ...manifestStep1.entries[5],
        placement: 'history',
        cacheStatus: 'busted',
        bustReason: 'prefix-changed',
      },
      {
        id: 'msg:user#1',
        owner: 'user',
        tier: 'volatile-tail',
        bytes: 60,
        estimatedTokens: 15,
        contentHash: 'h-u2',
        placement: 'user-tail',
        cacheStatus: 'busted',
        bustReason: 'prefix-changed',
      },
    ],
  }

  const events = [
    { type: 'request/context', data: { provider: 'anthropic', model: 'claude-sonnet' } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'request/manifest', data: manifestStep1 },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'request/manifest', data: manifestStep2 },
  ]

  const report = buildContextReport('session-test-manifest', events)
  assert.equal(report.manifestSource, 'authoritative')
  assert.equal(report.manifestTiers.length, 4)
  assert.deepEqual(
    report.manifestTiers.map(t => t.tier),
    ['immutable-global', 'workspace-static', 'session-header', 'volatile-tail'],
  )
  assert.equal(report.manifestTiers[0].estimatedTokens, 112)
  assert.equal(report.manifestTiers[1].estimatedTokens, 950)
  assert.equal(report.manifestTiers[1].bustedCount, 1)
  assert.equal(report.manifestTiers[2].estimatedTokens, 80)
  assert.equal(report.manifestTiers[3].estimatedTokens, 25)

  assert.ok(report.manifestDiff)
  assert.equal(report.manifestDiff.staticPrefixChanged, true)
  assert.equal(report.manifestDiff.firstDivergenceIndex, 3)
  assert.equal(report.manifestDiff.firstDivergence.id, 'msg:agent-instructions')
  assert.equal(report.manifestDiff.firstDivergence.change, 'modified')
  assert.equal(report.manifestDiff.firstDivergence.bustReason, 'prefix-changed')
  assert.equal(report.manifestDiff.preservedPrefixTokens, 512)
  assert.equal(report.manifestDiff.invalidatedTokens, 655)

  // Verify markdown includes tier manifest and step prefix diff.
  assert.ok(report.markdown.includes('## Injection Manifest (by Tier)'))
  assert.ok(report.markdown.includes('## Step Prefix Diff (T1S1 -> T2S1)'))
  assert.ok(report.markdown.includes('msg:agent-instructions'))

  // Also verify pure append-only diff reports zero invalidated tokens.
  const cleanDiff = diffManifestSteps(manifestStep1, {
    ...manifestStep1,
    turn: 2,
    step: 1,
    entries: [
      ...manifestStep1.entries,
      {
        id: 'msg:user#1',
        owner: 'user',
        tier: 'volatile-tail',
        bytes: 40,
        estimatedTokens: 10,
        contentHash: 'h-u2',
        placement: 'user-tail',
        cacheStatus: 'uncached',
        bustReason: 'volatile',
      },
    ],
  })
  assert.equal(cleanDiff.firstDivergence, null)
  assert.equal(cleanDiff.invalidatedTokens, 0)
})
