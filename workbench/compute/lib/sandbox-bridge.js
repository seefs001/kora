import { randomUUID } from 'node:crypto'

export const EPHEMERAL_JOIN_TOKEN_TTL_MS = 300_000
export const DEFAULT_IDLE_SLEEP_MS = 15 * 60 * 1000
export const DEFAULT_SANDBOX_TTL_MS = 30 * 60 * 1000
export const DEFAULT_JOIN_TIMEOUT_MS = 30_000
export const DEFAULT_SANDBOX_IMAGE = 'ghcr.io/deepseek-ai/dshd-lite:latest'
export const DEFAULT_SANDBOX_TAGS = ['sandbox', 'linux', 'ephemeral']
const SAFE_MACHINE_ID_RE = /^mch_[a-z0-9][a-z0-9_-]{3,63}$/
const VALID_DESTROY_REASONS = new Set([
  'manual_destroy',
  'idle_ttl',
  'session_disposed',
  'provider_failure',
  'policy_revoked',
])

export function isSafeGitRef(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false
  if (value.startsWith('-') || value.startsWith('/')) return false
  if (value.includes('../') || value.includes('\\')) return false
  if (/[\s;|&$`]/u.test(value)) return false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

function getOptionalService(ctx, key) {
  if (!ctx || typeof ctx !== 'object') return null
  if (typeof ctx.get === 'function') {
    try {
      const value = ctx.get(key)
      if (value && typeof value === 'object') return value
    } catch {}
  }
  try {
    const direct = Reflect.get(ctx, key)
    if (direct && typeof direct === 'object') return direct
  } catch {}
  return null
}

const cordisDenied = Symbol('cordisDenied')

function readServiceProbe(value, key) {
  try {
    return value[key]
  } catch {
    return cordisDenied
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

const DAEMON_REGISTRY_FN_KEYS = [
  'listMachines',
  'getMachine',
  'dispatchRpc',
  'rpc',
  'revokeMachine',
  'issuePairingToken',
  'issueEphemeralJoinToken',
  'getSandboxProvider',
  'registerSandboxProvider',
  'onMachineChange',
]

export function isSandboxProviderLike(value) {
  if (!value || typeof value !== 'object') return false
  for (const key of ['createSandbox', 'sleep', 'wake', 'destroy', 'listSandboxes']) {
    const fn = readServiceProbe(value, key)
    if (fn === cordisDenied || typeof fn !== 'function') return false
  }
  return true
}

export function isDaemonRegistryLike(value) {
  if (!value || typeof value !== 'object') return false
  const fn = firstFnProbe(value, DAEMON_REGISTRY_FN_KEYS)
  if (fn === cordisDenied) return false
  return fn === true
}

export function resolveDaemonRegistry(ctx) {
  const svc = getOptionalService(ctx, 'daemonRegistry')
  return isDaemonRegistryLike(svc) ? svc : null
}

export function resolveSandboxProvider(ctx) {
  const direct = getOptionalService(ctx, 'sandboxProvider')
  return isSandboxProviderLike(direct) ? direct : null
}

function positiveMs(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
  return fallback
}

function cleanString(value, maxLen = 256) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, maxLen)
}

function normalizeTags(input) {
  const raw = Array.isArray(input)
    ? input
    : (typeof input === 'string' ? input.split(',') : DEFAULT_SANDBOX_TAGS)
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const tag = cleanString(item, 48)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
  }
  if (!seen.has('ephemeral')) out.push('ephemeral')
  return out
}

async function signPolicyEnvelope(registry, {
  machineId,
  sessionId = 'compute-sandbox',
  grantTier = 'read_only',
  workspaceRoot,
  writePaths = [],
  allowNetwork = false,
  ttlMs = 60_000,
}) {
  if (!workspaceRoot || workspaceRoot === '/') {
    throw new Error('Concrete workspaceRoot is required to sign Execution World policy envelope.')
  }
  const signer = typeof registry?.signPolicyEnvelope === 'function'
    ? registry.signPolicyEnvelope.bind(registry)
    : (typeof registry?.issuePolicyEnvelope === 'function' ? registry.issuePolicyEnvelope.bind(registry) : null)
  if (!signer) return undefined
  return signer({
    machineId,
    sessionId,
    grantTier,
    workspaceRoot,
    writePaths,
    allowNetwork,
    nmemEnvScrub: { scrubKeys: ['NMEM_AGENT_ID'] },
    ttlMs,
    expiresAtMs: Date.now() + ttlMs,
  })
}

async function callDaemonRpc(registry, machineId, domain, method, params, options = {}) {
  if (!registry) {
    throw new Error(`DaemonRegistry is not available to invoke ${method} on ${machineId}.`)
  }
  const policyEnvelope = options.policyEnvelope
    ?? (options.workspaceRoot
      ? await signPolicyEnvelope(registry, {
          machineId,
          sessionId: options.sessionId ?? 'compute-sandbox',
          grantTier: options.grantTier ?? 'read_only',
          workspaceRoot: options.workspaceRoot,
          writePaths: options.writePaths ?? [],
          allowNetwork: options.allowNetwork ?? false,
          ttlMs: options.timeoutMs ? Math.max(60_000, options.timeoutMs + 10_000) : 60_000,
        })
      : undefined)

  if (typeof registry.invoke === 'function') {
    const raw = await registry.invoke(machineId, method, params, {
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      ...(policyEnvelope ? { policyEnvelope } : {}),
    })
    return raw && typeof raw === 'object' && 'result' in raw ? raw.result : raw
  }
  if (typeof registry.dispatchRpc === 'function') {
    const res = await registry.dispatchRpc(
      machineId,
      {
        requestId: `compute_${randomUUID()}`,
        domain,
        method,
        params,
        ...(policyEnvelope ? { policyEnvelope } : {}),
      },
      options.signal,
    )
    if (res && typeof res === 'object' && res.ok === false) {
      const msg = res.error?.message ?? `Execution World RPC ${method} failed.`
      throw Object.assign(new Error(msg), { code: res.error?.code })
    }
    return res && typeof res === 'object' && 'result' in res ? res.result : res
  }
  if (typeof registry.rpc === 'function') {
    const res = await registry.rpc(machineId, method, params, {
      ...(options.signal ? { signal: options.signal } : {}),
      ...(policyEnvelope ? { policyEnvelope } : {}),
    })
    return res && typeof res === 'object' && 'result' in res ? res.result : res
  }
  throw new Error(`DaemonRegistry exposes no RPC transport (invoke/dispatchRpc/rpc) for ${method}.`)
}

function extractPatchPayload(response) {
  const payload = response && typeof response === 'object' && 'result' in response
    ? response.result
    : response
  if (typeof payload === 'string') {
    return { patch: payload, finalHeadSha: undefined, patchArtifactUri: undefined }
  }
  if (!payload || typeof payload !== 'object') {
    return { patch: '', finalHeadSha: undefined, patchArtifactUri: undefined }
  }
  const patch = typeof payload.patch === 'string'
    ? payload.patch
    : (typeof payload.diff === 'string' ? payload.diff : '')
  const finalHeadSha = cleanString(payload.finalHeadSha ?? payload.headSha ?? payload.commitSha ?? '', 128) || undefined
  const patchArtifactUri = cleanString(payload.patchArtifactUri ?? payload.artifactUri ?? '', 512) || undefined
  return { patch, finalHeadSha, patchArtifactUri }
}

function isMachineOnline(machine) {
  if (!machine || typeof machine !== 'object') return false
  return machine.status === 'online' || machine.online === true
}

function normalizeDestroyReason(raw) {
  const cleaned = cleanString(raw ?? '', 64)
  if (VALID_DESTROY_REASONS.has(cleaned)) return cleaned
  return 'manual_destroy'
}

export function createSandboxBridge(ctx, options = {}) {
  const defaultProviderId = cleanString(options.providerId ?? '', 64)
  let disposed = false

  function currentDaemonRegistry() {
    return resolveDaemonRegistry(ctx)
  }

  function currentProvider() {
    return resolveSandboxProvider(ctx)
  }

  function resolveSandboxRecord(provider, idOrMachineId) {
    if (!provider) return null
    const key = cleanString(idOrMachineId, 200)
    if (!key) return null
    if (typeof provider.getSandbox === 'function') {
      const direct = provider.getSandbox(key)
      if (direct) return direct
    }
    const listed = typeof provider.listSandboxes === 'function' ? provider.listSandboxes() : []
    for (const rec of Array.isArray(listed) ? listed : []) {
      if (
        rec?.sandboxId === key
        || rec?.machineId === key
        || rec?.providerRef?.instanceId === key
      ) {
        return rec
      }
    }
    return null
  }

  function publicSnapshot(record) {
    if (!record) return null
    const registry = currentDaemonRegistry()
    const machine = typeof registry?.getMachine === 'function' ? registry.getMachine(record.machineId) : undefined
    const workspacePath = cleanString(record.workspacePath ?? '/workspace', 512) || '/workspace'
    const archive = record.archive ?? null
    const isOnline = isMachineOnline(machine) || record.state === 'running'
    return {
      mode: 'unified-dshd',
      id: record.sandboxId,
      sandboxId: record.sandboxId,
      state: record.state,
      ...(record.vmStatus ? { vmStatus: record.vmStatus } : {}),
      machineId: record.machineId,
      instanceId: record.providerRef?.instanceId ?? record.sandboxId,
      providerId: record.providerRef?.providerId ?? record.providerId ?? null,
      region: record.providerRef?.region ?? null,
      destroyEpoch: record.destroyEpoch,
      idleSleepMs: record.idleSleepMs,
      ttlMs: record.ttlMs,
      createdAtMs: record.createdAtMs,
      ...(record.lastActivityAtMs !== undefined ? { lastActivityAtMs: record.lastActivityAtMs } : {}),
      ...(record.sleptAtMs !== undefined ? { sleptAtMs: record.sleptAtMs } : {}),
      ...(record.expiresAtMs !== undefined ? { expiresAtMs: record.expiresAtMs } : {}),
      ...(record.destroyedAtMs !== undefined ? { destroyedAtMs: record.destroyedAtMs } : {}),
      ...((archive?.archivedAtMs ?? record.destroyedAtMs) !== undefined
        ? { archivedAtMs: archive?.archivedAtMs ?? record.destroyedAtMs }
        : {}),
      ...(archive?.patchFilePath ? { patchArtifactUri: archive.patchFilePath } : {}),
      ...(archive?.headSha ? { finalHeadSha: archive.headSha } : {}),
      ...(archive ? { archive } : {}),
      ...(record.destroyReason ? { reason: record.destroyReason } : {}),
      online: isOnline,
      machineStatus: machine?.status ?? (record.state === 'running' ? 'online' : record.state),
      tags: Array.isArray(machine?.tags) ? machine.tags : DEFAULT_SANDBOX_TAGS,
      repoPath: workspacePath,
      workspacePath,
    }
  }

  async function waitForDaemonJoin(registry, machineId, timeoutMs, signal) {
    if (!registry) return false
    if (typeof registry.getMachine === 'function' && isMachineOnline(registry.getMachine(machineId))) {
      return true
    }
    if (typeof registry.onMachineChange !== 'function' || timeoutMs <= 0) return false
    return new Promise((resolve, reject) => {
      let settled = false
      let timer = null
      let unsub = null
      const finish = (ok, err) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (typeof unsub === 'function') {
          try { unsub() } catch {}
        }
        signal?.removeEventListener?.('abort', onAbort)
        if (err) reject(err)
        else resolve(ok)
      }
      const onAbort = () => finish(false, new Error('Sandbox join wait aborted.'))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref?.()
      unsub = registry.onMachineChange(event => {
        if (event?.machine?.machineId !== machineId) return
        if (event.kind === 'revoked' || event.kind === 'archived') {
          finish(false)
          return
        }
        if (isMachineOnline(event.machine)) finish(true)
      })
    })
  }

  async function provision(specInput = {}, signal) {
    if (disposed) throw new Error('Sandbox bridge is disposed.')
    const provider = currentProvider()
    if (!provider) {
      throw new Error('Core SandboxProvider (EphemeralSandboxManager) is not mounted on this host.')
    }
    const providerId = cleanString(specInput.providerId ?? defaultProviderId, 64) || undefined
    const imageRef = cleanString(specInput.imageRef, 256)
      || cleanString(process.env.DSH_SANDBOX_IMAGE, 256)
      || DEFAULT_SANDBOX_IMAGE
    const workspacePath = cleanString(specInput.workspacePath ?? specInput.repoPath ?? specInput.cwd ?? '/workspace', 512) || '/workspace'
    const explicitMachineId = cleanString(specInput.machineId, 128)
    const machineId = explicitMachineId && SAFE_MACHINE_ID_RE.test(explicitMachineId) ? explicitMachineId : undefined
    const idleSleepMs = specInput.idleSleepMs !== undefined
      ? positiveMs(specInput.idleSleepMs, DEFAULT_IDLE_SLEEP_MS)
      : undefined
    const ttlMs = specInput.ttlMs !== undefined
      ? positiveMs(specInput.ttlMs, DEFAULT_SANDBOX_TTL_MS)
      : undefined
    const tags = specInput.tags !== undefined ? normalizeTags(specInput.tags) : undefined
    const hubUrl = cleanString(specInput.hubUrl, 512) || undefined

    const spec = {
      ...(providerId ? { providerId } : {}),
      imageRef,
      ...(machineId ? { machineId } : {}),
      workspacePath,
      ...(hubUrl ? { hubUrl } : {}),
      ...(idleSleepMs !== undefined ? { idleSleepMs } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
      ...(typeof specInput.cpuMillis === 'number' && Number.isFinite(specInput.cpuMillis) && specInput.cpuMillis > 0
        ? { cpuMillis: Math.floor(specInput.cpuMillis) }
        : {}),
      ...(typeof specInput.memoryMiB === 'number' && Number.isFinite(specInput.memoryMiB) && specInput.memoryMiB > 0
        ? { memoryMiB: Math.floor(specInput.memoryMiB) }
        : {}),
      ...(tags ? { tags } : {}),
      ...(specInput.labels && typeof specInput.labels === 'object' ? { labels: specInput.labels } : {}),
      ...(specInput.permissionCeiling ? { permissionCeiling: specInput.permissionCeiling } : {}),
    }

    let record = await provider.createSandbox(spec)

    if (specInput.waitForJoin === true) {
      const registry = currentDaemonRegistry()
      const joined = await waitForDaemonJoin(
        registry,
        record.machineId,
        positiveMs(specInput.joinTimeoutMs, DEFAULT_JOIN_TIMEOUT_MS),
        signal,
      )
      if (joined) {
        if (typeof provider.markRunning === 'function' && record.state === 'provisioning') {
          try {
            record = provider.markRunning(record.sandboxId, record.destroyEpoch)
          } catch {}
        }
        record = resolveSandboxRecord(provider, record.sandboxId) ?? record
      }
    }

    return publicSnapshot(record)
  }

  async function idleSleep(idOrMachineId) {
    const provider = currentProvider()
    if (!provider) throw new Error('Core SandboxProvider is not mounted on this host.')
    const record = resolveSandboxRecord(provider, idOrMachineId)
    if (!record) throw new Error(`Unknown ephemeral sandbox: ${idOrMachineId}`)
    const slept = await provider.sleep(record.sandboxId)
    return publicSnapshot(slept)
  }

  async function resume(idOrMachineId) {
    const provider = currentProvider()
    if (!provider) throw new Error('Core SandboxProvider is not mounted on this host.')
    const record = resolveSandboxRecord(provider, idOrMachineId)
    if (!record) throw new Error(`Unknown ephemeral sandbox: ${idOrMachineId}`)
    const woken = await provider.wake(record.sandboxId)
    return publicSnapshot(woken)
  }

  async function exportPatchArchive(idOrMachineId, archiveOpts = {}, signal) {
    const provider = currentProvider()
    const record = resolveSandboxRecord(provider, idOrMachineId)
    const machineId = record?.machineId ?? cleanString(idOrMachineId, 128)
    if (!machineId || !SAFE_MACHINE_ID_RE.test(machineId)) {
      throw new Error('Valid machineId or sandboxId is required for patch archive export.')
    }
    const registry = currentDaemonRegistry()
    const repoPath = cleanString(archiveOpts.repoPath ?? record?.workspacePath ?? '/workspace', 512) || '/workspace'
    if (repoPath === '/') {
      throw new Error('Concrete repoPath is required for patch archive export.')
    }
    const rawBaseRef = archiveOpts.baseRef === undefined || archiveOpts.baseRef === null
      ? ''
      : (typeof archiveOpts.baseRef === 'string' ? archiveOpts.baseRef.trim() : null)
    if (rawBaseRef === null || (rawBaseRef && !isSafeGitRef(rawBaseRef))) {
      throw new Error('Invalid baseRef for patch archive export.')
    }
    const baseRef = rawBaseRef || undefined
    const params = {
      repoPath,
      ...(baseRef ? { baseRef } : {}),
      priority: 'background',
    }

    // Fail-closed: archive export errors MUST propagate (never silently swallowed).
    const response = await callDaemonRpc(registry, machineId, 'git', 'git.patchExport', params, {
      signal,
      workspaceRoot: repoPath,
      grantTier: 'read_only',
      writePaths: [],
      allowNetwork: false,
    })

    const extracted = extractPatchPayload(response)
    const destroyEpoch = record?.destroyEpoch ?? 1
    let patchArtifactUri = extracted.patchArtifactUri
    const dshFs = getOptionalService(ctx, 'dshFs')
    if (!patchArtifactUri && extracted.patch && archiveOpts.persistToDshFs !== false && typeof dshFs?.commitWrite === 'function') {
      const candidateUri = `dshfs://fs/compute/archives/${machineId}-e${destroyEpoch}.patch`
      try {
        await dshFs.commitWrite(candidateUri, extracted.patch)
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        throw new Error(`ArchiveBeforeDestroy barrier failed: could not persist patch archive to ${candidateUri}: ${msg}`)
      }
      patchArtifactUri = candidateUri
    }

    return {
      ok: true,
      ...(record?.sandboxId ? { sandboxId: record.sandboxId } : {}),
      machineId,
      instanceId: record?.providerRef?.instanceId ?? record?.sandboxId ?? null,
      destroyEpoch,
      patch: extracted.patch,
      bytes: Buffer.byteLength(extracted.patch, 'utf8'),
      ...(extracted.finalHeadSha ? { finalHeadSha: extracted.finalHeadSha } : {}),
      ...(patchArtifactUri ? { patchArtifactUri } : {}),
    }
  }

  async function destroy(idOrMachineId, destroyOpts = {}, signal) {
    const provider = currentProvider()
    if (!provider) throw new Error('Core SandboxProvider is not mounted on this host.')
    const key = cleanString(idOrMachineId, 200)
    if (!key) throw new Error('Sandbox identifier is required.')

    const record = resolveSandboxRecord(provider, key)
    if (!record) {
      const registry = currentDaemonRegistry()
      const machine = typeof registry?.getMachine === 'function' ? registry.getMachine(key) : null
      if (machine && machine.lifecycle !== 'ephemeral') {
        throw new Error(`Refusing to destroy non-ephemeral machine "${key}".`)
      }
      throw new Error(`Unknown ephemeral sandbox: ${key}`)
    }

    if (record.state === 'destroyed') {
      return {
        destroyed: record.providerRef?.instanceId ?? record.sandboxId,
        alreadyArchived: true,
        ...publicSnapshot(record),
      }
    }

    const reason = normalizeDestroyReason(destroyOpts.reason)
    const registry = currentDaemonRegistry()
    const machine = typeof registry?.getMachine === 'function' ? registry.getMachine(record.machineId) : undefined
    const dshFs = getOptionalService(ctx, 'dshFs')
    const hasExplicitArchiveOpts = Boolean(destroyOpts.baseRef || destroyOpts.repoPath)
    const shouldPreExportToDshFs = destroyOpts.skipArchive !== true
      && (hasExplicitArchiveOpts || (isMachineOnline(machine) && destroyOpts.persistToDshFs !== false && typeof dshFs?.commitWrite === 'function'))

    // Enforce ArchiveBeforeDestroy barrier: any archive export or DSH-FS persist failure
    // aborts teardown immediately and never proceeds to provider.destroy().
    let preArchive = null
    if (shouldPreExportToDshFs) {
      preArchive = await exportPatchArchive(
        record.sandboxId,
        {
          repoPath: destroyOpts.repoPath ?? record.workspacePath,
          baseRef: destroyOpts.baseRef,
          persistToDshFs: destroyOpts.persistToDshFs,
        },
        signal,
      )
    }

    // Delegate atomic ArchiveBeforeDestroy + lease/machine revocation + provider teardown
    // directly to core EphemeralSandboxManager (`ctx.sandboxProvider.destroy`).
    const destroyedRecord = await provider.destroy(record.sandboxId, reason)
    const archive = preArchive ?? destroyedRecord.archive ?? null

    return {
      destroyed: destroyedRecord.providerRef?.instanceId ?? destroyedRecord.sandboxId,
      ...publicSnapshot(destroyedRecord),
      ...(archive ? { archive } : {}),
    }
  }

  async function sweepExpired(nowMs = Date.now()) {
    if (disposed) return []
    const provider = currentProvider()
    if (typeof provider?.manager?.checkIdleAndTtl === 'function') {
      return provider.manager.checkIdleAndTtl(nowMs)
    }
    return []
  }

  async function inspect(idOrMachineId) {
    const provider = currentProvider()
    if (!provider) throw new Error('Core SandboxProvider is not mounted on this host.')
    const record = resolveSandboxRecord(provider, idOrMachineId)
    if (!record) throw new Error(`Unknown ephemeral sandbox: ${idOrMachineId}`)
    let providerState = null
    if (typeof provider.inspect === 'function' && record.providerRef) {
      providerState = await provider.inspect(record.providerRef)
    }
    return {
      ...publicSnapshot(record),
      ...(providerState ? { providerState } : {}),
    }
  }

  function touch(idOrMachineId) {
    const provider = currentProvider()
    const record = resolveSandboxRecord(provider, idOrMachineId)
    if (!record || record.state === 'archiving' || record.state === 'destroyed') return
    if (typeof provider?.recordActivity === 'function') {
      try {
        provider.recordActivity(record.sandboxId)
      } catch {}
    }
  }

  function createRemote(idOrMachineId, remoteOpts = {}) {
    const provider = currentProvider()
    const record = resolveSandboxRecord(provider, idOrMachineId)
    const machineId = record?.machineId ?? cleanString(idOrMachineId, 128)
    const sandboxId = record?.sandboxId ?? machineId
    const workspaceRoot = cleanString(remoteOpts.workspaceRoot ?? record?.workspacePath ?? '/workspace', 512) || '/workspace'
    const sessionId = cleanString(remoteOpts.sessionId ?? 'compute-sandbox', 128) || 'compute-sandbox'

    const invoke = async (domain, method, params, opts = {}) => {
      const registry = currentDaemonRegistry()
      touch(sandboxId)
      return callDaemonRpc(registry, machineId, domain, method, params, {
        sessionId,
        workspaceRoot,
        ...opts,
      })
    }

    return {
      redact: value => (typeof value === 'string' ? value : ''),
      async ls(path) {
        const res = await invoke('fs', 'fs.listDir', { path }, {
          grantTier: 'read_only',
          writePaths: [],
          allowNetwork: false,
        })
        const rawEntries = Array.isArray(res?.entries) ? res.entries : (Array.isArray(res) ? res : [])
        const sorted = [...rawEntries].sort((a, b) => {
          const aDir = (a?.kind ?? a?.type) === 'directory' ? 0 : 1
          const bDir = (b?.kind ?? b?.type) === 'directory' ? 0 : 1
          if (aDir !== bDir) return aDir - bDir
          return String(a?.name ?? '').localeCompare(String(b?.name ?? ''))
        })
        return {
          entries: sorted.slice(0, 200).map(row => ({
            name: String(row?.name ?? ''),
            type: row?.kind ?? row?.type ?? 'file',
            size: typeof row?.sizeBytes === 'number' ? row.sizeBytes : (typeof row?.size === 'number' ? row.size : 0),
          })),
          truncated: sorted.length > 200,
        }
      },
      async read(path, opts = {}) {
        const maxBytes = Number.isInteger(opts?.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : 65536
        const res = await invoke('fs', 'fs.readFile', { path, maxBytes }, {
          grantTier: 'read_only',
          writePaths: [],
          allowNetwork: false,
        })
        if (typeof res === 'string') {
          return { text: res, bytes: Buffer.byteLength(res, 'utf8'), truncated: false, binary: false, redacted: false, redactionCount: 0 }
        }
        const text = typeof res?.content === 'string'
          ? res.content
          : (typeof res?.text === 'string' ? res.text : '')
        const bytes = typeof res?.sizeBytes === 'number'
          ? res.sizeBytes
          : (typeof res?.bytes === 'number' ? res.bytes : Buffer.byteLength(text, 'utf8'))
        const binary = Boolean(res?.binary || res?.isBinary)
        const truncated = Boolean(res?.truncated) || bytes > maxBytes
        return { text, bytes, truncated, binary, redacted: false, redactionCount: 0 }
      },
      async write(path, content) {
        await invoke('fs', 'fs.writeFile', { path, content }, {
          grantTier: 'workspace_write',
          writePaths: [workspaceRoot],
          allowNetwork: false,
        })
      },
      async mkdir(path) {
        await invoke('fs', 'fs.mkdir', { path, recursive: true }, {
          grantTier: 'workspace_write',
          writePaths: [workspaceRoot],
          allowNetwork: false,
        })
      },
      async exec(command, timeout = 60_000) {
        const res = await invoke('subprocess', 'subprocess.exec', {
          command: '/bin/sh',
          args: ['-lc', command],
          cwd: workspaceRoot,
          timeoutMs: timeout,
        }, {
          grantTier: 'workspace_write',
          writePaths: [workspaceRoot],
          allowNetwork: true,
          timeoutMs: timeout,
        })
        return {
          stdout: typeof res?.stdout === 'string' ? res.stdout : '',
          stderr: typeof res?.stderr === 'string' ? res.stderr : '',
          exitCode: typeof res?.exitCode === 'number' ? res.exitCode : (res?.exitCode === null ? 1 : 0),
        }
      },
      async start(command) {
        const res = await invoke('jobs', 'jobs.start', {
          command: '/bin/sh',
          args: ['-lc', command],
          cwd: workspaceRoot,
        }, {
          grantTier: 'workspace_write',
          writePaths: [workspaceRoot],
          allowNetwork: true,
        })
        const jobId = cleanString(res?.jobId ?? res?.id ?? '', 128)
        if (!jobId) throw new Error('Remote daemon did not return a jobId from jobs.start.')
        return jobId
      },
      async process(jobId, stop) {
        if (stop) {
          await invoke('jobs', 'jobs.kill', { jobId }, {
            grantTier: 'workspace_write',
            writePaths: [workspaceRoot],
            allowNetwork: false,
          }).catch(() => {})
        }
        const listed = await invoke('jobs', 'jobs.list', {}, {
          grantTier: 'read_only',
          writePaths: [],
          allowNetwork: false,
        })
        const jobs = Array.isArray(listed?.jobs) ? listed.jobs : (Array.isArray(listed) ? listed : [])
        const found = jobs.find(j => j?.jobId === jobId || j?.id === jobId)
        return {
          status: found?.status ?? (stop ? 'stopped' : 'unknown'),
          exitCode: found?.exitCode ?? null,
          stopRequested: Boolean(stop),
        }
      },
    }
  }

  function list(filter) {
    const provider = currentProvider()
    const items = []
    const seenMachines = new Set()
    const managed = typeof provider?.listSandboxes === 'function' ? provider.listSandboxes(filter) : []
    for (const record of Array.isArray(managed) ? managed : []) {
      seenMachines.add(record.machineId)
      items.push(publicSnapshot(record))
    }
    const registry = currentDaemonRegistry()
    if (typeof registry?.listMachines === 'function') {
      const remoteMachines = registry.listMachines({ tag: 'ephemeral' }) ?? []
      for (const machine of remoteMachines) {
        if (!machine?.machineId || seenMachines.has(machine.machineId)) continue
        items.push({
          mode: 'unified-dshd',
          id: machine.machineId,
          sandboxId: machine.machineId,
          state: isMachineOnline(machine) ? 'running' : (machine.status ?? 'offline'),
          machineId: machine.machineId,
          instanceId: machine.machineId,
          providerId: 'dshd',
          destroyEpoch: machine.destroyEpoch ?? 1,
          online: isMachineOnline(machine),
          machineStatus: machine.status ?? 'unknown',
          tags: Array.isArray(machine.tags) ? machine.tags : ['ephemeral'],
          repoPath: '/workspace',
          workspacePath: '/workspace',
        })
      }
    }
    return items
  }

  function isAvailable() {
    return Boolean(currentProvider())
  }

  function getStatus() {
    const registry = currentDaemonRegistry()
    const provider = currentProvider()
    const all = typeof provider?.listSandboxes === 'function' ? provider.listSandboxes() : []
    const active = typeof provider?.listSandboxes === 'function' ? provider.listSandboxes({ activeOnly: true }) : []
    return {
      available: Boolean(provider),
      hasSandboxProvider: Boolean(provider),
      hasDaemonRegistry: Boolean(registry),
      providerId: provider?.providerId ?? null,
      supportsPauseResume: Boolean(provider?.supportsPauseResume),
      activeCount: Array.isArray(active) ? active.length : 0,
      totalTracked: Array.isArray(all) ? all.length : 0,
    }
  }

  return {
    isAvailable,
    getStatus,
    has: idOrMachineId => Boolean(resolveSandboxRecord(currentProvider(), idOrMachineId)),
    get: idOrMachineId => publicSnapshot(resolveSandboxRecord(currentProvider(), idOrMachineId)),
    list,
    provision,
    idleSleep,
    resume,
    exportPatchArchive,
    destroy,
    inspect,
    touch,
    sweepExpired,
    createRemote,
    dispose() {
      disposed = true
    },
  }
}
