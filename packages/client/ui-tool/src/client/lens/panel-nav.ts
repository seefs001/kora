/** Slot lookup helper and contribution-backed panel action resolution for Tool Lens. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DshFsCommit, ResolvedPanelAction } from './types.ts'

/**
 * Test whether a slot currently has an entry with the given id or key.
 * @param ctx - Client context carrying the slot registry.
 * @param slotName - Slot name to inspect.
 * @param key - Target entry id or key.
 * @returns True when at least one registered entry matches `key`.
 */
export function hasSlotKey(ctx: ClientContext, slotName: string, key: string): boolean {
  const readEntries = ctx.slots.entries as (name: string) => readonly StoredEntry[]
  const entries = readEntries.call(ctx.slots, slotName)
  if (entries.length === 0) return false
  return entries.some(entry => (entry.options.id ?? entry.options.key) === key)
}

/**
 * Resolve a DSH-FS path and optional commit receipts into a panel navigation or external URL action
 * via plugin-contributed resolvers on `ctx.toolLens`.
 * @param ctx - Client context.
 * @param rawPath - Recorded file path.
 * @param commits - Parsed `DSH_FS_COMMIT` receipts from the call.
 * @param options - Optional session id and locale override.
 * @returns Executable action descriptor, or null when unclaimed or panel unavailable.
 */
export function resolvePanelActionForPath(
  ctx: ClientContext,
  rawPath: unknown,
  commits: readonly DshFsCommit[] = [],
  options: { readonly sessionId?: string | undefined; readonly locale?: string | undefined } = {},
): ResolvedPanelAction | null {
  const toolLens = ctx.get('toolLens')
  if (toolLens === undefined) return null
  return toolLens.resolvePathAction(rawPath, commits, options)
}
