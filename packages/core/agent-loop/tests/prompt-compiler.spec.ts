/**
 * Deterministic behavioral tests for Kora W2 unified 4-tier prompt compiler,
 * static-tier anti-pollution guardrails, and authoritative `request/manifest`
 * session event emission.
 */

import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, {
  compileRequestManifest,
  diffRequestManifests,
  StaticTierPollutionError,
} from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { MockAdapter, textResponse } from './mock-adapter.ts'

async function harness(adapter: MockAdapter, persona = '') {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(LlmRuntime)
  await ctx.use(SessionStore)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt, { personaPrefix: persona })
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  await ctx.use(AgentRegistry)
  await ctx.use(AgentLoop, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

function send(agent: Agent, text: string) {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
}

describe('Kora W2 4-tier prompt compiler & request/manifest', () => {
  it('(a) places dsh-fs:contracts, AGENTS.md, and skill-catalog stably before user input and preserves cross-session Tier 0+1 hash', async () => {
    const adapter = new MockAdapter([textResponse('ok-1'), textResponse('ok-2')])
    const ctx = await harness(adapter, 'Static deployment persona.')

    // Tier 1 static context (dsh-fs:contracts)
    ctx.systemPrompt.context({
      name: 'dsh-fs:contracts',
      order: 214,
      tier: 'workspace-static',
      interpolate: false,
      text: '<dsh-fs>\nGlobal writable: ~/.dsh/fs\n</dsh-fs>',
    })

    // Tier 2 session header (contains sessionId & LAN IP — allowed in session-header)
    ctx.systemPrompt.context({
      name: 'dsh-fs:session',
      order: 218,
      tier: 'session-header',
      interpolate: false,
      text: ({ session }) => `Session scratch: /tmp/${String(session?.id ?? 'unknown')}/scratch\nWeb GUI: http://192.168.31.71:3080`,
    })

    // Simulate agent-instructions (AGENTS.md) and tool-skill (skill-catalog) pre-step injections
    // arriving AFTER claimed user prompt in agent/pre-step (matching their standalone middleware contracts).
    ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      const agentsMd = createUserMessage({
        content: [{ type: 'text', text: '<system-reminder>\nInstructions from: AGENTS.md\nAlways run tests.\n</system-reminder>' }],
        source: { kind: 'agent-instructions' } as never,
      })
      const skillCatalog = createUserMessage({
        content: [{ type: 'text', text: '<system-reminder>\n<available_skills>\n- `code-review`: Review diffs\n</available_skills>\n</system-reminder>' }],
        source: { kind: 'skill-catalog' } as never,
      })
      return { ...decision, messages: [...decision.messages, agentsMd, skillCatalog] }
    })

    const sessionA = await createTestAgent(ctx, brandString<SessionId>('session-11111111-1111-4111-8111-111111111111'), {
      provider: 'mock',
      model: 'mock',
    })
    send(sessionA, 'Hello from session A')
    await waitForIdle(ctx, sessionA)

    const sessionB = await createTestAgent(ctx, brandString<SessionId>('session-22222222-2222-4222-8222-222222222222'), {
      provider: 'mock',
      model: 'mock',
    })
    send(sessionB, 'Different prompt in session B')
    await waitForIdle(ctx, sessionB)

    expect(adapter.requests).toHaveLength(2)
    const reqA = adapter.requests[0] as GenerateOptions
    const reqB = adapter.requests[1] as GenerateOptions

    const kindsA = reqA.messages.map(m => m.role === 'user' ? m.source?.kind : m.role)
    expect(kindsA).toEqual([
      'system',
      'workspace-static-context',
      'agent-instructions',
      'skill-catalog',
      'runtime-context',
      'user',
    ])

    // Verify AGENTS.md and skill-catalog strictly precede the user prompt.
    const idxAgents = kindsA.indexOf('agent-instructions')
    const idxSkills = kindsA.indexOf('skill-catalog')
    const idxUser = kindsA.indexOf('user')
    expect(idxAgents).toBeGreaterThan(0)
    expect(idxSkills).toBeGreaterThan(idxAgents)
    expect(idxUser).toBeGreaterThan(idxSkills)

    // Verify structured request/manifest events were logged on both sessions.
    const manifestEventA = sessionA.session.snapshotEvents().find(e => e.type === 'request/manifest')
    const manifestEventB = sessionB.session.snapshotEvents().find(e => e.type === 'request/manifest')
    const manifestA = manifestEventA?.type === 'request/manifest' ? manifestEventA.data : undefined
    const manifestB = manifestEventB?.type === 'request/manifest' ? manifestEventB.data : undefined
    expect(manifestA).toBeDefined()
    expect(manifestB).toBeDefined()
    expect(reqA.promptManifest).toEqual(manifestA)
    expect(reqB.promptManifest).toEqual(manifestB)

    // Verify Tier 0 system:* entries are present in the authoritative manifest.
    expect(manifestA?.entries.some(entry => entry.tier === 'immutable-global' && entry.id.startsWith('system:'))).toBe(true)

    // Cross-session Step 1 Tier 0 + Tier 1 staticPrefixHash / workspaceHash MUST match identically.
    expect(manifestA?.staticPrefixHash).toBe(manifestB?.staticPrefixHash)
    expect(manifestA?.workspaceHash).toBe(manifestB?.workspaceHash)
    // Tier 2 session headers differ (different sessionId), so fullPrefixHash differs.
    expect(manifestA?.fullPrefixHash).not.toBe(manifestB?.fullPrefixHash)
    expect(manifestA?.violations).toBeUndefined()
  })

  it('(b) intercepts sessionId, ISO timestamp, and LAN IP injected into static tiers (throws in strict mode, marks busted in prod)', () => {
    const sid = 'session-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const pollutedSystem = createMessage({
      role: 'system',
      content: [{
        type: 'text',
        text: `Bad static block sid=${sid} ts=2026-12-31T19:30:00Z host=http://192.168.31.71:3080`,
      }],
      source: {
        kind: 'system-prompt',
        sections: [{
          name: 'bad:static',
          state: 'active',
          order: 0,
          contentIndex: 0,
        }],
      },
    })

    // Strict (dev/test) mode throws StaticTierPollutionError with all 3 violation kinds.
    let thrown: unknown
    try {
      compileRequestManifest({
        turn: 1,
        step: 1,
        sessionId: sid,
        messages: [pollutedSystem],
        strict: true,
      })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(StaticTierPollutionError)
    const err = thrown as StaticTierPollutionError
    expect(err.violations.map(v => v.kind)).toEqual(['session-id', 'iso-timestamp', 'lan-ip'])

    // Production (audit) mode does not throw; marks cacheStatus: 'busted' & bustReason: 'cache-pollution'.
    const prodManifest = compileRequestManifest({
      turn: 1,
      step: 1,
      sessionId: sid,
      messages: [pollutedSystem],
      strict: false,
    })
    expect(prodManifest.violations).toHaveLength(3)
    expect(prodManifest.entries[0]?.cacheStatus).toBe('busted')
    expect(prodManifest.entries[0]?.bustReason).toBe('cache-pollution')
  })

  it('produces accurate step-to-step prefix diffs for pure tail appends vs mid-prefix invalidations', () => {
    const sys = createMessage({
      role: 'system',
      content: [{ type: 'text', text: 'Core rules' }],
      source: {
        kind: 'system-prompt',
        sections: [{ name: 'harness:identity', state: 'active', order: 0, contentIndex: 0 }],
      },
    })
    const agentsV1 = createUserMessage({
      content: [{ type: 'text', text: 'AGENTS v1' }],
      source: { kind: 'agent-instructions' } as never,
    })
    const agentsV2 = createUserMessage({
      content: [{ type: 'text', text: 'AGENTS v2 changed' }],
      source: { kind: 'agent-instructions' } as never,
    })
    const u1 = createUserMessage({ content: [{ type: 'text', text: 'Turn 1' }], source: { kind: 'user' } })
    const u2 = createUserMessage({ content: [{ type: 'text', text: 'Turn 2' }], source: { kind: 'user' } })

    const m1 = compileRequestManifest({ turn: 1, step: 1, messages: [sys, agentsV1, u1], strict: true })
    const m2 = compileRequestManifest({ turn: 2, step: 1, messages: [sys, agentsV1, u1, u2], previousManifest: m1, strict: true })
    const cleanDiff = diffRequestManifests(m1, m2)
    expect(cleanDiff.staticPrefixChanged).toBe(false)
    expect(cleanDiff.firstDivergence).toBeNull()
    expect(cleanDiff.invalidatedTokens).toBe(0)
    expect(cleanDiff.preservedPrefixTokens).toBeGreaterThan(0)

    const m3 = compileRequestManifest({ turn: 3, step: 1, messages: [sys, agentsV2, u1, u2], previousManifest: m2, strict: true })
    const missDiff = diffRequestManifests(m2, m3)
    expect(missDiff.staticPrefixChanged).toBe(true)
    expect(missDiff.firstDivergence?.id).toBe('msg:agent-instructions')
    expect(missDiff.firstDivergence?.change).toBe('modified')
    expect(missDiff.invalidatedTokens).toBeGreaterThan(0)
  })
})
