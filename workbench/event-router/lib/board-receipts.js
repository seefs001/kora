import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getDshHomeDir, sha256, writeFileAtomic } from './dsh-fs.js'
import { isRecord } from './envelope.js'

export const RECEIPT_RESERVATION_TTL_MS = 5 * 60 * 1000
const MAX_RESERVE_ATTEMPTS = 3

const inFlight = new Map()

function orderedKeys(_key, value) {
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.keys(value).toSorted().map(key => [key, value[key]]))
}

function conflict(correlationId) {
  return {
    ok: false,
    error: 'idempotency_conflict',
    message: 'This idempotency key was already used with different arguments.',
    correlationId,
  }
}

function isUncertainWriteError(error) {
  return error?.uncertain === true
    || error?.code === 'task_write_unknown'
    || error?.code === 'dispatch_outcome_unknown'
}

async function unlinkQuietly(file) {
  try {
    await unlink(file)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

async function inspectExistingReceipt(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'missing' }
    throw error
  }
  if (!raw || !raw.trim()) return { state: 'corrupt' }
  let saved
  try {
    saved = JSON.parse(raw)
  } catch {
    return { state: 'corrupt' }
  }
  if (!isRecord(saved) || (!saved.fingerprint && !saved.reply)) {
    return { state: 'corrupt' }
  }
  let createdAt = typeof saved.createdAt === 'number' && Number.isFinite(saved.createdAt)
    ? saved.createdAt
    : null
  if (createdAt === null && saved?.reply?.ok !== true) {
    try {
      const info = await stat(file)
      createdAt = info.mtimeMs
    } catch (error) {
      if (error?.code === 'ENOENT') return { state: 'missing' }
      throw error
    }
  }
  return { state: 'valid', saved, createdAt }
}

async function reserveAndRun(dir, file, fingerprint, correlationId, execute, { pendingTtlMs, nowFn }) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  let createdAt = nowFn()
  let reserved = false

  for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt += 1) {
    createdAt = nowFn()
    try {
      await writeFile(file, JSON.stringify({ fingerprint, createdAt }), { flag: 'wx', mode: 0o600 })
      reserved = true
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const inspected = await inspectExistingReceipt(file)
      if (inspected.state === 'missing') continue
      if (inspected.state === 'corrupt') {
        await unlinkQuietly(file)
        continue
      }
      const { saved, createdAt: savedCreatedAt } = inspected
      if (saved?.reply?.ok === true) {
        if (saved.fingerprint && saved.fingerprint !== fingerprint) return conflict(correlationId)
        return saved.reply
      }
      const now = nowFn()
      const expired = typeof savedCreatedAt === 'number' && (now - savedCreatedAt >= pendingTtlMs)
      if (expired) {
        await unlinkQuietly(file)
        continue
      }
      if (saved?.fingerprint && saved.fingerprint !== fingerprint) return conflict(correlationId)
      return {
        ok: false,
        error: 'idempotency_pending',
        message: 'A previous write may have committed. Check the board before retrying.',
        correlationId,
      }
    }
  }

  if (!reserved) {
    return {
      ok: false,
      error: 'idempotency_pending',
      message: 'A previous write may have committed. Check the board before retrying.',
      correlationId,
    }
  }

  let keepReservation = false
  try {
    return await execute(async write => {
      let reply
      try {
        reply = await write()
      } catch (error) {
        if (isUncertainWriteError(error)) keepReservation = true
        throw error
      }
      if (reply?.ok) {
        keepReservation = true
        await writeFileAtomic(file, JSON.stringify({ fingerprint, createdAt, completedAt: nowFn(), reply }))
      } else if (reply?.error === 'task_write_unknown') {
        keepReservation = true
      }
      return reply
    })
  } finally {
    if (!keepReservation) await unlinkQuietly(file)
  }
}

export async function withBoardReceipt(
  {
    rootDir,
    callerSessionId,
    origin,
    deskId,
    op,
    idempotencyKey,
    target,
    params,
    correlationId,
    pendingTtlMs,
    now,
  },
  execute,
) {
  const key = sha256(JSON.stringify([rootDir, callerSessionId, origin, deskId, op, idempotencyKey]))
  const dir = join(getDshHomeDir(), 'event-router', 'receipts', key.slice(0, 2))
  const file = join(dir, `${key}.json`)
  const fingerprint = sha256(JSON.stringify({ target, params }, orderedKeys))
  const effectivePendingTtlMs = typeof pendingTtlMs === 'number' && Number.isFinite(pendingTtlMs) && pendingTtlMs > 0
    ? pendingTtlMs
    : RECEIPT_RESERVATION_TTL_MS
  const nowFn = typeof now === 'function' ? now : () => Date.now()
  const active = inFlight.get(file)
  if (active) return active.fingerprint === fingerprint ? active.promise : conflict(correlationId)
  const promise = reserveAndRun(dir, file, fingerprint, correlationId, execute, {
    pendingTtlMs: effectivePendingTtlMs,
    nowFn,
  })
  inFlight.set(file, { fingerprint, promise })
  try {
    return await promise
  } finally {
    inFlight.delete(file)
  }
}
