import { join, resolve } from 'node:path'
import { getDshHomeDir, isWithinDir, safePathSegment, writeFileAtomic } from '../../_shared/dsh-fs.js'

export {
  getDshHomeDir,
  hasNulByte,
  isWithinDir,
  safePathSegment,
  sha256,
  writeFileAtomic,
} from '../../_shared/dsh-fs.js'

export function annotationsViewDir(sessionId, dshHome = getDshHomeDir()) {
  const runRoot = join(resolve(dshHome), 'run')
  const viewDir = join(runRoot, safePathSegment(sessionId), 'view', 'annotations')
  if (!isWithinDir(runRoot, viewDir)) {
    throw new Error(`Invalid annotations view directory for session: ${sessionId}`)
  }
  return viewDir
}

export function serializeJsonl(items) {
  if (!Array.isArray(items) || items.length === 0) return ''
  return `${items.map(item => JSON.stringify(item)).join('\n')}\n`
}

export async function writeSessionProjection({ sessionId, pendingItems, allItems, updatedAt = 0 }) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!sid) return null
  const viewDir = annotationsViewDir(sid)
  const pendingPath = join(viewDir, 'pending.jsonl')
  const allPath = join(viewDir, 'all.json')
  const pendingPayload = serializeJsonl(pendingItems)
  const allPayload = `${JSON.stringify({
    version: 1,
    sessionId: sid,
    updatedAt: Number.isFinite(updatedAt) ? Math.floor(updatedAt) : 0,
    items: Array.isArray(allItems) ? allItems : [],
  }, null, 2)}\n`
  await Promise.all([
    writeFileAtomic(pendingPath, pendingPayload, { readOnly: true, skipIfUnchanged: true }),
    writeFileAtomic(allPath, allPayload, { readOnly: true, skipIfUnchanged: true }),
  ])
  return { viewDir, pendingPath, allPath }
}

export async function writeTurnBatchSnapshot({ sessionId, turn, items }) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!sid || !Array.isArray(items) || items.length === 0) return null
  const viewDir = annotationsViewDir(sid)
  const turnLabel = Number.isInteger(turn) && turn > 0 ? String(turn) : '0'
  const batchId = randomBytes(4).toString('hex')
  const batch = `turn-${turnLabel}-${batchId}`
  const path = join(viewDir, `${batch}.jsonl`)
  if (!isWithinDir(viewDir, path)) {
    throw new Error(`Invalid batch snapshot path: ${path}`)
  }
  const payload = serializeJsonl(items)
  await writeFileAtomic(path, payload, { readOnly: true })
  return { batch, path }
}
