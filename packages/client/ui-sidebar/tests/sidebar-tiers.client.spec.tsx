// @vitest-environment jsdom
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ILayout, MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { apply as applyEntryCustomization, inject as entryCustInject } from '@deepseek-ai/dsh-client-ui-entry-customization/client'
import { apply, inject } from '../src/client/index.ts'

const runtimes = new Set<SlotTestRuntime>()

afterEach(async () => {
  try {
    for (const runtime of runtimes) await runtime.dispose()
  } finally {
    runtimes.clear()
    cleanup()
    localStorage.clear()
  }
})

interface SpecPanel {
  id: string
  order: number
  label: string
  tier?: 'primary' | 'secondary'
}

const KORA_PANELS: readonly SpecPanel[] = [
  { id: 'plugins', order: 0, label: '插件' },
  { id: 'schedule', order: 10, label: '定时任务' },
  { id: 'machines', order: 15, label: '机器' },
  { id: 'session-groups', order: 21, label: '会话分组', tier: 'secondary' },
  { id: 'workspace-manager', order: 22, label: '工作区管理', tier: 'secondary' },
  { id: 'herdr', order: 24, label: 'Herdr', tier: 'secondary' },
  { id: 'chief-of-staff', order: 34, label: '总控工作台', tier: 'primary' },
  { id: 'task-board', order: 35, label: '任务看板', tier: 'primary' },
  { id: 'artifacts', order: 36, label: '作品', tier: 'primary' },
  { id: 'roles', order: 40, label: '角色', tier: 'secondary' },
  { id: 'cheat-sheet', order: 42, label: '技能与配方', tier: 'secondary' },
  { id: 'event-router', order: 44, label: '事件路由', tier: 'secondary' },
  { id: 'paseo-hub', order: 45, label: 'Paseo Hub', tier: 'secondary' },
  { id: 'acp-workbench', order: 46, label: 'ACP 工作台', tier: 'secondary' },
  { id: 'config-backup', order: 90, label: '配置备份', tier: 'secondary' },
]

async function bootSidebar(opts: { locale?: 'zh' | 'en'; withEntryCustomization?: boolean } = {}) {
  const runtime = await SlotTestRuntime.create()
  runtimes.add(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale(opts.locale ?? 'zh')
  const layout = {
    panelInfo: runtime.panelInfo,
    beginNavigation: vi.fn(() => new AbortController().signal),
    toggleSidebar: vi.fn(),
    selectPanel: vi.fn((activePanelId: MainPanelId | null) => { runtime.panelInfo.set({ activePanelId }) }),
    openRightbar: vi.fn(),
    closeRightbar: vi.fn(),
  } satisfies ILayout

  await runtime.mount({
    inject: ['slots'],
    apply(ctx: Context) {
      ctx.provide('shortcuts', { catalog: createSnapshotStore([]) } as never)
      ctx.provide('layout', layout)
      ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
      ctx.provide('locale', locale)
      ctx.effect(() => locale.register('common', { zh: commonZh, en: commonEn }), 'tier test: common')
      ctx.slots.installLocale(locale)
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'conversation' }, () => <p>Chat</p>))
    },
  })

  function Frame({ usePanelInfo, renderSlot }: PropsRuntime<'root'> & PropsRenderSlots<'sidebar' | 'main'>) {
    const activePanelId = usePanelInfo(info => info.activePanelId)
    return (
      <>
        <aside>{renderSlot('sidebar', { collapsed: false, width: 300, drawer: false, animating: false })}</aside>
        <main>{renderSlot('main', {}, { entryKey: activePanelId ?? 'conversation' })}</main>
      </>
    )
  }

  await runtime.root.declare({
    sidebar: { kind: 'single', scope: 'root' },
    main: { kind: 'keyed', scope: 'root' },
  }, Frame)
  await runtime.mount({ inject: [...inject], apply })
  if (opts.withEntryCustomization) {
    await runtime.mount({ inject: [...entryCustInject], apply: applyEntryCustomization })
  }

  for (const panel of KORA_PANELS) {
    const panelId = panel.id as MainPanelId
    await runtime.mount({
      inject: ['slots'],
      apply(ctx: Context) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panelId }, () => <h1>{panel.label}</h1>))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: panelId,
          order: panel.order,
          label: panel.label,
          ...(panel.tier !== undefined ? { tier: panel.tier } : {}),
        }, ({ size }: PropsRuntime<'sidebar.panellist'>) => <IconGlobeOutlineRegular size={size} />))
      },
    })
  }

  const view = runtime.renderRoot()
  return { runtime, layout, view }
}

describe('sidebar tiering and More tools drawer (W4)', () => {
  it('shows only 3 core primary entries + More tools (<= 4 top-level items) by default and supports pinning secondary tools', async () => {
    const { layout, view } = await bootSidebar({ locale: 'zh', withEntryCustomization: false })
    const navigation = await view.findByRole('navigation', { name: '全局面板' })
    const topLabels = within(navigation).getAllByRole('button')
      .map(btn => btn.getAttribute('aria-label'))
      .filter((lbl): lbl is string => lbl !== null && lbl.length > 0 && !lbl.startsWith('从侧边栏取消固定'))

    expect(topLabels).toEqual(['总控工作台', '任务看板', '作品', '更多工具'])
    expect(topLabels.length).toBeLessThanOrEqual(4)

    const moreBtn = within(navigation).getByRole('button', { name: '更多工具' })
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(moreBtn)
    expect(moreBtn.getAttribute('aria-expanded')).toBe('true')

    const menu = within(view.getByRole('menu'))
    expect(menu.getByRole('menuitem', { name: '角色' })).toBeTruthy()
    expect(menu.getByRole('menuitem', { name: '事件路由' })).toBeTruthy()

    // Open a secondary panel from the drawer
    fireEvent.click(menu.getByRole('menuitem', { name: '事件路由' }))
    expect(layout.selectPanel).toHaveBeenLastCalledWith('event-router')
    expect(moreBtn.getAttribute('data-has-active')).toBe('true')

    // User pins a secondary panel to the primary sidebar
    fireEvent.click(moreBtn)
    const menuAfter = within(view.getByRole('menu'))
    fireEvent.click(menuAfter.getByRole('menuitem', { name: '固定角色到侧边栏' }))
    await waitFor(() => {
      expect(within(navigation).getByRole('button', { name: '角色' })).toBeTruthy()
    })

    // User can unpin the pinned secondary panel back to More tools
    fireEvent.click(within(navigation).getByRole('button', { name: '从侧边栏取消固定角色' }))
    await waitFor(() => {
      expect(within(navigation).queryByRole('button', { name: '角色' })).toBeNull()
    })
  })

  it('integrates with ui-entry-customization with zero duplicate drawer items and persists user-pinned secondary tools', async () => {
    const { runtime, view } = await bootSidebar({ locale: 'zh', withEntryCustomization: true })
    const navigation = await view.findByRole('navigation', { name: '全局面板' })
    const topLabels = within(navigation).getAllByRole('button')
      .map(btn => btn.getAttribute('aria-label'))
      .filter((lbl): lbl is string => lbl !== null && lbl.length > 0 && !lbl.startsWith('从侧边栏取消固定'))

    expect(topLabels).toEqual(['总控工作台', '任务看板', '作品', '更多工具'])
    expect(topLabels.length).toBeLessThanOrEqual(4)

    fireEvent.click(within(navigation).getByRole('button', { name: '更多工具' }))
    const menu = within(view.getByRole('menu'))
    const roleItems = menu.getAllByRole('menuitem', { name: '角色' })
    expect(roleItems).toHaveLength(1)

    // Pin secondary tool via entry customization button
    fireEvent.click(menu.getByRole('menuitem', { name: '将角色固定到侧边栏' }))
    await waitFor(() => {
      expect(within(navigation).getByRole('button', { name: '角色' })).toBeTruthy()
    })

    // Persisted in localStorage across reload (SlotTestRuntime.dispose resets test storage, so simulate reload preservation)
    const persistedRaw = localStorage.getItem('dsh.slot.manual-order.sidebar.panellist.v1')
    expect(JSON.parse(persistedRaw ?? 'null')).toEqual({
      unpinned: [],
      pinned: ['roles'],
    })
    await runtime.dispose()
    runtimes.delete(runtime)
    cleanup()
    if (persistedRaw !== null) localStorage.setItem('dsh.slot.manual-order.sidebar.panellist.v1', persistedRaw)

    const reloaded = await bootSidebar({ locale: 'zh', withEntryCustomization: true })
    const nav2 = await reloaded.view.findByRole('navigation', { name: '全局面板' })
    expect(within(nav2).getByRole('button', { name: '角色' })).toBeTruthy()
  })
})
