/**
 * Provider-neutral prompt tiering and authoritative injection-manifest vocabulary.
 *
 * @module @deepseek-ai/dsh-llm/prompt-manifest
 */

/**
 * Explicit 4-tier prompt stability hierarchy ordered from most cache-stable to
 * most volatile:
 * - `immutable-global`: Tier 0 global system identity, core instructions, and tool schemas.
 * - `workspace-static`: Tier 1 cross-session workspace static blocks (e.g. `AGENTS.md`, `skill-catalog`, `dsh-fs:contracts`).
 * - `session-header`: Tier 2 per-session runtime header (`runtime-context`, `dsh-fs:session`, working directory, LAN URLs).
 * - `volatile-tail`: Tier 3 turn/step-specific conversation turns, user prompts, timestamps, and tail reminders.
 */
export type PromptTier =
  | 'immutable-global'
  | 'workspace-static'
  | 'session-header'
  | 'volatile-tail'

/** Canonical ascending tier order from Tier 0 (most static) to Tier 3 (most volatile). */
export const PROMPT_TIER_ORDER: readonly PromptTier[] = [
  'immutable-global',
  'workspace-static',
  'session-header',
  'volatile-tail',
] as const

/** Numeric rank (`0..3`) for deterministic tier sorting and ordering assertions. */
export function promptTierRank(tier: PromptTier): 0 | 1 | 2 | 3 {
  switch (tier) {
    case 'immutable-global': return 0
    case 'workspace-static': return 1
    case 'session-header': return 2
    case 'volatile-tail': return 3
  }
}

/** Where a manifest entry is placed in the compiled LLM request. */
export type PromptPlacement =
  | 'system'
  | 'tools'
  | 'user-prefix'
  | 'user-tail'
  | 'history'

/** Prefix-cache state of one compiled manifest entry for a step. */
export type PromptCacheStatus =
  | 'cached'
  | 'uncached'
  | 'busted'

/** Structured reason why a manifest entry is uncached or busted. */
export type PromptCacheBustReason =
  | 'cache-pollution'
  | 'prefix-changed'
  | 'tier-reordered'
  | 'compacted'
  | 'first-turn'
  | 'volatile'

/** Classification of a static-tier anti-pollution violation. */
export type StaticTierPollutionKind =
  | 'session-id'
  | 'iso-timestamp'
  | 'lan-ip'

/** Diagnostic describing volatile data detected inside a static prompt tier. */
export interface StaticTierPollutionViolation {
  /** Manifest entry identifier whose text failed static-tier hygiene checks. */
  readonly entryId: string
  /** Owning subsystem or plugin name. */
  readonly owner: string
  /** Static tier where the forbidden pattern appeared. */
  readonly tier: 'immutable-global' | 'workspace-static'
  /** Category of volatile token detected. */
  readonly kind: StaticTierPollutionKind
  /** Redacted or short matched excerpt for debugging. */
  readonly sample: string
}

/** Authoritative accounting entry for one block compiled into an LLM request. */
export interface InjectionManifestEntry {
  /** Stable block identifier (e.g. `system:harness:identity`, `msg:agent-instructions`). */
  readonly id: string
  /** Subsystem or plugin that contributed this block. */
  readonly owner: string
  /** Prompt cache stability tier (`immutable-global` -> `volatile-tail`). */
  readonly tier: PromptTier
  /** UTF-8 byte length of the rendered payload. */
  readonly bytes: number
  /** Deterministic estimated token count of the rendered payload. */
  readonly estimatedTokens: number
  /** SHA-256 hex digest of the rendered payload. */
  readonly contentHash: string
  /** Request slot occupied by this entry. */
  readonly placement: PromptPlacement
  /** Prefix-cache status for this step. */
  readonly cacheStatus: PromptCacheStatus
  /** Reason the entry was uncached or busted, when applicable. */
  readonly bustReason?: PromptCacheBustReason
}

/**
 * Authoritative compiled manifest for one model step, logged as `request/manifest`
 * and optionally attached to {@link GenerateOptions.promptManifest} for provider
 * prefix-cache alignment.
 */
export interface RequestManifest {
  /** Turn number owning this request. */
  readonly turn: number
  /** Step number within the turn. */
  readonly step: number
  /** SHA-256 digest of the Tier 0 + Tier 1 static prefix (system + tools + workspace-static). */
  readonly staticPrefixHash: string
  /** SHA-256 digest of the Tier 0 + Tier 1 + Tier 2 prefix (including session-header). */
  readonly fullPrefixHash: string
  /** Deterministic workspace-scoped hash derived from Tier 0 + Tier 1 for cross-session cache keys. */
  readonly workspaceHash: string
  /** Ordered authoritative entries representing every block in the compiled request. */
  readonly entries: readonly InjectionManifestEntry[]
  /** Static-tier pollution violations observed during compilation, omitted when clean. */
  readonly violations?: readonly StaticTierPollutionViolation[]
}
