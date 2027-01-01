/** Persisted pin choices for the global panel launchers. */
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

/** Panel whose launcher always shows and never enters the customization list. */
export const FIXED_PANEL_ID = 'plugins'

/** Root-level key shared with the slot layer's future per-list preferences. */
const STORAGE_KEY = 'dsh.slot.manual-order.sidebar.panellist.v1'
const NO_PANELS: readonly string[] = []

/** Persisted pin overrides for primary (unpinned) and secondary (pinned) panel launchers. */
export interface PanelPins {
  /** Unpinned primary/untiered panel ids; ids of panels that are not registered stay listed. */
  readonly unpinned: ObservableSnapshot<readonly string[]>
  /** Explicitly pinned secondary panel ids; ids of panels that are not registered stay listed. */
  readonly pinned: ObservableSnapshot<readonly string[]>
  /**
   * Pin or unpin one panel launcher; the fixed panel is ignored.
   * @param id - Panel id.
   * @param pinned - Whether the launcher is manually pinned.
   * @param defaultPinned - Whether the panel is pinned by default (false for secondary-tier panels).
   */
  readonly setPinned: (id: string, pinned: boolean, defaultPinned?: boolean) => void
}

function readStringList(value: unknown, field: 'unpinned' | 'pinned'): readonly string[] {
  if (typeof value !== 'object' || value === null || !(field in value)) return NO_PANELS
  const raw = (value as Record<string, unknown>)[field]
  return Array.isArray(raw) && raw.every((id): id is string => typeof id === 'string') ? raw : NO_PANELS
}

/**
 * Create the persisted panel pin state; snapshots keep their reference until their list changes.
 * @returns Validated unpinned/pinned panel ids and the pin mutation.
 */
export function createPanelPins(): PanelPins {
  const store = createSnapshotStore<unknown>({ unpinned: NO_PANELS }, { persist: { name: STORAGE_KEY, storage: 'host' } })
  return {
    unpinned: { getSnapshot: () => readStringList(store.getSnapshot(), 'unpinned'), subscribe: listener => store.subscribe(listener) },
    pinned: { getSnapshot: () => readStringList(store.getSnapshot(), 'pinned'), subscribe: listener => store.subscribe(listener) },
    setPinned: (id, pinned, defaultPinned = true) => {
      if (id === FIXED_PANEL_ID) return
      const snapshot = store.getSnapshot()
      const currentUnpinned = readStringList(snapshot, 'unpinned')
      const currentPinned = readStringList(snapshot, 'pinned')
      let nextUnpinned = currentUnpinned
      let nextPinned = currentPinned
      if (defaultPinned) {
        const inUnpinned = currentUnpinned.includes(id)
        const inPinned = currentPinned.includes(id)
        if (pinned !== inUnpinned && !inPinned) return
        if (pinned) {
          nextUnpinned = currentUnpinned.filter(entry => entry !== id)
        } else if (!inUnpinned) {
          nextUnpinned = [...currentUnpinned, id]
        }
        if (inPinned) nextPinned = currentPinned.filter(entry => entry !== id)
      } else {
        const inPinned = currentPinned.includes(id)
        const inUnpinned = currentUnpinned.includes(id)
        if (pinned === inPinned && !inUnpinned) return
        if (pinned) {
          if (!inPinned) nextPinned = [...currentPinned, id]
        } else {
          nextPinned = currentPinned.filter(entry => entry !== id)
        }
        if (inUnpinned) nextUnpinned = currentUnpinned.filter(entry => entry !== id)
      }
      store.set(nextPinned.length > 0 ? { unpinned: nextUnpinned, pinned: nextPinned } : { unpinned: nextUnpinned })
    },
  }
}
