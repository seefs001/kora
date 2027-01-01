import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sessionPanelCss = readFileSync(
  fileURLToPath(new URL('../src/client/SessionPanel.module.css', import.meta.url)),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, ' ')

const hoverCardCss = readFileSync(
  fileURLToPath(new URL('../../ui-primitives/src/client/HoverCard.module.css', import.meta.url)),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, ' ')

function declarationsOf(css: string, selector: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [, selectorList = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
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

describe('SessionPanel & HoverCard narrow-width overflow guards', () => {
  it('clips horizontal overflow across panel, sections, heads, bodies, and rows', () => {
    expect(declarationsOf(sessionPanelCss, '.panel')['overflow-x']).toBe('hidden')
    expect(declarationsOf(sessionPanelCss, '.section')['overflow-x']).toBe('clip')
    expect(declarationsOf(sessionPanelCss, '.body')['overflow-x']).toBe('clip')
    expect(declarationsOf(sessionPanelCss, '.head')).toMatchObject({
      'min-width': '0',
      overflow: 'hidden',
    })
    expect(declarationsOf(sessionPanelCss, '.panel :where([data-session-panel-row])')).toMatchObject({
      'min-width': '0',
      'max-width': '100%',
      overflow: 'hidden',
    })
  })

  it('keeps HoverCard root shrinkable inside flex rows and bounds card width to the viewport', () => {
    expect(declarationsOf(hoverCardCss, '.root')['min-width']).toBe('0')
    expect(declarationsOf(hoverCardCss, '.card')['max-width']).toBe('calc(100vw - 16px)')
  })
})
