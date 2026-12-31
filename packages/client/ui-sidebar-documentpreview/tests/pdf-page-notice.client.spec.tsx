// @vitest-environment jsdom
/** Toolbar notice for corrupted PDF pages, both standalone and forwarded through Office. */
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { PdfPageNoticeAction, type PdfPageNoticeActionProps } from '../src/client/pdf/PageNotice.tsx'
import { createPdfStore, type PdfState } from '../src/client/pdf/store.ts'
import { en as pdfEn, zh as pdfZh } from '../src/client/pdf/locales.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const Portal = createDocumentPortal(document)
const TAB_ID = 'pdf-tab' as TabId

function renderNotice(initial?: readonly number[], t = makeTranslate(pdfEn)) {
  const store = createPdfStore().create()
  const subscribe = (listener: () => void) => store.subscribe(listener)
  const snapshot = () => store.getSnapshot()
  const useStore = <T,>(selector: (state: PdfState) => T): T => selector(useSyncExternalStore(subscribe, snapshot))
  if (initial !== undefined) {
    for (const page of initial) store.actions.failPage(TAB_ID, page)
  }
  const props = {
    content: { kind: 'bytes', data: new Blob() },
    useTabInfo: () => ({ tab: { id: TAB_ID, signal: new AbortController().signal } }),
    useStore, actions: store.actions, useDocumentPortal: () => Portal, t,
  } as PdfPageNoticeActionProps
  const view = render(<PdfPageNoticeAction {...props} />)
  return { store, view }
}

it('shows nothing when no pages failed and lists failed pages in an anchored popover once reported', () => {
  const { store, view } = renderNotice()
  expect(view.container.childElementCount).toBe(0)
  act(() => {
    store.actions.failPage(TAB_ID, 5)
    store.actions.failPage(TAB_ID, 2)
  })
  const trigger = screen.getByRole('button', { name: makeTranslate(pdfEn)('viewFailedPages', { count: 2 }) })
  expect(trigger.closest('[data-pdf-page-warning]')).not.toBeNull()
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: pdfEn.failedPagesTitle })
  expect(dialog.textContent).toContain('PDF page 2')
  expect(dialog.textContent).toContain('PDF page 5')
  // Clearing failed pages removes the notice and closes the dialog so a later failure starts closed.
  act(() => { store.actions.clearFailedPages(TAB_ID) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(view.container.childElementCount).toBe(0)
  act(() => { store.actions.failPage(TAB_ID, 4) })
  expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('supports empty failed-page arrays and localized Chinese copy', () => {
  const emptyProps = {
    content: { kind: 'bytes', data: new Blob() },
    useTabInfo: () => ({ tab: { id: TAB_ID, signal: new AbortController().signal } }),
    useStore: <T,>(selector: (state: PdfState) => T): T => selector({ byTab: { [TAB_ID]: { position: { page: 1 }, failedPages: [] } } }),
    useDocumentPortal: () => Portal, t: makeTranslate(pdfZh),
  } as PdfPageNoticeActionProps
  const emptyView = render(<PdfPageNoticeAction {...emptyProps} />)
  expect(emptyView.container.childElementCount).toBe(0)
  emptyView.unmount()

  renderNotice([2], makeTranslate(pdfZh))
  fireEvent.click(screen.getByRole('button', { name: makeTranslate(pdfZh)('viewFailedPages', { count: 1 }) }))
  const dialog = screen.getByRole('dialog', { name: pdfZh.failedPagesTitle })
  expect(dialog.textContent).toContain('PDF 第 2 页')
})
