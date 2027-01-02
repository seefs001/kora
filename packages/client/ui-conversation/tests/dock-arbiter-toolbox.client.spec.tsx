// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  allowAllAccess, bindSnapshotSelector, contextMenuHook, makeTranslate, responsiveHooks,
  sessionSnapshot as sessionFixture, themeHooks,
} from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { ConversationContentProps } from '../src/client/contract/slots.ts'
import { EMPTY_CONVERSATION_SNAPSHOT } from '../src/client/contract/snapshot.ts'
import { SessionInputShell } from '../src/client/input/facade.ts'
import { zh } from '../src/client/locales.ts'
import { ConversationContent } from '../src/client/skeleton/ConversationContent.tsx'
import { InputBar, type InputBarProps } from '../src/client/skeleton/InputBar.tsx'
import {
  collapsedDockDescriptors, resolveActiveDockId, type DockDescriptor,
} from '../src/client/skeleton/dock-arbiter.ts'
import {
  COMPACT_RESIDENT_LEFT_BUTTONS, MAX_RESIDENT_LEFT_BUTTONS, partitionToolboxEntries,
  type ToolboxEntry,
} from '../src/client/skeleton/input-toolbox.ts'

const SID = 'session-w3' as SessionId
const t = makeTranslate(zh, commonZh)

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      addEventListener(): void {},
      removeEventListener(): void {},
    },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function buildConversationContentProps(renderDock: () => ReactNode): ConversationContentProps {
  const session = createSnapshotStore(sessionFixture(SID))
  const shell = new SessionInputShell({
    actx: {} as Context,
    defaultSink: vi.fn(async () => ({ kind: 'success' as const })),
    commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: (token: string) => token },
  })
  const sessions = createSnapshotStore<SessionListState>({
    ids: [SID],
    byId: {
      [SID]: {
        id: SID,
        displayTitle: 'W3 Test Session',
        cwd: '/projects/kora',
        running: false,
        retainedBy: { mainView: 1 },
        blank: false,
        updatedAt: 1,
      },
    },
    phase: 'ready',
    projectionsBySession: {},
  })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    deletingSessionIds: [],
    capabilities: { sessionDelete: false },
    state: 'idle',
    phase: 'ready',
    error: null,
  })
  const status = createSnapshotStore<SessionStatusSnapshot>(new Map())
  const composerBlock = createSnapshotStore<{ readonly reason: string } | undefined>(undefined)
  const workspaceMark = createSnapshotStore(false)

  const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as ConversationContentProps['useResource']
  const useProjection = ((_key: string, selector?: (v: unknown) => unknown) =>
    selector === undefined ? undefined : selector(undefined)) as ConversationContentProps['useProjection']
  const renderSlot = ((key: string, _owner: unknown, opts?: { children?: ReactNode }) => {
    if (key === 'conversation.hero.frame') return opts?.children ?? null
    if (key === 'conversation.input.dock') return renderDock()
    if (key === 'conversation.composer.bar') return <div data-testid="composer-bar-stub" />
    return null
  }) as ConversationContentProps['renderSlot']
  const renderSlotChain = ((_key: string, _owner: unknown, opts?: { fallback?: ReactNode }) =>
    opts?.fallback ?? null) as ConversationContentProps['renderSlotChain']
  const useFactorySlot: ConversationContentProps['useFactorySlot'] = () => () => null
  const renderFactorySlot = (() => null) as ConversationContentProps['renderFactorySlot']

  const props: ConversationContentProps = {
    sessionId: SID,
    phase: 'active',
    hero: false,
    variant: 'main',
    SessionProvider: ({ children }) => children,
    usePanelInfo: selector => selector({ activePanelId: null }),
    useSession: bindSnapshotSelector(session),
    useConversation: bindSnapshotSelector(createSnapshotStore(EMPTY_CONVERSATION_SNAPSHOT)),
    useSessions: bindSnapshotSelector(sessions),
    useSessionStatus: bindSnapshotSelector(status),
    useSessionRetainInfo: () => undefined,
    useResource,
    useWorkspaces: bindSnapshotSelector(workspaces),
    useInput: bindSnapshotSelector(shell.state),
    inputActions: shell.actions,
    useComposerBlock: bindSnapshotSelector(composerBlock),
    useWorkspaceMark: bindSnapshotSelector(workspaceMark),
    useProjection,
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks({ mobile: false }),
    ...themeHooks(),
    moveDraft: vi.fn(),
    onWorkspaceSelected: vi.fn(async () => {}),
    useFactorySlot,
    renderFactorySlot,
    renderSlot,
    renderSlotChain,
    t,
  }
  return props
}

function buildInputBarProps(options: {
  leftItems?: ReactNode
  compact?: boolean
}): InputBarProps {
  const session = createSnapshotStore(sessionFixture(SID))
  const shell = new SessionInputShell({
    actx: {} as Context,
    defaultSink: vi.fn(async () => ({ kind: 'success' as const })),
    commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: (token: string) => token },
  })
  const sessions = createSnapshotStore<SessionListState>({
    ids: [],
    byId: {},
    phase: 'ready',
    projectionsBySession: {},
  })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    deletingSessionIds: [],
    capabilities: { sessionDelete: false },
    state: 'idle',
    phase: 'ready',
    error: null,
  })
  const fileUploads = createSnapshotStore({})
  const busyEnter = createSnapshotStore<'queue' | 'steer'>('queue')
  const stopShortcut = createSnapshotStore<readonly string[]>([])
  const menuLauncher = createSnapshotStore<string | null>(null)
  const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as InputBarProps['useResource']
  const useProjection = ((_key: string, selector?: (v: unknown) => unknown) =>
    selector === undefined ? undefined : selector(undefined)) as InputBarProps['useProjection']
  const renderSlot = ((key: string) => {
    if (key === 'conversation.input.left') return options.leftItems ?? null
    return null
  }) as InputBarProps['renderSlot']
  const renderSlotChain = ((_key: string, _owner: unknown, opts?: { fallback?: ReactNode }) =>
    opts?.fallback ?? null) as InputBarProps['renderSlotChain']

  const props: InputBarProps = {
    usePanelInfo: selector => selector({ activePanelId: null }),
    sessionId: SID,
    SessionProvider: ({ children }) => children,
    useSession: bindSnapshotSelector(session),
    useConversation: bindSnapshotSelector(createSnapshotStore(EMPTY_CONVERSATION_SNAPSHOT)),
    useSessionStatus: bindSnapshotSelector(createSnapshotStore(new Map())),
    useSessionRetainInfo: () => undefined,
    useResource,
    useSessions: bindSnapshotSelector(sessions),
    useWorkspaces: bindSnapshotSelector(workspaces),
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks({ mobile: false }),
    ...themeHooks(),
    useProjection,
    useInput: bindSnapshotSelector(shell.state),
    inputActions: shell.actions,
    keyboard: shell,
    addFiles: () => null,
    useFileUploads: bindSnapshotSelector(fileUploads),
    retryFileUpload: undefined,
    registerFileIntake: () => () => {},
    removeAttachment: vi.fn(),
    resolveDraftAttachments: () => [],
    toggleCommandMenu: vi.fn(),
    useBusyEnter: bindSnapshotSelector(busyEnter),
    retry: vi.fn(),
    resumeQueue: vi.fn(async () => {}),
    useStopShortcut: bindSnapshotSelector(stopShortcut),
    useNotices: bindSnapshotSelector(shell.notices),
    useLexicon: bindSnapshotSelector(shell.lexicon),
    useMenuLauncher: bindSnapshotSelector(menuLauncher),
    stop: vi.fn(),
    t,
    renderSlot,
    renderSlotChain,
    variant: 'composer',
    occurrence: 'main',
    compact: options.compact ?? false,
  }
  return props
}

describe('W3 single-active conversation.input.dock arbiter', () => {
  it('elects one primary dock and collapses concurrent annotations, queue, and CoS docks into switchable micro-capsules', async () => {
    function DockHarness() {
      const [showAnnotations, setShowAnnotations] = useState(true)
      const [showQueue, setShowQueue] = useState(true)
      const [showCos, setShowCos] = useState(true)

      const props = buildConversationContentProps(() => (
        <div data-slot="conversation.input.dock" style={{ display: 'contents' }}>
          <div data-plugin="annotations" data-slot-item="" style={{ display: 'contents' }}>
            {showAnnotations && (
              <div
                data-testid="dock-annotations"
                data-input-dock-id="annotations"
                data-input-dock-priority="85"
                data-input-dock-label="批注"
                data-input-dock-count="2"
                data-input-dock-tone="warn"
              >
                2 条待发批注
              </div>
            )}
          </div>
          <div data-plugin="queue" data-slot-item="" style={{ display: 'contents' }}>
            {showQueue && (
              <div
                data-testid="dock-queue"
                data-queue-dock=""
                data-input-dock-id="queue"
                data-input-dock-priority="75"
                data-input-dock-label="排队消息"
                data-input-dock-count="1"
                data-input-dock-tone="warn"
              >
                1 条排队消息
              </div>
            )}
          </div>
          <div data-plugin="chief-of-staff" data-slot-item="" style={{ display: 'contents' }}>
            {showCos && (
              <div
                data-testid="dock-cos"
                data-cos-dock="dsh"
                data-input-dock-id="chief-of-staff"
                data-input-dock-priority="60"
                data-input-dock-label="Kora UI/UX 改造"
                data-input-dock-count="3/5"
                data-input-dock-tone="accent"
              >
                正在推进：Kora UI/UX 改造 3/5
              </div>
            )}
          </div>
        </div>
      ))

      return (
        <>
          <button type="button" data-testid="hide-cos" onClick={() => { setShowCos(false) }}>hide-cos</button>
          <button type="button" data-testid="hide-queue" onClick={() => { setShowQueue(false) }}>hide-queue</button>
          <button type="button" data-testid="hide-ann" onClick={() => { setShowAnnotations(false) }}>hide-ann</button>
          <ConversationContent {...props} />
        </>
      )
    }

    const { container } = render(<DockHarness />)
    const arbiter = container.querySelector<HTMLElement>('[data-input-dock-arbiter]')!
    expect(arbiter.getAttribute('data-dock-count')).toBe('3')
    expect(arbiter.getAttribute('data-dock-active')).toBe('annotations')

    // Exactly 1 active primary dock is visible; the other 2 stay mounted but collapsed.
    const activeItems = container.querySelectorAll('[data-slot-item][data-dock-state="active"]')
    const collapsedItems = container.querySelectorAll('[data-slot-item][data-dock-state="collapsed"]')
    expect(activeItems).toHaveLength(1)
    expect(collapsedItems).toHaveLength(2)
    expect(screen.getByTestId('dock-annotations').closest('[data-slot-item]')?.hasAttribute('hidden')).toBe(false)
    expect(screen.getByTestId('dock-queue').closest('[data-slot-item]')?.hasAttribute('hidden')).toBe(true)
    expect(screen.getByTestId('dock-cos').closest('[data-slot-item]')?.hasAttribute('hidden')).toBe(true)

    // Micro-capsule switcher exposes the 2 collapsed docks in priority order.
    const capsules = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-dock-capsule]'))
    expect(capsules.map(btn => btn.getAttribute('data-dock-capsule'))).toEqual(['queue', 'chief-of-staff'])
    expect(capsules[1]?.textContent).toContain('Kora UI/UX 改造')
    expect(capsules[1]?.textContent).toContain('3/5')

    // Clicking the CoS micro-capsule switches primary focus in one click.
    fireEvent.click(capsules[1]!)
    expect(arbiter.getAttribute('data-dock-active')).toBe('chief-of-staff')
    expect(screen.getByTestId('dock-cos').closest('[data-slot-item]')?.hasAttribute('hidden')).toBe(false)
    expect(screen.getByTestId('dock-annotations').closest('[data-slot-item]')?.hasAttribute('hidden')).toBe(true)
    expect(screen.getByTestId('dock-queue').closest('[data-slot-item]')?.hasAttribute('hidden')).toBe(true)
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>('[data-dock-capsule]'))
        .map(btn => btn.getAttribute('data-dock-capsule')),
    ).toEqual(['annotations', 'queue'])

    // When the focused CoS dock deactivates, focus falls back deterministically to annotations (priority 85).
    await act(async () => { fireEvent.click(screen.getByTestId('hide-cos')) })
    expect(arbiter.getAttribute('data-dock-count')).toBe('2')
    expect(arbiter.getAttribute('data-dock-active')).toBe('annotations')
    expect(container.querySelectorAll('[data-dock-capsule]')).toHaveLength(1)

    // With only 1 active dock left, no micro-capsule noise is rendered.
    await act(async () => { fireEvent.click(screen.getByTestId('hide-queue')) })
    expect(arbiter.getAttribute('data-dock-count')).toBe('1')
    expect(container.querySelector('[data-input-dock-capsules]')).toBeNull()

    // With 0 active docks, the arbiter marks count=0 and hides completely.
    await act(async () => { fireEvent.click(screen.getByTestId('hide-ann')) })
    expect(arbiter.getAttribute('data-dock-count')).toBe('0')
  })

  it('enforces <= 44px compact single-line dock height in ConversationRoot.module.css and deterministic tie-breaking', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../src/client/skeleton/ConversationRoot.module.css'), 'utf8')
    expect(css).toMatch(/\.dockArbiter\s*\{[\s\S]*?max-height:\s*44px/)
    expect(css).toMatch(/\.dockStage\s*\{[\s\S]*?max-height:\s*44px/)

    const items: DockDescriptor[] = [
      { id: 'chief-of-staff', priority: 60, label: 'CoS', count: '2/4', tone: 'accent', expanded: false, domOrder: 0 },
      { id: 'annotations', priority: 85, label: '批注', count: '1', tone: 'warn', expanded: false, domOrder: 1 },
      { id: 'queue', priority: 75, label: '排队', count: '3', tone: 'warn', expanded: false, domOrder: 2 },
    ]
    expect(resolveActiveDockId(items, null)).toBe('annotations')
    expect(collapsedDockDescriptors(items, 'annotations').map(item => item.id)).toEqual(['queue', 'chief-of-staff'])
  })
})

describe('W3 input.left unified toolbox convergence', () => {
  it('caps resident input.left buttons at <= 3, ignores hidden ACP permission guard, and triggers overflow tools via toolbox menu', () => {
    const onSkills = vi.fn()
    const onSnippets = vi.fn()
    const onAutoReview = vi.fn()

    const leftItems = (
      <div data-slot="conversation.input.left" style={{ display: 'contents' }}>
        <div data-plugin="acp-workbench" data-slot-item="" style={{ display: 'contents' }}>
          <span className="aw-acp-permission-guard" data-acp-permission-hidden="true" hidden aria-hidden="true" />
        </div>
        <div data-plugin="agent-preset" data-slot-item="" style={{ display: 'contents' }}>
          <span data-input-toolbox-id="agent-preset" data-input-toolbox-tier="primary" data-input-toolbox-label="智能体模式">
            <button type="button" data-testid="btn-preset">智能体模式</button>
          </span>
        </div>
        <div data-plugin="roles" data-slot-item="" style={{ display: 'contents' }}>
          <span data-input-toolbox-id="roles" data-input-toolbox-tier="secondary" data-input-toolbox-label="架构师">
            <button type="button" data-testid="btn-roles">架构师</button>
          </span>
        </div>
        <div data-plugin="cheat-sheet" data-slot-item="" style={{ display: 'contents' }}>
          <span data-composer-auxiliary="" data-input-toolbox-id="cheat-sheet" data-input-toolbox-tier="overflow" data-input-toolbox-label="技能" data-input-toolbox-badge="2">
            <button type="button" data-testid="btn-skills" onClick={onSkills}>技能</button>
          </span>
        </div>
        <div data-plugin="prompt-shortcut" data-slot-item="" style={{ display: 'contents' }}>
          <span data-composer-auxiliary="" data-input-toolbox-id="prompt-shortcut" data-input-toolbox-tier="overflow" data-input-toolbox-label="快捷片段">
            <button type="button" data-testid="btn-snippets" onClick={onSnippets}>快捷片段</button>
          </span>
        </div>
        <div data-plugin="auto-review-model" data-slot-item="" style={{ display: 'contents' }}>
          <span data-composer-auxiliary="" data-input-toolbox-id="auto-review-model" data-input-toolbox-tier="overflow" data-input-toolbox-label="自动审核">
            <button type="button" data-testid="btn-arm" onClick={onAutoReview}>自动审核</button>
          </span>
        </div>
      </div>
    )

    const { container } = render(<InputBar {...buildInputBarProps({ leftItems })} />)

    // Visible inline slot items + toolbox trigger must be <= 3.
    const visibleSlotItems = Array.from(
      container.querySelectorAll<HTMLElement>('[data-slot="conversation.input.left"] > [data-slot-item]'),
    ).filter(item => !item.hidden && item.querySelector('[data-acp-permission-hidden]') === null)
    const trigger = container.querySelector<HTMLButtonElement>('[data-input-toolbox-trigger]')
    expect(trigger).not.toBeNull()
    expect(visibleSlotItems).toHaveLength(2)
    expect(visibleSlotItems.length + 1).toBeLessThanOrEqual(MAX_RESIDENT_LEFT_BUTTONS)

    // Hidden ACP permission guard stays untouched and excluded from toolbox count.
    expect(trigger?.textContent).toContain('3')
    expect(container.querySelector('[data-acp-permission-hidden="true"]')?.closest('[data-slot-item]')?.hasAttribute('data-toolbox-hidden')).toBe(false)

    // Opening unified toolbox lists all 3 overflow tools and invokes the real underlying control on click.
    fireEvent.click(trigger!)
    const menu = container.querySelector<HTMLElement>('[data-input-toolbox-menu]')
    expect(menu).not.toBeNull()
    const menuItems = Array.from(menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    expect(menuItems.map(item => item.getAttribute('data-input-toolbox-item'))).toEqual([
      'cheat-sheet',
      'prompt-shortcut',
      'auto-review-model',
    ])

    act(() => {
      fireEvent.click(menuItems[1]!)
    })
    expect(onSnippets).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-input-toolbox-menu]')).toBeNull()
  })

  it('keeps resident buttons <= 2 in compact/narrow mode and preserves nowrap zero-overflow CSS at 390px', () => {
    const entries: ToolboxEntry[] = [
      { id: 'preset', label: '模式', badge: undefined, tier: 'primary', domOrder: 0, activeOpen: false },
      { id: 'roles', label: '角色', badge: undefined, tier: 'secondary', domOrder: 1, activeOpen: false },
      { id: 'cheat-sheet', label: '技能', badge: '1', tier: 'overflow', domOrder: 2, activeOpen: false },
      { id: 'prompt-shortcut', label: '片段', badge: undefined, tier: 'overflow', domOrder: 3, activeOpen: false },
      { id: 'auto-review-model', label: '审核', badge: undefined, tier: 'overflow', domOrder: 4, activeOpen: false },
    ]
    const desktop = partitionToolboxEntries(entries, { compact: false })
    expect(desktop.inlineIds.size + 1).toBeLessThanOrEqual(MAX_RESIDENT_LEFT_BUTTONS)
    const compact = partitionToolboxEntries(entries, { compact: true })
    expect(compact.inlineIds.size + 1).toBeLessThanOrEqual(COMPACT_RESIDENT_LEFT_BUTTONS)

    const css = readFileSync(resolve(import.meta.dirname, '../src/client/skeleton/InputBar.module.css'), 'utf8')
    expect(css).toMatch(/\.tools\s*\{[\s\S]*?flex-wrap:\s*nowrap/)
    expect(css).toMatch(/@container\s*\(max-width:\s*460px\)\s*\{[\s\S]*?\.row\s*\{[\s\S]*?flex-wrap:\s*nowrap/)
    expect(css).toMatch(/@media\s*\(max-width:\s*480px\)\s*\{[\s\S]*?\.row\s*\{[\s\S]*?flex-wrap:\s*nowrap/)
  })
})
