/** Literal display and jump-to-source interaction for text-derived quote nodes. */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import {
  IconCheckOutlineRegular,
  IconCopyOutlineRegular,
  QuotePreview,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { UserTextNodeProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { copyQuoteText, jumpToQuotedText, plainQuoteBody } from './quote-jump.ts'
import { en, type MessageQuotesKey } from './locales.ts'
import css from './QuotedUserText.module.css'

/**
 * Display decoded quote text with click-to-jump source highlighting and copy action.
 * @param props - the quote node produced by the registered blockquote matcher and locale bindings.
 * @returns the clickable excerpt, copy button, and missing-source notice.
 */
export function QuotedUserText({
  node,
  interactive,
  t,
}: UserTextNodeProps<'quote'> & Partial<PropsLocale<'messageQuotes'>>) {
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const [missing, setMissing] = useState(false)
  const [copied, setCopied] = useState(false)
  const translate = typeof t === 'function' ? t : (key: MessageQuotesKey) => en[key]

  useEffect(() => {
    if (!missing) return undefined
    const timer = setTimeout(() => setMissing(false), 3500)
    return () => clearTimeout(timer)
  }, [missing])

  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const text = node.data.text
  if (!interactive) {
    return <QuotePreview text={text} />
  }

  const activate = (event: MouseEvent | KeyboardEvent): void => {
    event.stopPropagation()
    const selection = window.getSelection()
    if (selection !== null && !selection.isCollapsed && triggerRef.current?.contains(selection.anchorNode) === true) {
      return
    }
    if (triggerRef.current === null) return
    const ok = jumpToQuotedText(
      triggerRef.current,
      text,
      { text: translate('quote.back'), hint: translate('quote.backHint') },
      { returnPill: css.returnPill ?? '', returnKbd: css.returnKbd ?? '' },
    )
    setMissing(!ok)
  }

  const onCopy = (event: MouseEvent | KeyboardEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const body = plainQuoteBody(text)
    if (body === '') return
    void copyQuoteText(body).then((ok) => {
      if (ok) setCopied(true)
    })
  }

  const copyBtn = (
    <span
      role="button"
      tabIndex={0}
      className={css.copy}
      data-copied={copied ? 'true' : undefined}
      aria-label={copied ? translate('quote.copied') : translate('quote.copy')}
      onClick={onCopy}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        onCopy(event)
      }}
    >
      {copied ? <IconCheckOutlineRegular size={13} /> : <IconCopyOutlineRegular size={13} />}
    </span>
  )

  return (
    <span className={css.wrap} data-quote-jump="">
      <span
        ref={triggerRef}
        role="button"
        tabIndex={0}
        className={css.trigger}
        title={translate('quote.jump')}
        aria-label={translate('quote.jump')}
        onClick={activate}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          activate(event)
        }}
      >
        <QuotePreview text={text} />
      </span>
      <Tooltip portal label={copied ? translate('quote.copied') : translate('quote.copy')} side="top" delayMs={400}>
        {copyBtn}
      </Tooltip>
      {missing ? <span className={css.hint} role="status">{translate('quote.notFound')}</span> : null}
    </span>
  )
}
