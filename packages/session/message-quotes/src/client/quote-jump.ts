/**
 * DOM range lookup, temporary CSS Custom Highlight / block flash, and return-to-origin pill
 * for jumping from a user quote excerpt to the quoted source text in the conversation stream.
 */
import { extractMarkdownPlainText, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'

const HIGHLIGHT_NAME = 'dsh-quote-jump'
const HIGHLIGHT_MS = 1600
const RETURN_MS = 12_000
const RETURN_SLOP = 32
const PREFIX_LEN = 48
const SKIP_SELECTOR = [
  '[data-quote-jump]',
  'script',
  'style',
  'textarea',
  '[contenteditable="true"]',
  '[data-composer-seat]',
  '.katex-mathml',
  '[data-text-interaction-exclude]',
  '.sr-only',
  '[aria-hidden="true"]:not(.katex-html)',
  'button:not(code button)',
].join(',')
const BLOCK_SELECTOR = 'p,li,pre,td,th,blockquote,h1,h2,h3,h4,h5,h6,dd,dt,figcaption,[data-message-bubble]'

interface ReturnPillLabels {
  readonly text: string
  readonly hint: string
}

interface TextIndex {
  readonly flat: string
  readonly nodes: Text[]
  readonly nodeOf: number[]
  readonly offsetOf: number[]
}

interface ActiveReturnPill {
  readonly el: HTMLButtonElement
  readonly scroller: HTMLElement
  readonly timer: ReturnType<typeof setTimeout>
  readonly onScroll: () => void
  readonly onKey: (event: KeyboardEvent) => void
}

function isSpaceCode(code: number): boolean {
  return code === 32 || code === 160 || (code >= 9 && code <= 13)
    || code === 0x2028 || code === 0x2029 || code === 0x3000 || code === 0xfeff
    || (code >= 0x2000 && code <= 0x200b)
}

/** Strip whitespace characters for resilient quote-to-DOM matching. */
export function compactQuoteText(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    if (!isSpaceCode(text.charCodeAt(i))) out += text[i]
  }
  return out
}

/** Collapse a multi-line quote into a single preview line. */
export function oneLineQuote(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

/** Extract clean plain text from a quoted excerpt for clipboard copying. */
export function plainQuoteBody(text: string): string {
  const plain = extractMarkdownPlainText(text).trim()
  return plain !== '' ? plain : text.trim()
}

/** Copy quote text to the clipboard using DSH's clipboard helper with textarea fallback. */
export async function copyQuoteText(text: string): Promise<boolean> {
  if (await writeClipboard(text)) return true
  const prev = document.activeElement
  let ta: HTMLTextAreaElement | undefined
  try {
    ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    return document.execCommand('copy')
  } catch (_error: unknown) {
    return false
  } finally {
    ta?.remove()
    if (prev instanceof HTMLElement && prev.isConnected) {
      prev.focus({ preventScroll: true })
    }
  }
}

function indexText(root: Element, exclude: Element): TextIndex {
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (parent === null || exclude.contains(node) || parent.closest(SKIP_SELECTOR) !== null) {
        return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const nodes: Text[] = []
  const nodeOf: number[] = []
  const offsetOf: number[] = []
  let flat = ''
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if ((node.compareDocumentPosition(exclude) & Node.DOCUMENT_POSITION_FOLLOWING) === 0) break
    const textNode = node as Text
    const data = textNode.data
    const idx = nodes.push(textNode) - 1
    for (let i = 0; i < data.length; i += 1) {
      if (isSpaceCode(data.charCodeAt(i))) continue
      flat += data[i]
      nodeOf.push(idx)
      offsetOf.push(i)
    }
  }
  return { flat, nodes, nodeOf, offsetOf }
}

function pickMatch(index: TextIndex, needle: string, anchor: Element): number {
  let chosen = -1
  for (let at = index.flat.indexOf(needle); at >= 0; at = index.flat.indexOf(needle, at + 1)) {
    const nodeIdx = index.nodeOf[at + needle.length - 1]
    if (nodeIdx === undefined) break
    const node = index.nodes[nodeIdx]
    if (node !== undefined && (node.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
      chosen = at
    } else {
      break
    }
  }
  return chosen
}

function matchTarget(index: TextIndex, target: string, exclude: Element): { start: number; end: number } | null {
  if (target === '') return null
  let needle = target
  let start = pickMatch(index, needle, exclude)
  if (start < 0 && target.length > PREFIX_LEN) {
    needle = target.slice(0, PREFIX_LEN)
    start = pickMatch(index, needle, exclude)
  }
  return start < 0 ? null : { start, end: start + needle.length - 1 }
}

function findRange(el: Element, quote: string): { range: Range; root: HTMLElement } | null {
  const plain = compactQuoteText(extractMarkdownPlainText(quote))
  const raw = compactQuoteText(quote)
  if (plain === '' && raw === '') return null
  const root = el.closest<HTMLElement>('[data-conversation-scroll]')
  if (root === null) return null
  const exclude = el.closest('[data-chat-flow-kind="user"], [data-message-bubble]') ?? el
  const index = indexText(root, exclude)
  const hit = matchTarget(index, plain, exclude) ?? (raw !== plain ? matchTarget(index, raw, exclude) : null)
  if (hit === null) return null
  const startNodeIdx = index.nodeOf[hit.start]
  const endNodeIdx = index.nodeOf[hit.end]
  const startOffset = index.offsetOf[hit.start]
  const endOffset = index.offsetOf[hit.end]
  if (startNodeIdx === undefined || endNodeIdx === undefined || startOffset === undefined || endOffset === undefined) {
    return null
  }
  const startNode = index.nodes[startNodeIdx]
  const endNode = index.nodes[endNodeIdx]
  if (startNode === undefined || endNode === undefined) return null
  const range = el.ownerDocument.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset + 1)
  return { range, root }
}

function revealAncestors(node: Node, root: Element): boolean {
  let changed = false
  for (let p = node.parentElement; p !== null && p !== root; p = p.parentElement) {
    if (p.hidden || p.getAttribute('hidden') === 'until-found') {
      p.dispatchEvent(new Event('beforematch', { bubbles: true }))
      changed = true
    }
    if (p instanceof HTMLDetailsElement && !p.open) {
      p.open = true
      changed = true
    }
  }
  return changed
}

function blockOf(range: Range): HTMLElement | null {
  const parent = range.startContainer.parentElement
  if (parent === null) return null
  return parent.closest<HTMLElement>(BLOCK_SELECTOR) ?? parent
}

function isInView(range: Range, scroller: HTMLElement | null): boolean {
  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
  return rect.bottom > box.top + 8 && rect.top < box.bottom - 8
}

function scrollToRange(range: Range, block: HTMLElement): HTMLElement | null {
  const scroller = block.closest<HTMLElement>('[data-conversation-scroll]')
  const rect = range.getBoundingClientRect()
  if (scroller !== null && rect.height > 0) {
    const box = scroller.getBoundingClientRect()
    const delta = rect.height > box.height * 0.6
      ? rect.top - box.top - 80
      : rect.top + rect.height / 2 - (box.top + box.height / 2)
    scroller.scrollTop += delta
  }
  if (!isInView(range, scroller)) {
    block.scrollIntoView({ block: 'center', behavior: 'instant' })
  }
  return scroller
}

let clearTimer: ReturnType<typeof setTimeout> | null = null
let relandTimer: ReturnType<typeof setTimeout> | null = null
let revealFrame: number | null = null
let flashed: HTMLElement | null = null
let activeReturnPill: ActiveReturnPill | null = null

/** Clear any active quote highlight or pending scroll reveal frame. */
export function clearQuoteHighlight(): void {
  if (clearTimer !== null) clearTimeout(clearTimer)
  clearTimer = null
  if (relandTimer !== null) clearTimeout(relandTimer)
  relandTimer = null
  if (revealFrame !== null) cancelAnimationFrame(revealFrame)
  revealFrame = null
  const cssHighlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
  cssHighlights?.delete(HIGHLIGHT_NAME)
  if (flashed !== null) {
    flashed.removeAttribute('data-dqj-flash')
    flashed = null
  }
}

/** Dismiss the floating return-to-origin pill if present. */
export function dismissQuoteReturnPill(): void {
  const pill = activeReturnPill
  if (pill === null) return
  activeReturnPill = null
  clearTimeout(pill.timer)
  pill.scroller.removeEventListener('scroll', pill.onScroll)
  window.removeEventListener('keydown', pill.onKey)
  pill.el.remove()
}

function showReturnPill(
  scroller: HTMLElement | null,
  origin: { readonly top: number; readonly labels: ReturnPillLabels } | undefined,
  pillClassName: string,
  kbdClassName: string,
): void {
  dismissQuoteReturnPill()
  if (scroller === null || origin === undefined) return
  if (Math.abs(scroller.scrollTop - origin.top) < RETURN_SLOP) return

  const box = scroller.getBoundingClientRect()
  const el = document.createElement('button')
  el.type = 'button'
  el.className = pillClassName
  el.title = origin.labels.hint
  el.setAttribute('aria-label', origin.labels.hint)
  const labelSpan = document.createElement('span')
  labelSpan.textContent = origin.labels.text
  const kbd = document.createElement('kbd')
  kbd.className = kbdClassName
  kbd.textContent = 'Esc'
  el.append(labelSpan, kbd)
  el.style.right = `${Math.max(16, Math.round(window.innerWidth - box.right + 16))}px`
  el.style.bottom = `${Math.max(16, Math.round(window.innerHeight - box.bottom + 16))}px`

  const back = (): void => {
    dismissQuoteReturnPill()
    clearQuoteHighlight()
    scroller.scrollTo({ top: origin.top, behavior: 'smooth' })
  }

  const pill: ActiveReturnPill = {
    el,
    scroller,
    timer: setTimeout(dismissQuoteReturnPill, RETURN_MS),
    onScroll: () => {
      if (Math.abs(scroller.scrollTop - origin.top) < RETURN_SLOP) {
        dismissQuoteReturnPill()
      }
    },
    onKey: (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]') !== null) return
      event.preventDefault()
      back()
    },
  }

  el.addEventListener('click', back)
  scroller.addEventListener('scroll', pill.onScroll, { passive: true })
  window.addEventListener('keydown', pill.onKey)
  document.body.appendChild(el)
  activeReturnPill = pill
}

function scrollAndHighlight(
  range: Range,
  origin: { readonly top: number; readonly labels: ReturnPillLabels } | undefined,
  pillClassName: string,
  kbdClassName: string,
): boolean {
  const block = blockOf(range)
  if (block === null || !block.isConnected) return false
  const scroller = scrollToRange(range, block)
  showReturnPill(scroller, origin, pillClassName, kbdClassName)
  relandTimer = setTimeout(() => {
    if (range.startContainer.isConnected && !isInView(range, scroller)) {
      scrollToRange(range, block)
    }
  }, 150)
  const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  const cssHighlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
  if (HighlightCtor !== undefined && cssHighlights !== undefined) {
    cssHighlights.set(HIGHLIGHT_NAME, new HighlightCtor(range))
  }
  flashed = block
  flashed.removeAttribute('data-dqj-flash')
  void flashed.offsetWidth
  flashed.setAttribute('data-dqj-flash', '')
  clearTimer = setTimeout(clearQuoteHighlight, HIGHLIGHT_MS)
  return true
}

/**
 * Locate and scroll to the quoted text preceding `el` in the conversation container.
 * @param el - Quote chip element clicked by the user.
 * @param quote - Quoted Markdown or plain text.
 * @param labels - Localized return-pill copy.
 * @param classes - CSS Module class names for the return pill and keycap.
 * @returns True when a matching source passage was found and highlighted.
 */
export function jumpToQuotedText(
  el: Element,
  quote: string,
  labels: ReturnPillLabels,
  classes: { readonly returnPill: string; readonly returnKbd: string },
): boolean {
  clearQuoteHighlight()
  const found = findRange(el, quote)
  if (found === null) return false
  const origin = { top: found.root.scrollTop, labels }
  if (revealAncestors(found.range.startContainer, found.root)) {
    revealFrame = requestAnimationFrame(() => {
      revealFrame = requestAnimationFrame(() => {
        if (!el.isConnected) return
        const again = findRange(el, quote)
        scrollAndHighlight(again?.range ?? found.range, origin, classes.returnPill, classes.returnKbd)
      })
    })
    return true
  }
  return scrollAndHighlight(found.range, origin, classes.returnPill, classes.returnKbd)
}
