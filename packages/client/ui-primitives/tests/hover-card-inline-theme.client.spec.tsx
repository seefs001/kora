// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CSSProperties } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HoverCard } from '../src/client/index.ts'

const hoverCardCss = readFileSync(
  resolve(import.meta.dirname, '../src/client/HoverCard.module.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, ' ')

function declarationsOf(selector: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [, selectorList = '', body = ''] of hoverCardCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = selectorList.split(',').map(part => part.trim().replace(/\s+/g, ' '))
    if (!selectors.includes(selector.trim().replace(/\s+/g, ' '))) continue
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      result[part.slice(0, colon).trim()] = part.slice(colon + 1).trim().replace(/\s+/g, ' ')
    }
  }
  return result
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(any-hover: hover)' }))
})

describe('HoverCard inline width custom property & theme surface', () => {
  it('declares --dsh-hover-card-inline-width default 300px and .media.surfaceTheme overrides in CSS', () => {
    expect(declarationsOf('.media')['width']).toBe('var(--dsh-hover-card-inline-width, 300px)')
    expect(declarationsOf('.media.surfaceTheme')).toMatchObject({
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
      'backdrop-filter': 'none',
      'box-shadow': 'var(--dsw-elevation-panel)',
    })
  })

  it('defaults inline cards to 300px and supports --dsh-hover-card-inline-width with surface="theme"', () => {
    const defaultView = render(
      <HoverCard inline anchor={<button type="button">default</button>} content={<div>default preview</div>} />,
    )
    const defaultWrapper = screen.getByRole('button', { name: 'default' }).parentElement!
    defaultWrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 40, y: 40, width: 64, height: 22 })
    fireEvent.pointerEnter(defaultWrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const defaultCard = screen.getByText('default preview').parentElement as HTMLElement
    expect(defaultCard.style.width).toBe('300px')
    expect(defaultCard.style.maxWidth).toBe('300px')
    expect(defaultCard.className).toContain('media')
    expect(defaultCard.className).not.toContain('surfaceTheme')
    defaultView.unmount()

    const customStyle = { '--dsh-hover-card-inline-width': '348px' } as CSSProperties
    render(
      <div style={customStyle}>
        <HoverCard
          inline
          surface="theme"
          anchor={<button type="button">#8923</button>}
          content={<div>github preview</div>}
        />
      </div>,
    )
    const wrapper = screen.getByRole('button', { name: '#8923' }).parentElement!
    wrapper.getBoundingClientRect = () => DOMRect.fromRect({ x: 40, y: 40, width: 64, height: 22 })
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })

    const card = screen.getByText('github preview').parentElement as HTMLElement
    expect(card.style.width).toBe('348px')
    expect(card.style.maxWidth).toBe('348px')
    expect(card.style.getPropertyValue('--dsh-hover-card-inline-width')).toBe('348px')
    expect(card.className).toContain('media')
    expect(card.className).toContain('surfaceTheme')

    const bridge = document.querySelector<HTMLElement>('[data-hovercard-bridge]')!
    expect(bridge).not.toBeNull()
    expect(Number.parseFloat(bridge.style.width)).toBe(348)
    expect(Number.parseFloat(bridge.style.height)).toBe(8)
  })

  it('reads --dsh-hover-card-inline-width from HoverCard style or content root while preserving flip, Escape, and touch skip', () => {
    const contentStyle = { '--dsh-hover-card-inline-width': '348px' } as CSSProperties
    render(
      <HoverCard
        inline
        surface="theme"
        anchor={<button type="button">PR #42</button>}
        content={<div style={contentStyle}>bottom preview</div>}
      />,
    )
    const wrapper = screen.getByRole('button', { name: 'PR #42' }).parentElement!
    wrapper.getBoundingClientRect = () => DOMRect.fromRect({
      x: window.innerWidth - 100,
      y: window.innerHeight - 60,
      width: 80,
      height: 22,
    })

    // Touch entry is skipped.
    const touch = new Event('pointerover', { bubbles: true })
    Object.defineProperty(touch, 'pointerType', { value: 'touch' })
    fireEvent(wrapper, touch)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByText('bottom preview')).toBeNull()

    // Hover opens with 348px width and flips above the bottom anchor.
    fireEvent.pointerEnter(wrapper)
    act(() => { vi.advanceTimersByTime(500) })
    const card = screen.getByText('bottom preview').parentElement as HTMLElement
    Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 180 })
    Object.defineProperty(card, 'scrollHeight', { configurable: true, value: 180 })
    fireEvent.resize(window)

    expect(card.style.width).toBe('348px')
    expect(Number.parseFloat(card.style.left) + 348).toBe(window.innerWidth - 8)
    expect(Number.parseFloat(card.style.top) + 180).toBe(window.innerHeight - 68)

    // Escape dismisses cleanly.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText('bottom preview')).toBeNull()
  })
})
