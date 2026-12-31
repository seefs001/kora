import { Context } from '@deepseek-ai/cordis'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as FsPolicy from '@deepseek-ai/dsh-fs-observation-policy'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import { registerDeepSeekProvider, resolveAdapterOptions, type Options as DeepSeekOptions } from '@deepseek-ai/dsh-llm-deepseek'
const testDeepSeekPlugin = {
  name: 'test-llm-deepseek',
  inject: ['llm'] as const,
  apply(ctx: Context, config: DeepSeekOptions = {}) {
    const resolved = resolveAdapterOptions(config)
    const apiKey = process.env.DEEPSEEK_API_KEY ?? 'test-key'
    registerDeepSeekProvider(ctx, 'deepseek-official', {
      providerName: 'DeepSeek API',
      options: () => resolved,
      resolveAuth: async () => ({ headers: { 'x-api-key': apiKey }, credentialHeaders: { 'x-api-key': apiKey } }),
    })
  },
}

/**
 * Build the real fs-tool stack for with-key e2e tests. Agents have no session
 * cwd, so `fsCwd` is their workspace; `persona` configures the deployment prompt.
 * This helper lives outside the e2e glob so imports do not register tests.
 */
export async function fsHarness(fsCwd: string, persona = ''): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: persona } })
  await ctx.use(AgentLoop, {})
  await ctx.use(testDeepSeekPlugin)
  await ctx.use(LocalFileSystem, { cwd: fsCwd })
  await ctx.use(WorkingDirectory, { defaultDirectory: fsCwd })
  await ctx.use(FsPolicy)
  await ctx.use(ToolFs)
  return ctx
}

export function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}
