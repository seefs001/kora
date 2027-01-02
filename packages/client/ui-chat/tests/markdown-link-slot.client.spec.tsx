// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import {
  SlotTestRuntime,
  allowAllAccess,
  bindSnapshotSelector,
  contextMenuHook,
  makeTranslate,
  responsiveHooks,
  stubConfigForm,
  syncedConfig,
  themeHooks,
  usePinnedBrowserLanguages,
} from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyMenus, inject as injectMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import {
  EMPTY_CONVERSATION_SNAPSHOT,
  apply as applyConversation,
  inject as injectConversation,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  apply as applyChat,
  inject as injectChat,
  type ChatViewSlotProps,
  type MarkdownLinkOwnerProps,
} from '@deepseek-ai/dsh-client-ui-chat/client'
import { MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { EMPTY_INBOX_DISPLAY, type SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { KeyedSnapshotSelectorHook, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationGroupData, GroupSnapshot } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { CHAT_SETTINGS_NAMESPACE, type ChatSettings } from '../src/chat-settings.ts'
import { ChatView } from '../src/client/chat/ChatView.tsx'
import { createChatStore } from '../src/client/stores.ts'
import { derivePresentationPolicy, type CollapseTiming, type FoldedReplies } from '../src/client/presentation-policy.ts'
import type { TranscriptViewMode } from '../src/chat-settings.ts'
import { en } from '../src/client/locale.ts'
import { chatSnapshotFixture } from './chat-snapshot-fixture.client.ts'
import { installTurnNavigatorObserver } from './turn-navigator-fixture.ts'
import { MarkdownLinkRegistry } from '../../ui-conversation/src/client/conversation/markdown-inline-registry.ts'
import { Context } from '@deepseek-ai/cordis'

usePinnedBrowserLanguages('zh-CN')

const SID = 'session-link-1' as SessionId
const MD_LABELS: MarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

beforeEach(() => {
  localStorage.clear()
  installTurnNavigatorObserver()
})

async function createRuntime() {
  const runtime = await SlotTestRuntime.create()
  runtime.ctx.provide('fileDrag', {
    actions: { prepare: async () => ({ start: () => true, release: () => {} }), reportFailure: () => {} },
    read: () => undefined,
  } satisfies import('@deepseek-ai/cordis').Context['fileDrag'])
  const chatSettings = stubConfigForm<ChatSettings>()
  runtime.ctx.provide('configForms', {
    developerTools: { enabled: createSnapshotStore(true) },
    get: (namespace: string) => namespace === CHAT_SETTINGS_NAMESPACE ? chatSettings.scope : stubConfigForm().scope,
  } as never)
  runtime.ctx.provide('connection', { state: createSnapshotStore('connected') } as never)
  runtime.ctx.provide('layout', { openRightbar: vi.fn(), closeRightbar: vi.fn() } as never)
  runtime.ctx.provide('sidebarRight', { openResource: vi.fn(), openTab: vi.fn() } as never)
  runtime.ctx.provide('sidebarRightTabs', {
    register: vi.fn(() => () => {}),
    get: vi.fn(() => ({})),
    subscribe: vi.fn(() => () => {}),
  } as never)
  runtime.ctx.provide('resources', { register: vi.fn(() => () => {}) } as never)
  runtime.ctx.provide('uiWorkspace', {
    openWorkspace: vi.fn(async (_workspaceId: WorkspaceId, beforeOpen: (id: SessionId) => void) => { beforeOpen(SID) }),
    openSession: vi.fn(),
  } as never)
  runtime.remote.provideNamespaces({ session: {} })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  await runtime.mount({ inject: [...injectMenus], apply: applyMenus }, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await runtime.root.declare({
    main: { kind: 'keyed', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
    'conversation.approval.detail': { kind: 'single', scope: 'session' },
    'settings.general.group.display.item': { kind: 'list', scope: 'root' },
    'settings.general.group.interaction.item': { kind: 'list', scope: 'root' },
  }, () => null)
  await runtime.mount({ inject: [...injectConversation], apply: applyConversation }, syncedConfig({
    busyEnter: 'queue',
    maxConcurrentFileUploads: 2,
  }))
  await runtime.mount({ inject: [...injectChat], apply: applyChat })
  return runtime
}

function bindKeyedSnapshotSelector<Value>(
  resolve: (key: string) => ObservableSnapshot<Value>,
): KeyedSnapshotSelectorHook<Value> {
  const hooks = new WeakMap<object, SnapshotSelectorHook<Value>>()
  return ((key: string, selector?: (value: Value) => unknown, equal?: (left: unknown, right: unknown) => boolean) => {
    const source = resolve(key)
    let useValue = hooks.get(source)
    if (useValue === undefined) {
      useValue = bindSnapshotSelector(source)
      hooks.set(source, useValue)
    }
    return useValue(selector ?? ((value: Value) => value), equal)
  }) as KeyedSnapshotSelectorHook<Value>
}

describe('conversation.chat.markdown.link slot', () => {
  it('declares conversation.chat.markdown.link as an inline keyed session slot and injects markdownLink', async () => {
    const runtime = await createRuntime()
    try {
      await runtime.sessions.add({ id: SID })
      using _ref = runtime.sessions.retain(SID)
      expect(runtime.slots.spec('conversation.chat.markdown.link')).toMatchObject({
        kind: 'keyed',
        scope: 'session',
        inline: true,
      })
      const view = runtime.slots.entries('conversation.view').find(entry => entry.options.id === 'chat')
      expect(view?.children?.['conversation.chat.markdown.link']).toMatchObject({
        kind: 'keyed',
        scope: 'session',
        inline: true,
      })
      const face = (view?.inject as ((sessionId: SessionId) => Record<string, unknown>) | undefined)?.(SID)
      const injectedLink = face?.markdownLink as {
        hasRules: () => boolean
        getSnapshot: () => number
        evaluate: (link: { href: string; authoredUrl: string; text: string; imageOnly: boolean }) => unknown
      } | undefined
      expect(injectedLink).toBeDefined()
      expect(injectedLink?.hasRules()).toBe(false)

      const dispose = runtime.ctx.uiConversation.markdownLink.register({
        id: 'test-gh',
        order: 10,
        match: link => link.href.includes('github.com') ? { kind: 'github', data: { num: 8923 } } : undefined,
      })
      expect(injectedLink?.hasRules()).toBe(true)
      expect(injectedLink?.evaluate({
        href: 'https://github.com/org/repo/pull/8923',
        authoredUrl: 'https://github.com/org/repo/pull/8923',
        text: '#8923',
        imageOnly: false,
      })).toEqual({ kind: 'github', data: { num: 8923 } })
      dispose()
      expect(injectedLink?.hasRules()).toBe(false)
    } finally {
      await runtime.dispose()
    }
  })

  it('wires ChatView markdownLink rules through MarkdownDelegateProvider and conversation.chat.markdown.link', () => {
    const ctx = new Context()
    const registry = new MarkdownLinkRegistry(ctx)
    const chat = createChatStore().create()
    const sessionStore = createSnapshotStore<SessionSnapshot>({
      sessionId: SID,
      inbox: EMPTY_INBOX_DISPLAY,
      running: false,
      removed: false,
      openState: 'open',
      openError: null,
      hasMore: false,
      loadingOlder: false,
      historyLoadStatus: 'idle',
      historyWasPartial: false,
      promptError: null,
      blank: false,
      subagent: null,
      lastAgentError: null,
      promptAttempted: true,
      awaitingFirstTurn: false,
    })
    const chatSnapshot = chatSnapshotFixture({})
    const chatSnapshotStore = createSnapshotStore(chatSnapshot)
    const convSnapshotStore = createSnapshotStore(EMPTY_CONVERSATION_SNAPSHOT)
    const presentationStore = derivePresentationPolicy(
      createSnapshotStore<TranscriptViewMode>('standard'),
      createSnapshotStore<CollapseTiming>('completion'),
      createSnapshotStore<FoldedReplies>('all'),
    )
    const interactionIdsStore = createSnapshotStore<readonly string[]>([])
    const sessionsStore = createSnapshotStore<SessionListState>({
      ids: [], byId: {}, phase: 'ready', projectionsBySession: {},
    })
    const workspacesStore = createSnapshotStore<WorkspaceSnapshot>({
      items: [], archivedSessionIds: [], pinnedSessionIds: [], deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
    })
    const absentGroup = createSnapshotStore<GroupSnapshot<ConversationGroupData<'chat'>> | undefined>(undefined)
    const useChatGroup = bindKeyedSnapshotSelector(() => absentGroup)

    const renderLinkSlot = vi.fn((owner: MarkdownLinkOwnerProps) => {
      if (owner.match.kind === 'fallback-demo') return owner.defaultAnchor
      return (
        <button type="button" data-testid={`slot-pill:${owner.text}`}>
          GH:{owner.text}
        </button>
      )
    })

    const markdown = 'See [#8923](https://github.com/org/repo/pull/8923), [Fallback](https://fallback.example/1), and [Plain](https://example.com).'
    const props: ChatViewSlotProps = {
      sessionId: SID,
      useSession: bindSnapshotSelector(sessionStore),
      useChat: bindSnapshotSelector(chatSnapshotStore),
      useChatNode: bindKeyedSnapshotSelector(key => chatSnapshot.nodes.source(key)),
      useChatNodeBottom: bindKeyedSnapshotSelector(key => chatSnapshot.nodes.bottomSource(key)),
      useChatNodeProcess: bindKeyedSnapshotSelector(key => chatSnapshot.nodes.processSource(key)),
      useChatGroup,
      useConversation: bindSnapshotSelector(convSnapshotStore),
      useTrajectory: () => { throw new Error('unused') },
      useSessions: bindSnapshotSelector(sessionsStore),
      usePanelInfo: selector => selector({ activePanelId: null }),
      useSessionRetainInfo: () => undefined,
      useSessionStatus: bindSnapshotSelector(createSnapshotStore<SessionStatusSnapshot>(new Map())),
      useWorkspaces: bindSnapshotSelector(workspacesStore),
      usePresentation: bindSnapshotSelector(presentationStore),
      useInteractionIds: bindSnapshotSelector(interactionIdsStore),
      useProjection: () => undefined,
      useResource: () => ({ status: 'none' as const, value: undefined, failure: undefined }),
      useInput: () => { throw new Error('unused') },
      inputActions: {
        insertQuote: () => false,
        captureInsertion: () => ({ start: 0, end: 0, draftRev: 0 }),
        insertText: () => false,
        setDraft: () => {},
        persistDraft: () => {},
        addAttachments: () => true,
        removeAttachment: () => {},
        pruneAttachments: () => {},
        submit: () => {},
      },
      ...allowAllAccess,
      ...themeHooks(),
      ...responsiveHooks(),
      useContextMenu: contextMenuHook(),
      useStore: bindSnapshotSelector(chat),
      actions: chat.actions,
      t: makeTranslate(en),
      fileDrag: { prepare: async () => ({ start: () => true, release: () => {} }), reportFailure: () => {} },
      resolveFilePath: p => p,
      dispatchInteraction: () => null,
      markdownLink: {
        subscribe: listener => registry.subscribe(listener),
        getSnapshot: () => registry.getSnapshot(),
        hasRules: () => registry.entries().length > 0,
        evaluate: link => registry.evaluate(link),
      },
      SessionProvider: ({ children }) => <>{children}</>,
      viewRequest: null,
      openView: vi.fn(),
      completeViewRequest: () => {},
      openFile: async () => {},
      openExternalLink: vi.fn(),
      loadOlder: vi.fn(),
      consumeOlder: () => false,
      loadThrough: async () => {},
      loadImage: Object.assign(async () => '', { peek: () => undefined }),
      chatScroll: { save: vi.fn(), read: () => null },
      forkAt: vi.fn(),
      inspectCall: undefined,
      inspectRequest: undefined,
      renderSlot: ((name: string, owner: unknown) => {
        if (name === 'conversation.chat.flow') {
          return (
            <div>
              <div data-testid="settled"><MarkdownText text={markdown} labels={MD_LABELS} /></div>
              <div data-testid="streaming"><MarkdownText text={markdown} streaming labels={MD_LABELS} /></div>
            </div>
          )
        }
        if (name === 'conversation.chat.markdown.link') {
          return renderLinkSlot(owner as MarkdownLinkOwnerProps)
        }
        return null
      }) as ChatViewSlotProps['renderSlot'],
    }

    const view = render(<ChatView {...props} />)
    const settled = screen.getByTestId('settled')
    const streaming = screen.getByTestId('streaming')

    // Before any rule registers, all links render natively.
    expect(settled.querySelectorAll('a')).toHaveLength(3)
    expect(renderLinkSlot).not.toHaveBeenCalled()

    // Registering rules live upgrades matching settled links while leaving streaming & non-matching links native.
    let disposeRule: (() => void) | undefined
    act(() => {
      disposeRule = registry.register({
        id: 'gh-rule',
        order: 10,
        match: (link) => {
          if (link.href.startsWith('https://github.com/')) return { kind: 'github', data: { host: 'github.com' } }
          if (link.href.startsWith('https://fallback.example/')) return { kind: 'fallback-demo' }
          return undefined
        },
      })
    })

    expect(screen.getByTestId('slot-pill:#8923').textContent).toBe('GH:#8923')
    expect(settled.querySelectorAll('a')).toHaveLength(2)
    expect(streaming.querySelectorAll('a')).toHaveLength(3)
    expect(renderLinkSlot).toHaveBeenCalledTimes(2)

    // Disposing the rule reverts back to native anchors live.
    act(() => { disposeRule?.() })
    expect(screen.queryByTestId('slot-pill:#8923')).toBeNull()
    expect(settled.querySelectorAll('a')).toHaveLength(3)
    view.unmount()
  })
})
