/**
 * Unified 4-tier prompt compiler, compile-time static anti-pollution guardrails,
 * authoritative {@link RequestManifest} builder, and adjacent-step prefix diffing.
 *
 * @module @deepseek-ai/dsh-system-prompt/compiler
 */

import { createHash } from 'node:crypto'
import {
  PROMPT_TIER_ORDER,
  promptTierRank,
} from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock,
  InjectionManifestEntry,
  PromptCacheBustReason,
  PromptCacheStatus,
  PromptPlacement,
  PromptTier,
  RequestManifest,
  RequestMessage,
  StaticTierPollutionViolation,
  ToolSchema,
  UserMessage,
} from '@deepseek-ai/dsh-llm'

export { PROMPT_TIER_ORDER, promptTierRank }
export type {
  InjectionManifestEntry,
  PromptCacheBustReason,
  PromptCacheStatus,
  PromptPlacement,
  PromptTier,
  RequestManifest,
  StaticTierPollutionViolation,
}

const CJK_RE = /[\u3000-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/gu
const GENERIC_SESSION_ID_RE = /\bsession-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})\b/
const LAN_IP_RE = new RegExp([
  '\\b(?:10\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)',
  '192\\.168\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)',
  '172\\.(?:1[6-9]|2\\d|3[01])\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.(?:25[0-5]|2[0-4]\\d|1?\\d?\\d))\\b',
].join('|'))

const WORKSPACE_STATIC_CONTEXT_NAMES = new Set([
  'dsh-fs:contracts',
])

const SESSION_HEADER_SECTION_NAMES = new Set([
  'harness:source',
  'web:surface',
])

const WORKSPACE_STATIC_MESSAGE_KINDS = new Set([
  'workspace-static-context',
  'agent-instructions',
  'skill-catalog',
])

/** Error thrown in strict (dev/test) mode when volatile data leaks into a static prompt tier. */
export class StaticTierPollutionError extends Error {
  readonly violations: readonly StaticTierPollutionViolation[]
  readonly manifest: RequestManifest

  constructor(violations: readonly StaticTierPollutionViolation[], manifest: RequestManifest) {
    const detail = violations
      .map(v => `${v.entryId} [${v.tier}] leaked ${v.kind} (${JSON.stringify(v.sample)})`)
      .join('; ')
    super(`Static prompt tier cache pollution detected: ${detail}`)
    this.name = 'StaticTierPollutionError'
    this.violations = violations
    this.manifest = manifest
  }
}

/** Deterministic UTF-8 SHA-256 hex digest. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Deterministic CJK-aware token estimate matching the `/context` report estimator. */
export function estimatePromptTokens(text: string): number {
  if (text.length === 0) return 0
  const cjk = (text.match(CJK_RE) ?? []).length
  const rest = text.length - cjk
  return Math.max(1, Math.ceil(cjk / 1.5 + rest / 4))
}

/** Classify a `systemPrompt.section()` contribution into its canonical {@link PromptTier}. */
export function classifySectionTier(name: string, explicit?: PromptTier): PromptTier {
  if (explicit !== undefined) return explicit
  if (SESSION_HEADER_SECTION_NAMES.has(name)) return 'session-header'
  if (WORKSPACE_STATIC_CONTEXT_NAMES.has(name)) return 'workspace-static'
  return 'immutable-global'
}

/** Classify a `systemPrompt.context()` contribution into its canonical {@link PromptTier}. */
export function classifyContextTier(name: string, explicit?: PromptTier): PromptTier {
  if (explicit !== undefined) return explicit
  if (WORKSPACE_STATIC_CONTEXT_NAMES.has(name)) return 'workspace-static'
  return 'session-header'
}

/** Classify a conversation message into its canonical {@link PromptTier}. */
export function classifyMessageTier(message: RequestMessage): PromptTier {
  if (message.role === 'system') return 'immutable-global'
  if (message.role === 'user') {
    const kind: string | undefined = message.source?.kind
    if (kind !== undefined && WORKSPACE_STATIC_MESSAGE_KINDS.has(kind)) {
      return 'workspace-static'
    }
    if (kind === 'runtime-context') return 'session-header'
  }
  return 'volatile-tail'
}

function intraTierRank(message: UserMessage): number {
  const kind: string = message.source.kind
  if (kind === 'workspace-static-context') return 0
  if (kind === 'agent-instructions') return 1
  if (kind === 'skill-catalog') return 2
  if (kind === 'runtime-context') return 0
  return 10
}

/**
 * Stably order a batch of entering user-role messages into canonical tier order:
 * `workspace-static` (`dsh-fs:contracts` -> `agent-instructions` -> `skill-catalog`)
 * -> `session-header` (`runtime-context`)
 * -> `volatile-tail` (direct user prompt, skill invocations, volatile reminders).
 *
 * Relative order within the same tier and sub-rank is preserved.
 */
export function orderStepMessagesByTier(messages: readonly UserMessage[]): UserMessage[] {
  return messages
    .map((message, index) => ({
      message,
      index,
      tierRank: promptTierRank(classifyMessageTier(message)),
      subRank: intraTierRank(message),
    }))
    .sort((a, b) => a.tierRank - b.tierRank || a.subRank - b.subRank || a.index - b.index)
    .map(item => item.message)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchSessionId(text: string, sessionId: string | undefined): string | undefined {
  const generic = GENERIC_SESSION_ID_RE.exec(text)
  if (generic !== null) return generic[0]
  if (sessionId === undefined || sessionId.length < 6) return undefined
  if (sessionId.length >= 8 && text.includes(sessionId)) return sessionId
  const bounded = new RegExp(`(?:^|[^a-zA-Z0-9_-])(${escapeRegExp(sessionId)})(?=$|[^a-zA-Z0-9_-])`)
  const hit = bounded.exec(text)
  return hit?.[1]
}

/**
 * Deterministic anti-pollution scan for a single static-tier block
 * (`immutable-global` or `workspace-static`). Rejects current `sessionId`,
 * ISO-8601 timestamps, and RFC1918 LAN IPv4 addresses.
 */
export function detectStaticTierPollution(input: {
  readonly entryId: string
  readonly owner: string
  readonly tier: PromptTier
  readonly text: string
  readonly sessionId?: string
}): StaticTierPollutionViolation[] {
  if (input.tier !== 'immutable-global' && input.tier !== 'workspace-static') return []
  const violations: StaticTierPollutionViolation[] = []
  const sidHit = matchSessionId(input.text, input.sessionId)
  if (sidHit !== undefined) {
    violations.push({
      entryId: input.entryId,
      owner: input.owner,
      tier: input.tier,
      kind: 'session-id',
      sample: sidHit.slice(0, 48),
    })
  }
  const isoHit = ISO_TIMESTAMP_RE.exec(input.text)
  if (isoHit !== null) {
    violations.push({
      entryId: input.entryId,
      owner: input.owner,
      tier: input.tier,
      kind: 'iso-timestamp',
      sample: isoHit[0],
    })
  }
  const lanHit = LAN_IP_RE.exec(input.text)
  if (lanHit !== null) {
    violations.push({
      entryId: input.entryId,
      owner: input.owner,
      tier: input.tier,
      kind: 'lan-ip',
      sample: lanHit[0],
    })
  }
  return violations
}

/** Resolve whether static-tier anti-pollution guardrails throw (dev/test) or audit-mark (prod). */
export function resolveStaticGuardrailStrict(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit
  if (process.env.DSH_PROMPT_STRICT === '1') return true
  if (process.env.DSH_PROMPT_STRICT === '0') return false
  if (process.env.NODE_ENV === 'production') return false
  return process.env.NODE_ENV === 'development'
    || process.env.NODE_ENV === 'test'
    || Boolean(process.env.VITEST)
}

function contentBlocksToText(content: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
      case 'reasoning':
        parts.push(block.text)
        break
      case 'tool-call':
        parts.push(`${block.name}(${block.arguments})`)
        break
      case 'image':
        parts.push(`[image:${block.attachment.attachmentId}]`)
        break
      case 'file':
        parts.push(`[file:${block.attachment.attachmentId}]`)
        break
      case 'tool-addition':
        parts.push(`[tool-addition:${block.toolName}]`)
        break
      case 'tool-removal':
        parts.push(`[tool-removal:${block.toolName}]`)
        break
    }
  }
  return parts.join('\n')
}

interface SnapshotSectionEntry {
  readonly name: string
  readonly text: string
}

function readSnapshotSections(source: unknown): readonly SnapshotSectionEntry[] | undefined {
  if (typeof source !== 'object' || source === null) return undefined
  const record = source as { readonly form?: unknown; readonly sections?: unknown }
  if (record.form !== 'snapshot' || !Array.isArray(record.sections)) return undefined
  const out: SnapshotSectionEntry[] = []
  for (const item of record.sections) {
    if (typeof item !== 'object' || item === null) continue
    const sec = item as { readonly name?: unknown; readonly text?: unknown }
    if (typeof sec.name === 'string' && typeof sec.text === 'string') {
      out.push({ name: sec.name, text: sec.text })
    }
  }
  return out
}

interface RawManifestBlock {
  readonly id: string
  readonly owner: string
  readonly tier: PromptTier
  readonly placement: PromptPlacement
  readonly text: string
}

/** Inputs to {@link compileRequestManifest}. */
export interface CompileManifestInput {
  readonly turn: number
  readonly step: number
  readonly sessionId?: string
  readonly messages: readonly RequestMessage[]
  readonly tools?: readonly ToolSchema[]
  readonly sectionTiers?: ReadonlyMap<string, PromptTier>
  readonly contextTiers?: ReadonlyMap<string, PromptTier>
  readonly previousManifest?: RequestManifest
  readonly compacted?: boolean
  /** Override dev/test strict throw vs prod audit-only marking. */
  readonly strict?: boolean
}

function extractRawBlocks(input: CompileManifestInput): RawManifestBlock[] {
  const blocks: RawManifestBlock[] = []
  let leadingSystemEnd = 0
  while (leadingSystemEnd < input.messages.length) {
    const sys = input.messages[leadingSystemEnd]
    if (sys === undefined || sys.role !== 'system') break
    const source = sys.source
    if (source.sections !== undefined && source.sections.length > 0) {
      let emittedFromSections = 0
      for (const sec of source.sections) {
        if (sec.state === 'retired') continue
        const contentBlock = sys.content[sec.contentIndex]
        const text = contentBlock?.type === 'text' ? contentBlock.text : ''
        if (text.length === 0) continue
        emittedFromSections++
        blocks.push({
          id: `system:${sec.name}`,
          owner: sec.name,
          tier: classifySectionTier(sec.name, input.sectionTiers?.get(sec.name)),
          placement: 'system',
          text,
        })
      }
      if (emittedFromSections === 0) {
        const fallbackText = contentBlocksToText(sys.content)
        if (fallbackText.length > 0) {
          blocks.push({
            id: leadingSystemEnd === 0 ? 'system:prompt' : `system:prompt#${leadingSystemEnd}`,
            owner: 'system-prompt',
            tier: 'immutable-global',
            placement: 'system',
            text: fallbackText,
          })
        }
      }
    } else {
      const text = contentBlocksToText(sys.content)
      if (text.length > 0) {
        blocks.push({
          id: leadingSystemEnd === 0 ? 'system:prompt' : `system:prompt#${leadingSystemEnd}`,
          owner: 'system-prompt',
          tier: 'immutable-global',
          placement: 'system',
          text,
        })
      }
    }
    leadingSystemEnd++
  }

  if (input.tools !== undefined && input.tools.length > 0) {
    const activeTools = input.tools.filter(tool => tool.deferLoading !== true)
    const serializedTools = JSON.stringify(activeTools.length > 0 ? activeTools : input.tools)
    blocks.push({
      id: 'tools:schemas',
      owner: 'tool-registry',
      tier: 'immutable-global',
      placement: 'tools',
      text: serializedTools,
    })
  }

  const seenIds = new Map<string, number>()
  const uniqueId = (base: string): string => {
    const count = seenIds.get(base) ?? 0
    seenIds.set(base, count + 1)
    return count === 0 ? base : `${base}#${count}`
  }

  const remaining = input.messages.slice(leadingSystemEnd)
  let seenVolatile = false
  for (let i = 0; i < remaining.length; i++) {
    const message = remaining[i]
    if (message === undefined) continue
    const isLast = i === remaining.length - 1
    if (message.role === 'user') {
      const kind: string = message.source?.kind ?? 'user'
      const snapshotSections = (kind === 'workspace-static-context' || kind === 'runtime-context')
        ? readSnapshotSections(message.source)
        : undefined
      if (snapshotSections !== undefined && snapshotSections.length > 0) {
        const placement: PromptPlacement = seenVolatile ? 'history' : 'user-prefix'
        for (const sec of snapshotSections) {
          if (sec.text.length === 0) continue
          const tier = kind === 'workspace-static-context'
            ? classifyContextTier(sec.name, input.contextTiers?.get(sec.name) ?? 'workspace-static')
            : classifyContextTier(sec.name, input.contextTiers?.get(sec.name))
          blocks.push({
            id: uniqueId(`context:${sec.name}`),
            owner: sec.name,
            tier,
            placement,
            text: sec.text,
          })
        }
        continue
      }
      const tier = classifyMessageTier(message)
      const text = contentBlocksToText(message.content)
      if (tier === 'workspace-static' || tier === 'session-header') {
        const owner = kind === 'skill-catalog' ? 'tool-skill' : kind
        blocks.push({
          id: uniqueId(`msg:${kind}`),
          owner,
          tier,
          placement: seenVolatile ? 'history' : 'user-prefix',
          text,
        })
      } else {
        seenVolatile = true
        blocks.push({
          id: uniqueId(`msg:${kind}`),
          owner: kind,
          tier: 'volatile-tail',
          placement: isLast ? 'user-tail' : 'history',
          text,
        })
      }
      continue
    }
    seenVolatile = true
    const text = contentBlocksToText(message.content)
    const owner = message.role === 'developer'
      ? message.source.kind
      : message.role
    blocks.push({
      id: uniqueId(`msg:${owner}`),
      owner,
      tier: 'volatile-tail',
      placement: 'history',
      text,
    })
  }
  return blocks
}

function digestEntries(entries: readonly InjectionManifestEntry[], predicate: (entry: InjectionManifestEntry) => boolean): string {
  const hash = createHash('sha256')
  for (const entry of entries) {
    if (!predicate(entry)) continue
    hash.update(`${entry.id}\0${entry.tier}\0${entry.placement}\0${entry.contentHash}\n`)
  }
  return hash.digest('hex')
}

/**
 * Compile an authoritative {@link RequestManifest} from the exact messages and
 * tools being sent for a model step, running compile-time static-tier pollution
 * guardrails and prefix-cache attribution against `previousManifest`.
 */
export function compileRequestManifest(input: CompileManifestInput): RequestManifest {
  const rawBlocks = extractRawBlocks(input)
  const violations: StaticTierPollutionViolation[] = []
  const pollutedIds = new Set<string>()

  for (const block of rawBlocks) {
    const found = detectStaticTierPollution({
      entryId: block.id,
      owner: block.owner,
      tier: block.tier,
      text: block.text,
      ...input.sessionId === undefined ? {} : { sessionId: input.sessionId },
    })
    if (found.length > 0) {
      violations.push(...found)
      pollutedIds.add(block.id)
    }
  }

  const prevEntries = input.previousManifest?.entries
  let prefixIntact = prevEntries !== undefined
  let maxSeenTierRank = 0
  let prefixBustReason: PromptCacheBustReason | undefined = input.compacted ? 'compacted' : undefined

  const entries: InjectionManifestEntry[] = rawBlocks.map((block, index) => {
    const bytes = Buffer.byteLength(block.text, 'utf8')
    const estimatedTokens = estimatePromptTokens(block.text)
    const contentHash = sha256Hex(block.text)
    const tierRank = promptTierRank(block.tier)
    const reordered = block.placement !== 'history' && block.placement !== 'user-tail' && tierRank < maxSeenTierRank
    if (block.placement !== 'history' && block.placement !== 'user-tail' && tierRank > maxSeenTierRank) {
      maxSeenTierRank = tierRank
    }

    let cacheStatus: PromptCacheStatus
    let bustReason: PromptCacheBustReason | undefined

    if (pollutedIds.has(block.id)) {
      cacheStatus = 'busted'
      bustReason = 'cache-pollution'
      prefixIntact = false
      prefixBustReason ??= 'cache-pollution'
    } else if (reordered) {
      cacheStatus = 'busted'
      bustReason = 'tier-reordered'
      prefixIntact = false
      prefixBustReason ??= 'tier-reordered'
    } else if (prevEntries === undefined) {
      if (block.tier === 'immutable-global' || block.tier === 'workspace-static') {
        cacheStatus = 'cached'
      } else if (block.tier === 'session-header') {
        cacheStatus = 'uncached'
        bustReason = 'first-turn'
      } else {
        cacheStatus = 'uncached'
        bustReason = 'volatile'
      }
    } else if (prefixIntact && index < prevEntries.length) {
      const prev = prevEntries[index]
      if (prev !== undefined && prev.id === block.id && prev.tier === block.tier
        && prev.contentHash === contentHash && prev.cacheStatus !== 'busted') {
        cacheStatus = 'cached'
      } else {
        prefixIntact = false
        cacheStatus = 'busted'
        bustReason = input.compacted ? 'compacted' : 'prefix-changed'
        prefixBustReason = bustReason
      }
    } else if (prefixIntact && index >= prevEntries.length) {
      cacheStatus = 'uncached'
      bustReason = 'volatile'
    } else {
      cacheStatus = 'busted'
      bustReason = prefixBustReason ?? (input.compacted ? 'compacted' : 'prefix-changed')
    }

    return {
      id: block.id,
      owner: block.owner,
      tier: block.tier,
      bytes,
      estimatedTokens,
      contentHash,
      placement: block.placement,
      cacheStatus,
      ...bustReason === undefined ? {} : { bustReason },
    }
  })

  const staticPrefixHash = digestEntries(
    entries,
    entry => entry.tier === 'immutable-global' || entry.tier === 'workspace-static',
  )
  const fullPrefixHash = digestEntries(
    entries,
    entry => entry.tier === 'immutable-global' || entry.tier === 'workspace-static' || entry.tier === 'session-header',
  )

  const manifest: RequestManifest = {
    turn: input.turn,
    step: input.step,
    staticPrefixHash,
    fullPrefixHash,
    workspaceHash: staticPrefixHash,
    entries,
    ...violations.length > 0 ? { violations } : {},
  }

  if (violations.length > 0 && resolveStaticGuardrailStrict(input.strict)) {
    throw new StaticTierPollutionError(violations, manifest)
  }

  return manifest
}

/** One entry-level difference between two adjacent request manifests. */
export interface ManifestDiffChange {
  readonly index: number
  readonly id: string
  readonly owner: string
  readonly tier: PromptTier
  readonly change: 'added' | 'removed' | 'modified' | 'reordered' | 'polluted'
  readonly previousHash?: string
  readonly currentHash?: string
  readonly previousTokens?: number
  readonly currentTokens?: number
  readonly bustReason?: PromptCacheBustReason
}

/** Structured prefix comparison between two consecutive request steps. */
export interface ManifestPrefixDiff {
  readonly fromStep: { readonly turn: number; readonly step: number }
  readonly toStep: { readonly turn: number; readonly step: number }
  readonly staticPrefixChanged: boolean
  readonly fullPrefixChanged: boolean
  readonly firstDivergenceIndex: number | null
  readonly firstDivergence: ManifestDiffChange | null
  readonly preservedPrefixTokens: number
  readonly invalidatedTokens: number
  readonly changes: readonly ManifestDiffChange[]
  readonly summary: string
}

/**
 * Compute an authoritative prefix diff between two consecutive {@link RequestManifest}s,
 * pinpointing the first diverging entry and why a cache miss occurred (or confirming
 * pure append-only prefix preservation).
 */
export function diffRequestManifests(
  previous: RequestManifest,
  current: RequestManifest,
): ManifestPrefixDiff {
  const staticPrefixChanged = previous.staticPrefixHash !== current.staticPrefixHash
  const fullPrefixChanged = previous.fullPrefixHash !== current.fullPrefixHash
  const changes: ManifestDiffChange[] = []

  const minLen = Math.min(previous.entries.length, current.entries.length)
  let firstDivergenceIndex: number | null = null
  let preservedPrefixTokens = 0

  for (let i = 0; i < minLen; i++) {
    const prev = previous.entries[i]
    const curr = current.entries[i]
    if (prev === undefined || curr === undefined) continue
    const polluted = curr.bustReason === 'cache-pollution'
    if (!polluted && prev.id === curr.id && prev.tier === curr.tier && prev.contentHash === curr.contentHash) {
      if (firstDivergenceIndex === null) preservedPrefixTokens += curr.estimatedTokens
      continue
    }
    if (firstDivergenceIndex === null) firstDivergenceIndex = i
    let change: ManifestDiffChange['change']
    if (polluted) {
      change = 'polluted'
    } else if (prev.id !== curr.id || prev.tier !== curr.tier) {
      change = 'reordered'
    } else {
      change = 'modified'
    }
    changes.push({
      index: i,
      id: curr.id,
      owner: curr.owner,
      tier: curr.tier,
      change,
      previousHash: prev.contentHash,
      currentHash: curr.contentHash,
      previousTokens: prev.estimatedTokens,
      currentTokens: curr.estimatedTokens,
      ...curr.bustReason === undefined ? {} : { bustReason: curr.bustReason },
    })
  }

  for (let i = minLen; i < current.entries.length; i++) {
    const curr = current.entries[i]
    if (curr === undefined) continue
    const polluted = curr.bustReason === 'cache-pollution'
    if (polluted && firstDivergenceIndex === null) firstDivergenceIndex = i
    changes.push({
      index: i,
      id: curr.id,
      owner: curr.owner,
      tier: curr.tier,
      change: polluted ? 'polluted' : 'added',
      currentHash: curr.contentHash,
      currentTokens: curr.estimatedTokens,
      ...curr.bustReason === undefined ? {} : { bustReason: curr.bustReason },
    })
  }

  for (let i = minLen; i < previous.entries.length; i++) {
    const prev = previous.entries[i]
    if (prev === undefined) continue
    if (firstDivergenceIndex === null) firstDivergenceIndex = i
    changes.push({
      index: i,
      id: prev.id,
      owner: prev.owner,
      tier: prev.tier,
      change: 'removed',
      previousHash: prev.contentHash,
      previousTokens: prev.estimatedTokens,
    })
  }

  const invalidatedTokens = firstDivergenceIndex === null
    ? 0
    : current.entries
      .slice(firstDivergenceIndex)
      .reduce((sum, entry) => sum + entry.estimatedTokens, 0)

  const firstDivergence = firstDivergenceIndex === null
    ? null
    : changes.find(c => c.index === firstDivergenceIndex) ?? null

  let summary: string
  if (firstDivergence === null) {
    summary = `Prefix intact (${preservedPrefixTokens} tok preserved; ${Math.max(0, current.entries.length - previous.entries.length)} tail block(s) appended).`
  } else {
    const reason = firstDivergence.bustReason ? ` (${firstDivergence.bustReason})` : ''
    summary = `Cache diverged at #${firstDivergence.index} ${firstDivergence.id} [${firstDivergence.tier}]: ${firstDivergence.change}${reason}; ${preservedPrefixTokens} tok preserved, ${invalidatedTokens} tok invalidated.`
  }

  return {
    fromStep: { turn: previous.turn, step: previous.step },
    toStep: { turn: current.turn, step: current.step },
    staticPrefixChanged,
    fullPrefixChanged,
    firstDivergenceIndex,
    firstDivergence,
    preservedPrefixTokens,
    invalidatedTokens,
    changes,
    summary,
  }
}
