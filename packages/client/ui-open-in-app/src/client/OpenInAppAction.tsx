import { useCallback } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { APP_LABEL_KEY } from './applications.ts'
import type { OpenInAppLaunchState } from './controller.ts'
import type { OpenInAppOutcome } from './outcome.ts'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import { NS } from './locales.ts'
import { OpenTargetButton, type OpenTargetOperation, type OpenTargetReporter } from './OpenTargetButton.tsx'

/** Directory operations and state shared with Session application submenus. */
export interface OpenInAppActionInjected extends OpenTargetReporter {
  hooks: {
    openInAppApps: ObservableSnapshot<readonly string[] | null>
    openInAppChoice: ObservableSnapshot<string>
    openInAppLaunch: ObservableSnapshot<OpenInAppLaunchState>
    shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
  }
  launch: (appId: string, path: string) => Promise<OpenInAppOutcome>
  choose: (appId: string) => void
  iconUrl: (appId: string) => string
}

/** Directory path, installed applications, and launch operations for the split button. */
export type OpenInAppActionProps =
  PropsLocale<typeof NS>
  & InjectFace<OpenInAppActionInjected>
  & { absolutePath: string; hostId?: string }

/**
 * Adapt the installed directory catalog to the shared opening control.
 * @param props - displayed directory, optional execution host, installed catalog, launch operations, and the announcement seat.
 * @returns the shared control, or null for a non-local host or without an eligible application.
 */
export function OpenInAppAction(props: OpenInAppActionProps): React.JSX.Element | null {
  const { absolutePath, hostId, useOpenInAppApps, useOpenInAppChoice, t, launch, choose } = props
  const available = useOpenInAppApps(apps => apps)
  const choice = useOpenInAppChoice(id => id)
  const operation = props.useOpenInAppLaunch(value => value)
  const shortcut = props.useShortcuts(rows => rows.find(row => row.id === 'workspace.openLocal'))
  const apps = (available ?? []).flatMap((id) => {
    const key = APP_LABEL_KEY[id]
    return key === undefined ? [] : [{ id, name: t(key), icon: props.iconUrl(id) }]
  })
  const preferred = apps.find(app => app.id === choice) ?? apps[0]
  const execute = useCallback(async (gesture: OpenTargetOperation): Promise<OpenInAppOutcome> => {
    /* v8 ignore next -- the control renders only when an application can open the directory */
    if (preferred === undefined) return { kind: 'skipped' }
    const id = gesture.kind === 'application' ? gesture.id : preferred.id
    const outcome = await launch(id, absolutePath)
    if (outcome.kind === 'opened' && gesture.kind === 'application') choose(id)
    return outcome
  }, [absolutePath, choose, launch, preferred])
  if (hostId !== undefined || preferred === undefined) return null
  return (
    <OpenTargetButton
      key={absolutePath} kind="directory" applications={apps} defaultId={preferred.id} failed={false} t={t}
      busy={operation.phase === 'busy'} shortcut={shortcut} report={props.report} execute={execute}
    />
  )
}

/** Injected props for the session-header workspace opener split button. */
export interface SessionHeaderOpenInAppInjected extends OpenInAppActionInjected {
  /** Fallback workspace directory resolved from the Session list snapshot. */
  readonly fallbackPath: string
}

/**
 * Session-header split button opening the active session workspace in the remembered editor or terminal.
 * @param props - Session-header runtime hooks, catalog actions, and fallback directory path.
 * @returns The shared {@link OpenInAppAction} control when a local workspace path is available.
 */
export function SessionHeaderOpenInApp(
  props: PropsLocale<typeof NS>
    & InjectFace<SessionHeaderOpenInAppInjected>
    & Pick<PropsRuntime<'conversation.session.header.utilities'>, 'useSession' | 'useProjection'>,
): React.JSX.Element | null {
  const cwd = props.useSession(session => session.cwd)
  const execHost = props.useProjection('workingDirectoryHost', host => host?.id)
  const absolutePath = (cwd !== undefined && cwd !== '' ? cwd : props.fallbackPath).trim()
  if (absolutePath === '') return null
  return (
    <OpenInAppAction
      {...props}
      absolutePath={absolutePath}
      {...(execHost !== undefined ? { hostId: execHost } : {})}
    />
  )
}
