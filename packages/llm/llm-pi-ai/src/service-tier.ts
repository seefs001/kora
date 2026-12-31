/**
 * Native OpenAI Responses service-tier (`priority` / `ultrafast`) selection and payload transform
 * for `@deepseek-ai/dsh-llm-pi-ai`. Replaces the legacy external `dsh-service-tier` prototype hook.
 *
 * @module dsh-llm-pi-ai/service-tier
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { Api, Model } from '@earendil-works/pi-ai'

/** Supported OpenAI Responses service tier values. */
export type PiAiServiceTier = 'priority' | 'ultrafast'

/** Wire API identifier that accepts `service_tier` request payloads. */
export const RESPONSES_API = 'openai-responses' as const

/** Owner-only GET route returning active per-model service tiers and eligible Responses routes. */
export const SERVICE_TIER_STATE_PATH = '/service-tier/state' as const

/** Owner-only POST route persisting a per-model service tier override. */
export const SERVICE_TIER_SET_PATH = '/service-tier/set' as const

/** Models eligible for the `ultrafast` service tier. */
export const ULTRAFAST_MODELS: readonly string[] = [
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-sol',
  'gpt-6-astra',
]

const MAX_BODY_BYTES = 16 * 1024

/**
 * Check whether `model` supports the requested `tier`.
 * @param model - Target model identifier.
 * @param tier - Candidate service tier.
 * @returns True when `tier` is valid for `model`.
 */
export function supportsServiceTier(model: string, tier: unknown): tier is PiAiServiceTier {
  return tier === 'priority' || (tier === 'ultrafast' && ULTRAFAST_MODELS.includes(model))
}

/**
 * Filter a raw `<provider>/<model>` tier map down to valid entries.
 * @param raw - Unvalidated tier dictionary from config or request input.
 * @returns Normalized tier map.
 */
export function normalizeServiceTiers(raw: unknown): Record<string, PiAiServiceTier> {
  const out: Record<string, PiAiServiceTier> = {}
  if (raw === null || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const slash = key.indexOf('/')
    if (slash > 0 && supportsServiceTier(key.slice(slash + 1), value)) {
      out[key] = value
    }
  }
  return out
}

/**
 * Produce the next tier dictionary after toggling one `<provider>/<model>` key.
 * @param tiers - Current normalized tier dictionary.
 * @param provider - Provider route identifier.
 * @param model - Model identifier.
 * @param tier - Desired tier, or `null` to reset to standard/default.
 * @returns New immutable tier dictionary.
 */
export function toggleServiceTier(
  tiers: Readonly<Record<string, PiAiServiceTier>>,
  provider: string,
  model: string,
  tier: PiAiServiceTier | null,
): Record<string, PiAiServiceTier> {
  const key = `${provider}/${model}`
  if (tier === null) {
    const next: Record<string, PiAiServiceTier> = {}
    for (const [entryKey, entryTier] of Object.entries(tiers)) {
      if (entryKey !== key) next[entryKey] = entryTier
    }
    return next
  }
  const next: Record<string, PiAiServiceTier> = { ...tiers }
  if (supportsServiceTier(model, tier)) {
    next[key] = tier
  }
  return next
}

/**
 * Apply the configured `service_tier` field onto an outgoing `openai-responses` request payload.
 * @param payload - Raw SDK request payload.
 * @param model - Resolved pi-ai model descriptor.
 * @param provider - Provider route identifier.
 * @param tiers - Active per-model service tier overrides.
 * @returns Updated payload object when a tier applies, or `undefined` to leave payload untouched.
 */
export function applyServiceTierPayload(
  payload: unknown,
  model: Model<Api>,
  provider: string,
  tiers: Readonly<Record<string, PiAiServiceTier>>,
): unknown {
  if (model.api !== RESPONSES_API) return undefined
  if (payload === null || typeof payload !== 'object') return undefined
  const tier = tiers[`${provider}/${model.id}`]
  if (tier === undefined) return undefined
  return { ...(payload as Record<string, unknown>), service_tier: tier }
}

interface MinimalWebServer {
  register(spec: {
    readonly kind: 'exact'
    readonly path: string
    readonly auth?: 'required'
    readonly handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void
  }): () => void
}

interface MinimalConfigEditor {
  edit(entry: unknown, updater: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
  res.end(JSON.stringify(payload))
}

function readJsonBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    let exceeded = false
    req.on('data', (chunk: Buffer) => {
      if (exceeded) return
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        exceeded = true
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!exceeded) resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', reject)
  })
}

/**
 * Optionally attach owner-only `/service-tier/{state,set}` HTTP routes when `ctx.webServer` is present.
 * @param ctx - Cordis context owning the `llm-pi-ai` plugin instance.
 * @param options - Live tier reader/writer and Responses-capable provider resolver.
 */
export function attachServiceTierRoutes(
  ctx: Context,
  options: {
    readonly getTiers: () => Record<string, PiAiServiceTier>
    readonly setLocalTiers: (next: Record<string, PiAiServiceTier>) => void
    readonly getResponsesProviders: () => readonly string[]
  },
): void {
  const dynamicCtx = ctx as unknown as {
    inject(deps: readonly string[], callback: (scope: Context) => void): void
  }
  dynamicCtx.inject(['webServer'], (scope) => {
    const webServer = (scope as unknown as { readonly get?: (key: string) => unknown }).get?.('webServer') as MinimalWebServer | undefined
    if (webServer === undefined || typeof webServer.register !== 'function') return

    scope.effect(
      () => webServer.register({
        kind: 'exact',
        path: SERVICE_TIER_STATE_PATH,
        auth: 'required',
        handler: (req, res) => {
          if (req.method !== 'GET') {
            sendJson(res, 405, { message: 'GET only' }, { allow: 'GET' })
            return
          }
          sendJson(res, 200, {
            tiers: options.getTiers(),
            responsesProviders: options.getResponsesProviders(),
            ultrafastModels: ULTRAFAST_MODELS,
          })
        },
      }),
      `llm-pi-ai: GET ${SERVICE_TIER_STATE_PATH}`,
    )

    scope.effect(
      () => webServer.register({
        kind: 'exact',
        path: SERVICE_TIER_SET_PATH,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { message: 'POST only' }, { allow: 'POST' })
            return
          }
          const raw = await readJsonBody(req)
          if (raw === null) {
            sendJson(res, 413, { message: `body exceeds ${String(MAX_BODY_BYTES)} bytes` })
            return
          }
          let parsed: Record<string, unknown> | null = null
          try {
            const candidate: unknown = JSON.parse(raw)
            if (candidate !== null && typeof candidate === 'object') {
              parsed = candidate as Record<string, unknown>
            }
          } catch (_error: unknown) {
            parsed = null
          }
          const provider = typeof parsed?.['provider'] === 'string' ? parsed['provider'] : ''
          const model = typeof parsed?.['model'] === 'string' ? parsed['model'] : ''
          const rawTier = parsed?.['tier']
          let tier: PiAiServiceTier | null | undefined
          if (rawTier === null) {
            tier = null
          } else if (supportsServiceTier(model, rawTier)) {
            tier = rawTier
          }
          if (provider === '' || model === '' || tier === undefined) {
            sendJson(res, 400, { message: 'expected provider, model and tier (priority, ultrafast or null)' })
            return
          }

          const next = toggleServiceTier(options.getTiers(), provider, model, tier)
          const editor = (ctx as unknown as { readonly get?: (key: string) => unknown }).get?.('configEditor') as MinimalConfigEditor | undefined
          const entry = (ctx.fiber as unknown as { readonly entry?: unknown }).entry
          if (editor !== undefined && entry !== undefined && typeof editor.edit === 'function') {
            try {
              await editor.edit(entry, current => ({
                ...current,
                serviceTiers: toggleServiceTier(normalizeServiceTiers(current['serviceTiers']), provider, model, tier),
              }))
            } catch (error: unknown) {
              const msg = error instanceof Error ? error.message : String(error)
              sendJson(res, 409, { message: msg })
              return
            }
          }
          options.setLocalTiers(next)
          sendJson(res, 200, { tiers: next })
        },
      }),
      `llm-pi-ai: POST ${SERVICE_TIER_SET_PATH}`,
    )
  })
}
