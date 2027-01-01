import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import * as SkillFileSystem from '@deepseek-ai/dsh-skill-filesystem'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SkillService from '@deepseek-ai/dsh-skill'
import * as toolSkill from '@deepseek-ai/dsh-tool-skill'
import { filterCatalogSkills, resolveSkillExposure } from '@deepseek-ai/dsh-tool-skill'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

describe('D7 skill exposure & domain filtering', () => {
  it('classifies specialized skills into manual/domain and caps default always-exposed catalog to <= 15', () => {
    const names = [
      'astrlink-debug', 'astrlink-private-input',
      'surge', 'telegram-message', 'rex', 'wizard', 'humanizer', 'grilling', 'pr',
      'artifacts-canvas', 'artifacts-dsh', 'artifacts-memorial', 'artifacts-notebook',
      'ego-browser', 'e2e', 'control-ui', 'live-ui', 'acp-delegate',
      'code-review', 'codebase-design', 'deslop', 'diagnosing-bugs',
      'domain-modeling', 'dsh-doc', 'research', 'security-audit',
      'state-modeling', 'tdd', 'writing-for-agents',
      'extra-1', 'extra-2', 'extra-3', 'extra-4', 'extra-5', 'extra-6',
    ]
    const summaries = names.map(name => ({
      name,
      description: `Skill ${name}`,
      invocation: { modelInvocable: true, userInvocable: true },
      source: 'user-agents' as const,
      provider: 'test',
    }))

    expect(resolveSkillExposure(summaries.find(s => s.name === 'astrlink-debug')!).exposure).toBe('manual')
    expect(resolveSkillExposure(summaries.find(s => s.name === 'surge')!).exposure).toBe('manual')
    expect(resolveSkillExposure(summaries.find(s => s.name === 'telegram-message')!).exposure).toBe('manual')
    expect(resolveSkillExposure(summaries.find(s => s.name === 'artifacts-canvas')!).exposure).toBe('domain')
    expect(resolveSkillExposure(summaries.find(s => s.name === 'code-review')!).exposure).toBe('always')

    const neutral = filterCatalogSkills(summaries, { corpus: 'fix the bug in src/index.ts' })
    expect(neutral.visible.length).toBeLessThanOrEqual(15)
    const visibleNames = new Set(neutral.visible.map(s => s.name))
    expect(visibleNames.has('astrlink-debug')).toBe(false)
    expect(visibleNames.has('surge')).toBe(false)
    expect(visibleNames.has('telegram-message')).toBe(false)
    expect(visibleNames.has('artifacts-canvas')).toBe(false)
    expect(visibleNames.has('ego-browser')).toBe(false)
    expect(visibleNames.has('code-review')).toBe(true)
    expect(neutral.hiddenCount).toBeGreaterThan(0)

    const artifactTurn = filterCatalogSkills(summaries, { corpus: '帮我创建一个 Foldwork canvas 作品' })
    expect(artifactTurn.visible.length).toBeLessThanOrEqual(15)
    expect(artifactTurn.visible.some(s => s.name === 'artifacts-canvas')).toBe(true)
    expect(artifactTurn.visible.some(s => s.name === 'surge')).toBe(false)
  })

  it('omits manual skills from default session catalog while still injecting them on direct /name invocation', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    ctx.provide('workingDirectory', {
      ensure: () => Promise.resolve(process.cwd()),
      host: () => undefined,
    })
    await ctx.use(AgentLoop, {})
    await ctx.use(SkillService, {})
    await ctx.use(toolSkill, {})

    ctx.skills.register({
      name: 'code-review',
      description: 'Review code changes.',
      source: 'runtime',
      content: 'Always review carefully.',
    })
    ctx.skills.register({
      name: 'surge',
      description: 'Control Surge proxy.',
      source: 'runtime',
      content: 'Use surge-cli for proxy changes.',
    })
    ctx.skills.register({
      name: 'custom-manual',
      description: 'Explicit manual skill.',
      exposure: 'manual',
      source: 'runtime',
      content: 'Manual instructions loaded on /custom-manual.',
    })

    const adapter = new MockAdapter([textResponse('first'), textResponse('second')])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await createTestAgent(ctx, brandString<SessionId>('skill-exposure-test'), { provider: 'mock', model: 'mock' })

    // Turn 1: ordinary prompt should only expose always skill in catalog
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'review my changes' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    const firstCatalogMessages = agent.session.snapshotEvents().flatMap(event => (
      event.type === 'user/message' && event.data.source.kind === 'skill-catalog'
        ? [event.data]
        : []
    ))
    expect(firstCatalogMessages.length).toBe(1)
    const firstCatalog = firstCatalogMessages[0]
    expect(firstCatalog).toBeDefined()
    const catalogEntries = (firstCatalog?.source as { entries: readonly { name: string }[] }).entries
    expect(catalogEntries.map(e => e.name)).toEqual(['code-review'])

    // Turn 2: explicit /surge and /custom-manual should still inject full <skill_content>
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '/surge check proxy and /custom-manual' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    const invocations = agent.session.snapshotEvents().flatMap(event => (
      event.type === 'user/message' && event.data.source.kind === 'skill-invocation'
        ? [event.data]
        : []
    ))
    const invokedNames = invocations.map(message => (message.source as { name: string }).name)
    expect(invokedNames).toEqual(['surge', 'custom-manual'])
    const texts = invocations.flatMap(message => (
      message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
    ))
    expect(texts.some(t => t.includes('Use surge-cli for proxy changes.'))).toBe(true)
    expect(texts.some(t => t.includes('Manual instructions loaded on /custom-manual.'))).toBe(true)
  })

  it('reads exposure and domains from SKILL.md frontmatter via skill-filesystem', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-skill-exposure-'))
    onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })

    const skillDir = join(home, '.dsh', 'skills', 'ops-manual')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: ops-manual\ndescription: Manual ops checklist.\nexposure: manual\n---\n\nRun ops carefully.\n',
    )

    const domainDir = join(home, '.dsh', 'skills', 'sql-helper')
    await mkdir(domainDir, { recursive: true })
    await writeFile(
      join(domainDir, 'SKILL.md'),
      '---\nname: sql-helper\ndescription: SQL tuning guide.\nexposure: domain\ndomains:\n  - postgres\n---\n\nCheck EXPLAIN ANALYZE.\n',
    )

    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await ctx.use(SkillService, {})
    await ctx.use(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false })

    const listed = await ctx.skills.list({ cwd: home })
    const ops = listed.find(s => s.name === 'ops-manual')
    const sql = listed.find(s => s.name === 'sql-helper')
    expect(ops?.exposure).toBe('manual')
    expect(sql?.exposure).toBe('domain')
    expect(sql?.domains).toEqual(['postgres'])

    expect(filterCatalogSkills(listed, { corpus: 'hello world' }).visible.map(s => s.name)).toEqual([])
    expect(filterCatalogSkills(listed, { corpus: 'tune my postgres query' }).visible.map(s => s.name)).toEqual(['sql-helper'])
  })
})
