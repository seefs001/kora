/** Pure state derivation, lineage traversal, filtering, and formatting for SubagentPeek and SubagentWaitingDock. */
import type {
  SessionListState, SessionSummary, SessionTarget,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentAddress, SubagentCatalogEntry } from '@deepseek-ai/dsh-subagent/client'
import type { NS } from './locales.ts'

/** Container width threshold below which compact layout activates. */
export const COMPACT_WIDTH = 760

/** Descendant count at or above which the popover displays a filter search input. */
export const SEARCH_THRESHOLD = 8

/** Maximum inline active subagent chips shown in the collapsed multi-subagent waiting dock. */
export const MAX_WAIT_CHIPS = 4

/** Maximum completed subagent timestamps retained by a seen-completion LRU cache. */
export const MAX_SEEN_DONE = 256

/** Pending interaction kinds that require user attention on a subagent session. */
export type PeekAttentionKind = 'approval' | 'plan-review' | 'question'

/** Active status filter tab in the subagent peek tree popover. */
export type PeekFilterId = 'all' | 'attention' | 'running' | 'failed' | 'unseen'

/** Host presentation destination when opening a subagent or ancestor session. */
export type PeekTargetHost = 'main' | 'sidebar' | 'float'

/** Lifecycle mode carried by a catalog or fallback subagent entry. */
export type PeekRowMode = SubagentCatalogEntry['mode']

/** Materialized descendant subagent row for the header peek popover and waiting dock. */
export interface PeekRow {
  /** Subagent session identifier. */
  readonly id: SessionId
  /** Immediate parent session identifier. */
  readonly parentId: SessionId
  /** Parent label shown when disambiguating nested or unnamed descendants. */
  readonly parentName: string
  /** True when neither summary nor catalog provided a human-readable title. */
  readonly unnamed: boolean
  /** Display name resolved from summary title, catalog metadata, or fallback id. */
  readonly name: string
  /** Zero-based nesting depth below the inspected session. */
  readonly depth: number
  /** Lifecycle continuation mode recorded for this child. */
  readonly mode: PeekRowMode
  /** True for external tasks without a local child session. */
  readonly external: boolean
  /** True while the child session is actively running. */
  readonly running: boolean
  /** Pending interaction requiring attention, or null when none is awaiting response. */
  readonly attention: PeekAttentionKind | null
  /** True when the pending attention belongs to an ACP-hosted interaction. */
  readonly acpAttention: boolean
  /** True when the child's latest closed turn did not complete normally. */
  readonly failed: boolean
  /** True when the child is idle after a normally completed turn. */
  readonly done: boolean
  /** True when a completed child finished after the user last opened it. */
  readonly unseenDone: boolean
  /** Epoch ms when the current active turn or entry started. */
  readonly since: number
  /** Accumulated settled active-turn milliseconds prior to the open turn. */
  readonly settledMs: number
  /** Live elapsed duration in milliseconds when running, else zero. */
  readonly durationMs: number
  /** Non-default model identifier selected for the child session, or empty string. */
  readonly model: string
  /** Last activity epoch ms used for idle age display. */
  readonly idleAt: number
  /** Completion epoch ms used to compare against seen-completion state. */
  readonly finishedAt: number
}

/** Materialized ancestor session row for jumping upward from a nested subagent session. */
export interface PeekAncestor {
  /** Ancestor session identifier. */
  readonly id: SessionId
  /** Immediate parent of the ancestor, or undefined for the root session. */
  readonly parentId: SessionId | undefined
  /** Display name resolved for the ancestor session. */
  readonly name: string
  /** True while the ancestor session is running. */
  readonly running: boolean
  /** Pending interaction on the ancestor, or null when none is active. */
  readonly attention: PeekAttentionKind | null
  /** Subagent lifecycle mode when the ancestor is itself a child session. */
  readonly mode: PeekRowMode
}

/** Aggregate counts displayed on the header peek pill and filter tabs. */
export interface PeekCounts {
  /** Total number of visible descendants in the tree. */
  readonly total: number
  /** Count of descendants needing attention or currently running. */
  readonly active: number
  /** Count of running descendants not blocked on user attention. */
  readonly running: number
  /** Count of descendants waiting on user attention. */
  readonly attention: number
  /** Count of descendants whose latest turn failed. */
  readonly failed: number
  /** Count of completed descendants not yet inspected since finishing. */
  readonly unseen: number
}

/** Parent session activity flags used to suppress the waiting dock while the parent runs. */
export interface PeekParentStatus {
  /** True while the parent session is running. */
  readonly running: boolean
  /** True while the parent session itself awaits user interaction. */
  readonly pending: boolean
}

/** Derived presentation state for the background subagent waiting dock. */
export interface PeekWaitingDockState {
  /** Active rows ordered with attention-needing items before running items. */
  readonly active: readonly PeekRow[]
  /** Descendants awaiting user approval, plan review, or input. */
  readonly attention: readonly PeekRow[]
  /** Running descendants not currently waiting on user attention. */
  readonly running: readonly PeekRow[]
  /** Idle descendants whose latest turn failed. */
  readonly failed: readonly PeekRow[]
  /** Count of idle descendants that completed normally. */
  readonly doneCount: number
  /** Earliest active start epoch ms across all active descendants, or zero. */
  readonly earliestSince: number
  /** Whether the waiting dock should render for the current descendant tree. */
  readonly visible: boolean
  /** Visual emphasis tone for the waiting card. */
  readonly tone: 'warn' | 'active'
}

/** Bounded observable store tracking when each completed subagent was last inspected. */
export interface PeekSeenStore {
  /**
   * Read the last seen timestamp for a session id.
   * @param id - subagent session id.
   * @returns epoch ms recorded when opened, or zero if never opened.
   */
  readonly get: (id: SessionId) => number
  /**
   * Record that a subagent was inspected at or after a given timestamp.
   * @param id - subagent session id.
   * @param timestamp - epoch ms to record.
   */
  readonly mark: (id: SessionId, timestamp: number) => void
  /** Clear all tracked seen timestamps and reset subscribers. */
  readonly clear: () => void
  /**
   * Read the monotonic mutation version for external-store subscriptions.
   * @returns current revision number.
   */
  readonly getVersion: () => number
  /**
   * Subscribe to seen-state mutations.
   * @param listener - invoked after each mark or clear that mutates state.
   * @returns unsubscribe callback.
   */
  readonly subscribe: (listener: () => void) => () => void
}

const ATTENTION_KINDS: ReadonlySet<string> = new Set<PeekAttentionKind>(['approval', 'plan-review', 'question'])

const subagentIndexCache = new WeakMap<Record<SessionId, SessionSummary>, Map<SessionId, SessionSummary[]>>()

function isObjectRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null
}

function isAttentionKind(value: unknown): value is PeekAttentionKind {
  return typeof value === 'string' && ATTENTION_KINDS.has(value)
}

function firstNonEmptyTitle(id: SessionId, candidates: readonly (string | undefined)[]): string {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (trimmed !== '' && trimmed !== id) return trimmed
  }
  return ''
}

function fallbackUnavailableName(id: SessionId, unavailableLabel: string): string {
  return `${unavailableLabel} · ${id.replace(/^session-/, '').slice(-6)}`
}

function entryLabelOf(entry: SubagentCatalogEntry): string | undefined {
  return entry.label
}

function entryNameOf(entry: SubagentCatalogEntry): string | undefined {
  if (entry.mode === 'continuable' || entry.mode === 'external') return entry.name
  return undefined
}

function subagentsByParent(byId: Record<SessionId, SessionSummary>): Map<SessionId, SessionSummary[]> {
  let index = subagentIndexCache.get(byId)
  if (index === undefined) {
    index = new Map<SessionId, SessionSummary[]>()
    for (const row of Object.values(byId)) {
      if (row.origin !== 'subagent' || row.parentId === undefined) continue
      let bucket = index.get(row.parentId)
      if (bucket === undefined) {
        bucket = []
        index.set(row.parentId, bucket)
      }
      bucket.push(row)
    }
    for (const bucket of index.values()) {
      if (bucket.length > 1) {
        bucket.sort((left, right) => left.updatedAt - right.updatedAt)
      }
    }
    subagentIndexCache.set(byId, index)
  }
  return index
}

function catalogEntriesFor(parentId: SessionId, list: SessionListState): SubagentCatalogEntry[] {
  const fromProjection = list.projectionsBySession[parentId]?.values.subagentCatalog
  const fromSummary = list.byId[parentId]?.projectionValues?.subagentCatalog
  const catalog = fromProjection ?? fromSummary
  const seen = new Set<SessionId>()
  const entries: SubagentCatalogEntry[] = []
  if (catalog !== undefined) {
    for (const item of catalog) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      entries.push(item)
    }
  }
  const extras = subagentsByParent(list.byId).get(parentId) ?? []
  for (const row of extras) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    entries.push({
      id: row.id,
      mode: 'continuable',
      label: row.title ?? row.displayTitle,
      createdAt: row.updatedAt,
    })
  }
  return entries
}

function isAcpAttention(status: SessionStatus | undefined, attention: PeekAttentionKind | null): boolean {
  if (attention === null) return false
  const live: unknown = status?.pendingInteraction
  if (!isObjectRecord(live)) return false
  return live['acpInteraction'] === true
}

function modelLabelFor(summary: SessionSummary | undefined): string {
  const projectionValues: unknown = summary?.projectionValues
  if (!isObjectRecord(projectionValues)) return ''
  const selection = projectionValues['modelSelection']
  if (!isObjectRecord(selection)) return ''
  const picked = isObjectRecord(selection['next']) ? selection['next'] : selection['lastUsed']
  if (!isObjectRecord(picked)) return ''
  const model = picked['model']
  if (typeof model !== 'string') return ''
  const trimmed = model.trim()
  if (trimmed === '' || trimmed === 'default') return ''
  return trimmed
}

function rowPriority(row: PeekRow): number {
  if (row.attention !== null) return 0
  if (row.running) return 1
  if (row.failed) return 2
  if (row.unseenDone) return 3
  return 4
}

function findParentFromList(
  sessionId: SessionId,
  list: SessionListState,
): { readonly parentId: SessionId; readonly mode: PeekRowMode } | undefined {
  for (const [parentKey, snapshot] of Object.entries(list.projectionsBySession)) {
    const match = snapshot.values.subagentCatalog?.find(entry => entry.id === sessionId)
    if (match !== undefined) {
      return { parentId: parentKey as SessionId, mode: match.mode }
    }
  }
  const summary = list.byId[sessionId]
  if (summary?.parentId !== undefined) {
    const parentCatalog = list.byId[summary.parentId]?.projectionValues?.subagentCatalog
    const match = parentCatalog?.find(entry => entry.id === sessionId)
    return { parentId: summary.parentId, mode: match?.mode ?? 'continuable' }
  }
  return undefined
}

/**
 * Create a bounded LRU store that tracks when completed subagents were last viewed.
 * @param maxEntries - maximum number of session entries retained before evicting oldest.
 * @returns observable seen-completion store.
 */
export function createPeekSeenStore(maxEntries = MAX_SEEN_DONE): PeekSeenStore {
  const seenDoneAt = new Map<SessionId, number>()
  const listeners = new Set<() => void>()
  let version = 0

  const emit = (): void => {
    version += 1
    for (const listener of listeners) listener()
  }

  return {
    get: id => seenDoneAt.get(id) ?? 0,
    mark: (id, timestamp) => {
      const previous = seenDoneAt.get(id) ?? 0
      const next = Math.max(previous, timestamp)
      seenDoneAt.delete(id)
      seenDoneAt.set(id, next)
      while (seenDoneAt.size > maxEntries) {
        const oldest = seenDoneAt.keys().next().value
        if (oldest === undefined) break
        seenDoneAt.delete(oldest)
      }
      if (next !== previous) emit()
    },
    clear: () => {
      if (seenDoneAt.size === 0) return
      seenDoneAt.clear()
      emit()
    },
    getVersion: () => version,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/**
 * Format an active-turn elapsed duration using localized compact units.
 * @param ms - elapsed milliseconds.
 * @param t - subagent namespace translator.
 * @returns localized elapsed duration label.
 */
export function formatElapsed(ms: number, t: TranslateNS<typeof NS>): string {
  const sec = Math.max(0, Math.floor(ms / 1_000))
  if (sec < 60) return t('peek.elapsed.seconds', { seconds: sec })
  const min = Math.floor(sec / 60)
  if (min < 60) {
    return t('peek.elapsed.minutes', {
      minutes: min,
      seconds: String(sec % 60).padStart(2, '0'),
    })
  }
  const hr = Math.floor(min / 60)
  return t('peek.elapsed.hours', {
    hours: hr,
    minutes: String(min % 60).padStart(2, '0'),
  })
}

/**
 * Format an idle relative age timestamp using localized compact units.
 * @param at - last activity epoch ms, or zero when unknown.
 * @param now - current epoch ms.
 * @param t - subagent namespace translator.
 * @returns localized age label, or empty string when timestamp is absent.
 */
export function formatAge(at: number, now: number, t: TranslateNS<typeof NS>): string {
  if (at <= 0) return ''
  const diff = Math.max(0, now - at)
  const min = Math.floor(diff / 60_000)
  if (min < 1) return t('peek.age.underMinute')
  if (min < 60) return t('peek.age.minutes', { minutes: min })
  const hr = Math.floor(min / 60)
  if (hr < 24) return t('peek.age.hours', { hours: hr })
  return t('peek.age.days', { days: Math.floor(hr / 24) })
}

/**
 * Compute the localized elapsed string for one running subagent row.
 * @param row - timing fields from a descendant row.
 * @param now - current epoch ms.
 * @param t - subagent namespace translator.
 * @returns localized elapsed time, or empty string when no duration is known.
 */
export function rowElapsedText(
  row: Pick<PeekRow, 'since' | 'settledMs' | 'durationMs'>,
  now: number,
  t: TranslateNS<typeof NS>,
): string {
  if (row.since > 0) return formatElapsed(row.settledMs + Math.max(0, now - row.since), t)
  if (row.durationMs > 0) return formatElapsed(row.durationMs, t)
  return ''
}

/**
 * Build a disambiguated display label that includes parent lineage when relevant.
 * @param row - name and parent context fields for one descendant row.
 * @returns concise display label for tooltips and detail rows.
 */
export function rowDisplayName(row: Pick<PeekRow, 'name' | 'parentName' | 'unnamed'>): string {
  if (row.parentName === '') return row.name
  if (row.unnamed) return `${row.name} · ${row.parentName}`
  return `${row.parentName} › ${row.name}`
}

/**
 * Map a pending attention kind to its locale dictionary key.
 * @param kind - pending attention discriminator.
 * @returns locale key in the `subagent` namespace.
 */
export function attentionLocaleKey(kind: PeekAttentionKind): 'peek.approval' | 'peek.planReview' | 'peek.question' {
  if (kind === 'approval') return 'peek.approval'
  if (kind === 'plan-review') return 'peek.planReview'
  return 'peek.question'
}

/**
 * Extract the actionable attention kind from a session's live status entry.
 * @param status - current live session status, if known.
 * @returns attention kind requiring user response, or null.
 */
export function pendingKindFor(status: SessionStatus | undefined): PeekAttentionKind | null {
  const live: unknown = status?.pendingInteraction
  if (!isObjectRecord(live)) return null
  if (live['review'] !== undefined) return null
  const kind = live['kind']
  if (!isAttentionKind(kind)) return null
  const questions = live['questions']
  if (Array.isArray(questions)) {
    for (const question of questions) {
      if (!isObjectRecord(question)) continue
      const intent = question['intent']
      if (!isObjectRecord(intent)) continue
      const intentKind = intent['kind']
      if (intentKind === 'approval' || intentKind === 'plan-review') return intentKind
    }
  }
  return kind
}

/**
 * Read whether the owning session itself is running or awaiting user interaction.
 * @param sessionId - owning session id.
 * @param list - current session list snapshot.
 * @param statuses - current live session status map.
 * @returns running and pending flags for the owning session.
 */
export function parentStatusFor(
  sessionId: SessionId,
  list: SessionListState,
  statuses: SessionStatusSnapshot,
): PeekParentStatus {
  const status = statuses.get(sessionId)
  const summary = list.byId[sessionId]
  return {
    running: (status?.running ?? summary?.running) === true,
    pending: pendingKindFor(status) !== null,
  }
}

/**
 * Reorder top-level subagent subtrees by highest urgency while preserving spawn order inside each subtree.
 * @param rows - pre-order descendant rows.
 * @returns priority-sorted pre-order rows.
 */
export function orderSubtreesByPriority(rows: readonly PeekRow[]): PeekRow[] {
  if (rows.length <= 1) return [...rows]
  interface SubtreeGroup {
    readonly index: number
    prio: number
    readonly items: PeekRow[]
  }
  const groups: SubtreeGroup[] = []
  let current: SubtreeGroup | undefined
  for (const row of rows) {
    const prio = rowPriority(row)
    if (current === undefined || row.depth === 0) {
      current = { index: groups.length, prio, items: [row] }
      groups.push(current)
    } else {
      if (prio < current.prio) current.prio = prio
      current.items.push(row)
    }
  }
  if (groups.length <= 1) return [...rows]
  groups.sort((left, right) => left.prio - right.prio || left.index - right.index)
  const ordered: PeekRow[] = []
  for (const group of groups) {
    for (const item of group.items) ordered.push(item)
  }
  return ordered
}

/**
 * Check whether a descendant row matches the active status filter tab.
 * @param row - candidate descendant row.
 * @param filter - active filter tab id.
 * @returns true when the row belongs to the selected filter view.
 */
export function matchesFilter(row: PeekRow, filter: PeekFilterId): boolean {
  if (filter === 'attention') return row.attention !== null
  if (filter === 'running') return row.attention === null && row.running
  if (filter === 'failed') return row.failed
  if (filter === 'unseen') return row.unseenDone
  return true
}

/**
 * Produce the ordered and filtered rows shown in the peek popover list.
 * @param rows - full descendant tree rows.
 * @param filter - active filter tab id.
 * @param query - user search input string.
 * @returns rows to render, flattened to depth 0 when filtered or searched.
 */
export function selectVisibleRows(
  rows: readonly PeekRow[],
  filter: PeekFilterId,
  query: string,
): PeekRow[] {
  const ordered = orderSubtreesByPriority(rows)
  const needle = query.trim().toLowerCase()
  if (filter === 'all' && needle === '') return ordered
  const filtered: PeekRow[] = []
  for (const row of ordered) {
    if (!matchesFilter(row, filter)) continue
    if (needle !== '' && !row.name.toLowerCase().includes(needle) && !row.id.toLowerCase().includes(needle)) {
      continue
    }
    filtered.push(row.depth === 0 ? row : { ...row, depth: 0 })
  }
  return filtered
}

/**
 * Summarize descendant counts for the header pill and filter tab badges.
 * @param rows - full descendant tree rows.
 * @returns aggregate active, running, attention, failed, and unseen counts.
 */
export function summarizePeekRows(rows: readonly PeekRow[]): PeekCounts {
  let running = 0
  let attention = 0
  let failed = 0
  let unseen = 0
  for (const row of rows) {
    if (row.attention !== null) attention += 1
    else if (row.running) running += 1
    if (row.failed) failed += 1
    if (row.unseenDone) unseen += 1
  }
  return {
    total: rows.length,
    active: attention + running,
    running,
    attention,
    failed,
    unseen,
  }
}

/**
 * Traverse all reachable subagent descendants in spawn order, skipping archived local nodes while keeping their children.
 * @param rootId - session whose descendants are gathered.
 * @param list - current session list snapshot.
 * @param statuses - current live session status map.
 * @param seenDoneAt - seen-completion lookup used to flag unread completions.
 * @param now - current epoch ms used for live duration calculation.
 * @param archivedIds - archived session ids omitted from direct display.
 * @param unavailableLabel - localized label prefix for entries without a title.
 * @returns pre-order descendant rows.
 */
export function buildDescendantTree(
  rootId: SessionId,
  list: SessionListState,
  statuses: SessionStatusSnapshot,
  seenDoneAt: Pick<PeekSeenStore, 'get'>,
  now: number,
  archivedIds: ReadonlySet<SessionId>,
  unavailableLabel: string,
): PeekRow[] {
  const rows: PeekRow[] = []
  const visited = new Set<SessionId>([rootId])

  const walk = (parentId: SessionId, depth: number, parentName: string): void => {
    for (const entry of catalogEntriesFor(parentId, list)) {
      if (visited.has(entry.id)) continue
      visited.add(entry.id)
      const external = entry.mode === 'external'
      const summary = list.byId[entry.id]
      const title = firstNonEmptyTitle(entry.id, [
        summary?.displayTitle,
        summary?.title,
        entryLabelOf(entry),
        entryNameOf(entry),
      ])
      const name = title !== '' ? title : fallbackUnavailableName(entry.id, unavailableLabel)
      if (!external && archivedIds.has(entry.id)) {
        walk(entry.id, depth, parentName)
        continue
      }
      const status = statuses.get(entry.id)
      const running = !external && (status?.running ?? summary?.running) === true
      const attention = external ? null : pendingKindFor(status)
      const acpAttention = isAcpAttention(status, attention)
      const timing = summary?.projectionValues?.subagentTiming
      const settledMs = timing !== undefined && Number.isFinite(timing.settledMs) ? timing.settledMs : 0
      const failed = !external && timing?.lastTurnCompleted === false
      const done = !external && !running && !failed && timing?.lastTurnCompleted === true
      const finishedAt = timing?.lastTurnEndedAt ?? Math.max(timing?.active?.through ?? 0, summary?.updatedAt ?? 0)
      const unseenDone = done && finishedAt > seenDoneAt.get(entry.id)
      const since = timing?.active?.since ?? entry.createdAt ?? summary?.updatedAt ?? now
      const durationMs = running ? settledMs + Math.max(0, now - since) : 0
      const model = external ? '' : modelLabelFor(summary)
      rows.push({
        id: entry.id,
        parentId,
        parentName: depth > 0 || title === '' ? parentName : '',
        unnamed: title === '',
        name,
        depth,
        mode: entry.mode,
        external,
        running,
        attention,
        acpAttention,
        failed,
        done,
        unseenDone,
        since,
        settledMs,
        durationMs,
        model,
        idleAt: summary?.updatedAt ?? entry.createdAt,
        finishedAt,
      })
      if (!external) walk(entry.id, depth + 1, name)
    }
  }

  const root = list.byId[rootId]
  const rootName = firstNonEmptyTitle(rootId, [root?.displayTitle, root?.title])
  walk(rootId, 0, rootName)
  return rows
}

/**
 * Resolve the visible ancestor lineage from the root session down to the immediate parent.
 * @param sessionId - current session id.
 * @param list - current session list snapshot.
 * @param statuses - current live session status map.
 * @param unavailableLabel - localized label prefix for unnamed ancestors.
 * @returns ordered ancestors from root to immediate parent, or empty when viewing a root session.
 */
export function buildAncestorChain(
  sessionId: SessionId,
  list: SessionListState,
  statuses: SessionStatusSnapshot,
  unavailableLabel: string,
): PeekAncestor[] {
  const reversed: PeekAncestor[] = []
  const visited = new Set<SessionId>([sessionId])
  let cursor = findParentFromList(sessionId, list)
  while (cursor !== undefined && !visited.has(cursor.parentId)) {
    const ancestorId = cursor.parentId
    visited.add(ancestorId)
    const grand = findParentFromList(ancestorId, list)
    const summary = list.byId[ancestorId]
    const status = statuses.get(ancestorId)
    const title = firstNonEmptyTitle(ancestorId, [summary?.displayTitle, summary?.title])
    reversed.push({
      id: ancestorId,
      parentId: grand?.parentId,
      name: title !== '' ? title : fallbackUnavailableName(ancestorId, unavailableLabel),
      running: (status?.running ?? summary?.running) === true,
      attention: pendingKindFor(status),
      mode: grand?.mode ?? 'continuable',
    })
    cursor = grand
  }
  reversed.reverse()
  return reversed
}

/**
 * Derive the background subagent waiting-dock view model from descendant rows.
 * @param rows - full descendant tree rows.
 * @returns visibility, tone, active/failed groupings, and earliest start timestamp.
 */
export function selectWaitingDockState(rows: readonly PeekRow[]): PeekWaitingDockState {
  const attention: PeekRow[] = []
  const running: PeekRow[] = []
  const failed: PeekRow[] = []
  let doneCount = 0
  let nativeAttentionCount = 0
  let acpAttentionCount = 0
  for (const row of orderSubtreesByPriority(rows)) {
    if (row.external) continue
    if (row.attention !== null) {
      attention.push(row)
      if (row.acpAttention) acpAttentionCount += 1
      else nativeAttentionCount += 1
    } else if (row.running) {
      running.push(row)
    } else if (row.failed) {
      failed.push(row)
    } else if (row.done) {
      doneCount += 1
    }
  }
  const active = [...attention, ...running]
  const coveredByAcpDeck = running.length === 0 && nativeAttentionCount === 0 && acpAttentionCount > 0
  let earliestSince = 0
  for (const row of active) {
    if (row.since > 0 && (earliestSince === 0 || row.since < earliestSince)) {
      earliestSince = row.since
    }
  }
  return {
    active,
    attention,
    running,
    failed,
    doneCount,
    earliestSince,
    visible: active.length > 0 && !coveredByAcpDeck,
    tone: attention.length > 0 ? 'warn' : 'active',
  }
}

/**
 * Convert a descendant or ancestor row into the canonical workspace/sidebar session target.
 * @param row - target identity, optional direct parent, and lifecycle mode.
 * @returns direct-parent SubagentAddress for child sessions or root SessionId for root ancestors.
 */
export function sessionTargetForRow(row: Pick<PeekAncestor, 'id' | 'parentId' | 'mode'>): SessionTarget {
  if (row.parentId === undefined) return row.id
  const mode: SubagentAddress['mode'] = row.mode === 'one-shot' || row.mode === 'continuable'
    ? row.mode
    : 'unknown'
  return {
    parentSessionId: row.parentId,
    childSessionId: row.id,
    mode,
  }
}

/**
 * Compare two descendant row arrays for structural equality (excluding live tick durationMs).
 * @param left - previous row array.
 * @param right - next row array.
 * @returns true when every row field matches identically.
 */
export function sameDescendantRows(left: readonly PeekRow[], right: readonly PeekRow[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (a === undefined || b === undefined) return false
    if (
      a.id !== b.id
      || a.parentId !== b.parentId
      || a.parentName !== b.parentName
      || a.name !== b.name
      || a.unnamed !== b.unnamed
      || a.depth !== b.depth
      || a.mode !== b.mode
      || a.external !== b.external
      || a.running !== b.running
      || a.attention !== b.attention
      || a.acpAttention !== b.acpAttention
      || a.failed !== b.failed
      || a.done !== b.done
      || a.unseenDone !== b.unseenDone
      || a.since !== b.since
      || a.settledMs !== b.settledMs
      || a.model !== b.model
      || a.idleAt !== b.idleAt
      || a.finishedAt !== b.finishedAt
    ) return false
  }
  return true
}
