import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  BUILTIN_MODES,
  DEFAULT_SETTINGS,
  STATIC_SYSTEM_PROMPT,
  buildOptimizationMessages,
  extractLeadingSlashCommand,
  findMode,
  normalizeSettings,
} from '../lib/engine.js'
import { PromptOptimizerService } from '../lib/index.js'

const pkgRoot = fileURLToPath(new URL('..', import.meta.url))

test('legacy tools.js is removed and static system prompt stays cacheable under 1,000 bytes', () => {
  assert.equal(existsSync(new URL('../lib/tools.js', import.meta.url)), false)

  const bytes = Buffer.byteLength(STATIC_SYSTEM_PROMPT, 'utf8')
  assert.ok(bytes > 200 && bytes <= 1000, `Expected STATIC_SYSTEM_PROMPT <= 1000 B, got ${bytes} B`)

  const a = buildOptimizationMessages({
    mode: BUILTIN_MODES[0],
    draft: 'fix auth token refresh in packages/auth/src/index.ts',
    selectionOnly: false,
    contextTurns: [],
    workspaceName: 'repo-a',
  })
  const b = buildOptimizationMessages({
    mode: { id: 'custom-1', instruction: 'Use concise bullet points.' },
    draft: 'refactor css grid',
    selectionOnly: true,
    contextTurns: [{ role: 'user', text: 'earlier turn' }],
    workspaceName: 'repo-b',
    cwd: '/tmp/repo-b',
    previousResult: 'old',
    refineInstruction: 'shorter',
  })
  assert.equal(a.system, STATIC_SYSTEM_PROMPT)
  assert.equal(b.system, STATIC_SYSTEM_PROMPT)

  const sourceFiles = [
    'lib/engine.js',
    'lib/index.js',
    'src/client.js',
    'src/client.settings.js',
    'locale/en.json',
    'locale/zh.json',
    'package.json',
    'README.md',
  ]
  for (const rel of sourceFiles) {
    const content = readFileSync(`${pkgRoot}/${rel}`, 'utf8')
    assert.equal(/\bpstack\b|poteto|prompting\.md|recipes\.md/i.test(content), false, `Found forbidden legacy reference in ${rel}`)
  }
})

test('settings default to clear mode and migrate legacy persisted settings cleanly', () => {
  assert.equal(DEFAULT_SETTINGS.defaultMode, 'clear')
  assert.deepEqual(BUILTIN_MODES.map(m => m.id), ['clear'])

  const migrated = normalizeSettings({
    defaultMode: 'poteto',
    useTools: true,
    includeContext: false,
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
    customModes: [
      { id: 'rfc', name: 'RFC Polish', description: 'Tighten specs', instruction: 'Keep sections crisp.' },
    ],
  })
  assert.equal(migrated.defaultMode, 'clear')
  assert.equal('useTools' in migrated, false)
  assert.equal(migrated.includeContext, false)
  assert.equal(migrated.provider, 'deepseek-official')
  assert.equal(migrated.model, 'deepseek-chat')
  assert.equal(migrated.reasoningEffort, 'low')
  assert.equal(migrated.customModes.length, 1)
  assert.equal(findMode(migrated, 'sharpen').id, 'clear')
  assert.equal(findMode(migrated, 'rfc').id, 'rfc')
})

test('PromptOptimizerService runs a single zero-tool LLM step preferring host auxiliaryModel without injecting /skill', async () => {
  const streamCalls = []
  const emitted = []

  const llm = {
    listProviders: () => [
      { id: 'deepseek-official', capabilities: { completion: true } },
      { id: 'anthropic', capabilities: { completion: true } },
    ],
    async resolveCallConfig(cfg) {
      return cfg
    },
    async *stream(req) {
      streamCalls.push(req)
      yield { type: 'text-delta', index: 0, text: '<prompt>\nFix token expiry in packages/auth/src/session.ts ' }
      yield { type: 'text-delta', index: 0, text: 'without changing public exports.\n</prompt>\n<meta>{"summary":"Clarified file path and constraint"}</meta>' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  const services = new Map([
    ['auxiliaryModel', {
      config: {
        model: { get: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) },
        reasoningEffort: { get: () => undefined },
      },
    }],
    ['sessions', {
      get: () => ({
        header: { cwd: '/workspace/deepseek-harness', config: { provider: 'anthropic', model: 'claude-opus-4-5' } },
        deriveMessages: () => [{ role: 'user', content: 'Previous bug discussion' }],
      }),
    }],
  ])

  const ctx = {
    llm,
    get: key => services.get(key),
  }

  const service = new PromptOptimizerService(ctx, {})
  const result = await service.optimize(
    {
      sessionId: 'sess-1',
      draft: 'fix token expiry in packages/auth/src/session.ts keep exports same',
    },
    undefined,
    ev => emitted.push(ev),
  )

  assert.equal(streamCalls.length, 1)
  assert.equal('tools' in streamCalls[0], false)
  assert.equal(streamCalls[0].provider, 'deepseek-official')
  assert.equal(streamCalls[0].model, 'deepseek-flash')
  assert.equal(streamCalls[0].system, STATIC_SYSTEM_PROMPT)
  assert.equal(result.modeId, 'clear')
  assert.equal(result.route.provider, 'deepseek-official')
  assert.equal(result.route.model, 'deepseek-flash')
  assert.equal(result.contextUsed, true)
  assert.equal(result.optimizedPrompt, 'Fix token expiry in packages/auth/src/session.ts without changing public exports.')
  assert.equal(extractLeadingSlashCommand(result.optimizedPrompt), '')
  assert.equal(result.summary, 'Clarified file path and constraint')
  assert.ok(emitted.some(ev => ev.type === 'meta' && ev.modeId === 'clear'))
  assert.ok(emitted.some(ev => ev.type === 'preview' && ev.text.includes('packages/auth/src/session.ts')))
})

test('PromptOptimizerService honors explicit user model config and falls back to active session when auxiliaryModel is unset', async () => {
  const seenRoutes = []
  const llm = {
    listProviders: () => [
      { id: 'openai', capabilities: { completion: true } },
      { id: 'deepseek-official', capabilities: { completion: true } },
    ],
    async resolveCallConfig(cfg) {
      return cfg
    },
    async *stream(req) {
      seenRoutes.push({ provider: req.provider, model: req.model })
      yield { type: 'text-delta', index: 0, text: '<prompt>\nRefined prompt\n</prompt>\n<meta>{"summary":"Tightened"}</meta>' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  const explicitService = new PromptOptimizerService(
    {
      llm,
      get: key => (key === 'auxiliaryModel'
        ? { config: { model: { get: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) } } }
        : undefined),
    },
    { provider: 'openai', model: 'gpt-4.1-mini' },
  )
  await explicitService.optimize({ draft: 'hello world' })
  assert.deepEqual(seenRoutes[0], { provider: 'openai', model: 'gpt-4.1-mini' })

  const fallbackService = new PromptOptimizerService(
    {
      llm,
      get: key => (key === 'sessions'
        ? { get: () => ({ header: { config: { provider: 'openai', model: 'gpt-4.1' } }, deriveMessages: () => [] }) }
        : undefined),
    },
    {},
  )
  await fallbackService.optimize({ sessionId: 's2', draft: 'hello world' })
  assert.deepEqual(seenRoutes[1], { provider: 'openai', model: 'gpt-4.1' })
})

test('saveSettings rejects ACP providers and persists valid settings via configEditor', async () => {
  let savedConfig = null
  const entry = { options: { id: 'prompt-optimizer' } }
  const ctx = {
    llm: { listProviders: () => [{ id: 'deepseek-official', capabilities: { completion: true } }] },
    fiber: { entry },
    get: key => {
      if (key === 'configEditor') {
        return {
          async edit(_entry, fn) {
            savedConfig = fn({})
          },
        }
      }
      if (key === 'modelController') {
        return {
          async catalog() {
            return {
              groups: [{
                id: 'deepseek-official',
                models: [{ id: 'deepseek-flash', reasoning: { efforts: [{ id: 'low' }] } }],
              }],
            }
          },
        }
      }
      return undefined
    },
  }

  const service = new PromptOptimizerService(ctx, {})
  await assert.rejects(
    () => service.saveSettings({ settings: { provider: 'acp-claude', model: 'sonnet' } }),
    /ACP routes/,
  )

  const res = await service.saveSettings({
    settings: {
      defaultMode: 'clear',
      includeContext: false,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'low',
    },
  })
  assert.equal(res.persistedInProfile, true)
  assert.equal(savedConfig.provider, 'deepseek-official')
  assert.equal(savedConfig.model, 'deepseek-flash')
  assert.equal(savedConfig.includeContext, false)
})
