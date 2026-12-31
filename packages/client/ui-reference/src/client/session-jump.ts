/**
 * Session-jump navigation for `@session` references (composer chips and sent user text)
 * and inline `session-<uuid>` tokens in settled assistant Markdown.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions, SessionSummary, SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore, notifySubscribers, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { MarkdownInlineRule, MarkdownInlineToken, UiConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { NS, type ReferenceKey } from './locales.ts'
import {
  SESSION_JUMP_DESTINATIONS,
  SessionInlinePill,
  SessionJumpChip,
  SessionJumpOverlay,
  type SessionInlinePillInjected,
  type SessionJumpChipInjected,
  type SessionJumpDestination,
  type SessionJumpMenuState,
  type SessionJumpOverlayInjected,
  type SessionJumpOverlayState,
} from './SessionJump.tsx'

export type {
  SessionInlinePillInjected,
  SessionInlinePillProps,
  SessionJumpChipInjected,
  SessionJumpChipProps,
  SessionJumpDestination,
  SessionJumpMenuState,
  SessionJumpOverlayInjected,
  SessionJumpOverlayProps,
  SessionJumpOverlayState,
  SessionJumpToastState,
} from './SessionJump.tsx'

/** Host-persisted preference key storing the remembered default jump destination. */
export const SESSION_JUMP_STORAGE_KEY = 'dsh:session-jump:default'

const CHAT_RESOURCE_PREFIX = 'dsh-resource://subagentchat/session/'
const SESSION_INLINE_RE = /\b(session-[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)\b/gi
const SESSION_PREFIX_LEN = 16
const COMPOSER_CLICK_WINDOW_MS = 1500
const FALLBACK_MENU_POINT = { x: 16, y: 16 } as const

type Translate = (key: ReferenceKey, params?: Record<string, unknown>) => string

/** Handle returned by {@link registerSessionJump} for native composer reference clicks. */
export interface SessionJumpHandle {
  /**
   * Handle activation of a composer `@session` reference chip.
   * @param ref - raw wire mention string stored on the chip.
   * @returns `true` once session-jump has handled the click.
   */
  readonly openComposerReference: (ref: string) => boolean
}

/**
 * Runtime guard for valid session-jump destination identifiers.
 * @param value - arbitrary candidate value.
 * @returns whether `value` is `'sidebar'`, `'float'`, or `'main'`.
 */
export function isSessionJumpDestination(value: unknown): value is SessionJumpDestination {
  return value === 'sidebar' || value === 'float' || value === 'main'
}

/**
 * Create the host-persisted snapshot store for the remembered default jump destination.
 * @returns snapshot store synced via Host preferences (`storage: 'host'`).
 */
export function createDefaultDestinationStore(): SnapshotStore<SessionJumpDestination | null> {
  return createSnapshotStore<SessionJumpDestination | null>(null, {
    persist: { name: SESSION_JUMP_STORAGE_KEY, storage: 'host' },
  })
}

/**
 * Read the validated default destination from a preference store.
 * @param store - default destination snapshot store.
 * @returns valid destination, or `null` when unset or invalid.
 */
export function readDefaultDestination(
  store: SnapshotStore<SessionJumpDestination | null>,
): SessionJumpDestination | null {
  const value = store.getSnapshot()
  return isSessionJumpDestination(value) ? value : null
}

/**
 * Build the `dsh-resource://subagentchat/session/...` resource address for a Session or subagent target.
 * @param target - root Session id or direct-parent subagent address.
 * @returns encoded right-sidebar resource URI.
 */
export function buildChatAddress(target: SessionTarget): string {
  if (typeof target === 'string') {
    return `${CHAT_RESOURCE_PREFIX}${encodeURIComponent(target)}`
  }
  const child = encodeURIComponent(target.childSessionId)
  const parent = encodeURIComponent(target.parentSessionId)
  const mode = encodeURIComponent(target.mode)
  return `${CHAT_RESOURCE_PREFIX}${child}?parent=${parent}&mode=${mode}`
}

/**
 * Decode a `dsh-session:<base64url>` URI or full `@[label](dsh-session:<base64url>)` mention.
 * @param raw - raw mention or URI text.
 * @returns decoded Session id, or `undefined` when invalid.
 */
export function decodeSessionUri(raw: string): SessionId | undefined {
  if (raw.length === 0) return undefined
  const match = /\(dsh-session:([A-Za-z0-9_-]+)\)/u.exec(raw) ?? /^dsh-session:([A-Za-z0-9_-]+)$/u.exec(raw.trim())
  const encoded = match?.[1]
  if (encoded === undefined) return undefined
  try {
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return typeof parsed === 'string' && parsed.length > 0 ? parsed as SessionId : undefined
  } catch {
    return undefined
  }
}

/**
 * Extract the unescaped display label from a wire `@[label](dsh-session:...)` mention.
 * @param raw - raw mention string.
 * @returns unescaped label, or empty string when `raw` is not a wire mention.
 */
export function wireLabel(raw: string): string {
  const match = /^@\[((?:\\.|[^\\\]])*)\]\(dsh-session:/u.exec(raw)
  const captured = match?.[1]
  if (captured === undefined) return ''
  return captured.replace(/\\(.)/gu, '$1')
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Readonly<Record<string, unknown>>
}

function readSubagentLabel(record: SessionSummary): string | undefined {
  const projectionValues = record.projectionValues as Readonly<Record<string, unknown>> | undefined
  const subagent = asRecord(projectionValues?.subagent)
  const label = subagent?.label
  return typeof label === 'string' && label.length > 0 ? label : undefined
}

/**
 * Resolve the best display title for one Session catalog record.
 * @param record - listed Session summary.
 * @returns non-empty display title.
 */
export function sessionTitleOf(record: SessionSummary): string {
  if (record.displayTitle.length > 0) return record.displayTitle
  const subagentLabel = readSubagentLabel(record)
  if (subagentLabel !== undefined) return subagentLabel
  if (record.title !== undefined && record.title.length > 0) return record.title
  return record.id
}

function readNodeSeq(data: unknown): number | undefined {
  const record = asRecord(data)
  const seq = record?.seq
  return typeof seq === 'number' ? seq : undefined
}

function findSessionReferenceInContext(data: unknown, label: string): SessionId | undefined {
  const record = asRecord(data)
  const source = asRecord(record?.source)
  if (source?.kind !== 'session-reference') return undefined
  const references = source.references
  if (!Array.isArray(references)) return undefined
  for (const entry of references) {
    const item = asRecord(entry)
    if (item?.label !== label) continue
    if (typeof item.sessionId === 'string' && item.sessionId.length > 0) {
      return item.sessionId as SessionId
    }
  }
  return undefined
}

/**
 * Resolve a `@session` user-text chip to its target Session id using wire URI, adjacent chat context, or catalog label fallback.
 * @param params - chip raw text, label, DOM anchor, originating Session id, conversation service, and Session catalog.
 * @returns resolved Session id, or `undefined` when unresolvable.
 */
export function resolveSessionId(params: {
  readonly raw: string
  readonly label: string
  readonly anchorEl: HTMLElement | null
  readonly currentSessionId: SessionId
  readonly uiConversation: UiConversation
  readonly sessions: ISessions
}): SessionId | undefined {
  const { raw, label, anchorEl, currentSessionId, uiConversation, sessions } = params
  const uriId = decodeSessionUri(raw)
  if (uriId !== undefined) return uriId

  const nodeKey = anchorEl?.closest('[data-chat-node-key]')?.getAttribute('data-chat-node-key') ?? null
  if (nodeKey !== null) {
    const owner = sessions.binding(currentSessionId)
    if (owner !== undefined) {
      const chat = uiConversation.binding(owner).target('chat').getSnapshot()
      const msgNode = chat?.nodes.get(nodeKey)
      const msgSeq = readNodeSeq(msgNode?.data)
      if (msgSeq !== undefined && chat !== undefined) {
        let bestSeq = Number.POSITIVE_INFINITY
        let bestId: SessionId | undefined
        for (const node of chat.nodes.values()) {
          if (node.kind !== 'context') continue
          const seq = readNodeSeq(node.data)
          if (seq === undefined || seq <= msgSeq) continue
          const hit = findSessionReferenceInContext(node.data, label)
          if (hit === undefined) continue
          if (seq === msgSeq + 1) return hit
          if (seq < bestSeq) {
            bestSeq = seq
            bestId = hit
          }
        }
        if (bestId !== undefined) return bestId
      }
    }
  }

  if (label.length > 0) {
    const byId = sessions.list.getSnapshot().byId
    let bestId: SessionId | undefined
    let bestAt = Number.NEGATIVE_INFINITY
    for (const record of Object.values(byId)) {
      const matchesTitle = record.displayTitle === label
      const matchesSubagent = readSubagentLabel(record) === label
      const matchesId = record.id === label
      if (!matchesTitle && !matchesSubagent && !matchesId) continue
      if (bestId === undefined || record.updatedAt > bestAt) {
        bestId = record.id
        bestAt = record.updatedAt
      }
    }
    if (bestId !== undefined) return bestId
  }

  return undefined
}

/**
 * Determine whether a target Session id is still openable in the live Session catalog or subagent registry.
 * @param sid - candidate Session id.
 * @param sessions - Session controller service.
 * @returns `true` if the Session exists or catalog population is still empty.
 */
export function sessionExists(sid: SessionId | undefined, sessions: ISessions): boolean {
  if (sid === undefined || sid.length === 0) return false
  if (sessions.subagentAddress(sid) !== undefined) return true
  const byId = sessions.list.getSnapshot().byId
  if (Object.keys(byId).length > 0 && byId[sid] === undefined) return false
  return true
}

function inlineBoundaryOk(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] ?? '' : ''
  const next = end < text.length ? text[end] ?? '' : ''
  if (prev === '/' || prev === '-' || prev === '_' || prev === '\\') return false
  if (next === '-' || next === '_' || next === '/') return false
  let cursor = start - 1
  while (cursor >= 0) {
    const ch = text[cursor]
    if (ch === undefined || /[\s()[\]{}<>"'`]/u.test(ch)) break
    cursor -= 1
  }
  return !text.slice(cursor + 1, start).includes('://')
}

/** Settled-Markdown inline entity rule recognizing bare or inline-code `session-<uuid>` tokens. */
export const sessionInlineRule: MarkdownInlineRule = {
  id: 'session-jump-inline',
  order: 30,
  sources: ['text', 'inlineCode'],
  match(text: string): readonly MarkdownInlineToken[] {
    if (text.length === 0) return []
    const out: MarkdownInlineToken[] = []
    SESSION_INLINE_RE.lastIndex = 0
    for (let match = SESSION_INLINE_RE.exec(text); match !== null; match = SESSION_INLINE_RE.exec(text)) {
      const rawId = match[1]
      if (rawId === undefined) continue
      const start = match.index
      const end = start + match[0].length
      if (!inlineBoundaryOk(text, start, end)) continue
      out.push({ start, end, kind: 'session', data: { rawId } })
    }
    return out
  },
}

/**
 * Resolve a matched `session-*` string (full UUID or unique 16-character prefix) to its live catalog record.
 * @param rawId - matched `session-*` token text.
 * @param byId - live catalog map indexed by Session id.
 * @returns matching `SessionSummary`, or `null` when absent or ambiguous.
 */
export function resolveLiveSession(
  rawId: string,
  byId: Readonly<Record<SessionId, SessionSummary>>,
): SessionSummary | null {
  if (rawId.length === 0) return null
  if (Object.hasOwn(byId, rawId)) {
    return byId[rawId as SessionId] ?? null
  }
  const needle = rawId.toLowerCase()
  const entries = Object.values(byId)
  for (const record of entries) {
    if (record.id.toLowerCase() === needle) return record
  }
  if (needle.length === SESSION_PREFIX_LEN) {
    const prefix = `${needle}-`
    let hit: SessionSummary | null = null
    for (const record of entries) {
      if (!record.id.toLowerCase().startsWith(prefix)) continue
      if (hit !== null) return null
      hit = record
    }
    return hit
  }
  return null
}

/**
 * Map a Session's live UI status and catalog summary to a 5-state dot value.
 * @param sid - Session id.
 * @param record - Session catalog record.
 * @param statuses - live UI status map, when available.
 * @returns 5-state status value for `StateDot` and inline dots.
 */
export function sessionStatusOf(
  sid: SessionId,
  record: SessionSummary,
  statuses: SessionStatusSnapshot | undefined,
): StateDotState {
  const status = statuses?.get(sid)
  if (status?.pendingInteraction !== undefined) return 'warning'
  if (status?.running === true || (status?.running === undefined && record.running)) return 'ongoing'
  if (status?.completionFailed === true) return 'error'
  if (status?.completionUnread === true) return 'done'
  return 'idle'
}

/**
 * Truncate a display label with a trailing ellipsis when it exceeds `max` characters.
 * @param text - label text.
 * @param max - maximum UTF-16 length.
 * @returns original trimmed text or truncated text ending in `…`.
 */
export function truncateLabel(text: string, max: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed
  return `${trimmed.slice(0, max - 1).trimEnd()}…`
}

/**
 * Extract the last path component of a workspace directory path.
 * @param raw - raw directory path.
 * @returns basename segment, or empty string when absent.
 */
export function pathBase(raw: string | undefined): string {
  if (raw === undefined) return ''
  const clean = raw.trim().replace(/[\\/]+$/u, '')
  if (clean.length === 0) return ''
  const parts = clean.split(/[\\/]/u)
  return parts.at(-1) ?? clean
}

/**
 * Report whether the current viewport uses a coarse pointer (touch).
 * @returns `true` when `(pointer: coarse)` matches.
 */
export function isCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(pointer: coarse)').matches
}

function createOptionalStatusObservable(ctx: Context): HostObservable<SessionStatusSnapshot | undefined> {
  const listeners = new Set<() => void>()
  let current: HostObservable<SessionStatusSnapshot> | undefined

  const notify = (): void => {
    notifySubscribers(listeners, '[ui-reference:session-jump:status]')
  }

  ctx.inject(['uiSession', 'uiSession:sessionStatus'], (statusCtx) => {
    const source = statusCtx.uiSession.sessionStatus
    current = source
    const unsubscribe = source.subscribe(notify)
    notify()
    statusCtx.effect(() => () => {
      unsubscribe()
      if (current === source) {
        current = undefined
        notify()
      }
    }, 'ui-reference: session-jump status relay')
  })

  return {
    getSnapshot: () => current?.getSnapshot(),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/**
 * Install clickable `@session` user-text chips, inline `session-*` Markdown pills,
 * the destination picker overlay, and composer chip click handling.
 * @param ctx - reference plugin context with `uiWorkspace` available.
 * @param t - localized reference dictionary binder.
 * @returns handle exposing native composer reference activation.
 */
export function registerSessionJump(ctx: Context, t: Translate): SessionJumpHandle {
  const sessions = ctx.get('sessions') as ISessions
  const defaultStore = createDefaultDestinationStore()
  const overlayStore = createSnapshotStore<SessionJumpOverlayState>({ menu: null, toast: null })
  const anchorRef: { current: HTMLElement | null } = { current: null }
  const statusObservable = createOptionalStatusObservable(ctx)

  let menuSeq = 0
  let toastSeq = 0

  const canSplit = (): boolean => typeof ctx.get('sidebarRight')?.openResource === 'function'

  const clearToast = (): void => {
    if (overlayStore.getSnapshot().toast !== null) {
      overlayStore.set({ ...overlayStore.getSnapshot(), toast: null })
    }
  }

  const notify = (message: string): void => {
    const menus = ctx.get('contextMenus')
    if (menus !== undefined) {
      menus.notify(message, false)
      return
    }
    overlayStore.set({
      ...overlayStore.getSnapshot(),
      toast: { id: ++toastSeq, text: message },
    })
  }

  const closeMenu = (restoreFocus: boolean): void => {
    const currentMenu = overlayStore.getSnapshot().menu
    if (currentMenu === null) return
    const anchor = anchorRef.current
    anchorRef.current = null
    overlayStore.set({ ...overlayStore.getSnapshot(), menu: null })
    if (restoreFocus && anchor !== null && anchor.isConnected) {
      const target = anchor.querySelector<HTMLElement>('button,[tabindex]') ?? anchor
      target.focus()
    }
  }

  const openDestination = (destination: SessionJumpDestination, sid: SessionId): boolean => {
    if (!sessionExists(sid, sessions)) {
      notify(t('jump.notFound'))
      return false
    }
    const target: SessionTarget = sessions.subagentAddress(sid) ?? sid
    if (destination === 'main') {
      ctx.uiWorkspace.openSession(target)
      return true
    }
    const sidebarRight = ctx.get('sidebarRight')
    if (sidebarRight === undefined) {
      notify(t('jump.noSidebar'))
      return false
    }
    sidebarRight.openResource(buildChatAddress(target), { kind: 'subagentchat', destination })
    return true
  }

  const openMenu = (sid: SessionId, label: string, anchorEl: HTMLElement | null): void => {
    const saved = readDefaultDestination(defaultStore)
    anchorRef.current = anchorEl
    const nextMenu: SessionJumpMenuState = {
      id: ++menuSeq,
      sid,
      label,
      hasAnchor: anchorEl !== null,
      anchorPoint: anchorEl === null ? FALLBACK_MENU_POINT : undefined,
      saved,
      remember: false,
    }
    overlayStore.set({ ...overlayStore.getSnapshot(), menu: nextMenu })
  }

  const activate = (
    sid: SessionId | undefined,
    label: string,
    anchorEl: HTMLElement | null,
    forceMenu: boolean,
  ): boolean => {
    if (sid === undefined || !sessionExists(sid, sessions)) {
      notify(t('jump.notFound'))
      return false
    }
    const preferred = !forceMenu && !isCoarsePointer() ? readDefaultDestination(defaultStore) : null
    if (preferred !== null) {
      return openDestination(preferred, sid)
    }
    openMenu(sid, label, anchorEl)
    return true
  }

  const selectMenuItem = (id: string): void => {
    const current = overlayStore.getSnapshot()
    const menu = current.menu
    if (menu === null) return
    if (id === 'toggle:remember') {
      overlayStore.set({ ...current, menu: { ...menu, remember: !menu.remember } })
      return
    }
    if (id === 'action:ask') {
      defaultStore.set(null)
      overlayStore.set({ ...current, menu: { ...menu, saved: null } })
      return
    }
    if (id.startsWith('dest:')) {
      const candidate = id.slice(5)
      if (!isSessionJumpDestination(candidate)) return
      if (menu.remember) defaultStore.set(candidate)
      closeMenu(false)
      openDestination(candidate, menu.sid)
    }
  }

  ctx.effect(() => () => {
    closeMenu(false)
    clearToast()
  }, 'ui-reference: session-jump cleanup')

  const chipInjected: SessionJumpChipInjected = {
    isCoarsePointer,
    activateChip: ({ raw, label, anchorEl, currentSessionId, forceMenu }) => {
      const sid = resolveSessionId({
        raw,
        label,
        anchorEl,
        currentSessionId,
        uiConversation: ctx.uiConversation,
        sessions,
      })
      activate(sid, label, anchorEl, forceMenu)
    },
  }

  ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
    name: 'conversation.user.text.node',
    key: 'session',
    priority: 50,
    locale: NS,
    inject: () => chipInjected,
  }, SessionJumpChip))

  const inlineInjected: SessionInlinePillInjected = {
    hooks: {
      sessionList: sessions.list,
      sessionStatus: statusObservable,
    },
    resolveLiveSession,
    resolveStatus: sessionStatusOf,
    titleOf: sessionTitleOf,
    truncateLabel,
    pathBase,
    canSplit,
    activateSession: (sid, label, anchorEl, forceMenu) => {
      activate(sid, label, anchorEl, forceMenu)
    },
    openDestination: (destination, sid) => {
      openDestination(destination, sid)
    },
  }

  ctx.effect(
    () => ctx.uiConversation.markdownInline.register(sessionInlineRule),
    'ui-reference: session-jump markdown inline rule',
  )
  ctx.slots.inject('conversation.chat.markdown.inline', () => ctx.slots.register({
    name: 'conversation.chat.markdown.inline',
    key: 'session',
    locale: NS,
    inject: () => inlineInjected,
  }, SessionInlinePill))

  const overlayInjected: SessionJumpOverlayInjected = {
    hooks: { overlay: overlayStore },
    isCoarsePointer,
    canSplit,
    anchorRef,
    selectMenuItem,
    closeMenu,
    clearToast,
  }

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'session-jump-overlay',
    order: 1030,
    locale: NS,
    inject: () => overlayInjected,
  }, SessionJumpOverlay))

  // Track the most recently pressed composer reference chip so native source.openReference
  // can anchor the destination picker menu to the chip and honor Alt/Shift/touch modifiers.
  let lastChip: HTMLElement | null = null
  let lastChipMod = false
  let lastChipAt = 0

  const onDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const chip = target.closest<HTMLElement>('[data-composer-chip="reference"]')
    if (chip === null) return
    lastChip = chip
    lastChipMod = event.altKey || event.shiftKey || event.pointerType === 'touch'
    lastChipAt = Date.now()
  }

  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    document.addEventListener('pointerdown', onDocumentPointerDown, { passive: true })
    return () => {
      document.removeEventListener('pointerdown', onDocumentPointerDown)
      lastChip = null
    }
  }, 'ui-reference: session-jump composer pointer tracker')

  return {
    openComposerReference(ref: string): boolean {
      const sid = decodeSessionUri(ref)
      const fresh = lastChip !== null && lastChip.isConnected && Date.now() - lastChipAt < COMPOSER_CLICK_WINDOW_MS
      const anchor = fresh ? lastChip : null
      const forceMenu = fresh ? lastChipMod : false
      lastChipMod = false
      const parsedLabel = wireLabel(ref)
      const chipText = anchor?.textContent?.trim() ?? ''
      let label = parsedLabel
      if (label.length === 0) label = chipText
      if (label.length === 0) label = sid ?? ''
      activate(sid, label, anchor, forceMenu)
      return true
    },
  }
}

export { SESSION_JUMP_DESTINATIONS }
