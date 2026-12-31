/**
 * Shares one lazily created ModelDirectory between the composer and /model for each Session ID. Release
 * the directory when its owning scope ends.
 * @see [Understand the implementation](../../README.md#understand-the-implementation)
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SelectOption } from '@deepseek-ai/dsh-client-commands/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { ModelCatalogDirectory, type ModelCatalogState } from './catalog.ts'
import { ModelDirectory, type ModelDirectoryState } from './directory.ts'
import { pickerGroups } from './provider-order.ts'

/** Context passed to {@link ModelSelectionHook} before submitting a model selection. */
export interface ModelSelectionHookContext {
  readonly sessionId: SessionId
  readonly state: ModelDirectoryState
}

/**
 * Official hook invoked before {@link ModelDirectory.select} submits a selection to the Host
 * (for example, restoring remembered per-model reasoning effort when switching models).
 */
export type ModelSelectionHook = (
  selection: ModelSelection,
  context: ModelSelectionHookContext,
) => ModelSelection | Promise<ModelSelection>

/** Context passed to {@link ModelCommandOptionsHook.transformOptions}. */
export interface ModelCommandOptionsContext {
  readonly sessionId: SessionId
  readonly state: ModelDirectoryState
}

/**
 * Official hook for transforming `/model` popup options (ordering, pinning, grouping) and
 * mapping custom option ids back to their canonical `provider/model` row id on selection.
 */
export interface ModelCommandOptionsHook {
  /** Sort priority among registered option hooks (lower runs first; default 0). */
  readonly order?: number
  /** Reorder, pin, or augment `/model` popup options. */
  readonly transformOptions: (
    options: readonly SelectOption[],
    context: ModelCommandOptionsContext,
  ) => readonly SelectOption[] | Promise<readonly SelectOption[]>
  /** Normalize a picked option id back to its underlying `provider/model` row id. */
  readonly resolveOptionId?: (optionId: string) => string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    modelDirectories: ModelDirectoryResolver
  }
}

/** Live mutable state in one holder (service methods run behind the caller-ctx tracker). */
interface LiveState {
  /** Directories keyed by Client binding, removed by their scope disposer. */
  readonly directories: WeakMapWithValues<SessionBinding, ModelDirectory>
  /** Registered selection hooks (e.g. reasoning effort memory), in registration order. */
  readonly selectionHooks: ModelSelectionHook[]
  /** Registered `/model` command option hooks (e.g. favorites pinning), sorted by order. */
  readonly commandOptionsHooks: ModelCommandOptionsHook[]
}

/** The `ctx.modelDirectories` session model-selection service. */
export class ModelDirectoryResolver extends Service {
  static inject = ['locale', 'sessions', 'remote', 'remote:session', 'remote:models', 'remote:subagents']

  private readonly live: LiveState = {
    directories: new WeakMapWithValues(),
    selectionHooks: [],
    commandOptionsHooks: [],
  }
  private readonly catalog: ModelCatalogDirectory

  /**
   * @param ctx - owning root context (the service registers itself as `models`).
   */
  constructor(ctx: Context) {
    super(ctx, 'modelDirectories')
    this.catalog = new ModelCatalogDirectory(ctx)
    void this.catalog.read()
    ctx.on('connection/reset', () => {
      this.catalog.resetGeneration()
      for (const directory of this.live.directories.values) directory.resetConnected()
    })
    const refresh = () => { void this.catalog.refresh() }
    ctx.remote.$on('auxiliary-model/changed', refresh)
    ctx.remote.$on('llm/adapters-updated', refresh)
    ctx.remote.$on('llm/models-updated', refresh)
    ctx.remote.$on('settings/document-updated', refresh)
    ctx.remote.$on('credentials/record-updated', refresh)
    ctx.remote.$on('credentials/reference-updated', refresh)
  }

  /**
   * Present the same catalog choices in settings and conversation controls.
   * @param groups - The catalog snapshot being rendered.
   * @returns Localized provider groups with each model's full reasoning capabilities.
   */
  pickerGroups(groups: readonly ModelProviderGroup[]): readonly ModelProviderGroup[] {
    return pickerGroups(groups, this.ctx.locale.bind('model')('provider.account'))
  }

  /** Shared provider catalog and active task declarations, independent of the current Session. */
  get catalogState(): ObservableSnapshot<ModelCatalogState> { return this.catalog.store }

  /**
   * Read the shared catalog without starting another discovery request.
   * @returns The current result or error after any in-flight refresh settles.
   */
  readCatalog(): Promise<ModelCatalogState> { return this.catalog.read() }

  /**
   * Retry discovery for model selectors and settings pages.
   * @returns Settlement once catalogState holds the latest result or failure.
   */
  refreshCatalog(): Promise<void> { return this.catalog.refresh() }

  /**
   * Register a before-select hook invoked by every session's {@link ModelDirectory.select}.
   * @param hook - synchronous or asynchronous selection transformer (e.g. effort memory).
   * @returns disposer that unregisters this hook.
   */
  registerSelectionHook(hook: ModelSelectionHook): () => void {
    const { selectionHooks } = this.live
    selectionHooks.push(hook)
    return () => {
      const idx = selectionHooks.indexOf(hook)
      if (idx >= 0) selectionHooks.splice(idx, 1)
    }
  }

  /**
   * Register a `/model` command options transformer (e.g. pinning favorite models at the top).
   * @param hook - option transformer and optional picked-id normalizer.
   * @returns disposer that unregisters this hook.
   */
  registerCommandOptionsHook(hook: ModelCommandOptionsHook): () => void {
    const { commandOptionsHooks } = this.live
    commandOptionsHooks.push(hook)
    return () => {
      const idx = commandOptionsHooks.indexOf(hook)
      if (idx >= 0) commandOptionsHooks.splice(idx, 1)
    }
  }

  /**
   * Apply registered `/model` command option hooks in ascending `order`.
   * @param options - base options built from the catalog snapshot.
   * @param context - target session id and directory snapshot.
   * @returns transformed options array.
   */
  async transformCommandOptions(
    options: readonly SelectOption[],
    context: ModelCommandOptionsContext,
  ): Promise<SelectOption[]> {
    const hooks = [...this.live.commandOptionsHooks].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    let current: readonly SelectOption[] = options
    for (const hook of hooks) {
      try {
        const next = await hook.transformOptions(current, context)
        if (Array.isArray(next)) current = next
      } catch (error: unknown) {
        console.error('[ui-model-selection] command options hook failed:', error)
      }
    }
    return [...current]
  }

  /**
   * Resolve a picked `/model` option id through registered hooks back to its canonical row id.
   * @param optionId - raw option id picked from the popup.
   * @returns canonical `provider/model` row id.
   */
  resolveCommandOptionId(optionId: string): string {
    const hooks = [...this.live.commandOptionsHooks].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    let current = optionId
    for (const hook of hooks) {
      if (typeof hook.resolveOptionId !== 'function') continue
      try {
        const next = hook.resolveOptionId(current)
        if (typeof next === 'string' && next.length > 0) current = next
      } catch (error: unknown) {
        console.error('[ui-model-selection] command option id resolver failed:', error)
      }
    }
    return current
  }

  /**
   * Resolve the per-session shared directory (lazy; the scope disposer
   * removes and disposes it). Unknown sessions fail loud.
   * @param sessionId - the owning session.
   * @returns the resident directory both entries share.
   */
  directoryFor(sessionId: SessionId): ModelDirectory {
    const { live } = this
    const sessions = this.ctx.sessions
    const actx = sessions.scope(sessionId)
    if (actx === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no scope`)
    const binding = sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no binding`)
    const existing = live.directories.get(binding)
    if (existing !== undefined) return existing
    const directory = new ModelDirectory(
      (selection) => {
        const address = sessions.subagentAddress(sessionId)
        return address === undefined
          ? this.ctx.remote.session.selectModel({ sessionId, ...selection })
          : this.ctx.remote.subagents.selectModelByUser({
            childSessionId: sessionId, ...selection,
          })
      },
      () => sessions.subagentAddress(sessionId),
      this.catalog,
      binding.session.projections.faceOf('modelSelection'),
      (selection, state) => {
        if (live.selectionHooks.length === 0) return selection
        return (async () => {
          let current = selection
          for (const hook of [...live.selectionHooks]) {
            try {
              const next = await hook(current, { sessionId, state })
              if (next !== undefined && next !== null) current = next
            } catch (error: unknown) {
              console.error('[ui-model-selection] selection hook failed:', error)
            }
          }
          return current
        })()
      },
    )
    live.directories.set(binding, directory)
    actx.effect(() => () => {
      directory.dispose()
      live.directories.delete(binding)
    }, 'ui-model-selection: session directory')
    return directory
  }
}
