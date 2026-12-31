/**
 * Composer service-tier selector (Standard / Fast / Ultrafast) for OpenAI Responses models.
 * Backed directly by `@deepseek-ai/dsh-llm-pi-ai`'s native `/service-tier/{state,set}` endpoints.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  HostObservable,
  PropsLocale,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelDirectoryState } from './directory.ts'
import css from './ServiceTierPicker.module.css'

type ServiceTierValue = 'priority' | 'ultrafast'

interface ServiceTierStoreState {
  readonly tiers: Readonly<Record<string, ServiceTierValue>>
  readonly providers: readonly string[]
  readonly ultrafastModels: readonly string[]
  readonly saving: boolean
  readonly failure: { readonly provider: string; readonly model: string; readonly message: string } | null
  readonly loaded: boolean
}

const listeners = new Set<() => void>()
let state: ServiceTierStoreState = {
  tiers: {},
  providers: [],
  ultrafastModels: [],
  saving: false,
  failure: null,
  loaded: false,
}
let inflightLoad: Promise<void> | null = null

function emit(): void {
  for (const fn of listeners) fn()
}

function setState(patch: Partial<ServiceTierStoreState>): void {
  state = { ...state, ...patch }
  emit()
}

function subscribeTierStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getTierSnapshot(): ServiceTierStoreState {
  return state
}

async function loadServiceTiers(): Promise<void> {
  if (inflightLoad !== null) return inflightLoad
  inflightLoad = fetch('/service-tier/state', {
    cache: 'no-store',
    headers: { accept: 'application/json' },
  })
    .then(async (res) => {
      if (!res.ok) return
      const data = await res.json() as {
        tiers?: Record<string, ServiceTierValue>
        responsesProviders?: string[]
        ultrafastModels?: string[]
      }
      setState({
        tiers: data.tiers ?? {},
        providers: Array.isArray(data.responsesProviders) ? data.responsesProviders : [],
        ultrafastModels: Array.isArray(data.ultrafastModels) ? data.ultrafastModels : [],
        loaded: true,
      })
    })
    .catch(() => {
      setState({ loaded: true })
    })
    .finally(() => {
      inflightLoad = null
    })
  return inflightLoad
}

async function updateServiceTier(
  provider: string,
  model: string,
  tier: ServiceTierValue | null,
): Promise<void> {
  if (state.saving) return
  setState({ saving: true, failure: null })
  try {
    const res = await fetch('/service-tier/set', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ provider, model, tier }),
    })
    const payload = await res.json().catch(() => ({})) as {
      tiers?: Record<string, ServiceTierValue>
      message?: string
    }
    if (!res.ok) {
      setState({
        saving: false,
        failure: { provider, model, message: payload.message ?? String(res.status) },
      })
      return
    }
    setState({
      tiers: payload.tiers ?? state.tiers,
      saving: false,
      failure: null,
    })
  } catch (error: unknown) {
    setState({
      saving: false,
      failure: {
        provider,
        model,
        message: error instanceof Error ? error.message : String(error),
      },
    })
  }
}

function BoltIcon({ active, double = false }: { readonly active: boolean; readonly double?: boolean }) {
  const viewWidth = double ? 26 : 16
  const width = double ? 22 : 16
  const fill = active ? 'currentColor' : 'none'
  return (
    <svg viewBox={`0 0 ${String(viewWidth)} 16`} width={width} height={15} aria-hidden="true">
      <path
        d="M9.2 1.5 3.5 9h4l-.8 5.5L12.5 7h-4z"
        fill={fill}
        stroke="currentColor"
        strokeWidth={1.05}
        strokeLinejoin="round"
      />
      {double ? (
        <path
          d="M9.2 1.5 3.5 9h4l-.8 5.5L12.5 7h-4z"
          transform="translate(10 0)"
          fill={fill}
          stroke="currentColor"
          strokeWidth={1.05}
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  )
}

function ChevronIcon() {
  return (
    <svg
      className={css.chev}
      viewBox="0 0 10 10"
      width={10}
      height={10}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.05}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 3.75 5 6.25 7.5 3.75" />
    </svg>
  )
}

/** Injected props supplied by `ui-model-selection` for {@link ServiceTierControl}. */
export interface ServiceTierControlInjected {
  /** Shared session model directory store. */
  readonly directory: HostObservable<ModelDirectoryState>
}

type ServiceTierControlProps = ServiceTierControlInjected
  & PropsLocale<'model'>
  & Pick<PropsRuntime<'conversation.input.right'>, 'useSession' | 'useDocumentPortal'>

/**
 * Composer control allowing Fast / Ultrafast `service_tier` selection for eligible OpenAI Responses models.
 * @param props - Slot props carrying model directory, session hooks, portal helper, and locale.
 * @returns The toggle button or tier dropdown menu, or `null` when the active model is ineligible.
 */
export function ServiceTierControl(props: ServiceTierControlProps) {
  const { directory, t, useSession, useDocumentPortal } = props
  const subagent = useSession(session => session.subagent)
  const dirState = useSyncExternalStore(
    fn => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const tierState = useSyncExternalStore(subscribeTierStore, getTierSnapshot)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const Portal = useDocumentPortal()

  useEffect(() => {
    if (!tierState.loaded) void loadServiceTiers()
  }, [tierState.loaded])

  const current = dirState.current
  const route = current !== null ? `${current.provider}/${current.model}` : ''
  const tier = route !== '' ? tierState.tiers[route] : undefined
  const active = tier !== undefined

  const handleSelect = useCallback((nextTier: ServiceTierValue | null): void => {
    if (current === null) return
    void updateServiceTier(current.provider, current.model, nextTier)
  }, [current])

  const toggleMenu = useCallback((): void => {
    setMenuOpen(prev => !prev)
  }, [])

  const closeMenu = useCallback((): void => {
    setMenuOpen(false)
  }, [])

  const onMenuSelect = useCallback((id: string): void => {
    setMenuOpen(false)
    if (id === 'priority' || id === 'ultrafast') handleSelect(id)
    else handleSelect(null)
  }, [handleSelect])

  const toggleFast = useCallback((): void => {
    handleSelect(active ? null : 'priority')
  }, [active, handleSelect])

  if (subagent !== null && subagent.address?.mode !== 'continuable') return null
  if (current === null || !tierState.providers.includes(current.provider)) return null

  const saving = tierState.saving
  const isUltrafastModel = tierState.ultrafastModels.includes(current.model)

  let selectedLabel = t('serviceTier.default')
  if (tier === 'ultrafast') selectedLabel = t('serviceTier.ultrafast')
  else if (tier === 'priority') selectedLabel = t('serviceTier.fast')

  const errorBanner = tierState.failure !== null
    && tierState.failure.provider === current.provider
    && tierState.failure.model === current.model
    ? (
      <Portal>
        <span role="alert" className={css.error}>
          {`${t('serviceTier.failed')}${tierState.failure.message}`}
        </span>
      </Portal>
    )
    : null

  if (isUltrafastModel) {
    const ariaLabel = `${t('serviceTier.speed')}: ${selectedLabel}`
    const triggerButton = (
      <Tooltip label={saving ? t('serviceTier.saving') : ariaLabel} side="top" portal>
        <Button
          ref={buttonRef}
          variant="ghost"
          size="sm"
          className={css.btn}
          disabled={saving}
          aria-busy={saving}
          data-active={String(active)}
          data-wide="true"
          aria-label={ariaLabel}
          aria-expanded={menuOpen}
          onClick={toggleMenu}
        >
          <BoltIcon active={active} double={tier === 'ultrafast'} />
          <span className={css.label}>{selectedLabel}</span>
          <ChevronIcon />
        </Button>
      </Tooltip>
    )
    return (
      <span className={css.wrap}>
        <Menu
          open={menuOpen}
          portal
          dense
          anchor={triggerButton}
          anchorRef={buttonRef}
          selectedIds={[tier ?? 'default']}
          items={[
            { id: 'default', label: t('serviceTier.default') },
            { id: 'priority', label: t('serviceTier.fast') },
            { id: 'ultrafast', label: t('serviceTier.ultrafast') },
          ]}
          onSelect={onMenuSelect}
          onClose={closeMenu}
        />
        {errorBanner}
      </span>
    )
  }

  const toggleLabel = `${t('serviceTier.speed')}: ${active ? t('serviceTier.fastOn') : t('serviceTier.fastOff')}`
  return (
    <span className={css.wrap}>
      <Tooltip label={saving ? t('serviceTier.saving') : toggleLabel} side="top" portal>
        <Button
          variant="ghost"
          size="sm"
          className={css.btn}
          disabled={saving}
          aria-busy={saving}
          data-active={String(active)}
          aria-pressed={active}
          aria-label={toggleLabel}
          onClick={toggleFast}
        >
          <BoltIcon active={active} />
          <span className={css.label}>{t('serviceTier.fast')}</span>
        </Button>
      </Tooltip>
      {errorBanner}
    </span>
  )
}
