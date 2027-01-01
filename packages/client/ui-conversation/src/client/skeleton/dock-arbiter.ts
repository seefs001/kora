/**
 * Deterministic single-active dock arbiter for `conversation.input.dock`.
 * Keeps every mounted dock plugin alive while showing only the single highest-priority
 * (or user-focused) dock bar above the composer and folding other active docks into
 * compact switchable micro-capsules.
 */

/** Visual tone for a collapsed dock micro-capsule indicator dot. */
export type DockTone = 'accent' | 'warn' | 'neutral'

/** Normalized metadata for one active entry inside `conversation.input.dock`. */
export interface DockDescriptor {
  readonly id: string
  readonly priority: number
  readonly label: string
  readonly count: string | undefined
  readonly tone: DockTone
  readonly expanded: boolean
  readonly domOrder: number
}

/** One scanned DOM slot item paired with its resolved descriptor. */
export interface ScannedDockItem {
  readonly element: HTMLElement
  readonly descriptor: DockDescriptor
}

/** Default priority when a dock neither declares `data-input-dock-priority` nor matches a known id. */
export const DEFAULT_DOCK_PRIORITY = 40

/**
 * Built-in deterministic priority hierarchy (higher wins):
 * active editing/review > annotations > queue/side-chat > live CoS/goal/todo > ambient suggestions.
 */
export const DOCK_PRIORITY_BY_ID: Readonly<Record<string, number>> = {
  'message-edit': 95,
  'prompt-optimizer': 90,
  'annotations': 85,
  'queue': 75,
  'btw': 70,
  'chief-of-staff': 60,
  'acp-native': 55,
  'goal': 50,
  'todo': 45,
  'cheat-sheet': 25,
}

/**
 * Compare two dock descriptors in deterministic arbitration order (higher priority first,
 * breaking ties by earlier DOM order).
 */
export function compareDockDescriptors(a: DockDescriptor, b: DockDescriptor): number {
  if (a.priority !== b.priority) return b.priority - a.priority
  return a.domOrder - b.domOrder
}

/**
 * Pick the single active dock id from currently active descriptors.
 * Honors an explicit user selection while that dock remains active; otherwise elects
 * the highest-priority active dock.
 */
export function resolveActiveDockId(
  items: readonly DockDescriptor[],
  preferredId: string | null,
): string | null {
  if (items.length === 0) return null
  if (preferredId !== null && items.some(item => item.id === preferredId)) {
    return preferredId
  }
  const sorted = [...items].sort(compareDockDescriptors)
  return sorted[0]?.id ?? null
}

/**
 * Return collapsed dock descriptors (all active docks except the single active winner),
 * sorted by descending priority so micro-capsules appear in stable significance order.
 */
export function collapsedDockDescriptors(
  items: readonly DockDescriptor[],
  activeId: string | null,
): readonly DockDescriptor[] {
  if (items.length <= 1 || activeId === null) return []
  return items.filter(item => item.id !== activeId).sort(compareDockDescriptors)
}

function parseTone(raw: string | null | undefined): DockTone {
  if (raw === 'accent' || raw === 'warn' || raw === 'neutral') return raw
  return 'neutral'
}

function inferKnownId(host: HTMLElement, meta: HTMLElement | null): string | null {
  const declared = meta?.getAttribute('data-input-dock-id')?.trim()
  if (declared) return declared
  if (host.querySelector('[data-queue-dock]') !== null || host.matches('[data-queue-dock]')) return 'queue'
  if (host.querySelector('[data-testid="todo-panel"]') !== null || host.matches('[data-testid="todo-panel"]')) return 'todo'
  if (host.querySelector('[data-cos-dock]') !== null || host.matches('[data-cos-dock]')) return 'chief-of-staff'
  if (host.querySelector('.dann-dock') !== null || host.matches('.dann-dock')) return 'annotations'
  if (host.querySelector('.po-dock') !== null || host.matches('.po-dock')) return 'prompt-optimizer'
  if (host.querySelector('.dcs-dock') !== null || host.matches('.dcs-dock')) return 'cheat-sheet'
  const plugin = host.getAttribute('data-plugin')?.trim()
  if (plugin) return plugin
  return null
}

function inferPriority(id: string, meta: HTMLElement | null): number {
  const raw = meta?.getAttribute('data-input-dock-priority')
  if (raw !== null && raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return DOCK_PRIORITY_BY_ID[id] ?? DEFAULT_DOCK_PRIORITY
}

function compactLabel(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim()
  return cleaned.length > 24 ? `${cleaned.slice(0, 23)}…` : cleaned
}

function inferLabel(
  host: HTMLElement,
  meta: HTMLElement | null,
  fallbackLabel: string,
): string {
  const declared = meta?.getAttribute('data-input-dock-label')?.trim()
  if (declared) return compactLabel(declared)
  const ariaHolder = meta?.getAttribute('aria-label')?.trim()
    || host.querySelector<HTMLElement>('[aria-label]')?.getAttribute('aria-label')?.trim()
  if (ariaHolder) return compactLabel(ariaHolder)
  const text = host.textContent.replace(/\s+/g, ' ').trim()
  if (text) return compactLabel(text)
  return fallbackLabel
}

function isHostActive(host: HTMLElement): boolean {
  if (host.hasAttribute('data-dock-ignore')) return false
  if (host.childElementCount === 0) {
    return host.textContent.trim() !== ''
  }
  return Array.from(host.children).some((child) => {
    if (!(child instanceof HTMLElement)) return true
    if (child.hasAttribute('data-dock-ignore')) return false
    if (child.hidden && !child.hasAttribute('data-dock-collapsed')) return false
    return true
  })
}

function isHostExpanded(host: HTMLElement, meta: HTMLElement | null): boolean {
  if (meta?.hasAttribute('data-input-dock-expanded') || host.hasAttribute('data-input-dock-expanded')) {
    return true
  }
  if (host.querySelector('[data-input-dock-expanded]') !== null) return true
  const expandedTrigger = host.querySelector('[aria-expanded="true"]')
  return expandedTrigger !== null
}

function collectDockCandidates(stage: HTMLElement): HTMLElement[] {
  const slotRoot = stage.querySelector<HTMLElement>(':scope > [data-slot="conversation.input.dock"]')
  if (slotRoot !== null) {
    const slotItems = Array.from(slotRoot.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute('data-slot-item'),
    )
    if (slotItems.length > 0) return slotItems
    return Array.from(slotRoot.children).filter((child): child is HTMLElement => child instanceof HTMLElement)
  }
  return Array.from(stage.children).filter((child): child is HTMLElement => child instanceof HTMLElement)
}

/**
 * Scan the dock stage container for all currently active dock items and all candidate wrappers.
 * Inactive wrappers are returned separately so the arbiter can clear stale collapsed markers.
 */
export function scanDockStage(
  stage: HTMLElement,
  fallbackLabel: (index: number) => string,
): { readonly active: readonly ScannedDockItem[]; readonly inactive: readonly HTMLElement[] } {
  const candidates = collectDockCandidates(stage)
  const active: ScannedDockItem[] = []
  const inactive: HTMLElement[] = []
  const usedIds = new Set<string>()

  candidates.forEach((host, domOrder) => {
    if (!isHostActive(host)) {
      inactive.push(host)
      return
    }
    const meta = host.matches('[data-input-dock-id], [data-input-dock-priority], [data-input-dock-label]')
      ? host
      : host.querySelector<HTMLElement>('[data-input-dock-id], [data-input-dock-priority], [data-input-dock-label]')
    const baseId = inferKnownId(host, meta) ?? `dock-${domOrder}`
    let id = baseId
    let suffix = 2
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`
      suffix += 1
    }
    usedIds.add(id)
    const countRaw = meta?.getAttribute('data-input-dock-count')?.trim()
    active.push({
      element: host,
      descriptor: {
        id,
        priority: inferPriority(baseId, meta),
        label: inferLabel(host, meta, fallbackLabel(active.length + 1)),
        count: countRaw ? countRaw : undefined,
        tone: parseTone(meta?.getAttribute('data-input-dock-tone')),
        expanded: isHostExpanded(host, meta),
        domOrder,
      },
    })
  })

  return { active, inactive }
}

/**
 * Synchronize DOM visibility markers across dock items so only the winning `activeId`
 * remains visible while all other active docks stay mounted but collapsed.
 */
export function syncDockStageVisibility(
  active: readonly ScannedDockItem[],
  inactive: readonly HTMLElement[],
  activeId: string | null,
): void {
  for (const host of inactive) {
    if (host.hasAttribute('data-dock-collapsed')) host.removeAttribute('data-dock-collapsed')
    if (host.hasAttribute('data-dock-state')) host.removeAttribute('data-dock-state')
    if (host.hidden) host.hidden = false
  }
  for (const item of active) {
    const isWinner = item.descriptor.id === activeId
    if (isWinner) {
      if (item.element.hasAttribute('data-dock-collapsed')) item.element.removeAttribute('data-dock-collapsed')
      if (item.element.hidden) item.element.hidden = false
      if (item.element.getAttribute('data-dock-state') !== 'active') {
        item.element.setAttribute('data-dock-state', 'active')
      }
    } else {
      if (!item.element.hasAttribute('data-dock-collapsed')) item.element.setAttribute('data-dock-collapsed', '')
      if (!item.element.hidden) item.element.hidden = true
      if (item.element.getAttribute('data-dock-state') !== 'collapsed') {
        item.element.setAttribute('data-dock-state', 'collapsed')
      }
    }
  }
}

/** Structural equality check for dock descriptor lists to avoid redundant React state updates. */
export function dockDescriptorsEqual(
  prev: readonly DockDescriptor[],
  next: readonly DockDescriptor[],
): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i]
    const b = next[i]
    if (a === undefined || b === undefined) return false
    if (
      a.id !== b.id
      || a.priority !== b.priority
      || a.label !== b.label
      || a.count !== b.count
      || a.tone !== b.tone
      || a.expanded !== b.expanded
      || a.domOrder !== b.domOrder
    ) {
      return false
    }
  }
  return true
}
