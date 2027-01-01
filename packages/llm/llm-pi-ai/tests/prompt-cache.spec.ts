/**
 * Deterministic behavioral tests for Kora W2 provider prompt-cache adapters:
 * - Anthropic: <= 4 ephemeral cache_control breakpoints covering Tier 0, tools tail, Tier 1, and conversation tail.
 * - OpenAI: configurable compat `promptCacheKeyScope: 'workspace-hash' | 'session'` with safe default.
 * - Gemini: deterministic Tier 0 -> Tier 1 -> Tier 2 -> Tier 3 prefix with zero leading jitter.
 */

import { describe, expect, it } from 'vitest'
import type { Api, Model } from '@earendil-works/pi-ai'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, RequestManifest } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  ANTHROPIC_MAX_CACHE_BREAKPOINTS,
  alignAnthropicCacheBreakpoints,
  alignGeminiDeterministicPrefix,
  alignOpenAIPromptCacheKey,
  countAnthropicCacheBreakpoints,
  resolveOpenAIPromptCacheKey,
} from '../src/prompt-cache.ts'
import { Config, resolveProfiles } from '../src/config.ts'

function makeModel(api: Api, compat?: Record<string, unknown>): Model<Api> {
  return {
    id: 'test-model',
    name: 'Test Model',
    api,
    provider: 'test',
    baseUrl: 'https://example.test/v1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 8192,
    ...(compat ? { compat } : {}),
  }
}

function makeOptions(overrides: Partial<GenerateOptions> = {}): GenerateOptions {
  const manifest: RequestManifest = {
    turn: 1,
    step: 1,
    staticPrefixHash: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    fullPrefixHash: '1111111122222222333333334444444455555555666666667777777788888888',
    workspaceHash: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    entries: [],
  }
  return {
    provider: 'test',
    model: 'test-model',
    sessionId: brandString<SessionId>('session-11111111-2222-4333-8444-555555555555'),
    promptManifest: manifest,
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'Tier 0 system' }] } as never,
      createUserMessage({ content: [{ type: 'text', text: 'dsh-fs contracts' }], source: { kind: 'workspace-static-context' } as never }),
      createUserMessage({ content: [{ type: 'text', text: 'AGENTS.md rules' }], source: { kind: 'agent-instructions' } as never }),
      createUserMessage({ content: [{ type: 'text', text: 'skill catalog' }], source: { kind: 'skill-catalog' } as never }),
      createUserMessage({ content: [{ type: 'text', text: 'runtime session header' }], source: { kind: 'runtime-context' } as never }),
      createUserMessage({ content: [{ type: 'text', text: 'User prompt' }], source: { kind: 'user' } }),
    ],
    ...overrides,
  }
}

describe('Kora W2 provider prompt prefix cache alignment', () => {
  it('(c1) Anthropic aligns <= 4 breakpoints covering Tier 0, tools tail, Tier 1 static tail, and conversation tail', () => {
    const model = makeModel('anthropic-messages', { supportsCacheControlOnTools: true })
    const options = makeOptions()
    // Simulate OAuth payload with 2 system blocks both pre-marked with cache_control (which would exceed 4 if unaligned).
    interface AnthropicTestBlock {
      type: string
      text: string
      cache_control?: { type: string }
    }
    interface AnthropicTestTool {
      name: string
      input_schema: { type: string }
      cache_control?: { type: string }
    }
    interface AnthropicTestPayload {
      system: AnthropicTestBlock[]
      tools: AnthropicTestTool[]
      messages: { role: string; content: AnthropicTestBlock[] }[]
    }

    const payload: AnthropicTestPayload = {
      system: [
        { type: 'text', text: 'OAuth identity', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'Tier 0 system', cache_control: { type: 'ephemeral' } },
      ],
      tools: [
        { name: 'read', input_schema: { type: 'object' } },
        { name: 'bash', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral' } },
      ],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'dsh-fs contracts' }] },
        { role: 'user', content: [{ type: 'text', text: 'AGENTS.md rules' }] },
        { role: 'user', content: [{ type: 'text', text: 'skill catalog' }] },
        { role: 'user', content: [{ type: 'text', text: 'runtime session header' }] },
        { role: 'user', content: [{ type: 'text', text: 'User prompt', cache_control: { type: 'ephemeral' } }] },
      ],
    }

    const aligned = alignAnthropicCacheBreakpoints(payload, options, model, 'short') as AnthropicTestPayload
    const total = countAnthropicCacheBreakpoints(aligned)
    expect(total).toBeLessThanOrEqual(ANTHROPIC_MAX_CACHE_BREAKPOINTS)
    expect(total).toBe(4)

    // Slot 1: Tier 0 system tail (single normalized marker)
    expect(aligned.system[0]?.cache_control).toBeUndefined()
    expect(aligned.system[1]?.cache_control).toEqual({ type: 'ephemeral' })
    // Slot 2: tools tail
    expect(aligned.tools[1]?.cache_control).toEqual({ type: 'ephemeral' })
    // Slot 3: Tier 1 workspace-static tail (index 2: skill-catalog, right before runtime-context)
    expect(aligned.messages[2]?.content[0]?.cache_control).toEqual({ type: 'ephemeral' })
    // Slot 4: sliding conversation tail (index 4: user prompt)
    expect(aligned.messages[4]?.content[0]?.cache_control).toEqual({ type: 'ephemeral' })
  })

  it('(c2) OpenAI compat supports promptCacheKeyScope workspace-hash | session with safe session default', () => {
    const cfg = Config({
      providers: {
        oai: {
          api: 'openai-responses',
          baseURL: 'https://api.openai.com/v1',
          models: [{ id: 'gpt-5' }],
          compat: { promptCacheKeyMode: 'enabled', promptCacheKeyScope: 'workspace-hash' },
        },
      },
    })
    const profiles = resolveProfiles(structuredClone(cfg.providers.get()) as import('../src/config.ts').Options['providers'])
    expect(profiles.get('oai')?.promptCacheKeyScopes.get('gpt-5')).toBe('workspace-hash')

    // Rejects promptCacheKeyScope on non-OpenAI protocols (e.g., Anthropic).
    const badCfg = Config({
      providers: {
        anth: {
          api: 'anthropic-messages',
          baseURL: 'https://api.anthropic.com',
          models: [{ id: 'claude-sonnet' }],
          compat: { promptCacheKeyScope: 'workspace-hash' },
        },
      },
    })
    expect(() => resolveProfiles(structuredClone(badCfg.providers.get()) as import('../src/config.ts').Options['providers']))
      .toThrow(/promptCacheKeyScope/)

    const model = makeModel('openai-responses', { promptCacheKeyMode: 'enabled' })
    const options = makeOptions()
    // Default scope is safe session-scoped.
    expect(resolveOpenAIPromptCacheKey(options, undefined)).toBe(String(options.sessionId))
    const sessionPayload = alignOpenAIPromptCacheKey(
      { model: 'gpt-5', prompt_cache_key: String(options.sessionId) },
      options,
      model,
      'session',
      'short',
    ) as { prompt_cache_key?: string }
    expect(sessionPayload.prompt_cache_key).toBe(String(options.sessionId))

    // workspace-hash scope produces deterministic cross-session key <= 64 chars.
    const wsPayload = alignOpenAIPromptCacheKey(
      { model: 'gpt-5', prompt_cache_key: String(options.sessionId) },
      options,
      model,
      'workspace-hash',
      'short',
    ) as { prompt_cache_key?: string }
    expect(wsPayload.prompt_cache_key).toMatch(/^dsh-ws-abcdef/)
    expect(wsPayload.prompt_cache_key!.length).toBeLessThanOrEqual(64)
  })

  it('(c3) Gemini normalizes systemInstruction and sorts tool declarations deterministically with zero leading jitter', () => {
    const model = makeModel('google-generative-ai')
    const payload = {
      systemInstruction: {
        parts: [
          { text: '   \n  ' },
          { text: 'Tier 0 system rules' },
        ],
      },
      tools: [
        {
          functionDeclarations: [
            { name: 'z_tool' },
            { name: 'a_tool' },
            { name: 'm_tool' },
          ],
        },
      ],
      contents: [
        { role: 'user', parts: [{ text: 'Tier 1 static' }] },
        { role: 'user', parts: [{ text: 'Tier 3 user' }] },
      ],
    }

    const aligned = alignGeminiDeterministicPrefix(payload, model) as typeof payload
    expect(aligned.systemInstruction.parts).toEqual([{ text: 'Tier 0 system rules' }])
    expect(aligned.tools[0]?.functionDeclarations.map(d => d.name)).toEqual(['a_tool', 'm_tool', 'z_tool'])
  })
})
