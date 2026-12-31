/** Shared domain types and slot/chat-node augmentations for the Tool Lens domain. */
import type { ComponentType, ReactNode } from 'react'
import type { SkillEntry } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ProcessHighlightIcon } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-code-viewer/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-plugin-manager/types'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ToolCallViewProps } from '../contract/slots.ts'

/** Lifecycle state derived from a Tool call block. */
export type LensCallState = 'running' | 'ok' | 'error' | 'stopped'

/** Parsed Tool call JSON arguments along with the raw serialized string. */
export interface ParsedToolArgs {
  /** Raw serialized argument string from the Tool call. */
  readonly raw: string
  /** Parsed object or array, or null when unparseable or primitive. */
  readonly args: Record<string, unknown> | unknown[] | null
}

/** One result file extracted from grep, glob, or LSP output. */
export interface SearchFileItem {
  /** File path reported by the Tool. */
  readonly path: string
  /** First matched line number, when available. */
  readonly line?: number | undefined
  /** Distinct 1-based line numbers matched in this file. */
  readonly lines?: readonly number[] | undefined
  /** Match count in this file, when reported. */
  readonly count?: number | undefined
}

/** One HTTP(S) source link extracted from web search or fetch results. */
export interface WebLinkItem {
  /** Validated HTTP or HTTPS URL. */
  readonly url: string
  /** Optional display title supplied by the search provider. */
  readonly title?: string | undefined
}

/** One file modified by an edit, write, or patch call. */
export interface EditedFileItem {
  /** Recorded path of the edited file. */
  readonly path: string
}

/** Parsed fields from a `DSH_FS_COMMIT` line or result metadata record. */
export interface DshFsCommit {
  readonly kind?: string | undefined
  readonly id?: string | undefined
  readonly identifier?: string | undefined
  readonly safeId?: string | undefined
  readonly uid?: string | undefined
  readonly roleId?: string | undefined
  readonly skill?: string | undefined
  readonly version?: number | undefined
  readonly rev?: number | undefined
  readonly title?: string | undefined
  readonly canonicalPath?: string | undefined
}

/** Open-ended panel destination kind contributed by plugins to Tool Lens. */
export type DshPanelKind = string

/** Input passed to a registered Tool Lens path resolver. */
export interface ToolLensPathMatchInput {
  readonly rawPath: string
  readonly normalizedPath: string
  /** Relative path beneath `~/.dsh/` or `dshfs://`, or empty string for ordinary workspace paths. */
  readonly dshFsRel: string
  readonly commits: readonly DshFsCommit[]
  readonly locale?: string | undefined
}

/** Match result returned by a plugin path/commit resolver. */
export interface ToolLensMatchedTarget {
  readonly kind?: string | undefined
  readonly panelId?: string | undefined
  readonly slot?: string | undefined
  readonly needLayout?: boolean | undefined
  readonly route?: string | undefined
  readonly params?: Readonly<Record<string, unknown>> | null | undefined
  readonly buildParams?: ((sessionId?: string) => Readonly<Record<string, unknown>> | null | undefined) | undefined
  readonly webUrl?: string | undefined
  readonly label?: string | undefined
  readonly title?: string | undefined
  readonly entityId?: string | undefined
  readonly highlightLabel?: string | undefined
  readonly highlightIcon?: ProcessHighlightIcon | undefined
  readonly icon?: ComponentType<IconProps> | undefined
}

/** Normalized target produced by {@link ToolLensService}. */
export interface ToolLensResolvedTarget {
  readonly id: string
  readonly kind: DshPanelKind
  readonly panelId?: string | undefined
  readonly slot: string
  readonly needLayout: boolean
  readonly icon: ComponentType<IconProps>
  readonly route?: string | undefined
  readonly params?: Readonly<Record<string, unknown>> | null | undefined
  readonly buildParams?: ((sessionId?: string) => Readonly<Record<string, unknown>> | null | undefined) | undefined
  readonly webUrl?: string | undefined
  readonly label?: string | undefined
  readonly title?: string | undefined
  readonly entityId?: string | undefined
  readonly highlightLabel?: string | undefined
  readonly highlightIcon?: ProcessHighlightIcon | undefined
}

/** Plugin contribution registering a DSH-FS path/commit deep-link resolver. */
export interface ToolLensPathContribution {
  readonly id: string
  /** Evaluation order (lower runs first; default 100). */
  readonly order?: number | undefined
  readonly kind?: string | undefined
  readonly panelId?: string | undefined
  readonly slot?: string | undefined
  readonly needLayout?: boolean | undefined
  readonly icon?: ComponentType<IconProps> | undefined
  readonly highlightIcon?: ProcessHighlightIcon | undefined
  readonly commitKinds?: readonly string[] | undefined
  readonly matchPath?: ((input: ToolLensPathMatchInput) => ToolLensMatchedTarget | null | undefined) | undefined
  readonly matchCommit?: ((commit: DshFsCommit, locale?: string) => ToolLensMatchedTarget | null | undefined) | undefined
}

/** Plugin contribution registering a dedicated `tool.call.toolview` renderer via `ctx.toolLens`. */
export interface ToolLensToolViewContribution {
  readonly toolName: string
  readonly priority?: number | undefined
  readonly locale?: string | undefined
  readonly inject?: ((sessionId: SessionId) => Record<string, unknown>) | undefined
  readonly component: (props: never) => ReactNode
}

/** Resolved executable action for opening a DSH panel or external URL. */
export interface ResolvedPanelAction {
  readonly kind: DshPanelKind
  readonly Icon: ComponentType<IconProps>
  readonly iconKey: string
  readonly label: string
  readonly title: string
  readonly webUrl?: string | undefined
  readonly run: () => void
}

/** Parsed `dsh-resource://file/...` tab resource path. */
export interface ParsedFileResource {
  readonly sessionId: string | undefined
  readonly path: string
  readonly hostId?: string | undefined
}

/** Cached Git checkout resolution returned by the optional forge probe. */
export interface CheckoutProbeResult {
  readonly ready: boolean
  readonly root: string | null
}

/** Subagent address lookup result from the Session catalog. */
export interface ResolvedSubagentAddress {
  readonly parentSessionId: SessionId
  readonly childSessionId?: SessionId | undefined
  readonly mode?: string | undefined
}

/** Session-keyed skill catalog cache with explicit invalidation. */
export interface SkillCatalogResolver {
  /** Load or reuse the skill list for one Session. @param sessionId - Target Session id. @returns Skill entries. */
  readonly catalog: (sessionId: SessionId) => Promise<readonly SkillEntry[]>
  /** Drop all cached catalogs after preset, plugin, or connection changes. */
  readonly clear: () => void
}

/** Session-keyed Git checkout cache backed by the optional forge panel stream. */
export interface CheckoutResolver {
  /**
   * Probe the active Git checkout root for one Session.
   * @param sessionId - Session id.
   * @param cwd - Fallback working directory.
   * @returns Readiness and root path.
   */
  readonly probe: (sessionId: SessionId, cwd?: string) => Promise<CheckoutProbeResult>
  /** Clear cached checkout results. */
  readonly clear: () => void
}

/** Optional experimental Git changes panel service read dynamically via `ctx.get`. */
export interface OptionalForgeChangesService {
  readonly open: (target: { readonly sessionId: string; readonly source: { readonly kind: 'local' } }, options?: { readonly path?: string }) => void
  readonly address?: ((target: { readonly sessionId: string; readonly source: { readonly kind: 'local' } }) => string) | undefined
}

/** Optional experimental forge panel remote stream read dynamically via `ctx.get`. */
export interface OptionalForgePanelRemote {
  readonly follow: (sessionId: SessionId, signal: AbortSignal) => AsyncIterable<{
    readonly checkout?: {
      readonly state?: string | undefined
      readonly checkout?: { readonly root?: string | undefined } | undefined
    } | undefined
  }> & { readonly dispose?: (() => void) | undefined }
}

/** Payload attached to `batch-top` and `tool-tail` Chat nodes. */
export interface BatchNodeData {
  readonly turn: number
  readonly step: number
  readonly count: number
  readonly errors: number
}

/** Assembly-supplied fallback renderer for augmented tools that have no dedicated keyed toolview. */
export type LensFallbackRenderer = (props: ToolCallViewProps) => ReactNode

/** Options injected by the assembly layer when mounting Tool Lens. */
export interface ToolLensApplyOptions {
  /** Optional fallback view rendered when an augmented tool has no lower-priority keyed entry. */
  readonly renderFallback?: LensFallbackRenderer | undefined
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Opening bracket bar above a multi-call tool batch from one model request. */
    'batch-top': BatchNodeData
    /** Closing bracket hairline below a multi-call tool batch. */
    'tool-tail': BatchNodeData
  }
}
