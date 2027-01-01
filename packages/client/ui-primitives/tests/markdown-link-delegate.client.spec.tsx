// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HoverCard,
  MarkdownDelegateProvider,
  MarkdownText,
  type MarkdownDelegateLinkInfo,
  type MarkdownMenuTarget,
} from '../src/client/index.ts'
import { rangeToMarkdown } from '../src/client/markdown/range-to-markdown.ts'
import { markdownLabels } from './labels.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(any-hover: hover)' }))
})

function findTextNode(root: Node, substring: string): Text {
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current !== null) {
    if ((current.textContent ?? '').includes(substring)) return current as Text
    current = walker.nextNode()
  }
  throw new Error(`Text node containing ${JSON.stringify(substring)} not found`)
}

describe('MarkdownDelegate.renderLink', () => {
  it('delegates settled inline, autolink, and reference links while keeping streaming links native', () => {
    const calls: MarkdownDelegateLinkInfo[] = []
    const renderLink = vi.fn((info: MarkdownDelegateLinkInfo): ReactNode | undefined => {
      calls.push(info)
      if (!info.href.startsWith('https://github.com/')) return undefined
      return (
        <button type="button" data-testid={`pill:${info.text}`}>
          PR {info.text}
        </button>
      )
    })

    const markdown = [
      'See [#8923](https://github.com/org/repo/pull/8923 "Fix login"), [Ref][pr],',
      'https://github.com/org/repo/issues/42, [Docs](https://example.com/docs),',
      '[Local](src/app.ts#L10), and [Unsafe](javascript:alert(1)).',
      '',
      '[pr]: https://github.com/org/repo/pull/9001 "Ref title"',
    ].join('\n')

    const streamingView = render(
      <MarkdownDelegateProvider renderLink={renderLink} openFile={vi.fn()}>
        <MarkdownText text={markdown} streaming labels={markdownLabels} />
      </MarkdownDelegateProvider>,
    )
    expect(renderLink).not.toHaveBeenCalled()
    expect(streamingView.container.querySelectorAll('a').length).toBeGreaterThanOrEqual(4)
    expect(screen.queryByTestId('pill:#8923')).toBeNull()
    streamingView.unmount()

    render(
      <MarkdownDelegateProvider renderLink={renderLink} openFile={vi.fn()}>
        <MarkdownText text={markdown} labels={markdownLabels} />
      </MarkdownDelegateProvider>,
    )

    expect(screen.getByTestId('pill:#8923').textContent).toBe('PR #8923')
    expect(screen.getByTestId('pill:Ref').textContent).toBe('PR Ref')
    expect(screen.getByTestId('pill:https://github.com/org/repo/issues/42')).toBeTruthy()
    // Non-GitHub link fell back to native anchor; local file and unsafe link were not delegated.
    expect(calls.map(c => c.href)).toEqual([
      'https://github.com/org/repo/pull/8923',
      'https://github.com/org/repo/pull/9001',
      'https://github.com/org/repo/issues/42',
      'https://example.com/docs',
    ])
    expect(calls[0]?.title).toBe('Fix login')
    expect(calls[1]?.title).toBe('Ref title')
    expect(calls[0]?.streaming).toBe(false)
    expect(calls[0]?.imageOnly).toBe(false)
  })

  it('produces byte-identical DOM when renderLink returns undefined or defaultAnchor', () => {
    const markdown = [
      'Visit [Example](https://example.com/a) and [**Bold**][b] and [![CI](https://example.com/ci.png)](https://example.com/ci).',
      '',
      '[b]: https://example.com/b',
    ].join('\n')

    const baseline = render(
      <MarkdownDelegateProvider>
        <MarkdownText text={markdown} labels={markdownLabels} textInteractionSource />
      </MarkdownDelegateProvider>,
    )
    const baselineHtml = baseline.container.innerHTML
    baseline.unmount()

    const withUndefined = render(
      <MarkdownDelegateProvider renderLink={() => undefined}>
        <MarkdownText text={markdown} labels={markdownLabels} textInteractionSource />
      </MarkdownDelegateProvider>,
    )
    expect(withUndefined.container.innerHTML).toBe(baselineHtml)
    withUndefined.unmount()

    const withDefaultAnchor = render(
      <MarkdownDelegateProvider renderLink={({ defaultAnchor }) => defaultAnchor}>
        <MarkdownText text={markdown} labels={markdownLabels} textInteractionSource />
      </MarkdownDelegateProvider>,
    )
    expect(withDefaultAnchor.container.innerHTML).toBe(baselineHtml)
  })

  it('restores original Markdown links from rangeToMarkdown when selecting delegated pills', () => {
    const selectionRef = createRef<{ readonly readText: (source: HTMLElement, range: Range) => string | null }>()
    const markdown = [
      'Check [#8923](https://github.com/org/repo/pull/8923) and [Spec][s] next.',
      '',
      '[s]: https://github.com/org/repo/issues/12(v1)',
    ].join('\n')

    const renderLink = (info: MarkdownDelegateLinkInfo): ReactNode | undefined => (
      <HoverCard
        inline
        anchor={(
          <button type="button" data-testid={`pill:${info.text}`}>
            <span>PR {info.text}</span>
            <span>Fix auth crash</span>
            <span>Merged</span>
          </button>
        )}
        content={<div>Preview card body</div>}
      />
    )

    const view = render(
      <MarkdownDelegateProvider selectionRef={selectionRef} renderLink={renderLink}>
        <MarkdownText text={markdown} labels={markdownLabels} textInteractionSource />
      </MarkdownDelegateProvider>,
    )
    const source = view.container.querySelector<HTMLElement>('[data-text-interaction-source]')!

    const enrichedNode = findTextNode(source, 'Fix auth crash')
    const partial = document.createRange()
    partial.setStart(enrichedNode, 0)
    partial.setEnd(enrichedNode, 8)
    expect(rangeToMarkdown(source, partial)).toBe('[#8923](https://github.com/org/repo/pull/8923)')
    expect(selectionRef.current?.readText(source, partial)).toBe('[#8923](https://github.com/org/repo/pull/8923)')

    const all = document.createRange()
    all.selectNodeContents(source)
    expect(rangeToMarkdown(source, all)).toBe(
      'Check [#8923](https://github.com/org/repo/pull/8923) and [Spec](https://github.com/org/repo/issues/12\\(v1\\)) next.',
    )
  })

  it('preserves selection click guard, URL context menu triggers, and ignores portaled HoverCard events', () => {
    vi.useFakeTimers()
    const onPillClick = vi.fn()
    const onPortalAction = vi.fn()
    const onContextMenu = vi.fn()
    const onKeyDown = vi.fn()
    const targets: MarkdownMenuTarget[] = []

    const getTriggerProps = vi.fn((target: MarkdownMenuTarget) => {
      targets.push(target)
      return {
        tabIndex: 0,
        onContextMenu,
        onKeyDown,
      }
    })

    const renderLink = (info: MarkdownDelegateLinkInfo): ReactNode | undefined => (
      <HoverCard
        inline
        openDelayMs={100}
        anchor={(
          <button type="button" data-testid="gh-pill" onClick={onPillClick}>
            {info.text}
          </button>
        )}
        content={(
          <button type="button" data-testid="portal-action" onClick={onPortalAction}>
            Open in sidebar
          </button>
        )}
      />
    )

    const view = render(
      <MarkdownDelegateProvider getTriggerProps={getTriggerProps} renderLink={renderLink}>
        <MarkdownText text="See [#8923](https://github.com/org/repo/pull/8923) now." labels={markdownLabels} textInteractionSource />
      </MarkdownDelegateProvider>,
    )

    const pill = screen.getByTestId('gh-pill')
    expect(targets).toContainEqual({ kind: 'url', url: 'https://github.com/org/repo/pull/8923' })

    // Drag > 4px suppresses click.
    fireEvent.pointerDown(pill, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.click(pill, { button: 0, detail: 1, clientX: 25, clientY: 10 })
    expect(onPillClick).not.toHaveBeenCalled()

    // Multi-click suppresses click.
    fireEvent.click(pill, { button: 0, detail: 2 })
    expect(onPillClick).not.toHaveBeenCalled()

    // Active selection suppresses click.
    const textNode = findTextNode(view.container, 'See ')
    const range = document.createRange()
    range.setStart(textNode, 0)
    range.setEnd(textNode, 3)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    fireEvent.click(pill, { button: 0, detail: 1 })
    expect(onPillClick).not.toHaveBeenCalled()
    selection.removeAllRanges()

    // Normal click and keyboard activation succeed.
    fireEvent.pointerDown(pill, { button: 0, clientX: 10, clientY: 10 })
    fireEvent.click(pill, { button: 0, detail: 1, clientX: 11, clientY: 10 })
    expect(onPillClick).toHaveBeenCalledTimes(1)

    fireEvent.click(pill, { button: 0, detail: 0 })
    expect(onPillClick).toHaveBeenCalledTimes(2)

    // Right-click and keyboard menu gesture reach getTriggerProps.
    fireEvent.contextMenu(pill)
    expect(onContextMenu).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(pill, { key: 'F10', shiftKey: true })
    expect(onKeyDown).toHaveBeenCalledTimes(1)

    // HoverCard portal actions are not intercepted by delegated link wrapper even with an active selection.
    const hoverWrapper = pill.parentElement!
    fireEvent.pointerEnter(hoverWrapper)
    act(() => { vi.advanceTimersByTime(100) })
    const portalAction = screen.getByTestId('portal-action')
    selection.addRange(range)
    fireEvent.click(portalAction, { button: 0, detail: 1 })
    expect(onPortalAction).toHaveBeenCalledTimes(1)
    fireEvent.contextMenu(portalAction)
    expect(onContextMenu).toHaveBeenCalledTimes(1)
    selection.removeAllRanges()
  })
})
