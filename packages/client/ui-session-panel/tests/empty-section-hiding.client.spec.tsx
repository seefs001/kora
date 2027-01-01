// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { SlotTestRuntime, contextMenuHook, makeTranslate, responsiveHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SessionPanel } from '../src/client/SessionPanel.tsx'
import { zh } from '../src/client/locales.ts'
import type {
  SessionPanelActivityItemsBySession, SessionPanelProps, SessionPanelSection, SessionPanelVisibility,
} from '../src/client/slots.ts'

const SID = 'session-w3-panel' as SessionId
const t = makeTranslate(zh) as SessionPanelProps['t']
const DOCKED: SessionPanelVisibility = { pinned: true, overlay: null }

function selectorOf<T>(value: T) {
  return <S,>(select: (current: T) => S): S => select(value)
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function buildPanelProps(
  sections: readonly SessionPanelSection[],
  renderSlot: SessionPanelProps['renderSlot'],
): SessionPanelProps {
  const probeIds = new Set<string>()
  const activityItems: SessionPanelActivityItemsBySession = new Map([[SID, new Map()]])
  return {
    ...responsiveHooks({ matches: () => true }),
    sessionId: SID,
    useVisibility: selectorOf(DOCKED),
    useSections: selectorOf(sections),
    useProbes: <S,>(select: (probes: ReadonlyMap<string, boolean>) => S): S =>
      select(new Map([...probeIds].map(id => [id, true]))),
    useActivityItems: selectorOf(activityItems),
    watchActivityItems: vi.fn(() => () => {}),
    createProbeRef: (_sid, probe) => {
      probeIds.add(probe)
      return () => {}
    },
    closeOverlay: vi.fn(),
    moveSection: vi.fn(),
    renderSlot,
    useContextMenu: contextMenuHook(),
    t,
  } as SessionPanelProps
}

describe('W3 SessionPanel strict empty-section hiding', () => {
  it('hides custom plugin sections returning null with no shell heading and reveals them when live data arrives', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    await runtime.declare({ 'conversation.chat.aside': { kind: 'single', scope: 'session' } })
    await runtime.sessions.add({ id: SID })
    const session = runtime.sessions.retain(SID)
    onTestFinished(() => {
      cleanup()
      session.release()
    })
    await session.ready

    const sectionSlot = 'conversation.session.panel.section'
    const actionsSlot = 'conversation.session.panel.section.actions'
    const sections: readonly SessionPanelSection[] = [
      { id: 'chief-of-staff', label: '当前进展', kind: 'slot' },
      { id: 'task-board', label: '任务看板', kind: 'slot' },
      { id: 'github-panel', label: 'GitHub', kind: 'slot' },
      { id: 'herdr', label: '终端', kind: 'slot' },
      { id: 'cheat-sheet', label: '技能', kind: 'slot' },
    ]

    let toggleHerdr: ((active: boolean) => void) | undefined

    runtime.slots.register(
      {
        name: 'conversation.chat.aside',
        children: {
          [sectionSlot]: { kind: 'list', scope: 'session' },
          [actionsSlot]: { kind: 'keyed', scope: 'session' },
        },
      },
      ({ renderSlot }) => <SessionPanel {...buildPanelProps(sections, renderSlot)} />,
    )

    runtime.slots.register({ name: sectionSlot, id: 'chief-of-staff' }, () => <div data-testid="cos-live">1 项待确认</div>)
    runtime.slots.register({ name: sectionSlot, id: 'task-board' }, () => null)
    runtime.slots.register({ name: sectionSlot, id: 'github-panel' }, () => null)
    runtime.slots.register({ name: sectionSlot, id: 'cheat-sheet' }, () => null)
    runtime.slots.register({ name: sectionSlot, id: 'herdr' }, function DynamicHerdr() {
      const [active, setActive] = useState(false)
      toggleHerdr = setActive
      return active ? <div data-testid="herdr-live">dev-shell</div> : null
    })

    runtime.renderSlot('conversation.chat.aside', {}, { session })

    // Only chief-of-staff is exposed as a visible region; the 4 empty plugin sections render no heading shell.
    const shown = screen.getAllByRole('region')
    expect(shown.map(el => el.dataset.sessionPanelSection)).toEqual(['chief-of-staff'])
    for (const emptyId of ['task-board', 'github-panel', 'herdr', 'cheat-sheet']) {
      const sec = document.querySelector<HTMLElement>(`[data-session-panel-section="${emptyId}"]`)
      expect(sec).not.toBeNull()
      expect(sec?.hidden).toBe(true)
      expect(sec?.hasAttribute('data-section-empty')).toBe(true)
      expect(sec?.querySelector('h2')).toBeNull()
    }

    // Once herdr receives live terminal data, its section reveals automatically with heading and content.
    await act(async () => {
      toggleHerdr?.(true)
      await Promise.resolve()
    })
    const afterReveal = screen.getAllByRole('region')
    expect(afterReveal.map(el => el.dataset.sessionPanelSection)).toEqual(['chief-of-staff', 'herdr'])
    expect(screen.getByTestId('herdr-live').textContent).toBe('dev-shell')
    expect(document.querySelector('[data-session-panel-section="herdr"] h2')?.textContent).toBe('终端')
  })

  it('hides sections marked data-session-panel-empty and leaves zero visible regions when all custom sections are empty', () => {
    const sections: readonly SessionPanelSection[] = [
      { id: 'task-board', label: '任务看板', kind: 'slot' },
      { id: 'github-panel', label: 'GitHub', kind: 'slot' },
    ]
    const renderSlot = ((key: string, _owner: object, opts?: { only?: string }): ReactNode => {
      if (key === 'conversation.session.panel.section.actions') return null
      if (opts?.only === 'task-board') return <div data-session-panel-empty="true" />
      return null
    }) as SessionPanelProps['renderSlot']

    const { container } = render(<SessionPanel {...buildPanelProps(sections, renderSlot)} />)
    expect(screen.queryAllByRole('region')).toHaveLength(0)
    const allSections = Array.from(container.querySelectorAll<HTMLElement>('[data-session-panel-section]'))
    expect(allSections).toHaveLength(2)
    expect(allSections.every(sec => sec.hidden && sec.hasAttribute('data-section-empty') && sec.querySelector('h2') === null)).toBe(true)
  })
})
