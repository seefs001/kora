import { randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve as resolvePath, sep } from 'node:path'
import {
  annotationsViewDir,
  getDshHomeDir,
  safePathSegment,
  writeSessionProjection,
  writeTurnBatchSnapshot,
} from './dsh-fs.js'
import {
  DOMAIN_SPEC,
  INLINE_THRESHOLD_BYTES,
  MAX_PER_SESSION,
  OpError,
  applyReceipt,
  applyOp,
  compactMessageText,
  digestMessageText,
  formatAnnotationsContext,
  formatAnnotationsPointer,
  getSessionItems,
  markConsumed,
  pendingDraftItems,
  validSessionId,
} from './state.js'

export const name = 'annotations'
export const inject = ['storageDomain', 'webServer', 'connection']

export const STATE_PATH = '/annotations/state'
export const OP_PATH = '/annotations/op'
export const SOURCE_KIND = 'annotations'

const MAX_BODY_BYTES = 128 * 1024
const MAX_STALE_CHECK_BYTES = 512 * 1024
const MAX_UNDO_BATCHES = 32
const UNDO_TTL_MS = 60_000

function withPreview(result) {
  const pending = result.items.filter(item => item.status === 'draft' && item.enabled)
  const included = formatAnnotationsContext(pending)?.annotationIds ?? []
  return { ...result, included }
}

const SURFACE_EVENT_TYPES = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
])

function blocksText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n\n')
}

function stripMarkdownForCompare(text) {
  return String(text ?? '')
    .replace(/```[^\n]*\n([\s\S]*?)```/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gmu, '')
    .replace(/^\s{0,3}>\s?/gmu, '')
    .replace(/^\s{0,3}(?:[-*+]|\d+\.)\s+/gmu, '')
    .replace(/(\*\*|__|~~|\*|_)/gu, '')
}

function buildMessageSurfaceIndex(events, liveSurfaceNodes) {
  if (!Array.isArray(events) || events.length === 0) return null
  const surface = []
  const byMessageId = new Map()
  const bySeq = new Map()

  for (const event of events) {
    if (!event || !SURFACE_EVENT_TYPES.has(event.type)) continue
    const op = event.surfaceOp
    if (op === 'append') {
      surface.push(event.seq)
      if (event.type === 'user/message' && event.data?.source?.kind === 'user' && typeof event.data.id === 'string') {
        const text = blocksText(event.data.content)
        const entry = {
          messageId: event.data.id,
          speaker: 'user',
          originalSeq: event.seq,
          currentSeq: event.seq,
          compactText: compactMessageText(text),
          plainCompactText: compactMessageText(text),
          textDigest: digestMessageText(text),
          inSurface: true,
        }
        byMessageId.set(entry.messageId, entry)
        bySeq.set(event.seq, entry)
      } else if (event.type === 'assistant/message' && typeof event.data?.message?.id === 'string') {
        const text = blocksText(event.data.message.content)
        const plain = stripMarkdownForCompare(text)
        const entry = {
          messageId: event.data.message.id,
          speaker: 'assistant',
          originalSeq: event.seq,
          currentSeq: event.seq,
          compactText: compactMessageText(text),
          plainCompactText: compactMessageText(plain),
          textDigest: digestMessageText(text),
          inSurface: true,
        }
        byMessageId.set(entry.messageId, entry)
        bySeq.set(event.seq, entry)
      }
    } else if (op && typeof op === 'object' && op.op === 'replace') {
      const startIdx = surface.indexOf(op.startSeq)
      const endIdx = surface.indexOf(op.endSeq)
      const shadowed = startIdx >= 0 && endIdx >= startIdx
        ? surface.slice(startIdx, endIdx + 1)
        : (Array.isArray(event.sourceEventSeqs) ? event.sourceEventSeqs : [])
      if (startIdx >= 0 && endIdx >= startIdx) {
        surface.splice(startIdx, endIdx - startIdx + 1, event.seq)
      }
      const isUserRevision = event.type === 'user/message'
        && event.data?.source?.kind === 'user'
        && typeof event.data.id === 'string'
      for (const seq of shadowed) {
        const existing = bySeq.get(seq)
        if (!existing) continue
        if (isUserRevision && seq === op.startSeq && existing.messageId === event.data.id) {
          const nextText = blocksText(event.data.content)
          const updated = {
            ...existing,
            currentSeq: event.seq,
            compactText: compactMessageText(nextText),
            plainCompactText: compactMessageText(nextText),
            textDigest: digestMessageText(nextText),
            inSurface: true,
          }
          byMessageId.set(updated.messageId, updated)
          bySeq.set(event.seq, updated)
        } else {
          existing.inSurface = false
        }
      }
    }
  }

  const activeSet = Array.isArray(liveSurfaceNodes) ? new Set(liveSurfaceNodes) : new Set(surface)
  for (const entry of byMessageId.values()) {
    entry.inSurface = activeSet.has(entry.currentSeq)
  }
  return { byMessageId, bySeq, activeMessages: [...byMessageId.values()].filter(e => e.inSurface) }
}

function isMessageAnchorOutdated(anchor, messageIndex) {
  if (!messageIndex) return false
  const compactQuote = compactMessageText(anchor.quote)
  const hasIdentity = Boolean(anchor.messageId) || anchor.sourceSeq !== undefined

  if (hasIdentity) {
    let entry = anchor.messageId ? messageIndex.byMessageId.get(anchor.messageId) : undefined
    if (!entry && anchor.sourceSeq !== undefined) {
      entry = messageIndex.bySeq.get(anchor.sourceSeq)
    }
    if (!entry || !entry.inSurface) return true
    if (anchor.speaker && entry.speaker !== anchor.speaker) return true
    if (anchor.sourceSeq !== undefined && entry.currentSeq !== anchor.sourceSeq) return true
    if (compactQuote && !entry.compactText.includes(compactQuote) && !entry.plainCompactText.includes(compactQuote)) {
      return true
    }
    if (anchor.textDigest && entry.speaker === 'user' && entry.textDigest && anchor.textDigest !== entry.textDigest) {
      return true
    }
    return false
  }

  // Legacy anchor without messageId/sourceSeq: verify at least one active message of that speaker still contains the quote.
  if (!compactQuote) return false
  return !messageIndex.activeMessages.some(entry =>
    entry.speaker === anchor.speaker
    && (entry.compactText.includes(compactQuote) || entry.plainCompactText.includes(compactQuote)))
}

async function resolveSessionMessageIndex(sessionContext, ctx, signal) {
  if (!sessionContext || signal?.aborted) return null
  const session = sessionContext.session
  const liveSurfaceNodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : null
  let events = Array.isArray(sessionContext.events) ? sessionContext.events : null
  if (!events && typeof session?.readEvents === 'function') {
    try { events = await session.readEvents() } catch {}
  }
  if (!events && typeof session?.snapshotEvents === 'function') {
    try { events = session.snapshotEvents() } catch {}
  }
  if (!events && sessionContext.sessionId && typeof ctx?.get === 'function') {
    const query = ctx.get('sessionQuery')
    if (typeof query?.readSession === 'function') {
      try {
        const res = await query.readSession(sessionContext.sessionId)
        if (Array.isArray(res?.events)) events = res.events
      } catch {}
    }
  }
  if (signal?.aborted || !Array.isArray(events) || events.length === 0) return null
  return buildMessageSurfaceIndex(events, liveSurfaceNodes)
}

async function annotateOutdatedItems(items, cwd, signal, sessionContext = null, ctx = null) {
  if (!Array.isArray(items) || items.length === 0) return items
  let realRoot = null
  if (cwd) {
    try {
      realRoot = await realpath(resolvePath(cwd))
    } catch {
      realRoot = null
    }
  }
  const hasMessageText = items.some(item => item?.anchor?.kind === 'message-text')
  const messageIndex = hasMessageText
    ? await resolveSessionMessageIndex(sessionContext, ctx, signal)
    : null
  if (!realRoot && !messageIndex) return items
  const cache = new Map()
  const out = []
  for (const item of items) {
    if (signal?.aborted) return out.concat(items.slice(out.length))
    const anchor = item?.anchor
    if (anchor?.kind === 'message-text') {
      if (messageIndex && isMessageAnchorOutdated(anchor, messageIndex)) {
        out.push({ ...item, status: 'outdated' })
      } else {
        out.push(item)
      }
      continue
    }
    if (!realRoot || anchor?.kind !== 'git-diff' || anchor.source !== 'local' || anchor.side !== 'R' || !anchor.path || !anchor.snippet) {
      out.push(item)
      continue
    }
    const snippet = anchor.snippet.trim()
    if (!snippet) {
      out.push(item)
      continue
    }
    const target = isAbsolute(anchor.path) ? resolvePath(anchor.path) : resolvePath(cwd, anchor.path)
    let text = cache.get(target)
    if (text === undefined) {
      try {
        const realTarget = await realpath(target)
        const rel = relative(realRoot, realTarget)
        if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
          text = null
        } else {
          const info = await stat(realTarget)
          if (!info.isFile() || info.size > MAX_STALE_CHECK_BYTES) {
            text = null
          } else {
            const buf = await readFile(realTarget)
            text = buf.byteLength <= MAX_STALE_CHECK_BYTES ? buf.toString('utf8').replace(/\r\n?/g, '\n') : null
          }
        }
      } catch {
        text = null
      }
      cache.set(target, text)
    }
    if (text !== null && !text.includes(snippet)) {
      out.push({ ...item, status: 'outdated' })
    } else {
      out.push(item)
    }
  }
  return out
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
  return value
}

function buildInjectedMessage(formatted, turn, pending) {
  return deepFreeze(structuredClone({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: formatted.text }],
    source: {
      kind: SOURCE_KIND,
      form: 'notice',
      summary: formatted.summary,
      annotationIds: formatted.annotationIds,
      annotationVersions: Object.fromEntries(pending.map(item => [item.id, item.updatedAt])),
      ...(Number.isInteger(turn) && turn > 0 ? { turn } : {}),
    },
  }))
}

function sendJson(res, status, payload, headers = {}) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
  res.end(JSON.stringify(payload))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function openDomain(ctx) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.storageDomain.open(DOMAIN_SPEC)
    } catch (error) {
      if (error?.code !== 'already-open' || attempt >= 20) throw error
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
}

function sessionIdFromQuery(req) {
  try {
    const url = new URL(req.url ?? '', 'http://localhost')
    return url.searchParams.get('sessionId') ?? ''
  } catch {
    return ''
  }
}

export function apply(ctx) {
  let closed = false
  let tail = Promise.resolve()
  const undoBatches = new Map()
  const ready = openDomain(ctx)
  ready.catch(error => ctx.logger?.warn?.(`annotations: cannot open storage: ${error?.message ?? error}`))

  ctx.on('workspace/session-deleted', request => {
    const ids = (Array.isArray(request?.sessionIds) ? request.sessionIds : [])
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
    if (ids.length === 0 || closed) return
    const task = tail.then(async () => {
      if (closed) return
      const domain = await ready
      const current = domain.global.get()
      let changed = false
      const sessions = { ...current.sessions }
      for (const sid of ids) {
        if (sid in sessions) {
          delete sessions[sid]
          changed = true
        }
        for (const [token, undo] of undoBatches) {
          if (undo.sessionId === sid) undoBatches.delete(token)
        }
      }
      if (changed) await domain.global.set({ ...current, sessions })
    })
    tail = task.catch(() => {})
  })

  ctx.effect(() => async () => {
    closed = true
    await tail
    undoBatches.clear()
    const domain = await ready.catch(() => null)
    await domain?.close()
  }, 'annotations: storage domain')

  const syncSessionProjection = async (sessionId, state, fallbackUpdatedAt = 0) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!validSessionId(sid)) return
    const bucket = state.sessions[sid]
    const allItems = getSessionItems(state, sid).slice(0, MAX_PER_SESSION)
    const pendingItems = pendingDraftItems(state, sid)
    const updatedAt = bucket?.updatedAt ?? fallbackUpdatedAt
    try {
      await writeSessionProjection({ sessionId: sid, pendingItems, allItems, updatedAt })
    } catch (error) {
      ctx.logger?.warn?.(`annotations: failed to write read-only view: ${error?.message ?? error}`)
    }
  }

  const run = op => {
    const task = tail.then(async () => {
      if (closed) throw new OpError('annotations plugin is unloading')
      const domain = await ready
      const current = domain.global.get()
      const now = Date.now()
      const undo = undoBatches.get(op?.undoToken)
      let initialSeq = 1
      if (op?.action === 'add' && validSessionId(op.sessionId)) {
        const sessionId = op.sessionId.trim()
        for (const batch of undoBatches.values()) {
          if (batch.sessionId === sessionId) initialSeq = Math.max(initialSeq, batch.nextSeq)
        }
      }
      const { state, result } = applyOp(current, op, now, { undo, initialSeq })
      if (state !== current) {
        await domain.global.set(state)
        const sid = result.sessionId
        if (op.action === 'restore') undoBatches.delete(op.undoToken)
        if (op.action === 'remove' || op.action === 'clear') {
          const bucket = current.sessions[sid]
          const kept = new Set(result.items.map(item => item.id))
          const indices = bucket.items.flatMap((item, i) => kept.has(item.id) ? [] : [i])
          const token = randomUUID()
          if (undoBatches.size >= MAX_UNDO_BATCHES) undoBatches.delete(undoBatches.keys().next().value)
          undoBatches.set(token, { sessionId: sid, nextSeq: bucket.nextSeq, indices, items: indices.map(i => bucket.items[i]) })
          setTimeout(() => undoBatches.delete(token), UNDO_TTL_MS).unref()
          result.undoToken = token
          result.removedCount = indices.length
        }
        await syncSessionProjection(sid, state, result.updatedAt)
      }
      return withPreview(result)
    })
    tail = task.catch(() => {})
    return task
  }

  const consumeIds = (sessionId, ids, turn, versions) => {
    const task = tail.then(async () => {
      if (closed) return
      const domain = await ready
      const current = domain.global.get()
      const sid = sessionId.trim()
      const next = markConsumed(current, sid, ids, turn, versions)
      if (next !== current) {
        await domain.global.set(next)
        await syncSessionProjection(sid, next, next.sessions[sid]?.updatedAt ?? Date.now())
      }
      for (const undo of undoBatches.values()) {
        if (undo.sessionId === sid) undo.items = applyReceipt(undo.items, ids, turn, versions)
      }
    })
    tail = task.catch(() => {})
    return task
  }

  const readPendingForPreStep = sessionId => {
    const task = tail.then(async () => {
      if (closed) return []
      const domain = await ready
      const state = domain.global.get()
      const pending = pendingDraftItems(state, sessionId)
      if (pending.length > 0) {
        const sid = sessionId.trim()
        await syncSessionProjection(sid, state, state.sessions[sid]?.updatedAt ?? 0)
      }
      return pending
    })
    tail = task.catch(() => {})
    return task
  }

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'user/message') return
    const source = event.data?.source
    if (source?.kind !== SOURCE_KIND || !Array.isArray(source.annotationIds) || source.annotationIds.length === 0) return
    const sessionId = typeof session?.id === 'string' ? session.id : ''
    if (!sessionId) return
    void consumeIds(sessionId, source.annotationIds, source.turn, source.annotationVersions)
  }, { global: true })

  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal?.aborted) return decision
    if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision
    if (decision.messages.some(message => message?.source?.kind === SOURCE_KIND)) return decision
    const firstUserIndex = decision.messages.findIndex(message => message?.source?.kind === 'user')
    if (firstUserIndex < 0) return decision

    const sessionId = typeof agent?.session?.id === 'string'
      ? agent.session.id
      : (typeof agent?.id === 'string' ? agent.id : '')
    if (!validSessionId(sessionId)) return decision

    let pending = []
    try {
      if (closed || signal?.aborted) return decision
      pending = await readPendingForPreStep(sessionId)
      if (closed || signal?.aborted) return decision
    } catch {
      return decision
    }
    if (pending.length === 0) return decision

    const cwd = ctx.get?.('workingDirectory')?.get?.(agent?.session) ?? agent?.session?.header?.cwd ?? ''
    const checked = await annotateOutdatedItems(pending, cwd, signal, { session: agent?.session, sessionId }, ctx)
    if (closed || signal?.aborted) return decision

    const formatted = formatAnnotationsContext(checked, turn)
    if (!formatted) return decision

    const includedIds = new Set(formatted.annotationIds)
    const batchItems = checked.filter(item => includedIds.has(item.id))
    let snapshot = null
    try {
      snapshot = await writeTurnBatchSnapshot({ sessionId, turn, items: batchItems })
    } catch (error) {
      ctx.logger?.warn?.(`annotations: failed to write batch snapshot: ${error?.message ?? error}`)
    }
    if (closed || signal?.aborted) return decision

    const inlineBytes = Buffer.byteLength(formatted.text, 'utf8')
    const text = inlineBytes > INLINE_THRESHOLD_BYTES && snapshot
      ? formatAnnotationsPointer(batchItems, snapshot.batch, snapshot.path)
      : formatted.text

    const injected = buildInjectedMessage({ ...formatted, text }, turn, pending)
    const messages = [
      ...decision.messages.slice(0, firstUserIndex),
      injected,
      ...decision.messages.slice(firstUserIndex),
    ]
    return { ...decision, messages }
  })

  const rejected = (res, peer) => {
    if (peer?.principal?.kind === 'owner') return false
    res.statusCode = peer === undefined ? 401 : 403
    res.end()
    return true
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATE_PATH,
    handler: async (req, res, peer) => {
      if (rejected(res, peer)) return
      if (req.method !== 'GET') return sendJson(res, 405, { message: 'GET only' }, { allow: 'GET' })
      const sessionId = sessionIdFromQuery(req)
      if (!validSessionId(sessionId)) return sendJson(res, 400, { message: 'sessionId query parameter is required' })
      try {
        await tail
        const domain = await ready
        const state = domain.global.get()
        const sid = sessionId.trim()
        const bucket = state.sessions[sid]
        const rawItems = getSessionItems(state, sessionId)
        const liveSession = ctx.get?.('sessions')?.get?.(sid) ?? null
        const items = rawItems.some(item => item.status === 'draft' && item.anchor?.kind === 'message-text')
          ? await annotateOutdatedItems(rawItems, '', undefined, { session: liveSession, sessionId: sid }, ctx)
          : rawItems
        sendJson(res, 200, withPreview({
          sessionId: sid,
          items,
          updatedAt: bucket?.updatedAt ?? 0,
        }))
      } catch (error) {
        sendJson(res, 503, { message: `storage unavailable: ${error?.message ?? error}` })
      }
    },
  }), `annotations: GET ${STATE_PATH}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OP_PATH,
    handler: async (req, res, peer) => {
      if (rejected(res, peer)) return
      if (req.method !== 'POST') return sendJson(res, 405, { message: 'POST only' }, { allow: 'POST' })
      const raw = await readBody(req)
      if (raw === null) return sendJson(res, 413, { message: `body exceeds ${MAX_BODY_BYTES} bytes` })
      let op = null
      try { op = JSON.parse(raw) } catch {}
      try {
        sendJson(res, 200, await run(op))
      } catch (error) {
        sendJson(res, error instanceof OpError ? 400 : 500, { message: error?.message ?? String(error) })
      }
    },
  }), `annotations: POST ${OP_PATH}`)
}

export {
  annotationsViewDir,
  getDshHomeDir,
  safePathSegment,
}

export {
  ACTIONS,
  DOMAIN_SPEC,
  INLINE_THRESHOLD_BYTES,
  OpError,
  applyOp,
  formatAnnotationsContext,
  formatAnnotationsPointer,
  getSessionItems,
  markConsumed,
  pendingDraftItems,
  summarizeAnnotationIntents,
} from './state.js'
