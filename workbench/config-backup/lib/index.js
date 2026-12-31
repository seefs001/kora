import { applyImport, buildExportBundle, inspectInventory, prepareReplacement, previewImport } from './bundle.js'
import { BackupError } from './crypto.js'
import { registerCredentialFileSpec, registerDomainRule, registerHomeFileSpec } from './catalog.js'
import { registerDshFsArea } from './dsh-fs.js'

export const name = 'config-backup'
export const inject = ['configEditor', 'profileContext']

const MAX_BODY_BYTES = 10 * 1024 * 1024

function sendJson(res, status, body, headers = {}) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value)
  res.end(JSON.stringify(body))
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new BackupError('BODY_TOO_LARGE', `Request body exceeds ${MAX_BODY_BYTES} bytes`, 413)
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new BackupError('INVALID_JSON', 'Request body is not valid JSON', 400)
  }
}

function rejectIfNotOwner(res, peer) {
  if (peer?.principal?.kind === 'owner') return false
  res.statusCode = peer === undefined ? 401 : 403
  res.end()
  return true
}

function handleError(res, error) {
  if (error instanceof BackupError) {
    sendJson(res, error.status, { code: error.code, message: error.message })
    return
  }
  sendJson(res, 500, { code: 'INTERNAL_ERROR', message: 'Could not process backup' })
}

export function apply(ctx) {
  let applyTail = Promise.resolve()
  const reloadHandlers = new Set()

  const configBackupService = Object.freeze({
    registerDomainRule,
    registerHomeFileSpec,
    registerCredentialFileSpec,
    registerDshFsArea,
    registerReloadHandler(handler) {
      if (typeof handler !== 'function') return () => {}
      reloadHandlers.add(handler)
      return () => { reloadHandlers.delete(handler) }
    },
  })
  if (typeof ctx.provide === 'function') {
    ctx.provide('configBackup', configBackupService)
  }

  ctx.inject(['webServer', 'connection'], scope => {
    scope.effect(() => scope.webServer.register({
      kind: 'exact',
      path: '/config-backup/inventory',
      handler: async (req, res, peer) => {
        if (rejectIfNotOwner(res, peer)) return
        if (req.method !== 'GET') return sendJson(res, 405, { message: 'GET only' }, { allow: 'GET' })
        try {
          sendJson(res, 200, await inspectInventory(ctx))
        } catch (error) {
          handleError(res, error)
        }
      },
    }), 'config-backup: GET /config-backup/inventory')

    scope.effect(() => scope.webServer.register({
      kind: 'exact',
      path: '/config-backup/export',
      handler: async (req, res, peer) => {
        if (rejectIfNotOwner(res, peer)) return
        if (req.method !== 'POST') return sendJson(res, 405, { message: 'POST only' }, { allow: 'POST' })
        try {
          const body = await readJsonBody(req)
          sendJson(res, 200, body.prepareReplacement ? await prepareReplacement(ctx, body) : await buildExportBundle(ctx, body))
        } catch (error) {
          handleError(res, error)
        }
      },
    }), 'config-backup: POST /config-backup/export')

    scope.effect(() => scope.webServer.register({
      kind: 'exact',
      path: '/config-backup/preview',
      handler: async (req, res, peer) => {
        if (rejectIfNotOwner(res, peer)) return
        if (req.method !== 'POST') return sendJson(res, 405, { message: 'POST only' }, { allow: 'POST' })
        try {
          const body = await readJsonBody(req)
          sendJson(res, 200, await previewImport(ctx, body))
        } catch (error) {
          handleError(res, error)
        }
      },
    }), 'config-backup: POST /config-backup/preview')

    scope.effect(() => scope.webServer.register({
      kind: 'exact',
      path: '/config-backup/apply',
      handler: async (req, res, peer) => {
        if (rejectIfNotOwner(res, peer)) return
        if (req.method !== 'POST') return sendJson(res, 405, { message: 'POST only' }, { allow: 'POST' })
        try {
          const body = await readJsonBody(req)
          const task = applyTail.then(() => applyImport(ctx, body))
          applyTail = task.catch(() => {})
          sendJson(res, 200, await task)
        } catch (error) {
          handleError(res, error)
        }
      },
    }), 'config-backup: POST /config-backup/apply')

    scope.effect(() => scope.webServer.register({
      kind: 'exact',
      path: '/config-backup/reload',
      handler: async (req, res, peer) => {
        if (rejectIfNotOwner(res, peer)) return
        if (req.method !== 'POST') return sendJson(res, 405, { message: 'POST only' }, { allow: 'POST' })
        try {
          const body = await readJsonBody(req)
          const reloaded = []
          const errors = []
          for (const handler of [...reloadHandlers]) {
            try {
              const label = await handler(body)
              if (typeof label === 'string' && label) reloaded.push(label)
            } catch (error) {
              errors.push(error instanceof Error ? error.message : String(error))
            }
          }
          try { ctx.emit?.('config-backup/reload-requested', body ?? {}) } catch {}
          sendJson(res, 200, {
            ok: errors.length === 0,
            reloaded,
            ...(errors.length > 0 ? { errors } : {}),
            restartRequired: reloaded.length === 0,
            hint: reloaded.length > 0
              ? 'Live reload handlers ran. Restart the DSH host if home-level patch or credential files were changed.'
              : 'No in-process reload handlers claimed this request; restart the DSH host process to apply disk-level changes.',
          })
        } catch (error) {
          handleError(res, error)
        }
      },
    }), 'config-backup: POST /config-backup/reload')
  })
}
