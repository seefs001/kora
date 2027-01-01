import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  buildItemRefKey,
  fetchGlobalAdvisory,
  fetchRepoAdvisory,
  normalizeCommitEntity,
  normalizeIssueOrPrEntity,
  parseChatRefDescriptor,
} from './advisories.js'
import { safePathSegment, writeFileAtomic } from './dsh-fs.js'
import {
  classifyGhError,
  normalizeHosts,
  resolveGitHubMentions,
  runWithGhContext,
} from './github.js'

export const CHAT_PREVIEW_MODES = new Set(['auto', 'cached', 'off'])
export const DEFAULT_CHAT_PREVIEW_MODE = 'auto'
export const MAX_BATCH_REFS = 40
export const GQL_CHUNK = 15
export const MAX_GQL_CHUNK_CONCURRENCY = 2

const MAX_ENTITY_CACHE_ENTRIES = 512
const MAX_NEG_CACHE_ENTRIES = 512
const MAX_ADVISORY_CONCURRENCY = 4
const BATCH_TIMEOUT_MS = 10_000

const ISSUE_PR_TTL_MS = 3 * 60_000
const ADVISORY_TTL_MS = 30 * 60_000
const NEG_NOT_FOUND_TTL_MS = 10 * 60_000
const NEG_AUTH_TTL_MS = 15 * 60_000
const NEG_RATE_LIMIT_MIN_TTL_MS = 5 * 60_000
const NEG_TIMEOUT_TTL_MS = 60_000
const NEG_ERROR_TTL_MS = 60_000

export function normalizeChatPreviewMode(raw) {
  if (typeof raw !== 'string') return DEFAULT_CHAT_PREVIEW_MODE
  const clean = raw.trim().toLowerCase()
  return CHAT_PREVIEW_MODES.has(clean) ? clean : DEFAULT_CHAT_PREVIEW_MODE
}

function setBounded(map, key, value, maxEntries) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function resolveAdvisoryDiskPath(roRoot, ref) {
  if (!roRoot || !ref?.ghsaId) return null
  const hostSeg = safePathSegment(ref.host, 'github.com')
  const ghsaSeg = `${safePathSegment(ref.ghsaId, 'GHSA')}.json`
  if (ref.scope === 'repository' && ref.owner && ref.repo) {
    return join(
      roRoot,
      hostSeg,
      safePathSegment(ref.owner, 'owner'),
      safePathSegment(ref.repo, 'repo'),
      'advisories',
      ghsaSeg,
    )
  }
  return join(roRoot, hostSeg, '_advisories', ghsaSeg)
}

async function readAdvisoryFromDisk(roRoot, ref, now) {
  const targetPath = resolveAdvisoryDiskPath(roRoot, ref)
  if (!targetPath) return null
  try {
    const text = await readFile(targetPath, 'utf8')
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || parsed.kind !== 'advisory') return null
    const fetchedAt = typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0
    if (!fetchedAt || now - fetchedAt > ADVISORY_TTL_MS) return null
    return parsed
  } catch {
    return null
  }
}

async function writeAdvisoryToDisk(roRoot, ref, entity) {
  const targetPath = resolveAdvisoryDiskPath(roRoot, ref)
  if (!targetPath || !entity) return
  try {
    await writeFileAtomic(targetPath, `${JSON.stringify(entity, null, 2)}\n`, {
      readOnly: true,
      skipIfUnchanged: true,
    })
  } catch {}
}

function isTimeoutOrAbort(error) {
  if (!error) return false
  if (error.name === 'TimeoutError' || error.name === 'AbortError' || error.code === 'ABORT_ERR') return true
  const msg = typeof error.message === 'string' ? error.message : ''
  return /timed out|timeout/i.test(msg)
}

function classifyNegativeEntry(error, host, now) {
  if (isTimeoutOrAbort(error)) {
    return { expiresAt: now + NEG_TIMEOUT_TTL_MS, reason: 'timeout', authRelated: false }
  }
  const status = typeof error?.httpStatus === 'number' ? error.httpStatus : 0
  const failure = classifyGhError(error, host)
  if (failure.authState === 'cooldown') {
    return null
  }
  if (status === 429 || failure.authState === 'rate-limited' || error?.authState === 'rate-limited') {
    const resetAt = typeof error?.rateLimitResetAt === 'number' ? error.rateLimitResetAt : 0
    const expiresAt = Math.max(now + NEG_RATE_LIMIT_MIN_TTL_MS, resetAt)
    return { expiresAt, reason: 'rate-limited', authRelated: false }
  }
  if (status === 404 || failure.authState === 'not-found' || error?.authState === 'not-found') {
    return { expiresAt: now + NEG_NOT_FOUND_TTL_MS, reason: 'not-found', authRelated: false }
  }
  if (status === 401 || status === 403 || failure.authState === 'unauthenticated' || error?.authState === 'unauthenticated') {
    return { expiresAt: now + NEG_AUTH_TTL_MS, reason: 'unauthenticated', authRelated: true }
  }
  return { expiresAt: now + NEG_ERROR_TTL_MS, reason: 'error', authRelated: false }
}

function findItemInOverview(overview, ref, now) {
  if (!overview || typeof overview !== 'object') return null
  const repo = overview.repo ?? {}
  const lists = [
    ...(Array.isArray(overview.openPrs) ? overview.openPrs.map(item => ({ ...item, kind: 'pr' })) : []),
    ...(Array.isArray(overview.openIssues) ? overview.openIssues.map(item => ({ ...item, kind: 'issue' })) : []),
  ]
  for (const item of lists) {
    if (Number(item?.number) !== ref.number) continue
    const normalized = normalizeIssueOrPrEntity({
      ...item,
      host: ref.host,
      owner: repo.owner ?? ref.owner,
      repo: repo.name ?? ref.repo,
      fullName: repo.fullName ?? ref.fullName,
    }, now)
    if (normalized) return normalized
  }
  return null
}

function findItemInMentionsCache(mentionsCache, ref, now) {
  if (!mentionsCache?.entries || typeof mentionsCache.entries.values !== 'function') return null
  for (const entry of mentionsCache.entries.values()) {
    if (!entry || (typeof entry.expiresAt === 'number' && entry.expiresAt <= now)) continue
    const list = entry.value
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (!item || Number(item.number) !== ref.number) continue
      const itemHost = String(item.host || 'github.com').toLowerCase()
      const itemOwner = String(item.owner || '').toLowerCase()
      const itemRepo = String(item.repo || '').toLowerCase()
      if (itemHost !== ref.host || itemOwner !== ref.owner.toLowerCase() || itemRepo !== ref.repo.toLowerCase()) {
        continue
      }
      const normalized = normalizeIssueOrPrEntity(item, now)
      if (normalized) return normalized
    }
  }
  return null
}

async function runWithConcurrency(items, limit, worker) {
  if (items.length === 0) return
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor
      cursor += 1
      await worker(items[idx], idx)
    }
  })
  await Promise.allSettled(workers)
}

export function createChatResolver(deps = {}) {
  const getAllowedHosts = typeof deps.getAllowedHosts === 'function'
    ? deps.getAllowedHosts
    : () => normalizeHosts()
  const getChatPreviewMode = typeof deps.getChatPreviewMode === 'function'
    ? deps.getChatPreviewMode
    : () => DEFAULT_CHAT_PREVIEW_MODE
  const overviewCache = deps.overviewCache ?? null
  const mentionsCache = deps.mentionsCache ?? null
  const ghAuthMonitor = deps.ghAuthMonitor ?? null
  const roRoot = typeof deps.roRoot === 'string' ? deps.roRoot : ''
  const diskCache = deps.diskCache ?? null
  const nowFn = typeof deps.now === 'function' ? deps.now : Date.now
  const resolveMentionsFn = deps.resolveGitHubMentions ?? resolveGitHubMentions
  const fetchGlobalAdvisoryFn = deps.fetchGlobalAdvisory ?? fetchGlobalAdvisory
  const fetchRepoAdvisoryFn = deps.fetchRepoAdvisory ?? fetchRepoAdvisory

  const entityCache = new Map()
  const negativeCache = new Map()
  const inflight = new Map()

  const isCooldownActive = () => Boolean(ghAuthMonitor?.getSnapshot?.()?.cooldown?.active)

  const readEntityCache = (key, now) => {
    const entry = entityCache.get(key)
    if (!entry) return null
    if (entry.expiresAt <= now) {
      entityCache.delete(key)
      return null
    }
    return entry.value
  }

  const writeEntityCache = (key, entity, ttlMs, now) => {
    setBounded(entityCache, key, { value: entity, expiresAt: now + ttlMs }, MAX_ENTITY_CACHE_ENTRIES)
    negativeCache.delete(key)
  }

  const isNegativelyCached = (key, now) => {
    const entry = negativeCache.get(key)
    if (!entry) return false
    if (entry.expiresAt <= now) {
      negativeCache.delete(key)
      return false
    }
    return true
  }

  const setNegativeEntry = (key, entry) => {
    if (!entry) return
    setBounded(negativeCache, key, entry, MAX_NEG_CACHE_ENTRIES)
  }

  const lookupCachedItem = async (ref, now) => {
    if (ref.kind === 'commit') return null
    const overviewKey = `${ref.host}/${ref.fullName}`
    const memOverview = overviewCache?.peek?.(overviewKey)
    const fromOverview = findItemInOverview(memOverview, ref, now)
    if (fromOverview) return fromOverview
    const fromMentions = findItemInMentionsCache(mentionsCache, ref, now)
    if (fromMentions) return fromMentions
    if (typeof diskCache?.readCachedOverview === 'function') {
      try {
        const diskOverview = await diskCache.readCachedOverview(ref)
        const fromDiskOverview = findItemInOverview(diskOverview?.data, ref, now)
        if (fromDiskOverview) return fromDiskOverview
      } catch {}
    }
    return null
  }

  const runSingleFlight = (key, task) => {
    const existing = inflight.get(key)
    if (existing) return existing
    const promise = Promise.resolve().then(task).finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key)
    })
    inflight.set(key, promise)
    return promise
  }

  const resolve = async (rawRefs, options = {}) => {
    const mode = normalizeChatPreviewMode(options.mode ?? getChatPreviewMode())
    const cooldown = isCooldownActive()
    if (mode === 'off') {
      return { mode, cooldown, entities: {} }
    }
    if (!Array.isArray(rawRefs) || rawRefs.length === 0) {
      return { mode, cooldown, entities: {} }
    }

    const allowedHosts = getAllowedHosts()
    const refs = []
    const seen = new Set()
    for (const raw of rawRefs) {
      const parsed = parseChatRefDescriptor(raw, allowedHosts)
      if (!parsed || seen.has(parsed.key)) continue
      seen.add(parsed.key)
      refs.push(parsed)
      if (refs.length >= MAX_BATCH_REFS) break
    }
    if (refs.length === 0) {
      return { mode, cooldown, entities: {} }
    }

    const now = nowFn()
    const entities = {}
    const missingItems = []
    const missingAdvisories = []

    for (const ref of refs) {
      const mem = readEntityCache(ref.key, now)
      if (mem) {
        entities[ref.key] = mem
        continue
      }
      if (ref.kind === 'advisory') {
        const diskEntity = await readAdvisoryFromDisk(roRoot, ref, now)
        if (diskEntity) {
          writeEntityCache(ref.key, diskEntity, ADVISORY_TTL_MS, now)
          entities[ref.key] = diskEntity
          continue
        }
        if (!isNegativelyCached(ref.key, now)) missingAdvisories.push(ref)
      } else {
        const cachedItem = await lookupCachedItem(ref, now)
        if (cachedItem) {
          writeEntityCache(ref.key, cachedItem, ISSUE_PR_TTL_MS, now)
          entities[ref.key] = cachedItem
          continue
        }
        if (!isNegativelyCached(ref.key, now)) missingItems.push(ref)
      }
    }

    const canNetwork = mode === 'auto' && !isCooldownActive()
    if (!canNetwork || (missingItems.length === 0 && missingAdvisories.length === 0)) {
      return { mode, cooldown: isCooldownActive(), entities }
    }

    const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : ''
    const batchSignal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(BATCH_TIMEOUT_MS)])
      : AbortSignal.timeout(BATCH_TIMEOUT_MS)

    const tasks = []

    if (missingItems.length > 0) {
      const awaitingInflight = []
      const toFetch = []
      for (const ref of missingItems) {
        if (inflight.has(ref.key)) awaitingInflight.push(ref)
        else toFetch.push(ref)
      }

      if (toFetch.length > 0) {
        const byHost = new Map()
        for (const ref of toFetch) {
          const list = byHost.get(ref.host) ?? []
          list.push(ref)
          byHost.set(ref.host, list)
        }

        const chunkEntries = []
        for (const hostRefs of byHost.values()) {
          for (let i = 0; i < hostRefs.length; i += GQL_CHUNK) {
            const chunkRefs = hostRefs.slice(i, i + GQL_CHUNK)
            let settleChunk
            const chunkPromise = new Promise(resolve => { settleChunk = resolve })
            chunkEntries.push({ chunkRefs, settleChunk })
            for (const ref of chunkRefs) {
              const itemPromise = chunkPromise.then(map => map.get(ref.key) ?? null).finally(() => {
                if (inflight.get(ref.key) === itemPromise) inflight.delete(ref.key)
              })
              inflight.set(ref.key, itemPromise)
              tasks.push(itemPromise.then(entity => { if (entity) entities[ref.key] = entity }))
            }
          }
        }

        tasks.push(runWithConcurrency(chunkEntries, MAX_GQL_CHUNK_CONCURRENCY, async ({ chunkRefs, settleChunk }) => {
          try {
            if (isCooldownActive()) {
              settleChunk(new Map())
              return
            }
            const mentionInputs = chunkRefs.map(ref => (
              ref.kind === 'commit'
                ? {
                  key: ref.key,
                  kind: 'commit',
                  host: ref.host,
                  owner: ref.owner,
                  repo: ref.repo,
                  fullName: ref.fullName,
                  sha: ref.sha,
                  shortSha: ref.shortSha,
                  url: ref.url,
                  explicit: true,
                }
                : {
                  key: ref.key,
                  kind: ref.kind === 'pr' ? 'pr' : 'issue',
                  host: ref.host,
                  owner: ref.owner,
                  repo: ref.repo,
                  fullName: ref.fullName,
                  number: ref.number,
                  url: ref.url,
                  explicit: true,
                }
            ))
            const resolvedList = await runWithGhContext(
              {
                caller: 'dsh-github-panel (对话预览)',
                sessionId,
                manual: false,
              },
              () => resolveMentionsFn(mentionInputs, batchSignal, { throwOnError: true }),
            )
            const map = new Map()
            const fetchedAt = nowFn()
            for (const item of Array.isArray(resolvedList) ? resolvedList : []) {
              const normalized = item?.kind === 'commit'
                ? normalizeCommitEntity(item, fetchedAt)
                : normalizeIssueOrPrEntity(item, fetchedAt)
              if (!normalized) continue
              const refKey = item.refKey || normalized.key
              const entity = refKey === normalized.key ? normalized : { ...normalized, key: refKey }
              map.set(refKey, entity)
              writeEntityCache(refKey, entity, ISSUE_PR_TTL_MS, fetchedAt)
              if (normalized.key !== refKey) {
                writeEntityCache(normalized.key, normalized, ISSUE_PR_TTL_MS, fetchedAt)
              }
            }
            for (const ref of chunkRefs) {
              if (!map.has(ref.key)) {
                setNegativeEntry(ref.key, {
                  expiresAt: fetchedAt + NEG_NOT_FOUND_TTL_MS,
                  reason: 'not-found',
                  authRelated: false,
                })
              }
            }
            settleChunk(map)
          } catch (error) {
            const failNow = nowFn()
            for (const ref of chunkRefs) {
              const neg = classifyNegativeEntry(error, ref.host, failNow)
              setNegativeEntry(ref.key, neg)
            }
            settleChunk(new Map())
          }
        }))
      }

      for (const ref of awaitingInflight) {
        const existing = inflight.get(ref.key)
        if (existing) {
          tasks.push(existing.then(entity => { if (entity) entities[ref.key] = entity }).catch(() => {}))
        }
      }
    }

    if (missingAdvisories.length > 0) {
      tasks.push(runWithConcurrency(missingAdvisories, MAX_ADVISORY_CONCURRENCY, async ref => {
        const entity = await runSingleFlight(ref.key, async () => {
          if (isCooldownActive()) return null
          const fetchedAt = nowFn()
          try {
            const loaded = await runWithGhContext(
              {
                caller: 'dsh-github-panel (安全公告预览)',
                sessionId,
                repo: ref.fullName || '',
                manual: false,
              },
              () => ref.scope === 'repository'
                ? fetchRepoAdvisoryFn(ref, ref.ghsaId, batchSignal, deps.advisoryDeps)
                : fetchGlobalAdvisoryFn(ref.host, ref.ghsaId, batchSignal, deps.advisoryDeps),
            )
            if (!loaded) {
              setNegativeEntry(ref.key, {
                expiresAt: fetchedAt + NEG_NOT_FOUND_TTL_MS,
                reason: 'not-found',
                authRelated: false,
              })
              return null
            }
            writeEntityCache(ref.key, loaded, ADVISORY_TTL_MS, fetchedAt)
            void writeAdvisoryToDisk(roRoot, ref, loaded)
            return loaded
          } catch (error) {
            const neg = classifyNegativeEntry(error, ref.host, nowFn())
            setNegativeEntry(ref.key, neg)
            return null
          }
        })
        if (entity) entities[ref.key] = entity
      }))
    }

    await Promise.allSettled(tasks)
    return { mode, cooldown: isCooldownActive(), entities }
  }

  return {
    resolve,
    invalidatePrScope(target, number) {
      if (!target?.host || !target?.owner || !target?.repo) return
      const num = typeof number === 'number' ? number : Number.parseInt(String(number ?? ''), 10)
      if (Number.isSafeInteger(num) && num > 0) {
        const key = buildItemRefKey(target.host, target.owner, target.repo, num)
        entityCache.delete(key)
        negativeCache.delete(key)
        return
      }
      const prefix = `item:${String(target.host).toLowerCase()}/${String(target.owner).toLowerCase()}/${String(target.repo).toLowerCase()}#`
      for (const key of entityCache.keys()) {
        if (key.startsWith(prefix)) entityCache.delete(key)
      }
      for (const key of negativeCache.keys()) {
        if (key.startsWith(prefix)) negativeCache.delete(key)
      }
    },
    clearAll() {
      entityCache.clear()
      negativeCache.clear()
    },
    clearAuthNegativeCache() {
      for (const [key, entry] of negativeCache.entries()) {
        if (entry?.authRelated) negativeCache.delete(key)
      }
    },
    getStats() {
      return {
        entities: entityCache.size,
        negative: negativeCache.size,
        inflight: inflight.size,
      }
    },
  }
}
