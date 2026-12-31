import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'

const DEFAULT_CACHE_TTL_MS = 30_000
const DEFAULT_NEGATIVE_BASE_MS = 2_000
const DEFAULT_NEGATIVE_MAX_MS = 30_000
const MAX_CACHE_ENTRIES = 64
const MAX_SKILLS_PER_DIR = 128
const READ_CONCURRENCY = 8

/**
 * Canonical skill subdirectories discovered via formal Execution World `fs.listDir` / `fs.read` RPCs
 * against concrete absolute remote roots (mirrors `@deepseek-ai/dsh-daemon-protocol/execution-world`).
 */
export const REMOTE_SKILL_DISCOVERY_SUBDIRS = [
  '.dsh/skills',
  '.agents/skills',
  '.claude/skills',
]

const cordisDenied = Symbol('cordisDenied')

function readServiceProbe(value, key) {
  try {
    return value[key]
  } catch {
    return cordisDenied
  }
}

function isCordisContext(value) {
  if (!value || typeof value !== 'object') return false
  try {
    return typeof value.get === 'function'
      && typeof value.inject === 'function'
      && typeof value.provide === 'function'
  } catch {
    return false
  }
}

function firstFnProbe(value, keys) {
  for (const key of keys) {
    const got = readServiceProbe(value, key)
    if (got === cordisDenied) return cordisDenied
    if (typeof got === 'function') return true
  }
  return false
}

function objectProbe(value, key) {
  const got = readServiceProbe(value, key)
  if (got === cordisDenied) return cordisDenied
  return Boolean(got && typeof got === 'object')
}

function resolveOptionalService(source, key, predicate) {
  if (!source || typeof source !== 'object') return null
  if (isCordisContext(source)) {
    try {
      const svc = source.get(key)
      if (predicate(svc)) return svc
    } catch {}
    return null
  }
  if (predicate(source)) return source
  if (typeof source.get === 'function') {
    try {
      const svc = source.get(key)
      if (predicate(svc)) return svc
    } catch {}
  }
  try {
    const direct = Reflect.get(source, key)
    if (predicate(direct)) return direct
  } catch {}
  return null
}

const DAEMON_REGISTRY_FN_KEYS = [
  'dispatchRpc',
  'listMachines',
  'getMachine',
  'rpc',
  'call',
  'invoke',
  'onMachineChange',
  'onMachineOnline',
]
const DAEMON_REGISTRY_OBJECT_KEYS = ['fs']

export function isDaemonRegistryLike(value) {
  if (!value || typeof value !== 'object') return false
  const fn = firstFnProbe(value, DAEMON_REGISTRY_FN_KEYS)
  if (fn === cordisDenied) return false
  if (fn) return true
  for (const key of DAEMON_REGISTRY_OBJECT_KEYS) {
    const obj = objectProbe(value, key)
    if (obj === cordisDenied) return false
    if (obj) return true
  }
  return false
}

export function resolveDaemonRegistry(ctxOrRegistry) {
  return resolveOptionalService(ctxOrRegistry, 'daemonRegistry', isDaemonRegistryLike)
}

function cleanStr(value, maxLen = 256) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, maxLen)
}

function isMachineOnline(node) {
  if (!node || typeof node !== 'object') return false
  if (typeof node.status === 'string') return node.status.toLowerCase() === 'online'
  if (typeof node.online === 'boolean') return node.online
  if (typeof node.connected === 'boolean') return node.connected
  return false
}

function machineIdOf(node) {
  return cleanStr(node?.machineId ?? node?.id ?? node?.hostId, 128)
}

function lookupMachine(registry, machineId) {
  const id = cleanStr(machineId, 128)
  if (!registry || !id) return null
  if (typeof registry.getMachine === 'function') {
    try {
      const hit = registry.getMachine(id)
      if (hit) return hit
    } catch {}
  }
  try {
    const list = typeof registry.listMachines === 'function'
      ? registry.listMachines()
      : (Array.isArray(registry.machines) ? registry.machines : [])
    if (Array.isArray(list)) {
      return list.find(m => machineIdOf(m) === id || cleanStr(m?.label ?? m?.name, 128) === id) ?? null
    }
  } catch {}
  return null
}

function unwrapRpc(response) {
  if (!response || typeof response !== 'object') return response
  if (response.ok === false) {
    const err = new Error(response.error?.message || response.message || 'Daemon RPC failed')
    err.code = response.error?.code || response.code || 'DAEMON_RPC_ERROR'
    throw err
  }
  const inner = response.ok === true && 'result' in response ? response.result : response
  if (inner && typeof inner === 'object' && inner.kind === 'json' && typeof inner.payloadJson === 'string') {
    try { return JSON.parse(inner.payloadJson) } catch { return inner.payloadJson }
  }
  return inner
}

function normalizeCanonicalPosixRoot(value) {
  const raw = cleanStr(value, 512).replaceAll('\\', '/')
  if (!raw || !raw.startsWith('/') || raw.startsWith('~')) return ''
  const norm = posix.normalize(raw).replace(/\/+$/u, '')
  if (!norm || norm === '/' || norm.startsWith('/..')) return ''
  return norm
}

function isMissingPathError(err) {
  const code = String(err?.code ?? '').toUpperCase()
  if (code === 'NOT_FOUND' || code === 'ENOENT' || code === 'FS_NOT_FOUND') return true
  const msg = String(err?.message ?? '')
  return /\bENOENT\b|no such file or directory/iu.test(msg)
}

function isUnsupportedMethodError(err) {
  const code = String(err?.code ?? '').toUpperCase()
  return code === 'UNSUPPORTED_CAPABILITY' || code === 'METHOD_NOT_FOUND' || code === 'UNKNOWN_METHOD'
}

function isOfflineError(err) {
  const code = String(err?.code ?? '').toUpperCase()
  return code === 'MACHINE_OFFLINE' || code === 'CARRIER_FENCED' || code === 'MACHINE_DISCONNECTED'
}

function toStructuredRemoteError(err, { retryAfterMs = 0, failures = 1 } = {}) {
  return {
    code: cleanStr(err?.code, 64) || 'REMOTE_SKILLS_FAILED',
    message: cleanStr(err?.message, 320) || 'Remote skill discovery failed',
    retryAfterMs: Math.max(0, Math.round(retryAfterMs)),
    failures: Math.max(1, Math.round(failures)),
  }
}

function raceWithSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      err => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

async function signSkillsReadPolicy(registry, machineId, params = {}, opts = {}) {
  if (opts.policyEnvelope) return opts.policyEnvelope
  const signer = typeof registry.signPolicyEnvelope === 'function'
    ? registry.signPolicyEnvelope.bind(registry)
    : (typeof registry.issuePolicyEnvelope === 'function' ? registry.issuePolicyEnvelope.bind(registry) : null)
  if (!signer) return undefined
  const workspaceRoot = normalizeCanonicalPosixRoot(opts.workspaceRoot ?? params.cwd ?? params.path)
  if (!workspaceRoot) {
    const err = new Error('Concrete canonical absolute workspaceRoot is required for remote skill discovery RPC')
    err.code = 'MISSING_WORKSPACE_ROOT'
    throw err
  }
  return signer({
    machineId,
    sessionId: 'cheatsheet',
    grantTier: 'read_only',
    workspaceRoot,
    writePaths: [],
    allowNetwork: false,
    nmemEnvScrub: { scrubKeys: ['NMEM_AGENT_ID'] },
    ttlMs: 120_000,
    expiresAtMs: Date.now() + 120_000,
  })
}

async function callDaemonRpc(registry, machineId, domain, method, params = {}, signal, opts = {}) {
  const policyEnvelope = await signSkillsReadPolicy(registry, machineId, params, opts)
  if (typeof registry.dispatchRpc === 'function') {
    const res = await registry.dispatchRpc(machineId, {
      requestId: `cs_${randomUUID()}`,
      domain,
      method,
      params,
      ...(policyEnvelope ? { policyEnvelope } : {}),
    }, signal)
    return unwrapRpc(res)
  }
  if (typeof registry.rpc === 'function') {
    return unwrapRpc(await registry.rpc(machineId, method, params, { signal, ...(policyEnvelope ? { policyEnvelope } : {}) }))
  }
  if (typeof registry.call === 'function') {
    return unwrapRpc(await registry.call(machineId, method, params, { signal, ...(policyEnvelope ? { policyEnvelope } : {}) }))
  }
  if (typeof registry.invoke === 'function') {
    return unwrapRpc(await registry.invoke(machineId, method, params, { signal, ...(policyEnvelope ? { policyEnvelope } : {}) }))
  }
  const dot = method.indexOf('.')
  const ns = dot > 0 ? method.slice(0, dot) : domain
  const fnName = dot > 0 ? method.slice(dot + 1) : method
  if (registry[ns] && typeof registry[ns][fnName] === 'function') {
    return unwrapRpc(await registry[ns][fnName](machineId, params, { signal, ...(policyEnvelope ? { policyEnvelope } : {}) }))
  }
  const err = new Error(`Daemon registry does not support "${method}"`)
  err.code = 'UNSUPPORTED_CAPABILITY'
  throw err
}

export function parseSkillFrontmatter(text, fallbackName = '') {
  if (typeof text !== 'string') return { name: fallbackName, description: '', whenToUse: '' }
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return { name: fallbackName, description: '', whenToUse: '' }
  const block = match[1]
  const pick = key => {
    const m = block.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))
    if (!m) return ''
    return m[1].trim().replace(/^['"]|['"]$/g, '')
  }
  return {
    name: pick('name') || fallbackName,
    description: pick('description'),
    whenToUse: pick('when_to_use') || pick('whenToUse'),
  }
}

function buildMachineProvenance(machineId, machineLabel) {
  const badge = cleanStr(machineLabel, 64) || cleanStr(machineId, 64)
  return {
    origin: 'daemon',
    machineId,
    machineLabel: badge,
    badge,
    remote: true,
  }
}

function normalizeRemoteSkill(raw, { machineId, machineLabel, fallbackPath = null, workspaceRoot = '' }) {
  if (!raw || typeof raw !== 'object') return null
  const name = cleanStr(raw.name, 128)
  if (!name) return null
  const provenance = buildMachineProvenance(machineId, machineLabel)
  const path = cleanStr(raw.path ?? fallbackPath, 512) || null
  return {
    name,
    description: typeof raw.description === 'string' ? raw.description : '',
    whenToUse: typeof raw.whenToUse === 'string' ? raw.whenToUse : '',
    path,
    source: 'daemon',
    provider: `daemon:${machineId}`,
    resourceBase: raw.resourceBase ?? (path ? { kind: 'directory', path: posix.dirname(path), host: machineId } : null),
    machineId,
    machineLabel: provenance.machineLabel,
    provenance,
    modelInvocable: raw.invocation?.modelInvocable !== false,
    userInvocable: raw.invocation?.userInvocable !== false,
    ...(workspaceRoot ? { workspaceRoot } : {}),
    ...(typeof raw.content === 'string' ? { content: raw.content } : {}),
  }
}

export function mergeHubAndRemoteSkills(hubSkills = [], remoteSkills = []) {
  const merged = []
  const hubNames = new Set()
  for (const skill of Array.isArray(hubSkills) ? hubSkills : []) {
    if (!skill || typeof skill.name !== 'string' || !skill.name) continue
    hubNames.add(skill.name)
    merged.push({
      ...skill,
      machineId: skill.machineId ?? null,
      provenance: skill.provenance ?? {
        origin: 'hub',
        machineId: null,
        machineLabel: 'hub',
        badge: 'hub',
        remote: false,
      },
    })
  }
  const seenRemote = new Set()
  for (const skill of Array.isArray(remoteSkills) ? remoteSkills : []) {
    if (!skill || typeof skill.name !== 'string' || !skill.name) continue
    const dedupeKey = `${skill.machineId ?? 'remote'}:${skill.name}`
    if (seenRemote.has(dedupeKey)) continue
    seenRemote.add(dedupeKey)
    merged.push({
      ...skill,
      ...(hubNames.has(skill.name) ? { shadowsHub: true } : {}),
    })
  }
  merged.sort((a, b) => a.name.localeCompare(b.name) || (a.provenance?.remote ? 1 : 0) - (b.provenance?.remote ? 1 : 0))
  return merged
}

export async function resolveSessionRemoteContext(ctx, { sessionId = '', machineId = '', cwd = '' } = {}) {
  let resolvedMachineId = cleanStr(machineId, 128)
  let resolvedCwd = cleanStr(cwd, 512)
  const sid = cleanStr(sessionId, 160)
  if (sid && (!resolvedMachineId || !resolvedCwd)) {
    const live = ctx?.get?.('agents')?.get?.(sid)
    const wd = ctx?.get?.('workingDirectory')
    if (live?.session && typeof wd?.environment === 'function') {
      try {
        const env = wd.environment(live.session)
        if (env) {
          if (!resolvedCwd && typeof env.cwd === 'string' && env.cwd) resolvedCwd = env.cwd
          if (!resolvedMachineId && typeof env.machineId === 'string' && env.machineId) resolvedMachineId = env.machineId
        }
      } catch {}
    }
    if (!resolvedMachineId) {
      const wsEnvSvc = ctx?.get?.('workspaceEnvironment')
      const wsId = cleanStr(live?.session?.workspaceId ?? live?.session?.header?.workspaceId, 128)
      if (wsId && typeof wsEnvSvc?.resolveEnvironment === 'function') {
        try {
          const res = wsEnvSvc.resolveEnvironment(wsId)
          if (res?.machineId) resolvedMachineId = cleanStr(res.machineId, 128)
          if (!resolvedCwd && res?.path) resolvedCwd = cleanStr(res.path, 512)
        } catch {}
      }
    }
    if (!resolvedMachineId || !resolvedCwd) {
      const query = ctx?.get?.('sessionQuery')
      if (typeof query?.observeSession === 'function') {
        try {
          const obs = await query.observeSession(sid)
          if (!resolvedCwd && typeof obs?.header?.cwd === 'string' && obs.header.cwd) resolvedCwd = obs.header.cwd
          if (!resolvedMachineId) {
            const candidate = obs?.header?.machineId ?? obs?.header?.targetMachineId ?? obs?.header?.environment?.machineId
            if (typeof candidate === 'string' && candidate.trim()) resolvedMachineId = candidate.trim()
          }
        } catch {}
      }
    }
  }
  return {
    machineId: resolvedMachineId || null,
    cwd: resolvedCwd || '',
  }
}

async function listDirCompat(registry, machineId, dirPath, signal, workspaceRoot) {
  const attempts = [
    ['fs', 'fs.listDir', { path: dirPath, limit: MAX_SKILLS_PER_DIR }],
    ['fs', 'fs.readdir', { path: dirPath }],
  ]
  let lastUnsupported = null
  for (const [domain, method, params] of attempts) {
    try {
      const res = await callDaemonRpc(registry, machineId, domain, method, params, signal, { workspaceRoot })
      if (Array.isArray(res)) return { entries: res, missing: false }
      if (Array.isArray(res?.entries)) return { entries: res.entries, missing: false }
      if (Array.isArray(res?.files)) return { entries: res.files, missing: false }
      return { entries: [], missing: false }
    } catch (err) {
      if (signal?.aborted) throw err
      if (isMissingPathError(err)) return { entries: [], missing: true }
      if (isUnsupportedMethodError(err)) {
        lastUnsupported = err
        continue
      }
      throw err
    }
  }
  if (lastUnsupported) throw lastUnsupported
  return { entries: [], missing: false }
}

async function readFileCompat(registry, machineId, filePath, signal, workspaceRoot) {
  const attempts = [
    ['fs', 'fs.read', { path: filePath }],
    ['fs', 'fs.readFile', { path: filePath }],
  ]
  let lastUnsupported = null
  for (const [domain, method, params] of attempts) {
    try {
      const res = await callDaemonRpc(registry, machineId, domain, method, params, signal, { workspaceRoot })
      if (typeof res === 'string') return res
      if (typeof res?.content === 'string') return res.content
      if (typeof res?.text === 'string') return res.text
      return null
    } catch (err) {
      if (signal?.aborted) throw err
      if (isMissingPathError(err)) return null
      if (isUnsupportedMethodError(err)) {
        lastUnsupported = err
        continue
      }
      throw err
    }
  }
  if (lastUnsupported) throw lastUnsupported
  return null
}

function resolveCanonicalDiscoveryRoots(machine, cwd) {
  const roots = []
  const addRoot = raw => {
    const norm = normalizeCanonicalPosixRoot(raw)
    if (norm && !roots.includes(norm)) roots.push(norm)
  }
  addRoot(cwd)
  addRoot(machine?.homeDir ?? machine?.home ?? machine?.capabilities?.homeDir)
  if (roots.length === 0) {
    addRoot(machine?.defaultCwd ?? machine?.workspaceRoot)
  }
  return roots
}

async function discoverSkillsViaFs(registry, { machineId, machineLabel, machine, cwd, signal }) {
  const roots = resolveCanonicalDiscoveryRoots(machine, cwd)
  if (roots.length === 0) {
    const err = new Error('No canonical absolute remote root (cwd or machine homeDir) is available for skill discovery')
    err.code = 'MISSING_WORKSPACE_ROOT'
    throw err
  }

  const targets = []
  for (const root of roots) {
    for (const subdir of REMOTE_SKILL_DISCOVERY_SUBDIRS) {
      targets.push({ workspaceRoot: root, dir: posix.join(root, subdir) })
    }
  }

  const discovered = []
  const seenNames = new Set()
  let succeededDirs = 0
  let firstError = null

  for (const { workspaceRoot, dir } of targets) {
    let listing
    try {
      listing = await listDirCompat(registry, machineId, dir, signal, workspaceRoot)
      succeededDirs += 1
    } catch (err) {
      if (signal?.aborted) throw err
      if (!firstError) firstError = err
      if (isOfflineError(err)) break
      continue
    }

    const candidates = []
    for (const rawEntry of listing.entries.slice(0, MAX_SKILLS_PER_DIR)) {
      const entryName = typeof rawEntry === 'string'
        ? rawEntry.trim()
        : cleanStr(rawEntry?.name, 128)
      if (!entryName || entryName.startsWith('.') || entryName.includes('/') || entryName.includes('..')) continue
      const isFile = typeof rawEntry === 'object' && rawEntry && (rawEntry.kind === 'file' || rawEntry.isFile === true)
      const skillFilePath = isFile
        ? (entryName.endsWith('.md') ? posix.join(dir, entryName) : null)
        : posix.join(dir, entryName, 'SKILL.md')
      if (!skillFilePath) continue
      const fallbackName = entryName.replace(/\.md$/i, '')
      if (seenNames.has(fallbackName)) continue
      candidates.push({ skillFilePath, fallbackName })
    }

    if (candidates.length === 0) continue
    const results = new Array(candidates.length).fill(null)
    let cursor = 0
    const worker = async () => {
      while (true) {
        const index = cursor++
        if (index >= candidates.length) return
        const { skillFilePath, fallbackName } = candidates[index]
        try {
          const content = await readFileCompat(registry, machineId, skillFilePath, signal, workspaceRoot)
          if (content === null) continue
          const meta = parseSkillFrontmatter(content, fallbackName)
          results[index] = normalizeRemoteSkill({
            name: meta.name || fallbackName,
            description: meta.description,
            whenToUse: meta.whenToUse,
            path: skillFilePath,
          }, { machineId, machineLabel, fallbackPath: skillFilePath, workspaceRoot })
        } catch (err) {
          if (signal?.aborted) throw err
          if (!firstError) firstError = err
        }
      }
    }
    const workers = Array.from({ length: Math.min(READ_CONCURRENCY, candidates.length) }, worker)
    await Promise.all(workers)

    for (const norm of results) {
      if (norm && !seenNames.has(norm.name)) {
        seenNames.add(norm.name)
        discovered.push(norm)
      }
    }
  }

  if (succeededDirs === 0 && firstError) {
    throw firstError
  }
  return { skills: discovered, partialError: firstError }
}

export function createRemoteSkillsFetcher({
  ctx,
  logger = null,
  ttlMs = DEFAULT_CACHE_TTL_MS,
  negativeBaseMs = DEFAULT_NEGATIVE_BASE_MS,
  negativeMaxMs = DEFAULT_NEGATIVE_MAX_MS,
} = {}) {
  const cache = new Map()
  const negativeCache = new Map()
  const inflight = new Map()
  let unsub = null
  let attachedRegistry = null
  let disposed = false

  const clearMachineCache = machineId => {
    if (!machineId) {
      cache.clear()
      negativeCache.clear()
      return
    }
    const prefix = `${machineId}:`
    for (const key of cache.keys()) {
      if (key.startsWith(prefix)) cache.delete(key)
    }
    for (const key of negativeCache.keys()) {
      if (key.startsWith(prefix)) negativeCache.delete(key)
    }
  }

  const ensureAttached = () => {
    if (disposed) return null
    const reg = resolveDaemonRegistry(ctx)
    if (!reg) return null
    if (reg !== attachedRegistry) {
      unsub?.()
      attachedRegistry = reg
      if (typeof reg.onMachineChange === 'function') {
        unsub = reg.onMachineChange(ev => clearMachineCache(machineIdOf(ev?.machine)))
      } else if (typeof reg.onMachineOnline === 'function') {
        unsub = reg.onMachineOnline(ev => clearMachineCache(machineIdOf(ev?.machine ?? ev)))
      } else if (typeof reg.on === 'function') {
        const listener = ev => clearMachineCache(machineIdOf(ev?.machine ?? ev))
        const off = reg.on('machine:online', listener)
        unsub = typeof off === 'function' ? off : () => reg.off?.('machine:online', listener)
      }
    }
    return reg
  }

  const trimMap = map => {
    while (map.size > MAX_CACHE_ENTRIES) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }

  const listRemoteSkills = async ({ machineId, cwd = '', force = false, signal } = {}) => {
    const reg = ensureAttached()
    const cleanMachineId = cleanStr(machineId, 128)
    if (!reg || !cleanMachineId) {
      return { skills: [], machineId: cleanMachineId || null, machineLabel: null, offline: false, cached: false, remoteError: null }
    }
    const machine = lookupMachine(reg, cleanMachineId)
    const machineLabel = cleanStr(machine?.label ?? machine?.name, 128) || cleanMachineId
    if (machine && !isMachineOnline(machine)) {
      return {
        skills: [],
        machineId: cleanMachineId,
        machineLabel,
        offline: true,
        cached: false,
        remoteError: {
          code: 'MACHINE_OFFLINE',
          message: `Remote machine "${machineLabel}" is offline`,
          retryAfterMs: 0,
          failures: 1,
        },
      }
    }
    const cleanCwd = normalizeCanonicalPosixRoot(cwd)
    const cacheKey = `${cleanMachineId}:${cleanCwd}`
    const now = Date.now()
    if (force) {
      cache.delete(cacheKey)
      negativeCache.delete(cacheKey)
    } else {
      const hit = cache.get(cacheKey)
      if (hit && now - hit.at < ttlMs) {
        return { skills: hit.skills, machineId: cleanMachineId, machineLabel, offline: false, cached: true, remoteError: null }
      }
      const negHit = negativeCache.get(cacheKey)
      if (negHit && now < negHit.expiresAt) {
        return {
          skills: [],
          machineId: cleanMachineId,
          machineLabel,
          offline: negHit.offline,
          cached: true,
          remoteError: {
            ...negHit.error,
            retryAfterMs: Math.max(0, negHit.expiresAt - now),
          },
        }
      }
    }

    const existing = inflight.get(cacheKey)
    if (existing) {
      return raceWithSignal(existing, signal)
    }

    const fetchPromise = (async () => {
      try {
        const { skills, partialError } = await discoverSkillsViaFs(reg, {
          machineId: cleanMachineId,
          machineLabel,
          machine,
          cwd: cleanCwd,
        })
        if (partialError) {
          const remoteError = toStructuredRemoteError(partialError, { retryAfterMs: 0, failures: 1 })
          logger?.warn?.(`cheat-sheet: partial remote skill discovery failure (${cleanMachineId}): ${remoteError.message}`)
          return {
            skills,
            machineId: cleanMachineId,
            machineLabel,
            offline: isOfflineError(partialError),
            cached: false,
            remoteError,
          }
        }
        negativeCache.delete(cacheKey)
        cache.delete(cacheKey)
        cache.set(cacheKey, { at: Date.now(), skills })
        trimMap(cache)
        return {
          skills,
          machineId: cleanMachineId,
          machineLabel,
          offline: false,
          cached: false,
          remoteError: null,
        }
      } catch (err) {
        const prevNeg = negativeCache.get(cacheKey)
        const failures = (prevNeg?.failures ?? 0) + 1
        const backoffMs = Math.min(negativeMaxMs, negativeBaseMs * (2 ** Math.min(failures - 1, 6)))
        const failedAt = Date.now()
        const expiresAt = failedAt + backoffMs
        const offline = isOfflineError(err)
        const remoteError = toStructuredRemoteError(err, { retryAfterMs: backoffMs, failures })
        negativeCache.delete(cacheKey)
        negativeCache.set(cacheKey, { at: failedAt, expiresAt, failures, offline, error: remoteError })
        trimMap(negativeCache)
        logger?.warn?.(`cheat-sheet: remote skills discovery failed (${cleanMachineId}): [${remoteError.code}] ${remoteError.message}`)
        return {
          skills: [],
          machineId: cleanMachineId,
          machineLabel,
          offline,
          cached: false,
          remoteError,
        }
      } finally {
        if (inflight.get(cacheKey) === fetchPromise) inflight.delete(cacheKey)
      }
    })()

    inflight.set(cacheKey, fetchPromise)
    return raceWithSignal(fetchPromise, signal)
  }

  const readRemoteSkillDetail = async ({ machineId, skillName, cwd = '', signal } = {}) => {
    const reg = ensureAttached()
    const cleanMachineId = cleanStr(machineId, 128)
    const cleanName = cleanStr(skillName, 128)
    if (!reg || !cleanMachineId || !cleanName) return null
    const machine = lookupMachine(reg, cleanMachineId)
    if (machine && !isMachineOnline(machine)) return null
    const listed = await listRemoteSkills({ machineId: cleanMachineId, cwd, signal })
    const match = listed.skills.find(s => s.name === cleanName)
    if (!match) return null
    if (typeof match.content === 'string') return match
    if (!match.path) return { ...match, content: '' }
    const workspaceRoot = normalizeCanonicalPosixRoot(match.workspaceRoot)
      || normalizeCanonicalPosixRoot(cwd)
      || normalizeCanonicalPosixRoot(machine?.homeDir ?? machine?.home ?? machine?.defaultCwd)
    try {
      const content = await readFileCompat(reg, cleanMachineId, match.path, signal, workspaceRoot)
      return { ...match, content: content ?? '' }
    } catch (err) {
      if (signal?.aborted) throw err
      logger?.warn?.(`cheat-sheet: failed to read remote skill "${cleanName}" (${cleanMachineId}): ${err?.message ?? err}`)
      return null
    }
  }

  const dispose = () => {
    disposed = true
    unsub?.()
    unsub = null
    attachedRegistry = null
    cache.clear()
    negativeCache.clear()
    inflight.clear()
  }

  return {
    listRemoteSkills,
    readRemoteSkillDetail,
    clearCache: clearMachineCache,
    dispose,
  }
}
