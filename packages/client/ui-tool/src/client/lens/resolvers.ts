/** Session directory, skill catalog, subagent address, and Git checkout resolvers. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SkillEntry } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { isRecord } from './extractors.ts'
import type {
  CheckoutProbeResult,
  CheckoutResolver,
  OptionalForgePanelRemote,
  ResolvedSubagentAddress,
  SkillCatalogResolver,
} from './types.ts'

const MAX_CHECKOUT_CACHE = 32
const CHECKOUT_PROBE_MS = 1500

/**
 * Create a session-keyed skill catalog cache backed by `ctx.remote.skills.list`.
 * @param ctx - Client context carrying the remote service.
 * @returns Catalog resolver with cache invalidation.
 */
export function createSkillResolver(ctx: ClientContext): SkillCatalogResolver {
  const catalogs = new Map<SessionId, Promise<readonly SkillEntry[]>>()
  const catalog = (sessionId: SessionId): Promise<readonly SkillEntry[]> => {
    const existing = catalogs.get(sessionId)
    if (existing !== undefined) return existing
    const skills = ctx.get('remote:skills')
    if (skills === undefined) return Promise.resolve([])
    const entry = skills.list({ sessionId }, new AbortController().signal).then(
      result => (result.ok ? result.value.skills : []),
      () => [],
    )
    catalogs.set(sessionId, entry)
    void entry.then((list) => {
      if (list.length === 0 && catalogs.get(sessionId) === entry) catalogs.delete(sessionId)
    })
    return entry
  }
  const clear = (): void => { catalogs.clear() }
  return { catalog, clear }
}

function optionalForgePanel(ctx: ClientContext): OptionalForgePanelRemote | undefined {
  const candidate: unknown = ctx.get('remote:forgePanel' as never)
  if (!isRecord(candidate) || typeof candidate.follow !== 'function') return undefined
  return candidate as unknown as OptionalForgePanelRemote
}

/**
 * Create an LRU-bounded checkout root cache backed by the optional forge panel stream.
 * @param ctx - Client context.
 * @returns Checkout resolver with cache invalidation.
 */
export function createCheckoutResolver(ctx: ClientContext): CheckoutResolver {
  const cache = new Map<string, CheckoutProbeResult>()
  const remember = (key: string, entry: CheckoutProbeResult): void => {
    cache.delete(key)
    cache.set(key, entry)
    if (cache.size > MAX_CHECKOUT_CACHE) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }
  const probe = async (sessionId: SessionId, cwd?: string): Promise<CheckoutProbeResult> => {
    const key = `${sessionId}\n${cwd ?? ''}`
    const cached = cache.get(key)
    if (cached !== undefined) return cached

    const forgePanel = optionalForgePanel(ctx)
    if (forgePanel === undefined || ctx.sessions.subagentAddress(sessionId) !== undefined) {
      return cwd !== undefined && cwd !== '' ? { ready: true, root: cwd } : { ready: false, root: null }
    }

    const controller = new AbortController()
    let stream: ReturnType<OptionalForgePanelRemote['follow']> | undefined
    const timer = setTimeout(() => { controller.abort() }, CHECKOUT_PROBE_MS)
    try {
      stream = forgePanel.follow(sessionId, controller.signal)
      for await (const frame of stream) {
        const checkout = frame.checkout
        if (checkout === undefined || checkout.state === 'pending') continue
        const root = checkout.state === 'ready' && typeof checkout.checkout?.root === 'string' && checkout.checkout.root !== ''
          ? checkout.checkout.root
          : null
        const entry: CheckoutProbeResult = root !== null
          ? { ready: true, root }
          : { ready: false, root: null }
        remember(key, entry)
        return entry
      }
    } catch (error: unknown) {
      void error
    } finally {
      clearTimeout(timer)
      controller.abort()
      try {
        stream?.dispose?.()
      } catch (disposeError: unknown) {
        void disposeError
      }
    }
    return cwd !== undefined && cwd !== '' ? { ready: true, root: cwd } : { ready: false, root: null }
  }
  const clear = (): void => { cache.clear() }
  return { probe, clear }
}

interface SubagentCatalogEntry {
  readonly name?: string | undefined
  readonly id?: string | undefined
  readonly mode?: string | undefined
}

function readSubagentCatalog(sessions: ClientContext['sessions'], sessionId: SessionId): readonly SubagentCatalogEntry[] | undefined {
  const snapshot = sessions.list.getSnapshot()
  const projected = snapshot.projectionsBySession[sessionId]?.values
  if (isRecord(projected) && Array.isArray(projected.subagentCatalog)) {
    return projected.subagentCatalog as readonly SubagentCatalogEntry[]
  }
  return undefined
}

/**
 * Resolve a subagent reference path (such as `worker` or `worker/checker`) from the live Session catalog.
 * @param sessions - Session controller service.
 * @param parent - Starting Session id.
 * @param reference - Slash-separated subagent reference from the root session.
 * @returns Resolved address, partial parent address for refresh, or undefined for `lead`/cycles.
 */
export function lookupSubagent(
  sessions: ClientContext['sessions'],
  parent: SessionId,
  reference: string,
): ResolvedSubagentAddress | undefined {
  if (reference === 'lead') return undefined
  let current: SessionId = parent
  const visited = new Set<SessionId>()
  for (let address = sessions.subagentAddress(current); address !== undefined; address = sessions.subagentAddress(current)) {
    if (visited.has(current)) return undefined
    visited.add(current)
    current = address.parentSessionId
  }

  let target: ResolvedSubagentAddress | undefined
  for (const name of reference.split('/')) {
    const catalog = readSubagentCatalog(sessions, current)
    const entry = catalog?.find(item => item.name === name)
    if (entry?.id === undefined || entry.id === '') {
      return { parentSessionId: current }
    }
    const childId = entry.id as SessionId
    target = { parentSessionId: current, childSessionId: childId, mode: entry.mode }
    if (entry.mode === 'external') break
    current = childId
  }
  return target
}

/**
 * Look up a subagent address, refreshing parent projections on demand when missing or forced.
 * @param sessions - Session controller service.
 * @param parent - Originating Session id.
 * @param reference - Slash-separated subagent reference.
 * @param refresh - Force one refresh before accepting a cached address.
 * @returns Resolved subagent address or undefined.
 */
export async function resolveSubagentAddress(
  sessions: ClientContext['sessions'],
  parent: SessionId,
  reference: string,
  refresh = false,
): Promise<ResolvedSubagentAddress | undefined> {
  const refreshed = new Set<SessionId>()
  let forceRefresh = refresh
  let target = lookupSubagent(sessions, parent, reference)
  while (
    target !== undefined
    && (forceRefresh || target.childSessionId === undefined)
    && !refreshed.has(target.parentSessionId)
  ) {
    refreshed.add(target.parentSessionId)
    await sessions.refreshProjections(target.parentSessionId)
    target = lookupSubagent(sessions, parent, reference)
    forceRefresh = false
  }
  return target
}

/**
 * Read the best-known working directory for a Session from its live binding or catalog projection.
 * @param ctx - Client context carrying the Session controller.
 * @param sessionId - Target Session id.
 * @returns Working directory path, or undefined when unknown.
 */
export function sessionDir(ctx: ClientContext, sessionId: SessionId | undefined): string | undefined {
  if (sessionId === undefined) return undefined
  const live = ctx.sessions.binding(sessionId)?.session.projections.faceOf('workingDirectory').getSnapshot()
  if (typeof live === 'string' && live !== '') return live
  const snapshot = ctx.sessions.list.getSnapshot()
  const projected = snapshot.projectionsBySession[sessionId]?.values
  if (isRecord(projected) && typeof projected.workingDirectory === 'string' && projected.workingDirectory !== '') {
    return projected.workingDirectory
  }
  const listed = snapshot.byId[sessionId]
  return typeof listed?.cwd === 'string' && listed.cwd !== '' ? listed.cwd : undefined
}
