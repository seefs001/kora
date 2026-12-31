import { chmod, mkdir, unlink } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  getDshHomeDir,
  hasNulByte,
  isWithinDir,
  resolveMainRepoRoot,
  safePathSegment,
  writeFileAtomic,
} from '../../_shared/dsh-fs.js'

export * from '../../_shared/dsh-fs.js'

const MAX_TRACE_EVENTS = 200
const MAX_TRACE_BYTES = 256 * 1024
const MAX_TRACE_LINE_BYTES = 8 * 1024
const NUMBER_RE = /^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/

export function isDshFsDiskEnabled() {
  const custom = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  if (custom) return true
  return !process.env.NODE_TEST_CONTEXT
}

export async function removeFileSafe(targetPath) {
  if (hasNulByte(targetPath) || !targetPath) return
  const abs = resolve(targetPath)
  if (process.platform === 'win32') {
    await chmod(abs, 0o644).catch(() => {})
  }
  await unlink(abs).catch(() => {})
}

export async function ensureDshFsDirectories({ sessionId, rootSessionId, parentSessionId, cwd, mainRepoRoot, forceDisk = false } = {}) {
  if (!forceDisk && !isDshFsDiskEnabled()) return []
  const dshHome = getDshHomeDir()
  const resolvedProject = mainRepoRoot || (typeof cwd === 'string' && isAbsolute(cwd) ? await resolveMainRepoRoot(cwd) : '')
  const candidates = [
    join(dshHome, 'fs'),
    join(dshHome, 'ro'),
    ...(resolvedProject && isAbsolute(resolvedProject) ? [join(resolvedProject, '.dsh')] : []),
    ...(typeof sessionId === 'string' && sessionId ? [join(dshHome, 'run', safePathSegment(sessionId))] : []),
    ...(typeof rootSessionId === 'string' && rootSessionId && rootSessionId !== sessionId
      ? [join(dshHome, 'run', safePathSegment(rootSessionId))]
      : []),
    ...(typeof parentSessionId === 'string' && parentSessionId && parentSessionId !== sessionId && parentSessionId !== rootSessionId
      ? [join(dshHome, 'run', safePathSegment(parentSessionId))]
      : []),
  ]
  const ensured = []
  const seen = new Set()
  for (const dir of candidates) {
    const abs = resolve(dir)
    if (seen.has(abs)) continue
    seen.add(abs)
    try {
      await mkdir(abs, { recursive: true })
      ensured.push(abs)
    } catch {}
  }
  return ensured
}
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasControlChar(str, allowTabNewline = false) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if (allowTabNewline && (code === 9 || code === 10)) continue
    if (code < 32 || code === 127) return true
  }
  return false
}

function needsYamlQuotes(str) {
  if (str === '') return true
  if (/^\s|\s$/.test(str)) return true
  if (/^(?:null|Null|NULL|~|true|True|TRUE|false|False|FALSE|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF)$/.test(str)) return true
  if (NUMBER_RE.test(str)) return true
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(str)) return true
  if (/[:]\s|:$|\s#/.test(str)) return true
  if (hasControlChar(str, false)) return true
  return false
}

function formatYamlScalar(value, indent) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  const str = String(value)
  if (str.includes('\n') && !hasControlChar(str, true)) {
    const pad = ' '.repeat(indent + 2)
    const chomp = str.endsWith('\n') ? '' : '-'
    const body = str.replace(/\n$/, '').split('\n').map(l => (l === '' ? '' : `${pad}${l}`)).join('\n')
    return `|${chomp}\n${body}`
  }
  return needsYamlQuotes(str) ? JSON.stringify(str) : str
}

function formatYamlKey(key) {
  return /^[a-zA-Z0-9_.-]+$/.test(key) ? key : JSON.stringify(key)
}

function formatYamlValue(value, indent) {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const pad = ' '.repeat(indent)
    return value.map(item => {
      if (isRecord(item)) {
        const entries = Object.entries(item).filter(([, v]) => v !== undefined)
        if (entries.length === 0) return `${pad}- {}`
        return entries.map(([k, v], idx) => {
          const prefix = idx === 0 ? `${pad}- ` : `${pad}  `
          const keyPart = formatYamlKey(k)
          if (Array.isArray(v)) {
            if (v.length === 0) return `${prefix}${keyPart}: []`
            return `${prefix}${keyPart}:\n${formatYamlValue(v, indent + 4)}`
          }
          if (isRecord(v)) {
            const subEntries = Object.entries(v).filter(([, sv]) => sv !== undefined)
            if (subEntries.length === 0) return `${prefix}${keyPart}: {}`
            return `${prefix}${keyPart}:\n${formatYamlValue(v, indent + 4)}`
          }
          return `${prefix}${keyPart}: ${formatYamlScalar(v, indent + 2)}`
        }).join('\n')
      }
      if (Array.isArray(item)) {
        if (item.length === 0) return `${pad}- []`
        return `${pad}-\n${formatYamlValue(item, indent + 2)}`
      }
      return `${pad}- ${formatYamlScalar(item, indent)}`
    }).join('\n')
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (entries.length === 0) return '{}'
    const pad = ' '.repeat(indent)
    return entries.map(([k, v]) => {
      const keyPart = formatYamlKey(k)
      if (Array.isArray(v)) {
        if (v.length === 0) return `${pad}${keyPart}: []`
        return `${pad}${keyPart}:\n${formatYamlValue(v, indent + 2)}`
      }
      if (isRecord(v)) {
        const subEntries = Object.entries(v).filter(([, sv]) => sv !== undefined)
        if (subEntries.length === 0) return `${pad}${keyPart}: {}`
        return `${pad}${keyPart}:\n${formatYamlValue(v, indent + 2)}`
      }
      return `${pad}${keyPart}: ${formatYamlScalar(v, indent)}`
    }).join('\n')
  }
  return formatYamlScalar(value, indent)
}

export function stringifyYaml(value) {
  return `${formatYamlValue(value, 0)}\n`
}

export function acpRoDir(dshHome = getDshHomeDir()) {
  return join(resolve(dshHome), 'ro', 'acp')
}

function summarizeAdvertised(advertised) {
  if (!isRecord(advertised)) return undefined
  const out = {}
  if (typeof advertised.at === 'string' && advertised.at) out.at = advertised.at
  if (Array.isArray(advertised.inputModalities) && advertised.inputModalities.length) {
    out.inputModalities = advertised.inputModalities.filter(item => typeof item === 'string')
  }
  if (isRecord(advertised.meta)) {
    const meta = {}
    for (const key of [
      'agentLabel',
      'steering',
      'promptQueueing',
      'systemPromptAppend',
      'piRpc',
      'additionalDirectories',
      'embeddedContext',
      'grokBuild',
      'xaiFork',
      'authLogout',
    ]) {
      if (advertised.meta[key] !== undefined) meta[key] = advertised.meta[key]
    }
    if (isRecord(advertised.meta.tier) && typeof advertised.meta.tier.name === 'string') {
      meta.tier = {
        name: advertised.meta.tier.name,
        ...(typeof advertised.meta.tier.id === 'string' ? { id: advertised.meta.tier.id } : {}),
      }
    }
    if (Object.keys(meta).length) out.meta = meta
  }
  if (isRecord(advertised.modes)) {
    const modes = {}
    if (typeof advertised.modes.configId === 'string') modes.configId = advertised.modes.configId
    if (typeof advertised.modes.currentModeId === 'string') modes.currentModeId = advertised.modes.currentModeId
    if (Array.isArray(advertised.modes.options)) {
      modes.options = advertised.modes.options
        .filter(item => item && typeof item.value === 'string')
        .map(item => ({
          value: item.value,
          ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
        }))
    }
    if (Object.keys(modes).length) out.modes = modes
  }
  if (Array.isArray(advertised.models)) {
    out.models = advertised.models
      .filter(item => item && typeof item.id === 'string')
      .map(item => ({
        id: item.id,
        ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
        ...(Number.isFinite(item.contextWindow) && item.contextWindow > 0 ? { contextWindow: item.contextWindow } : {}),
        ...(Array.isArray(item.efforts) && item.efforts.length
          ? { efforts: item.efforts.map(e => (typeof e === 'string' ? e : e?.value)).filter(Boolean) }
          : {}),
      }))
  }
  return Object.keys(out).length ? out : undefined
}

export function serializeProviderYaml(provider) {
  const advertised = summarizeAdvertised(provider?.advertised)
  const doc = {
    id: String(provider?.id ?? ''),
    label: String(provider?.label ?? ''),
    command: String(provider?.command ?? ''),
    args: Array.isArray(provider?.args) ? provider.args.map(arg => String(arg)) : [],
    models: Array.isArray(provider?.models)
      ? provider.models
        .filter(item => item && typeof item.id === 'string')
        .map(item => ({ id: item.id, name: typeof item.name === 'string' && item.name ? item.name : item.id }))
      : [],
    ...(Array.isArray(provider?.hiddenModels) && provider.hiddenModels.length ? { hiddenModels: provider.hiddenModels } : {}),
    ...(isRecord(provider?.legacyModes) && Object.keys(provider.legacyModes).length ? { legacyModes: provider.legacyModes } : {}),
    ...(isRecord(provider?.contextPolicy) && Object.keys(provider.contextPolicy).length ? { contextPolicy: provider.contextPolicy } : {}),
    ...(Array.isArray(provider?.additionalDirectories) && provider.additionalDirectories.length
      ? { additionalDirectories: provider.additionalDirectories }
      : {}),
    ...(Array.isArray(provider?.excludedMcpServers) && provider.excludedMcpServers.length
      ? { excludedMcpServers: provider.excludedMcpServers }
      : {}),
    ...(typeof provider?.systemPromptAppend === 'string' && provider.systemPromptAppend
      ? { systemPromptAppend: provider.systemPromptAppend }
      : {}),
    ...(isRecord(provider?.defaults) && Object.keys(provider.defaults).length ? { defaults: provider.defaults } : {}),
    ...(advertised ? { advertised } : {}),
  }
  return stringifyYaml(doc)
}

export async function writeProviderProjection(provider, dshHome = getDshHomeDir()) {
  if (!provider || typeof provider.id !== 'string' || !provider.id) return false
  const dir = join(acpRoDir(dshHome), 'providers')
  const target = join(dir, `${safePathSegment(provider.id)}.yaml`)
  if (!isWithinDir(dir, target)) return false
  return writeFileAtomic(target, serializeProviderYaml(provider), { readOnly: true, skipIfUnchanged: true })
}

export async function removeProviderProjection(providerId, dshHome = getDshHomeDir()) {
  if (typeof providerId !== 'string' || !providerId) return
  const dir = join(acpRoDir(dshHome), 'providers')
  const target = join(dir, `${safePathSegment(providerId)}.yaml`)
  if (!isWithinDir(dir, target)) return
  await removeFileSafe(target)
}

export async function writeTemplatesProjection(templates, dshHome = getDshHomeDir()) {
  const target = join(acpRoDir(dshHome), 'templates.json')
  const payload = `${JSON.stringify({ version: 1, templates: Array.isArray(templates) ? templates : [] }, null, 2)}\n`
  return writeFileAtomic(target, payload, { readOnly: true, skipIfUnchanged: true })
}

export async function writeUsageProjection(providers, updatedAt = new Date().toISOString(), dshHome = getDshHomeDir()) {
  const byId = {}
  const sorted = (Array.isArray(providers) ? providers : [])
    .filter(item => item && typeof item.id === 'string' && item.subscription)
    .toSorted((a, b) => a.id.localeCompare(b.id))
  for (const provider of sorted) {
    byId[provider.id] = provider.subscription
  }
  const target = join(acpRoDir(dshHome), 'usage.json')
  const payload = `${JSON.stringify({ version: 1, updatedAt, providers: byId }, null, 2)}\n`
  return writeFileAtomic(target, payload, { readOnly: true, skipIfUnchanged: true })
}

export function agentsViewDir(rootSessionId, dshHome = getDshHomeDir()) {
  const runRoot = join(resolve(dshHome), 'run')
  const dir = join(runRoot, safePathSegment(rootSessionId), 'view', 'agents')
  if (!isWithinDir(runRoot, dir)) {
    throw new Error(`Invalid agents view directory for session: ${rootSessionId}`)
  }
  return dir
}

export function formatAgentResultMarkdown(status, replies) {
  const lines = [
    `# ${status.name}`,
    '',
    `- sessionId: ${status.sessionId}`,
    `- status: ${status.status}`,
    `- provider: ${status.provider ?? 'unknown'}`,
    `- model: ${status.model ?? 'default'}`,
    `- cwd: ${status.cwd ?? 'none'}`,
    `- pendingInteractions: ${status.pendingInteractions ?? 0}`,
    '',
  ]
  if (!Array.isArray(replies) || replies.length === 0) {
    lines.push('_No assistant replies yet._', '')
    return lines.join('\n')
  }
  for (const reply of replies) {
    const turnLabel = Number.isInteger(reply?.turn) ? `Turn ${reply.turn}` : 'Reply'
    lines.push(`## ${turnLabel}`, '', typeof reply?.text === 'string' ? reply.text : '', '')
  }
  return lines.join('\n')
}

function compactTraceEvent(event) {
  const raw = JSON.stringify(event)
  if (Buffer.byteLength(raw, 'utf8') <= MAX_TRACE_LINE_BYTES) return raw
  const update = event?.data?.params?.update
  const summary = {
    seq: event?.seq ?? null,
    at: event?.at ?? null,
    type: event?.type ?? 'unknown',
    ...(event?.data?.turnId ? { turnId: event.data.turnId } : {}),
    ...(event?.data?.method ? { method: event.data.method } : {}),
    ...(update?.sessionUpdate ? { sessionUpdate: update.sessionUpdate } : {}),
    ...(update?.toolCallId ? { toolCallId: update.toolCallId } : {}),
    ...(update?.status ? { status: update.status } : {}),
    truncated: true,
    originalBytes: Buffer.byteLength(raw, 'utf8'),
  }
  return JSON.stringify(summary)
}

export function serializeBoundedTraceJsonl(events, maxEvents = MAX_TRACE_EVENTS, maxBytes = MAX_TRACE_BYTES) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const slice = events.slice(-maxEvents)
  const kept = []
  let totalBytes = 0
  for (let i = slice.length - 1; i >= 0; i -= 1) {
    const line = compactTraceEvent(slice[i])
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1
    if (kept.length > 0 && totalBytes + lineBytes > maxBytes) break
    if (kept.length === 0 && lineBytes > maxBytes) {
      kept.push(line)
      break
    }
    kept.push(line)
    totalBytes += lineBytes
  }
  kept.reverse()
  return kept.length > 0 ? `${kept.join('\n')}\n` : ''
}

export async function writeAgentTreeProjection({ rootSessionId, tree, agentSnapshots, dshHome = getDshHomeDir() }) {
  if (typeof rootSessionId !== 'string' || !rootSessionId) return
  const baseDir = agentsViewDir(rootSessionId, dshHome)
  const tasks = []
  if (tree) {
    const treePath = join(baseDir, 'tree.json')
    if (isWithinDir(baseDir, treePath)) {
      tasks.push(writeFileAtomic(treePath, `${JSON.stringify(tree, null, 2)}\n`, {
        readOnly: true,
        skipIfUnchanged: true,
      }))
    }
  }
  for (const snapshot of Array.isArray(agentSnapshots) ? agentSnapshots : []) {
    if (!snapshot?.status?.name) continue
    const dirName = safePathSegment(snapshot.status.name)
    const agentDir = join(baseDir, dirName)
    if (!isWithinDir(baseDir, agentDir)) continue
    const statusPath = join(agentDir, 'status.json')
    const resultPath = join(agentDir, 'result.md')
    tasks.push(writeFileAtomic(statusPath, `${JSON.stringify(snapshot.status, null, 2)}\n`, {
      readOnly: true,
      skipIfUnchanged: true,
    }))
    tasks.push(writeFileAtomic(resultPath, formatAgentResultMarkdown(snapshot.status, snapshot.replies), {
      readOnly: true,
      skipIfUnchanged: true,
    }))
    if (typeof snapshot.traceText === 'string') {
      const tracePath = join(agentDir, 'trace.jsonl')
      tasks.push(writeFileAtomic(tracePath, snapshot.traceText, {
        readOnly: true,
        skipIfUnchanged: true,
      }))
    }
  }
  await Promise.allSettled(tasks)
}
