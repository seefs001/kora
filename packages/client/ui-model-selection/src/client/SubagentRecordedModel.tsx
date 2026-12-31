/**
 * Read-only composer indicator displaying the recorded model and reasoning effort
 * of a non-continuable addressed subagent session.
 */
import { useSyncExternalStore } from 'react'
import { IconDataOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  HostObservable,
  PropsLocale,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelDirectoryState } from './directory.ts'
import css from './SubagentRecordedModel.module.css'

/** Injected props supplied by the `ui-model-selection` plugin for {@link SubagentRecordedModel}. */
export interface SubagentRecordedModelInjected {
  /** Shared session model directory store. */
  readonly directory: HostObservable<ModelDirectoryState>
}

type SubagentRecordedModelProps = SubagentRecordedModelInjected
  & PropsLocale<'model'>
  & Pick<PropsRuntime<'conversation.input.right'>, 'useSession' | 'useProjection'>

function RecordedModelInner({ directory, t, useProjection }: SubagentRecordedModelProps) {
  const projection = useProjection('modelSelection')
  const catalog = useSyncExternalStore(
    listener => directory.subscribe(listener),
    () => directory.getSnapshot(),
  )
  const selection = projection?.next ?? projection?.lastUsed
  const group = selection != null
    ? catalog.groups.find(item => item.id === selection.provider)
    : undefined
  const model = selection != null
    ? group?.models.find(item => item.id === selection.model)
    : undefined
  const modelName = model?.name ?? selection?.model ?? t('subagent.unrecorded')
  const reasoning = model?.reasoning
  const effort = selection?.reasoningEffort ?? reasoning?.defaultEffort
  let effortLabel: string | undefined
  if (effort !== undefined) {
    effortLabel = reasoning?.efforts.find(item => item.id === effort)?.name ?? effort
  } else if (reasoning !== undefined) {
    effortLabel = t('effort.providerDefault')
  }
  const summary = effortLabel === undefined ? modelName : `${modelName} · ${effortLabel}`
  const route = selection != null ? `${selection.provider}/${selection.model}` : ''
  const title = [t('subagent.scope'), summary, route, t('subagent.readOnly')].filter(Boolean).join('\n')

  const button = (
    <button
      type="button"
      className={css.button}
      aria-label={`${t('subagent.label')}: ${summary}. ${t('subagent.readOnly')}`}
    >
      <span className={css.icon} aria-hidden="true">
        <IconDataOutlineRegular size={16} />
      </span>
      <span className={css.name}>{`${t('subagent.scope')} · ${modelName}`}</span>
      {effortLabel !== undefined ? <span className={css.effort}>{effortLabel}</span> : null}
    </button>
  )

  return (
    <Tooltip label={title} side="top" align="end" portal openOnClick>
      {button}
    </Tooltip>
  )
}

/**
 * Show an addressed non-continuable subagent's recorded model beside its composer.
 * @param props - Slot props carrying session hooks, model directory, and locale.
 * @returns The read-only recorded model pill, or `null` for ordinary/continuable sessions.
 */
export function SubagentRecordedModel(props: SubagentRecordedModelProps) {
  const subagent = props.useSession(session => session.subagent)
  if (subagent === null || subagent.address?.mode === 'continuable') return null
  return <RecordedModelInner {...props} />
}
