import assert from 'node:assert/strict'
import { test } from 'node:test'
import { personaPrompt, toolsGuidePrompt, toolPrompt, createDefinitions } from '../lib/pi.js'
import { formatCodemodeToolsContext } from '../lib/index.js'
import { formatDshFsStaticContracts, formatDshFsSessionHeader, formatDshFsIndex } from '../../_shared/dsh-fs.js'

test('D2: personaPrompt and toolPrompt omit local node_modules/.pnpm absolute docs paths', () => {
  const persona = personaPrompt()
  assert.equal(persona.includes('node_modules/.pnpm'), false)
  assert.equal(persona.includes('Pi documentation root:'), false)
  assert.ok(persona.includes('dsh-doc'))

  const defs = createDefinitions('.', null)
  const full = toolPrompt(defs)
  assert.equal(full.includes('node_modules/.pnpm'), false)
  assert.equal(full.includes('Pi documentation root:'), false)
})

test('D3: toolsGuidePrompt emits concise cross-tool strategy <= 350 bytes without repeating tool schemas', () => {
  const defs = [
    ...createDefinitions('.', null),
    { name: 'codemode', description: 'Run JS' },
  ]
  const guide = toolsGuidePrompt(defs)
  assert.ok(Buffer.byteLength(guide, 'utf8') <= 350, `expected <= 350 bytes, got ${Buffer.byteLength(guide, 'utf8')}`)
  assert.equal(guide.includes('<tools>'), false)
  assert.ok(guide.includes('codemode'))
  assert.ok(guide.includes('read/grep/find/ls'))
})

test('D5: formatCodemodeToolsContext produces compact grouped index <= 800 bytes filtered to session tools', () => {
  const sampleNames = [
    'artifact_context', 'artifact_present',
    'branch_switcher', 'enter_worktree', 'exit_worktree',
    'compute_remote', 'cordis_inspect', 'cos_chain',
    'dsh_act', 'dsh_inspect', 'dsh_notify', 'dsh_propose', 'dsh_pulse',
    'github_fetch', 'grok_search', 'openai_search', 'web_fetch',
    'herdr', 'job_kill', 'job_list', 'job_output',
    'list_subagent_models', 'wait_agent', 'message_actions',
    'paseo_sync', 'plugin_manager', 'plugin_market',
    'session_event_read', 'session_event_search', 'session_event_trace',
    'session_projects', 'session_search', 'session_trace',
  ]
  const tools = sampleNames.map(name => ({ name, description: `Verbose description for ${name} that used to bloat the prompt.` }))
  const rendered = formatCodemodeToolsContext(tools)
  assert.ok(Buffer.byteLength(rendered, 'utf8') <= 800, `expected <= 800 bytes, got ${Buffer.byteLength(rendered, 'utf8')}`)
  assert.ok(rendered.includes('tool_search'))
  assert.ok(rendered.includes('dsh_act'))
  assert.equal(rendered.includes('Verbose description'), false)

  // Filtered subset only renders active groups
  const narrow = formatCodemodeToolsContext([{ name: 'web_fetch', description: 'Fetch URL' }])
  assert.ok(narrow.includes('- web: web_fetch'))
  assert.equal(narrow.includes('- dsh:'), false)

  // Large custom tool lists stay strictly capped <= 800 bytes
  const huge = Array.from({ length: 120 }, (_, i) => ({ name: `custom_capability_tool_${i}`, description: 'desc' }))
  const capped = formatCodemodeToolsContext(huge)
  assert.ok(Buffer.byteLength(capped, 'utf8') <= 800, `expected <= 800 bytes, got ${Buffer.byteLength(capped, 'utf8')}`)
  assert.ok(capped.includes('tool_search'))
})

test('D6: dsh-fs static contracts contain zero sessionId UUID and stay identical across sessions', () => {
  const sidA = 'session-aaaa1111-2222-3333-4444-555566667777'
  const sidB = 'session-bbbb8888-9999-aaaa-bbbb-cccccccccccc'

  const staticA = formatDshFsStaticContracts({ includeCodemodeNote: true })
  const staticB = formatDshFsStaticContracts({ includeCodemodeNote: true })
  assert.equal(staticA, staticB)
  assert.equal(staticA.includes(sidA), false)
  assert.equal(staticA.includes(sidB), false)
  assert.equal(/session-[0-9a-f-]{8,}/i.test(staticA), false)
  assert.ok(staticA.includes('Contracts:'))
  assert.ok(staticA.includes('<run>/scratch'))
  assert.ok(staticA.includes('<run>/view'))

  const headerA = formatDshFsSessionHeader({ sessionId: sidA, cwd: '/tmp/proj-a', mainRepoRoot: '/tmp/proj-a' })
  assert.ok(headerA.includes(sidA))
  assert.ok(headerA.includes('Session scratch:'))
  assert.ok(headerA.includes('Session view:'))
  assert.equal(headerA.includes('Contracts:'), false)

  const combined = formatDshFsIndex({ sessionId: sidA, cwd: '/tmp/proj-a', mainRepoRoot: '/tmp/proj-a', includeCodemodeNote: true })
  assert.ok(combined.includes(staticA))
  assert.ok(combined.includes(headerA))
})

test('D1/D4/D6: pi-tools registers pi-tools:model as context (not section), splits dsh-fs static/session, and omits pi-tools:codemode-models', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const indexSrc = readFileSync(fileURLToPath(new URL('../lib/index.js', import.meta.url)), 'utf8')
  const executorSrc = readFileSync(fileURLToPath(new URL('../lib/executor.js', import.meta.url)), 'utf8')
  const projectsSrc = readFileSync(fileURLToPath(new URL('../../workspace-manager/lib/projects.js', import.meta.url)), 'utf8')

  // D1: pi-tools:codemode-models completely removed from executor.js
  assert.equal(executorSrc.includes('pi-tools:codemode-models'), false)
  // D4: pi-tools:model registered via systemPrompt.context, not systemPrompt.section
  assert.equal(/systemPrompt\.section\(\{\s*name:\s*'pi-tools:model'/.test(indexSrc), false)
  assert.ok(/systemPrompt\.context\(\{\s*name:\s*'pi-tools:model'/.test(indexSrc))
  // D6: dsh-fs split into dsh-fs:contracts and dsh-fs:session
  assert.ok(/systemPrompt\.context\(\{\s*name:\s*'dsh-fs:contracts'/.test(indexSrc))
  assert.ok(/systemPrompt\.context\(\{\s*name:\s*'dsh-fs:session'/.test(indexSrc))
  assert.equal(/systemPrompt\.context\(\{\s*name:\s*'dsh-fs:index'/.test(indexSrc), false)
  // D11: workspace-manager/lib/projects.js no longer pushes duplicate attached-projects in assemble hook
  assert.equal(projectsSrc.includes("assembly.contexts.push({ name: 'workspace-manager:attached-projects'"), false)
})
