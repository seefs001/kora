/**
 * Open-in-app browsing surface, node half. Pure UI plugin: the empty apply
 * exists so the plugin appears in the host cordis.yml / Loader; the browser
 * half ships via exports["./client"], discovered through the package.json
 * dsh.client declaration. The routes it drives live in
 * `@deepseek-ai/dsh-host-open-in-app`.
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Browser-synced options for the open-in-app surface. */
export interface OpenInAppConfig {
  /** Show a workspace opener split button in the conversation session header. */
  sessionHeader: Volatile<boolean>
}

/** Validated plugin Config exported for the Host Loader. */
export type Config = OpenInAppConfig

/** Host-validated Config schema whose volatile fields sync to the browser face. */
export const Config = z.object({
  sessionHeader: z.boolean().default(false).volatile(),
})

/** Host plugin body — no host-side behavior for this surface plugin. */
export function apply(_ctx?: Context, _config?: Config): void {}
