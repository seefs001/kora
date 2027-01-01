/**
 * Deterministic resident/overflow partitioning for `conversation.input.left`.
 * Caps resident inline controls in `input.left` at `<= 3` (including the unified
 * toolbox trigger when overflow items exist) so the bottom toolbar stays calm on
 * desktop and never wraps or overflows at 390px width.
 */

/** Residency preference declared via `data-input-toolbox-tier`. */
export type ToolboxTier = 'primary' | 'secondary' | 'overflow'

/** Normalized metadata for one visible entry inside `conversation.input.left`. */
export interface ToolboxEntry {
  readonly id: string
  readonly label: string
  readonly badge: string | undefined
  readonly tier: ToolboxTier
  readonly domOrder: number
  readonly activeOpen: boolean
}

/** One scanned DOM slot item paired with its resolved toolbox entry. */
export interface ScannedToolboxItem {
  readonly element: HTMLElement
  readonly entry: ToolboxEntry
}

/** Maximum resident buttons allowed in `input.left` (including the toolbox trigger itself). */
export const MAX_RESIDENT_LEFT_BUTTONS = 3

/** Narrow-mode resident cap for `input.left` (including the toolbox trigger). */
export const COMPACT_RESIDENT_LEFT_BUTTONS = 2

const TIER_RANK: Readonly<Record<ToolboxTier, number>> = {
  primary: 0,
  secondary: 1,
  overflow: 2,
}

/**
 * Partition `input.left` items into inline resident items and unified toolbox overflow items.
 * Guarantees `inlineIds.size + (overflowEntries.length > 0 ? 1 : 0) <= residentCap`.
 */
export function partitionToolboxEntries(
  entries: readonly ToolboxEntry[],
  options: {
    readonly compact: boolean
    readonly residentCap?: number
    readonly pinnedId?: string | null
  },
): { readonly inlineIds: ReadonlySet<string>; readonly overflowEntries: readonly ToolboxEntry[] } {
  const cap = Math.max(
    1,
    options.residentCap ?? (options.compact ? COMPACT_RESIDENT_LEFT_BUTTONS : MAX_RESIDENT_LEFT_BUTTONS),
  )
  const pinnedId = options.pinnedId ?? null
  if (entries.length === 0) {
    return { inlineIds: new Set(), overflowEntries: [] }
  }

  const alwaysOverflow: ToolboxEntry[] = []
  const candidates: ToolboxEntry[] = []
  for (const entry of entries) {
    const keepVisibleForOpenSubmenu = entry.id === pinnedId || entry.activeOpen
    if (entry.tier === 'overflow' && !keepVisibleForOpenSubmenu) {
      alwaysOverflow.push(entry)
    } else {
      candidates.push(entry)
    }
  }

  // If every item fits inline and nothing explicitly requested overflow, no toolbox trigger is needed.
  if (alwaysOverflow.length === 0 && candidates.length <= cap) {
    return {
      inlineIds: new Set(candidates.map(entry => entry.id)),
      overflowEntries: [],
    }
  }

  // Once the toolbox trigger is needed, it occupies 1 of the `cap` resident slots.
  const inlineBudget = Math.max(0, cap - 1)
  const prioritized = [...candidates].sort((a, b) => {
    const aPinned = a.id === pinnedId || a.activeOpen ? 0 : 1
    const bPinned = b.id === pinnedId || b.activeOpen ? 0 : 1
    if (aPinned !== bPinned) return aPinned - bPinned
    if (TIER_RANK[a.tier] !== TIER_RANK[b.tier]) return TIER_RANK[a.tier] - TIER_RANK[b.tier]
    return a.domOrder - b.domOrder
  })

  const inlineIds = new Set(prioritized.slice(0, inlineBudget).map(entry => entry.id))
  const overflowEntries = entries.filter(entry => !inlineIds.has(entry.id))
  return { inlineIds, overflowEntries }
}

function parseTier(raw: string | null | undefined, hasAuxiliaryAttr: boolean): ToolboxTier {
  if (raw === 'primary' || raw === 'secondary' || raw === 'overflow') return raw
  return hasAuxiliaryAttr ? 'overflow' : 'secondary'
}

function isInvisibleGuard(host: HTMLElement): boolean {
  if (host.hasAttribute('data-acp-permission-hidden')) return true
  if (host.getAttribute('aria-hidden') === 'true') return true
  if (host.hidden && !host.hasAttribute('data-toolbox-hidden')) return true
  if (host.childElementCount === 0) return host.textContent.trim() === ''
  const children = Array.from(host.children)
  return children.every((child) => {
    if (!(child instanceof HTMLElement)) return false
    if (child.hasAttribute('data-acp-permission-hidden')) return true
    if (child.getAttribute('aria-hidden') === 'true') return true
    if (child.hidden && !child.hasAttribute('data-toolbox-hidden')) return true
    return false
  })
}

function findPrimaryControl(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>(
    'button:not([disabled]), [role="button"]:not([aria-disabled="true"]), a[href]',
  ) ?? host.querySelector<HTMLElement>('button, [role="button"]')
}

function inferLabel(host: HTMLElement, meta: HTMLElement | null, fallback: string): string {
  const declared = meta?.getAttribute('data-input-toolbox-label')?.trim()
  if (declared) return declared
  const control = findPrimaryControl(host)
  const text = control === null ? '' : control.textContent.replace(/\s+/g, ' ').trim()
  if (text) return text
  const aria = control?.getAttribute('aria-label')?.trim()
    || meta?.getAttribute('aria-label')?.trim()
  if (aria) return aria
  const hostText = host.textContent.replace(/\s+/g, ' ').trim()
  if (hostText) return hostText
  return fallback
}

function collectLeftCandidates(toolsRoot: HTMLElement): HTMLElement[] {
  const slotRoot = toolsRoot.querySelector<HTMLElement>(':scope > [data-slot="conversation.input.left"]')
  if (slotRoot !== null) {
    const slotItems = Array.from(slotRoot.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute('data-slot-item'),
    )
    if (slotItems.length > 0) return slotItems
    return Array.from(slotRoot.children).filter((child): child is HTMLElement => child instanceof HTMLElement)
  }
  // Support unit tests whose mock renderSlot renders elements directly inside `.tools`
  // (skipping built-in `.add`, `<input type="file">`, `.modes`, and the toolbox controls).
  return Array.from(toolsRoot.children).filter((child): child is HTMLElement => {
    if (!(child instanceof HTMLElement)) return false
    if (child.tagName === 'INPUT') return false
    if (child.hasAttribute('data-input-toolbox-root')) return false
    if (child.hasAttribute('data-composer-builtin')) return false
    return true
  })
}

/**
 * Scan `conversation.input.left` entries inside the `.tools` bar while leaving
 * invisible permission guards and built-in controls untouched.
 */
export function scanInputLeftTools(
  toolsRoot: HTMLElement,
  fallbackLabel: (index: number) => string,
): { readonly active: readonly ScannedToolboxItem[]; readonly inactive: readonly HTMLElement[] } {
  const candidates = collectLeftCandidates(toolsRoot)
  const active: ScannedToolboxItem[] = []
  const inactive: HTMLElement[] = []
  const usedIds = new Set<string>()

  candidates.forEach((host, domOrder) => {
    if (isInvisibleGuard(host)) {
      inactive.push(host)
      return
    }
    const meta = host.matches('[data-input-toolbox-id], [data-input-toolbox-tier], [data-input-toolbox-label]')
      ? host
      : host.querySelector<HTMLElement>('[data-input-toolbox-id], [data-input-toolbox-tier], [data-input-toolbox-label]')
    const hasAuxiliaryAttr = host.hasAttribute('data-composer-auxiliary')
      || host.querySelector('[data-composer-auxiliary]') !== null
    const baseId = meta?.getAttribute('data-input-toolbox-id')?.trim()
      || host.getAttribute('data-plugin')?.trim()
      || `left-${domOrder}`
    let id = baseId
    let suffix = 2
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`
      suffix += 1
    }
    usedIds.add(id)
    const badgeRaw = meta?.getAttribute('data-input-toolbox-badge')?.trim()
    const activeOpen = host.querySelector('[aria-expanded="true"]') !== null
    active.push({
      element: host,
      entry: {
        id,
        label: inferLabel(host, meta, fallbackLabel(active.length + 1)),
        badge: badgeRaw ? badgeRaw : undefined,
        tier: parseTier(meta?.getAttribute('data-input-toolbox-tier'), hasAuxiliaryAttr),
        domOrder,
        activeOpen,
      },
    })
  })

  return { active, inactive }
}

/**
 * Apply inline vs toolbox-hidden visibility markers to scanned `input.left` items.
 */
export function syncToolboxVisibility(
  active: readonly ScannedToolboxItem[],
  inactive: readonly HTMLElement[],
  inlineIds: ReadonlySet<string>,
): void {
  for (const host of inactive) {
    if (host.hasAttribute('data-toolbox-hidden')) {
      host.removeAttribute('data-toolbox-hidden')
      host.hidden = false
    }
  }
  for (const item of active) {
    const keepInline = inlineIds.has(item.entry.id)
    if (keepInline) {
      if (item.element.hasAttribute('data-toolbox-hidden')) item.element.removeAttribute('data-toolbox-hidden')
      if (item.element.hidden) item.element.hidden = false
    } else {
      if (!item.element.hasAttribute('data-toolbox-hidden')) item.element.setAttribute('data-toolbox-hidden', '')
      if (!item.element.hidden) item.element.hidden = true
    }
  }
}

/** Trigger the real underlying button inside an overflowed `input.left` item. */
export function triggerToolboxItem(element: HTMLElement): boolean {
  const control = findPrimaryControl(element)
  if (control === null) return false
  control.click()
  return true
}

/** Structural equality check for toolbox entry lists to prevent redundant React re-renders. */
export function toolboxEntriesEqual(
  prev: readonly ToolboxEntry[],
  next: readonly ToolboxEntry[],
): boolean {
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i]
    const b = next[i]
    if (a === undefined || b === undefined) return false
    if (
      a.id !== b.id
      || a.label !== b.label
      || a.badge !== b.badge
      || a.tier !== b.tier
      || a.domOrder !== b.domOrder
      || a.activeOpen !== b.activeOpen
    ) {
      return false
    }
  }
  return true
}
