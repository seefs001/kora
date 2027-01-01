/**
 * Provider-specific prompt prefix cache alignment for Anthropic, OpenAI, and Gemini.
 *
 * - **Anthropic (`anthropic-messages`)**: aligns at most 4 `cache_control: { type: 'ephemeral' }`
 *   breakpoints across `Tier 0 (system)`, `tools` tail, `Tier 1 (workspace-static)` tail, and
 *   the sliding conversation tail so cross-session reuse and post-compaction preserve Tier 0 + Tier 1.
 * - **OpenAI (`openai-completions`, `openai-responses`, `azure-openai-responses`, `openai-codex-responses`)**:
 *   applies configurable `promptCacheKeyScope: 'workspace-hash' | 'session'` (defaulting safely to `'session'`).
 * - **Gemini (`google-generative-ai`, `google-vertex`, `google-interactions`)**:
 *   enforces deterministic `Tier 0 -> Tier 1 -> Tier 2 -> Tier 3` prefix structure with zero leading jitter.
 *
 * @module dsh-llm-pi-ai/prompt-cache
 */

import type { Api, CacheRetention, Model } from '@earendil-works/pi-ai'
import type { GenerateOptions, RequestMessage } from '@deepseek-ai/dsh-llm'
import type { PiAiPromptCacheKeyScope } from './catalog.ts'

/** Maximum Anthropic prompt-cache breakpoints allowed by the Messages API. */
export const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4

const OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH = 64

const WORKSPACE_STATIC_KINDS = new Set([
  'workspace-static-context',
  'agent-instructions',
  'skill-catalog',
])

const OPENAI_APIS = new Set<string>([
  'openai-completions',
  'openai-responses',
  'azure-openai-responses',
  'openai-codex-responses',
])

const GEMINI_APIS = new Set<string>([
  'google-generative-ai',
  'google-vertex',
  'google-interactions',
])

interface AnthropicCacheControl {
  type: 'ephemeral'
  ttl?: '1h'
}

interface AnthropicContentBlock {
  type?: string
  text?: string
  cache_control?: AnthropicCacheControl
  [key: string]: unknown
}

interface AnthropicMessageParam {
  role?: string
  content?: string | AnthropicContentBlock[]
  [key: string]: unknown
}

interface AnthropicToolParam {
  cache_control?: AnthropicCacheControl
  [key: string]: unknown
}

interface AnthropicPayload {
  system?: string | AnthropicContentBlock[]
  tools?: AnthropicToolParam[]
  messages?: AnthropicMessageParam[]
  [key: string]: unknown
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveAnthropicCacheControl(
  model: Model<Api>,
  cacheRetention: CacheRetention | undefined,
): AnthropicCacheControl | undefined {
  if (cacheRetention === 'none') return undefined
  const supportsLong = (model as Model<'anthropic-messages'>).compat?.supportsLongCacheRetention ?? true
  if (cacheRetention === 'long' && supportsLong) {
    return { type: 'ephemeral', ttl: '1h' }
  }
  return { type: 'ephemeral' }
}

function hasRenderableUserContent(message: RequestMessage): boolean {
  if (message.role !== 'user') return false
  for (const block of message.content) {
    if (block.type === 'text' && block.text.trim().length > 0) return true
    if (block.type === 'image' || block.type === 'file') return true
  }
  return false
}

/**
 * Locate the index inside Anthropic `payload.messages` corresponding to the last
 * leading `workspace-static` (Tier 1) user message, or `-1` when none exists.
 */
function findAnthropicTier1EndIndex(
  options: GenerateOptions,
  payloadMessages: readonly AnthropicMessageParam[],
): number {
  // Skip leading system messages (those become `payload.system`).
  let start = 0
  while (start < options.messages.length && options.messages[start]?.role === 'system') {
    start++
  }
  let staticCount = 0
  for (let i = start; i < options.messages.length; i++) {
    const msg = options.messages[i]
    if (msg === undefined || msg.role !== 'user') break
    const kind = msg.source?.kind
    if (typeof kind !== 'string' || !WORKSPACE_STATIC_KINDS.has(kind)) break
    if (hasRenderableUserContent(msg)) staticCount++
  }
  if (staticCount === 0) return -1
  const candidateIndex = staticCount - 1
  if (candidateIndex >= payloadMessages.length) return -1
  if (payloadMessages[candidateIndex]?.role !== 'user') return -1
  return candidateIndex
}

const CACHEABLE_BLOCK_TYPES = new Set([
  'text',
  'image',
  'tool_result',
  'tool_addition',
  'tool_removal',
])

function attachMessageCacheControl(
  message: AnthropicMessageParam,
  cacheControl: AnthropicCacheControl,
): AnthropicMessageParam | null {
  if (message.role !== 'user' && message.role !== 'system') return null
  if (typeof message.content === 'string') {
    if (message.content.trim().length === 0) return null
    return {
      ...message,
      content: [{ type: 'text', text: message.content, cache_control: { ...cacheControl } }],
    }
  }
  if (!Array.isArray(message.content) || message.content.length === 0) return null
  const nextContent = message.content.map(block => ({ ...block }))
  for (let i = nextContent.length - 1; i >= 0; i--) {
    const block = nextContent[i]
    if (block && typeof block.type === 'string' && CACHEABLE_BLOCK_TYPES.has(block.type)) {
      nextContent[i] = { ...block, cache_control: { ...cacheControl } }
      return { ...message, content: nextContent }
    }
  }
  return null
}

function stripCacheControlFromBlock<T extends { cache_control?: unknown }>(block: T): T {
  if (!('cache_control' in block)) return block
  const copy = { ...block }
  delete copy.cache_control
  return copy
}

/** Count total `cache_control` markers present across an Anthropic Messages payload. */
export function countAnthropicCacheBreakpoints(payload: unknown): number {
  if (!isObjectRecord(payload)) return 0
  let count = 0
  if (Array.isArray(payload.system)) {
    for (const block of payload.system) {
      if (isObjectRecord(block) && block.cache_control !== undefined) count++
    }
  }
  if (Array.isArray(payload.tools)) {
    for (const tool of payload.tools) {
      if (isObjectRecord(tool) && tool.cache_control !== undefined) count++
    }
  }
  if (Array.isArray(payload.messages)) {
    for (const msg of payload.messages) {
      if (!isObjectRecord(msg) || !Array.isArray(msg.content)) continue
      for (const block of msg.content) {
        if (isObjectRecord(block) && block.cache_control !== undefined) count++
      }
    }
  }
  return count
}

/**
 * Align Anthropic prompt-cache breakpoints to at most 4 deterministic slots:
 * 1. `Tier 0` (`system` tail)
 * 2. `tools` tail (when supported)
 * 3. `Tier 1` (`workspace-static` tail in `messages`, when present and distinct from conversation tail)
 * 4. Conversation tail (last eligible `user` / `system` message)
 */
export function alignAnthropicCacheBreakpoints(
  payload: unknown,
  options: GenerateOptions,
  model: Model<Api>,
  cacheRetention: CacheRetention | undefined,
): unknown {
  if (model.api !== 'anthropic-messages' || !isObjectRecord(payload)) return payload
  const cacheControl = resolveAnthropicCacheControl(model, cacheRetention)
  if (cacheControl === undefined) return payload

  const original = payload as AnthropicPayload
  const next: AnthropicPayload = { ...original }
  let budget = ANTHROPIC_MAX_CACHE_BREAKPOINTS

  // 1. Tier 0 (`system` tail) — normalize so OAuth multi-block system uses at most 1 slot.
  if (Array.isArray(original.system) && original.system.length > 0) {
    const cleaned = original.system.map(block => stripCacheControlFromBlock({ ...block }))
    if (budget > 0) {
      const lastIdx = cleaned.length - 1
      const lastBlock = cleaned[lastIdx]
      if (lastBlock !== undefined) {
        cleaned[lastIdx] = { ...lastBlock, cache_control: { ...cacheControl } }
        budget--
      }
    }
    next.system = cleaned
  }

  // 2. `tools` tail (when endpoint supports cache_control on tools).
  const supportsToolsCache = (model as Model<'anthropic-messages'>).compat?.supportsCacheControlOnTools ?? true
  if (Array.isArray(original.tools) && original.tools.length > 0) {
    const cleaned = original.tools.map(tool => stripCacheControlFromBlock({ ...tool }))
    if (supportsToolsCache && budget > 0) {
      // If a deferred tool placeholder was appended after the active tools, place on the last non-deferred tool.
      let targetIdx = cleaned.length - 1
      for (let i = cleaned.length - 1; i >= 0; i--) {
        if (cleaned[i]?.defer_loading !== true) {
          targetIdx = i
          break
        }
      }
      const targetTool = cleaned[targetIdx]
      if (targetTool !== undefined) {
        cleaned[targetIdx] = { ...targetTool, cache_control: { ...cacheControl } }
        budget--
      }
    }
    next.tools = cleaned
  }

  // 3. `messages`: strip existing markers, then place Tier 1 tail + conversation tail within remaining budget.
  if (Array.isArray(original.messages) && original.messages.length > 0) {
    const cleanedMessages: AnthropicMessageParam[] = original.messages.map((msg) => {
      if (!Array.isArray(msg.content)) return { ...msg }
      return { ...msg, content: msg.content.map(block => stripCacheControlFromBlock({ ...block })) }
    })

    const tier1Idx = findAnthropicTier1EndIndex(options, cleanedMessages)
    let tailIdx = -1
    for (let i = cleanedMessages.length - 1; i >= 0; i--) {
      const role = cleanedMessages[i]?.role
      if (role === 'user' || role === 'system') {
        tailIdx = i
        break
      }
    }

    if (tier1Idx >= 0 && budget > 0) {
      const tier1Msg = cleanedMessages[tier1Idx]
      const marked = tier1Msg === undefined ? null : attachMessageCacheControl(tier1Msg, cacheControl)
      if (marked !== null) {
        cleanedMessages[tier1Idx] = marked
        budget--
      }
    }
    if (tailIdx >= 0 && tailIdx !== tier1Idx && budget > 0) {
      const tailMsg = cleanedMessages[tailIdx]
      const marked = tailMsg === undefined ? null : attachMessageCacheControl(tailMsg, cacheControl)
      if (marked !== null) {
        cleanedMessages[tailIdx] = marked
        budget--
      }
    }
    next.messages = cleanedMessages
  }

  return next
}

/**
 * Derive a deterministic OpenAI `prompt_cache_key` according to `promptCacheKeyScope`.
 * Defaults to `'session'` for safe backwards-compatible routing; `'workspace-hash'`
 * uses the Tier 0 + Tier 1 workspace hash (falling back to session id when absent).
 */
export function resolveOpenAIPromptCacheKey(
  options: GenerateOptions,
  scope: PiAiPromptCacheKeyScope | undefined,
): string | undefined {
  const effectiveScope: PiAiPromptCacheKeyScope = scope ?? 'session'
  if (effectiveScope === 'workspace-hash') {
    const workspaceHash = options.promptManifest?.workspaceHash
    if (typeof workspaceHash === 'string' && workspaceHash.length > 0) {
      return `dsh-ws-${workspaceHash}`.slice(0, OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH)
    }
  }
  const sessionId = options.sessionId === undefined ? undefined : String(options.sessionId)
  return sessionId?.slice(0, OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH)
}

/** Apply OpenAI `promptCacheKeyScope` to an outgoing OpenAI Completions / Responses payload. */
export function alignOpenAIPromptCacheKey(
  payload: unknown,
  options: GenerateOptions,
  model: Model<Api>,
  scope: PiAiPromptCacheKeyScope | undefined,
  cacheRetention: CacheRetention | undefined,
): unknown {
  if (!OPENAI_APIS.has(model.api) || !isObjectRecord(payload)) return payload
  if (cacheRetention === 'none') return payload
  const compat = model.compat as { promptCacheKeyMode?: string } | undefined
  if (compat?.promptCacheKeyMode === 'disabled') return payload
  const effectiveScope: PiAiPromptCacheKeyScope = scope ?? 'session'
  if (effectiveScope !== 'workspace-hash') return payload

  const key = resolveOpenAIPromptCacheKey(options, effectiveScope)
  if (key === undefined) return payload
  // Only rewrite when the wire protocol opted into sending prompt_cache_key,
  // or when promptCacheKeyMode is explicitly enabled.
  if (payload.prompt_cache_key === undefined && compat?.promptCacheKeyMode !== 'enabled') {
    return payload
  }
  return { ...payload, prompt_cache_key: key }
}

/**
 * Normalize Gemini outgoing payloads so `systemInstruction`, `tools`, and `contents`
 * maintain deterministic `Tier 0 -> Tier 1 -> Tier 2 -> Tier 3` ordering with zero
 * leading jitter (stripping empty leading system parts and stabilizing tool order).
 */
export function alignGeminiDeterministicPrefix(
  payload: unknown,
  model: Model<Api>,
): unknown {
  if (!GEMINI_APIS.has(model.api) || !isObjectRecord(payload)) return payload
  let changed = false
  const next: Record<string, unknown> = { ...payload }

  // Normalize systemInstruction parts (strip empty leading whitespace-only parts).
  const sysInst = next.systemInstruction
  if (isObjectRecord(sysInst) && Array.isArray(sysInst.parts)) {
    const filtered = sysInst.parts.filter(part => !(isObjectRecord(part) && typeof part.text === 'string' && part.text.trim().length === 0))
    if (filtered.length !== sysInst.parts.length) {
      next.systemInstruction = { ...sysInst, parts: filtered }
      changed = true
    }
  } else if (typeof sysInst === 'string' && sysInst !== sysInst.trim()) {
    next.systemInstruction = sysInst.trim()
    changed = true
  }

  // Ensure functionDeclarations order is deterministically sorted by name to prevent prefix jitter.
  if (Array.isArray(next.tools)) {
    const readDeclName = (decl: unknown): string => (
      isObjectRecord(decl) && typeof decl.name === 'string' ? decl.name : ''
    )
    const normalizedTools = next.tools.map((entry: unknown): unknown => {
      if (!isObjectRecord(entry) || !Array.isArray(entry.functionDeclarations)) return entry
      const decls: readonly unknown[] = entry.functionDeclarations
      let sorted = true
      for (let i = 1; i < decls.length; i++) {
        const prev = readDeclName(decls[i - 1])
        const curr = readDeclName(decls[i])
        if (prev > curr) {
          sorted = false
          break
        }
      }
      if (sorted) return entry
      changed = true
      return {
        ...entry,
        functionDeclarations: [...decls].sort((a, b) => {
          const an = readDeclName(a)
          const bn = readDeclName(b)
          if (an < bn) return -1
          if (an > bn) return 1
          return 0
        }),
      }
    })
    if (changed) next.tools = normalizedTools
  }

  return changed ? next : payload
}

/**
 * Apply provider-appropriate prompt prefix cache alignment immediately before
 * pi-ai dispatches the outgoing SDK payload.
 */
export function alignProviderPromptCachePayload(
  payload: unknown,
  options: GenerateOptions,
  model: Model<Api>,
  settings: {
    readonly cacheRetention?: CacheRetention
    readonly promptCacheKeyScope?: PiAiPromptCacheKeyScope
  },
): unknown {
  if (model.api === 'anthropic-messages') {
    return alignAnthropicCacheBreakpoints(payload, options, model, settings.cacheRetention)
  }
  if (OPENAI_APIS.has(model.api)) {
    return alignOpenAIPromptCacheKey(payload, options, model, settings.promptCacheKeyScope, settings.cacheRetention)
  }
  if (GEMINI_APIS.has(model.api)) {
    return alignGeminiDeterministicPrefix(payload, model)
  }
  return payload
}
