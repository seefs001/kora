/** Pure settled-Markdown inline entity matcher and segment contracts. */

/** Markdown inline node origin inspected by inline entity rules. */
export type MarkdownInlineSource = 'text' | 'inlineCode'

/** One half-open UTF-16 token span matched inside settled Markdown text or inline code. */
export interface MarkdownInlineToken {
  /** Inclusive UTF-16 start offset in the input string. */
  readonly start: number
  /** Exclusive UTF-16 end offset in the input string. */
  readonly end: number
  /** Nonempty keyed slot entry key dispatching the token renderer. */
  readonly kind: string
  /** Optional rule-supplied payload forwarded to the slot renderer. */
  readonly data?: Readonly<Record<string, unknown>>
}

/** Synchronous matcher rule contributing inline entity tokens for settled Markdown. */
export interface MarkdownInlineRule {
  /** Unique rule identifier; must be nonempty and not the reserved `text` ID. */
  readonly id: string
  /** Finite ascending priority used to break overlapping-match ties before span length and ID. */
  readonly order: number
  /** Markdown inline sources inspected by this rule; defaults to both `'text'` and `'inlineCode'`. */
  readonly sources?: readonly MarkdownInlineSource[]
  /**
   * Scan one settled Markdown text or inline-code value for candidate entity tokens.
   * @param text - Settled Markdown text or normalized inline-code content.
   * @param source - Whether `text` originated in plain text or inline code.
   * @returns Candidate tokens within `[0, text.length]`; invalid or overlapping spans are resolved by the registry.
   */
  match(text: string, source: MarkdownInlineSource): readonly MarkdownInlineToken[]
}

/** Ordered output slice produced when evaluating inline rules over one Markdown node. */
export type MarkdownInlineSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'token'; readonly text: string; readonly token: MarkdownInlineToken }

/** Input metadata for one settled Markdown link offered to {@link MarkdownLinkRule.match}. */
export interface MarkdownLinkInput {
  /** Sanitized absolute link destination. */
  readonly href: string
  /** Authored Markdown destination before URI normalization. */
  readonly authoredUrl: string
  /** Plain text extracted from the link's Markdown children. */
  readonly text: string
  /** Optional link title attribute authored in Markdown, when present. */
  readonly title?: string | undefined
  /** Whether the link wraps only images without visible text. */
  readonly imageOnly: boolean
}

/** One rule match claiming a settled Markdown link for a keyed slot renderer. */
export interface MarkdownLinkMatch {
  /** Nonempty keyed slot entry key dispatching the link renderer in `conversation.chat.markdown.link`. */
  readonly kind: string
  /** Optional rule-supplied payload forwarded to the slot renderer. */
  readonly data?: Readonly<Record<string, unknown>>
}

/** Synchronous matcher rule claiming settled Markdown links by destination or label. */
export interface MarkdownLinkRule {
  /** Unique rule identifier; must be nonempty. */
  readonly id: string
  /** Finite ascending priority; lowest `order` (then lexicographic `id`) wins when multiple rules match. */
  readonly order: number
  /**
   * Inspect one settled Markdown link and optionally claim it for a keyed slot renderer.
   * @param link - Sanitized link URL, authored destination, label text, and image-only flag.
   * @returns Match descriptor naming the slot entry key and optional payload, or `undefined` / `null` to pass.
   */
  match(link: MarkdownLinkInput): MarkdownLinkMatch | null | undefined
}
