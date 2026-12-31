/**
 * Built-in DSH Workbench bundle entry: coordinates vertical domain plugins mounted
 * alongside `dsh-web-app` inside the unified `deepseek-harness` monorepo.
 * @module @deepseek-ai/dsh-workbench
 */

import type { Context } from '@deepseek-ai/cordis'

/** Stable Cordis plugin name. */
export const name = 'dsh-workbench'

/**
 * Activate the built-in workbench bundle marker.
 * @param _ctx - Cordis context owning the workbench bundle lifecycle.
 */
export function apply(_ctx: Context): void {
  // Bundle patch declarations mount individual vertical domain rows independently.
}
