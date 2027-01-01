// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { MarkdownLinkRegistry } from '../src/client/conversation/markdown-inline-registry.ts'
import type { MarkdownLinkInput } from '../src/client/contract/markdown-inline.ts'

const SAMPLE_LINK: MarkdownLinkInput = {
  href: 'https://github.com/org/repo/pull/8923',
  authoredUrl: 'https://github.com/org/repo/pull/8923',
  text: '#8923',
  imageOnly: false,
}

describe('MarkdownLinkRegistry', () => {
  it('orders rules by (order, id), returns the first nonempty match, and bumps revision on register/dispose', () => {
    const ctx = new Context()
    const registry = new MarkdownLinkRegistry(ctx)
    const listener = vi.fn()
    const unsubscribe = registry.subscribe(listener)

    expect(registry.getSnapshot()).toBe(0)
    expect(registry.evaluate(SAMPLE_LINK)).toBeUndefined()

    const disposeLate = registry.register({
      id: 'b-rule',
      order: 20,
      match: () => ({ kind: 'late', data: { source: 'late' } }),
    })
    expect(registry.getSnapshot()).toBe(1)
    expect(registry.evaluate(SAMPLE_LINK)).toEqual({ kind: 'late', data: { source: 'late' } })

    const disposeEarlyB = registry.register({
      id: 'b-early',
      order: 10,
      match: () => ({ kind: 'early-b' }),
    })
    const disposeEarlyA = registry.register({
      id: 'a-early',
      order: 10,
      match: link => link.href.includes('/pull/') ? { kind: 'github', data: { pr: 8923 } } : null,
    })

    expect(registry.getSnapshot()).toBe(3)
    expect(registry.evaluate(SAMPLE_LINK)).toEqual({ kind: 'github', data: { pr: 8923 } })
    expect(registry.evaluate({ ...SAMPLE_LINK, href: 'https://github.com/org/repo/issues/1' })).toEqual({ kind: 'early-b' })

    disposeEarlyA()
    disposeEarlyA()
    expect(registry.getSnapshot()).toBe(4)
    expect(registry.evaluate(SAMPLE_LINK)).toEqual({ kind: 'early-b' })

    disposeEarlyB()
    disposeLate()
    expect(registry.getSnapshot()).toBe(6)
    expect(registry.entries()).toHaveLength(0)
    expect(registry.evaluate(SAMPLE_LINK)).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(6)

    unsubscribe()
  })

  it('rejects empty IDs, duplicate IDs, and non-finite orders', () => {
    const ctx = new Context()
    const registry = new MarkdownLinkRegistry(ctx)
    expect(() => registry.register({ id: '', order: 0, match: () => undefined })).toThrow('must not be empty')
    expect(() => registry.register({ id: 'bad-order', order: Number.NaN, match: () => undefined })).toThrow('must be finite')
    expect(() => registry.register({ id: 'inf-order', order: Number.POSITIVE_INFINITY, match: () => undefined })).toThrow('must be finite')

    const dispose = registry.register({ id: 'dup', order: 1, match: () => undefined })
    expect(() => registry.register({ id: 'dup', order: 2, match: () => undefined })).toThrow('already registered')
    dispose()
  })

  it('isolates throwing rules and skips empty-kind matches', () => {
    const ctx = new Context()
    const registry = new MarkdownLinkRegistry(ctx)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      registry.register({
        id: 'throws',
        order: 1,
        match: () => { throw new Error('boom') },
      })
      registry.register({
        id: 'empty-kind',
        order: 2,
        match: () => ({ kind: '' }),
      })
      registry.register({
        id: 'fallback',
        order: 3,
        match: () => ({ kind: 'github' }),
      })

      expect(registry.evaluate(SAMPLE_LINK)).toEqual({ kind: 'github' })
      expect(errorSpy).toHaveBeenCalledOnce()
    } finally {
      errorSpy.mockRestore()
    }
  })
})
