/**
 * Preset compaction/config inheritance and patch-shadowing diagnostics for composed Cordis entries.
 *
 * When a composition disables a top-level plugin row (such as `compaction-basic` in web-app)
 * because per-preset isolated groups own that service, user/home patches targeting the canonical
 * top-level `id` would otherwise land only on the disabled row. This pass propagates plain-object
 * config overrides to matching preset child rows (`id` + `name` match) and emits startup warnings
 * whenever a patch `id` is shadowed by an isolated preset/group or targets a disabled row with no
 * active consumer.
 */
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { isGroupRow } from './group-row.ts'

const AGENT_PRESET_PACKAGE = '@deepseek-ai/dsh-agent-preset'

interface NestedEntryRef {
  readonly owner: string
  readonly isolated: boolean
  readonly entry: EntryOptions
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if ('__jsExpr' in value) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function collectTopEntries(rows: readonly EntryOptions[], out: Map<string, EntryOptions>): void {
  for (const row of rows) {
    if (typeof row.id === 'string' && row.id.length > 0) out.set(row.id, row)
    if (isGroupRow(row) && Array.isArray(row.config)) {
      collectTopEntries(row.config as EntryOptions[], out)
    }
  }
}

function collectTopIsolatedEntries(
  rows: readonly EntryOptions[],
  isolated: boolean,
  owner: string,
  out: NestedEntryRef[],
): void {
  for (const row of rows) {
    const rowIsolated = isolated || (row.isolate !== undefined && row.isolate !== null)
    const label = typeof row.id === 'string' && row.id.length > 0 ? row.id : row.name
    if (isolated) out.push({ owner, isolated: true, entry: row })
    if (isGroupRow(row) && Array.isArray(row.config)) {
      collectTopIsolatedEntries(
        row.config as EntryOptions[],
        rowIsolated,
        rowIsolated ? `group:${label}` : owner,
        out,
      )
    }
  }
}

function collectPresetPluginEntries(
  rows: readonly EntryOptions[],
  presetId: string,
  isolated: boolean,
  out: NestedEntryRef[],
): void {
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue
    const rowIsolated = isolated || (row.isolate !== undefined && row.isolate !== null)
    out.push({ owner: `preset:${presetId}`, isolated: rowIsolated, entry: row })
    if (isGroupRow(row) && Array.isArray(row.config)) {
      collectPresetPluginEntries(row.config as EntryOptions[], presetId, rowIsolated, out)
    }
  }
}

function collectAllPresetEntries(rows: readonly EntryOptions[], out: NestedEntryRef[]): void {
  for (const row of rows) {
    if (row.disabled !== true && row.name === AGENT_PRESET_PACKAGE && isPlainRecord(row.config)) {
      const plugins = row.config['plugins']
      if (Array.isArray(plugins)) {
        const presetId = typeof row.config['id'] === 'string' && row.config['id'].length > 0
          ? row.config['id']
          : (typeof row.id === 'string' && row.id.length > 0 ? row.id : row.name)
        collectPresetPluginEntries(plugins as EntryOptions[], presetId, false, out)
      }
    }
    if (isGroupRow(row) && Array.isArray(row.config)) {
      collectAllPresetEntries(row.config as EntryOptions[], out)
    }
  }
}

/**
 * Propagate top-level disabled-row config overrides into matching isolated preset entries
 * and report shadowed or ineffective patch targets via `warn`.
 */
export function reconcilePresetPatchInheritance(
  entries: EntryOptions[],
  patches: readonly PatchOptions[],
  warn: (message: string) => void,
  binName = 'dsh',
): EntryOptions[] {
  if (patches.length === 0) return entries

  const topById = new Map<string, EntryOptions>()
  collectTopEntries(entries, topById)

  const presetEntries: NestedEntryRef[] = []
  collectAllPresetEntries(entries, presetEntries)

  const isolatedTopEntries: NestedEntryRef[] = []
  collectTopIsolatedEntries(entries, false, 'root', isolatedTopEntries)

  const warned = new Set<string>()
  const emitWarning = (message: string): void => {
    if (warned.has(message)) return
    warned.add(message)
    warn(message)
  }

  for (const patch of patches) {
    if (patch.insert !== undefined) continue
    const id = patch.id
    if (typeof id !== 'string' || id.length === 0) continue

    const target = topById.get(id)
    if (target === undefined) {
      const shadowedInPresets = presetEntries
        .filter(ref => ref.entry.id === id)
        .map(ref => ref.owner)
      if (shadowedInPresets.length > 0) {
        const uniqueOwners = [...new Set(shadowedInPresets)]
        emitWarning(
          `${binName}: patch for ${JSON.stringify(id)} did not match any top-level entry; `
          + `matching id is shadowed inside isolated ${uniqueOwners.join(', ')}`,
        )
      }
      continue
    }

    // Only consider config overrides targeting a row that remains disabled in the composed tree.
    if (target.disabled !== true || !('config' in patch) || patch.disabled === false) continue
    if (!isPlainRecord(patch.config)) continue

    const patchConfig = patch.config
    let inheritedCount = 0
    const shadowedByOtherId: string[] = []

    for (const ref of presetEntries) {
      if (ref.entry.disabled === true || ref.entry.name !== target.name) continue
      if (ref.entry.id === id) {
        ref.entry.config = isPlainRecord(ref.entry.config)
          ? { ...ref.entry.config, ...structuredClone(patchConfig) }
          : structuredClone(patchConfig)
        inheritedCount += 1
      } else {
        const otherId = typeof ref.entry.id === 'string' && ref.entry.id.length > 0 ? ref.entry.id : ref.entry.name
        shadowedByOtherId.push(`${JSON.stringify(otherId)} in ${ref.owner}`)
      }
    }

    for (const ref of isolatedTopEntries) {
      if (ref.entry === target || ref.entry.disabled === true || ref.entry.name !== target.name) continue
      if (ref.entry.id !== id) {
        const otherId = typeof ref.entry.id === 'string' && ref.entry.id.length > 0 ? ref.entry.id : ref.entry.name
        shadowedByOtherId.push(`${JSON.stringify(otherId)} in ${ref.owner}`)
      }
    }

    if (shadowedByOtherId.length > 0) {
      const uniqueShadows = [...new Set(shadowedByOtherId)]
      emitWarning(
        `${binName}: patch for ${JSON.stringify(id)} (${target.name}) targets a disabled top-level entry `
        + `and is shadowed by isolated ${uniqueShadows.join(', ')}`,
      )
    } else if (inheritedCount === 0) {
      emitWarning(
        `${binName}: patch for ${JSON.stringify(id)} (${target.name}) overrides config on a disabled entry and has no active target`,
      )
    }
  }

  return entries
}
