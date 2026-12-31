import { randomBytes } from 'node:crypto'
import { codemodeSession } from './state.js'
import { createCodemodeToolDefinition } from './codemode-budget.js'
import { withCodemodeSyntaxGuidance } from './codemode-syntax.js'
import { ToolExecutionPipeline, ToolNotFoundError, scopeChainOf, scopeOf } from './harness.js'
import { withToolNameGuidance } from './loadout.js'
import { borrowRunnerPool } from './moe-runner.js'
import { codemodeSection, createDefinitions, FIND_PATH_GUIDE, invoke, offeredToolsLine, prepareArguments, sliceHead } from './pi.js'
import { ReadTracker, formatBatchRepeatNote } from './read-tracker.js'

export const CODEMODE_BRIDGE_KEY = Symbol.for('dsh-plugins.codemode-bridge.v1')
const BRIDGE_VERSION = 1
const DEFAULT_PI_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']
const DEFAULT_ACP_BASH_TIMEOUT_SECONDS = 90

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function appendTextNote(content, note) {
  if (!note) return content
  const last = content.at(-1)
  if (last?.type === 'text') {
    return [...content.slice(0, -1), { ...last, text: `${last.text}\n\n${note}` }]
  }
  return [...content, { type: 'text', text: note }]
}

function sanitizeMcpBlock(block) {
  if (!isPlainObject(block)) {
    return { type: 'text', text: typeof block === 'string' ? block : JSON.stringify(block) }
  }
  if (block.type === 'text') {
    return { type: 'text', text: typeof block.text === 'string' ? block.text : String(block.text ?? '') }
  }
  if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
    return { type: 'image', data: block.data, mimeType: block.mimeType }
  }
  return { type: 'text', text: JSON.stringify(block) }
}

const MAX_CALL_SAMPLES = 10
const MAX_SAMPLES = 3

function preview(value, length = 240) {
  return value.length > length ? `${sliceHead(value, length - 1)}…` : value
}

function outcomeFields(value, meta, bashArgs) {
  const exitCode = value?.exitCode !== undefined ? value.exitCode : value?.exit_code ?? meta?.exitCode
  const expectedProbe = value?.expectedProbe ?? meta?.expectedProbe ?? bashArgs?.expectedProbe
  const retryOf = value?.retryOf ?? meta?.retryOf ?? bashArgs?.retryOf
  return {
    ...(Number.isInteger(exitCode) || exitCode === null ? { exitCode } : {}),
    ...(typeof expectedProbe === 'boolean' ? { expectedProbe } : {}),
    ...(typeof retryOf === 'string' ? { retryOf } : {}),
  }
}

function acpOutput(ctx, parent, piTools) {
  return {
    counts: { texts: 0, images: 0, characters: 0 },
    samples: [],
    diagnostics: [],
    truncated: false,
    inspect(texts, images, characters, truncated) {
      this.counts = { texts: texts.length, images, characters }
      this.truncated = truncated
      const last = texts.at(-1)
      if (last?.startsWith('Script error:\n')) this.scriptError = preview(last.slice('Script error:\n'.length))
      this.samples = texts.slice(0, MAX_SAMPLES).map(text => preview(text.replace(/^==> text \d+\/\d+ <==\n/, '')))
      if (!truncated) return
      for (const text of texts) {
        for (const match of text.matchAll(/^[ \t]*(?:[\w.]*Error:|fatal:|FAIL\b|not ok\b|✖|.{1,160}:\d+(?::\d+)?: error\b).*/gim)) {
          this.diagnostics.push(preview(match[0]))
          if (this.diagnostics.length === MAX_SAMPLES) return
        }
      }
    },
    async canRead(path) {
      if (!piTools.has('read') || !ctx.waterfall || parent.signal.aborted) return false
      const exec = {
        ...parent, name: 'read', arguments: { path }, callId: `${parent.callId}/output`,
        parent: { token: parent.token }, token: Symbol('acp-codemode-output'),
      }
      const gate = await ctx.waterfall('tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' }))
      if (gate?.kind !== 'allow') return false
      const cwd = parent.agent
        ? await ctx.workingDirectory.ensure(parent.agent, parent.signal)
        : ctx.workingDirectory.defaultDirectory
      const target = await ctx.fs.resolve(path, { cwd, signal: parent.signal })
      const bytes = await ctx.fs.readByteRange(target, { offset: 0, length: 1 }, parent.signal)
      return bytes.byteLength > 0 && !parent.signal.aborted
    },
  }
}

function acpResult(result, calls = [], output, aborted = false) {
  const content = result.content.map(sanitizeMcpBlock)
  const isError = result.isError === true
  const counts = { ...output?.counts, total: calls.length, succeeded: 0, failed: 0, cancelled: 0, nonZeroExit: 0 }
  const errors = []
  if (isError) {
    const error = content.find(block => block.type === 'text' && block.text.startsWith('Script error:\n'))
    errors.push(output?.scriptError ?? preview(error?.text ?? content[0]?.text ?? 'Script failed'))
  }
  for (const call of calls) {
    if (call.status === 'ok') counts.succeeded++
    else if (call.status === 'cancelled') counts.cancelled++
    else counts.failed++
    if (call.exitCode) counts.nonZeroExit++
    if (call.error && errors.length < MAX_SAMPLES) errors.push(preview(`${call.name}: ${call.error}`))
  }
  const partial = isError ? counts.succeeded > 0 : counts.failed + counts.cancelled > 0
  const status = partial ? 'partial' : aborted ? 'cancelled' : isError ? 'error' : 'ok'
  const important = call => call.name === 'edit' || call.name === 'write' || call.name === 'bash' || call.exitCode
  const selected = calls.length <= MAX_CALL_SAMPLES
    ? calls
    : [...calls.filter(important), ...calls.filter(call => !important(call))].slice(0, MAX_CALL_SAMPLES)
  const structuredContent = {
    status, isError, counts, errors,
    samples: output?.samples ?? [],
    diagnostics: output?.diagnostics ?? [],
    truncated: output?.truncated ?? false,
    ...(result.details?.fullOutputPath ? { fullOutputPath: result.details.fullOutputPath } : {}),
    calls: selected.map(call => ({
      ...call, name: preview(call.name, 120),
      ...(call.retryOf ? { retryOf: preview(call.retryOf, 120) } : {}),
    })),
    omittedCalls: calls.length - selected.length,
  }
  if (partial || structuredContent.truncated || counts.nonZeroExit) {
    const { truncated, diagnostics, fullOutputPath, omittedCalls } = structuredContent
    const summary = { status, isError, counts, errors, truncated, diagnostics, fullOutputPath }
    if (partial || counts.nonZeroExit) {
      summary.calls = structuredContent.calls.map(({ id, name, status: callStatus, path, exitCode, expectedProbe, retryOf }) => ({
        id, name, status: callStatus, path, exitCode, expectedProbe, retryOf,
      }))
      summary.omittedCalls = omittedCalls
    }
    content.unshift({ type: 'text', text: JSON.stringify(summary) })
    if (partial && counts.succeeded) content.push({ type: 'text', text: 'Do not replay successful calls. Check unreported or cancelled operations before retrying.' })
  }
  return { content, structuredContent, ...(isError ? { isError: true } : {}) }
}

async function executeWithTrace(params, run) {
  try {
    if (!run) throw new Error('DSH codemode bridge is unavailable.')
    if (typeof params?.code !== 'string' || !params.code.trim()) {
      throw new Error('Parameter "code" must be a non-empty JavaScript string.')
    }
    return await run(params)
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    return acpResult({ isError: true, content: [{ type: 'text', text }] })
  } finally {
    try { await params?.trace?.finish?.() } catch {}
  }
}

function wrapExternalDefinition(external, executeExternalTool) {
  const def = external?.definition
  if (def && typeof def.execute === 'function') {
    if (def.output && typeof def.output.render === 'function') return def
    return {
      ...def,
      output: {
        ...(isPlainObject(def.output) ? def.output : {}),
        render: (_args, value) => (Array.isArray(value?.content)
          ? value.content
          : [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }]),
      },
    }
  }
  if (typeof executeExternalTool !== 'function') return undefined
  return {
    name: external.name,
    description: typeof external.description === 'string' ? external.description : '',
    parameters: external.parameters ?? { type: 'object', properties: {} },
    isConcurrencySafe: () => true,
    output: {
      ...(isPlainObject(external.outputSchema) ? { schema: external.outputSchema } : {}),
      render: (_args, value) => (Array.isArray(value?.content)
        ? value.content
        : [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }]),
    },
    execute: (args, exec) => executeExternalTool(external, args, exec.signal),
  }
}

function safeCloneArgs(value) {
  if (!isPlainObject(value)) return {}
  try {
    return structuredClone(value)
  } catch {
    return { ...value }
  }
}

function sanitizeTraceContent(content) {
  if (!Array.isArray(content)) return [{ type: 'text', text: '' }]
  return content.map(block => {
    if (!isPlainObject(block)) {
      return { type: 'text', text: typeof block === 'string' ? block : JSON.stringify(block) }
    }
    if (block.type === 'image' && !Object.hasOwn(block, 'attachment')) {
      return { type: 'text', text: `[image: ${typeof block.mimeType === 'string' && block.mimeType ? block.mimeType : 'image'}]` }
    }
    return block
  })
}

class AcpPipelineCalls {
  constructor({ ctx, parentExec, callerScope, piTools, externalTools, executeExternalTool, callableNames, maxParallel, structuredErrors, trace }) {
    this.ctx = ctx
    this.parentExec = parentExec
    this.callerScope = callerScope
    this.piTools = piTools
    this.externalTools = externalTools
    this.wrappedExternal = new Map()
    this.executeExternalTool = executeExternalTool
    this.maxParallel = maxParallel
    this.structuredErrors = structuredErrors
    this.trace = trace ?? null
    this.queue = []
    this.running = new Set()
    this.exclusive = false
    this.nextId = 0
    this.calls = []
    this.prepareLane = Promise.resolve()
    this.commitLane = Promise.resolve()
    this.pipeline = new ToolExecutionPipeline(ctx, {
      get: (name, scope) => this.resolveDefinition(name, scope),
      reject: ({ name }) => new ToolNotFoundError(name, callableNames),
    })
  }

  resolveDefinition(name, scope) {
    const effectiveScope = scope ?? this.callerScope
    const toolsService = this.ctx?.get?.('tools') ?? this.ctx?.tools
    if (effectiveScope !== undefined && typeof toolsService?.admits === 'function' && !toolsService.admits(name, effectiveScope)) {
      return undefined
    }
    if (this.piTools.has(name)) return this.piTools.get(name)
    const external = this.externalTools.get(name)
    if (!external) return undefined
    let wrapped = this.wrappedExternal.get(name)
    if (!wrapped) {
      wrapped = wrapExternalDefinition(external, this.executeExternalTool)
      if (wrapped) this.wrappedExternal.set(name, wrapped)
    }
    return wrapped
  }

  call(name, args, options = {}) {
    let argsObj = isPlainObject(args) ? args : {}
    if (name === 'bash' && argsObj.timeout === undefined) {
      argsObj = { ...argsObj, timeout: DEFAULT_ACP_BASH_TIMEOUT_SECONDS }
    }
    const callId = `${this.parentExec.callId}/${++this.nextId}`
    const signal = options.signal
      ? AbortSignal.any([this.parentExec.signal, options.signal])
      : this.parentExec.signal
    const input = {
      name,
      arguments: argsObj,
      callId,
      rootCallId: this.parentExec.rootCallId ?? this.parentExec.callId,
      parent: {
        token: this.parentExec.token,
        ...(this.parentExec.environment !== undefined ? { environment: this.parentExec.environment } : {}),
        ...(this.parentExec.host !== undefined ? { host: this.parentExec.host } : {}),
      },
      ...(this.parentExec.agent ? { agent: this.parentExec.agent } : {}),
      signal,
    }
    const pending = Promise.withResolvers()
    this.queue.push({ input, ...pending })
    this.pump()
    return pending.promise
  }

  pump() {
    while (this.queue.length && !this.exclusive && this.running.size < this.maxParallel) {
      const next = this.queue[0]
      const parallel = this.pipeline.executionMode(next.input).kind === 'parallel'
      if (!parallel && this.running.size) break
      this.queue.shift()
      this.exclusive = !parallel
      const task = this.execute(next.input)
      this.running.add(task)
      void task.then(next.resolve, next.reject).finally(() => {
        this.running.delete(task)
        this.exclusive = false
        this.pump()
      })
      if (!parallel) break
    }
  }

  emitTraceStart(callId, name, argsObj) {
    if (typeof this.trace?.onStart !== 'function') return
    try {
      this.trace.onStart({ subCallId: callId, name, arguments: safeCloneArgs(argsObj) })
    } catch {}
  }

  emitTraceFinish(callId, name, argsObj, { isError, content, meta, error }) {
    if (typeof this.trace?.onFinish !== 'function') return
    try {
      this.trace.onFinish({
        subCallId: callId,
        name,
        arguments: safeCloneArgs(argsObj),
        isError: isError === true,
        content: sanitizeTraceContent(content),
        ...(meta !== undefined ? { meta } : {}),
        ...(isError && error ? { error } : {}),
      })
    } catch {}
  }

  structuredResult(exec, result) {
    if (!result.isError) {
      if (this.piTools.has(exec.name)) return result.value?.structuredContent
      return result.value?.structuredContent !== undefined ? result.value.structuredContent : result.value
    }
    const authored = exec?.token ? this.structuredErrors.get(exec.token) : undefined
    if (exec?.token) this.structuredErrors.delete(exec.token)
    if (!authored || exec?.signal?.aborted || result.error?.info || authored.message !== result.error?.message
      || JSON.stringify(authored.content) !== JSON.stringify(result.content)) {
      return undefined
    }
    return authored.value
  }

  async execute(input) {
    const { callId, name, signal } = input
    let argsObj = input.arguments
    const external = this.externalTools.get(name)
    let started = false
    let content
    let structuredContent
    let meta
    let isError
    const previousCommit = this.commitLane
    const committed = Promise.withResolvers()
    this.commitLane = committed.promise
    try {
      if (external) {
        argsObj = prepareArguments(external.scriptTool, argsObj, { callId })
        input = { ...input, arguments: argsObj }
      }
      const preparation = this.prepareLane.then(() => {
        this.emitTraceStart(callId, name, argsObj)
        started = true
        return this.pipeline.prepare(input)
      })
      this.prepareLane = preparation.then(() => {}, () => {})
      const prepared = await preparation
      const dispatched = prepared.kind === 'dispatch' ? await this.pipeline.dispatch(prepared.exec) : prepared
      await previousCommit
      const result = await this.pipeline.complete(prepared.exec, dispatched)
      isError = result.isError === true
      content = Array.isArray(result.content)
        ? result.content
        : [{ type: 'text', text: typeof result.content === 'string' ? result.content : '' }]
      const authored = isError && prepared.exec?.token ? this.structuredErrors.get(prepared.exec.token) : undefined
      structuredContent = this.structuredResult(prepared.exec, result)
      const def = prepared.exec?.definition
      if (!isError && def && typeof def.output?.presentationMeta === 'function') {
        try { meta = def.output.presentationMeta(argsObj, result.value) } catch {}
      } else if (isPlainObject(result.value?.meta)) {
        meta = result.value.meta
      }
      if (isError && authored?.meta) meta = authored.meta
    } catch (error) {
      if (!started) this.emitTraceStart(callId, name, argsObj)
      const message = error instanceof Error ? error.message : String(error)
      content = [{ type: 'text', text: message }]
      isError = true
    } finally {
      await previousCommit
      committed.resolve()
    }

    const fields = outcomeFields(structuredContent, meta, name === 'bash' ? argsObj : undefined)
    const status = !isError ? 'ok' : signal.aborted ? 'cancelled' : 'error'
    const error = isError && content.find(block => block?.type === 'text')?.text
    this.calls.push({
      id: callId, name, status, isError, ...fields,
      ...((name === 'write' || name === 'edit') && typeof argsObj.path === 'string' ? { path: preview(argsObj.path) } : {}),
      ...(error ? { error: preview(String(error)) } : {}),
    })
    this.emitTraceFinish(callId, name, argsObj, {
      isError, content, meta: { ...meta, ...fields, isError },
    })
    return {
      toolCall: { id: callId, name, arguments: argsObj },
      isError,
      result: { content, ...(structuredContent !== undefined ? { structuredContent } : {}) },
    }
  }

  async drain() {
    while (this.running.size || this.queue.length) {
      await Promise.allSettled(this.running)
    }
  }
}

function toScriptTool(tool, outputSchema = tool.outputSchema) {
  return {
    name: tool.name,
    description: typeof tool.description === 'string' ? tool.description : '',
    parameters: tool.parameters ?? { type: 'object', properties: {} },
    ...(isPlainObject(outputSchema) ? { outputSchema } : {}),
  }
}

function availableClassifiersOf(modelRuntime) {
  if (!modelRuntime?.enabled) return []
  if (typeof modelRuntime.isWarmed === 'function' && !modelRuntime.isWarmed() && typeof modelRuntime.warm === 'function') {
    void modelRuntime.warm().catch(() => {})
  }
  if (typeof modelRuntime.peekAvailableClassifiers === 'function') {
    return modelRuntime.peekAvailableClassifiers()
  }
  if (typeof modelRuntime.getModelsOfType === 'function') {
    return modelRuntime.getModelsOfType('classifier')
  }
  return []
}

function buildRuntime(ctx, config, createDirectTools, state, modelRuntime = null) {
  const readTracker = new ReadTracker()
  const structuredErrors = new WeakMap()
  const active = new Set()
  const toolConfig = {
    ...config,
    tools: Array.isArray(config.tools) && config.tools.length ? config.tools : DEFAULT_PI_TOOLS,
    codemode: false,
    toolSearch: false,
  }
  const directHelper = {
    readTracker,
    rememberStructuredError(exec, record) {
      structuredErrors.set(exec.token, record)
    },
  }
  const nativeOutputs = new Map(
    createDefinitions(ctx.workingDirectory.defaultDirectory, undefined, toolConfig.tools)
      .map(tool => [tool.name, tool.outputSchema]),
  )
  const piToolList = createDirectTools(toolConfig, directHelper)
  const piTools = new Map(piToolList.map(tool => [tool.name, tool]))
  const piScriptTools = piToolList.map(tool => toScriptTool(tool, nativeOutputs.get(tool.name)))
  let runnerPool = null
  let disposed = false

  const filterPiScriptTools = scope => {
    const toolsService = ctx?.get?.('tools') ?? ctx?.tools
    if (scope === undefined || typeof toolsService?.admits !== 'function') return piScriptTools
    return piScriptTools.filter(tool => toolsService.admits(tool.name, scope))
  }

  const buildCallable = (externalTools, scope) => {
    const externalMap = new Map()
    const allowedPiScriptTools = filterPiScriptTools(scope)
    const callable = [...allowedPiScriptTools]
    const namespaces = new Map()
    const uniqueNamespaces = new Map()
    for (const item of Array.isArray(externalTools) ? externalTools : []) {
      if (!item || typeof item.name !== 'string' || !item.name || piTools.has(item.name) || externalMap.has(item.name)) {
        continue
      }
      const scriptTool = toScriptTool(item)
      externalMap.set(item.name, { ...item, scriptTool })
      callable.push(scriptTool)
      if (typeof item.server === 'string' && item.server) {
        const nsName = item.server === 'dsh_tools' ? 'dsh_tools' : `mcp__${item.server}`
        let ns = uniqueNamespaces.get(nsName)
        if (!ns) {
          ns = {
            name: nsName,
            aliases: item.server === 'dsh_tools' ? ['dsh', 'host'] : [item.server],
            description: typeof item.serverDescription === 'string' && item.serverDescription
              ? item.serverDescription
              : item.server === 'dsh_tools' ? 'DSH host plugin tools' : `MCP server ${item.server}`,
            ...(typeof item.serverInstructions === 'string' && item.serverInstructions
              ? { instructions: item.serverInstructions }
              : {}),
          }
          uniqueNamespaces.set(nsName, ns)
        }
        namespaces.set(item.name, ns)
      }
    }
    return { callable, externalMap, namespaces, uniqueNamespaces: [...uniqueNamespaces.values()] }
  }

  const describe = ({ externalTools = [], scope } = {}) => {
    const allowedPiScriptTools = filterPiScriptTools(scope)
    const { callable, namespaces, uniqueNamespaces } = buildCallable(externalTools, scope)
    const classifiers = availableClassifiersOf(modelRuntime)
    const base = createCodemodeToolDefinition({
      models: classifiers.length > 0,
      classifiers,
      includeDocsRef: false,
    })
    const prepared = base.prepareLoadout({
      callable,
      declared: allowedPiScriptTools,
      getExposure: name => (piTools.has(name) ? 'direct' : 'codemode'),
      getNamespace: name => namespaces.get(name),
      getPromptGuidelines: () => [],
    })
    const baseDescription = prepared.descriptions?.codemode ?? base.description
    const offered = offeredToolsLine(allowedPiScriptTools)
    const findGuide = piTools.has('find') && piTools.has('read') ? FIND_PATH_GUIDE : undefined
    const section = uniqueNamespaces.length > 0
      ? codemodeSection({ tools: [], namespaces: uniqueNamespaces }, 0)
      : undefined
    return {
      name: 'codemode',
      description: [baseDescription, findGuide, offered, section].filter(Boolean).join('\n\n'),
      inputSchema: structuredClone(base.parameters),
    }
  }

  const run = async ({ code, caller, scope = caller, externalTools = [], executeExternalTool, signal, trace }) => {
    if (disposed) throw new Error('DSH codemode bridge is no longer active.')
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    const callId = `acp_cm_${randomBytes(8).toString('hex')}`
    const controller = new AbortController()
    const done = Promise.withResolvers()
    const session = caller?.session
    const callRecord = {
      controller,
      done: done.promise,
      session,
      mode: ctx.sandboxPolicy.resolve({ session }).mode,
    }
    const combinedSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal
    let nested = null
    let output = null
    let result
    let aborted = false
    let batchStarted = false
    active.add(callRecord)
    try {
      const parentExec = {
        callId,
        rootCallId: callId,
        name: 'codemode',
        arguments: { code },
        ...(caller ? { agent: caller } : {}),
        signal: combinedSignal,
        token: Symbol('acp-codemode'),
        deferContext() {},
      }
      const { callable, externalMap, namespaces } = buildCallable(externalTools, scope)
      nested = new AcpPipelineCalls({
        ctx,
        parentExec,
        callerScope: scope,
        piTools,
        externalTools: externalMap,
        executeExternalTool,
        callableNames: callable.map(tool => tool.name),
        maxParallel: config.maxParallel ?? 10,
        structuredErrors,
        trace,
      })
      output = acpOutput(ctx, parentExec, piTools)
      const sessionManager = codemodeSession(session, session ? state.stateOf(session).store : {})
      if (modelRuntime?.enabled) {
        await modelRuntime.warm().catch(() => {})
      }
      if (disposed) throw new Error('DSH codemode bridge is no longer active.')
      if (combinedSignal.aborted) throw combinedSignal.reason ?? new Error('Aborted')
      const useModels = Boolean(modelRuntime?.enabled)
      const definition = createCodemodeToolDefinition({
        output,
        runnerPool: (runnerPool ??= borrowRunnerPool()),
        getToolNamespace: name => namespaces.get(name),
        getToolGuidelines: () => new Map(),
        models: useModels,
        appendEntry: sessionManager.appendEntry,
      })
      const context = {
        tools: callable,
        executeTool: (name, input, options) => nested.call(name, input, options),
        sessionManager,
        ...(useModels ? { modelRegistry: modelRuntime } : {}),
      }
      readTracker.beginBatch(callId)
      batchStarted = true
      const native = await invoke(definition, { code }, parentExec, context)
      result = withCodemodeSyntaxGuidance(native, nested.nextId, combinedSignal, code)
      result = withToolNameGuidance(result, callable)
      const repeatedReads = readTracker.takeBatch(callId)
      batchStarted = false
      if (!result.isError && repeatedReads.length > 0) {
        const note = formatBatchRepeatNote(repeatedReads)
        result = { ...result, content: appendTextNote(result.content, note) }
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      result = { isError: true, content: [{ type: 'text', text }] }
    } finally {
      aborted = combinedSignal.aborted
      if (batchStarted) readTracker.takeBatch(callId)
      controller.abort(new Error('Script completed'))
      if (nested) await nested.drain()
      active.delete(callRecord)
      done.resolve()
    }
    return acpResult(result, nested?.calls ?? [], output, aborted)
  }

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'sandbox/mode') return
    for (const call of active) {
      if (call.session === session && event.data.mode !== call.mode) {
        call.controller.abort(new Error('sandbox mode changed'))
      }
    }
  }, { global: true })

  const dispose = async () => {
    disposed = true
    const calls = [...active]
    for (const call of calls) call.controller.abort(new Error('DSH codemode bridge disposed'))
    await Promise.allSettled(calls.map(call => call.done))
    await runnerPool?.close()
    runnerPool = null
  }

  return {
    version: BRIDGE_VERSION,
    scope: scopeOf(ctx),
    ctx,
    priority: config.presentationOnly ? 0 : 1,
    describe,
    execute: params => executeWithTrace(params, run),
    dispose,
  }
}

function pickBestProvider(candidates) {
  let best = null
  for (const candidate of candidates) {
    if (!best || candidate.priority >= best.priority) best = candidate
  }
  return best
}

function resolveScopedProvider(providers, target = {}) {
  const targetScope = target?.scope ?? target?.caller ?? (target?.ctx ? scopeOf(target.ctx) : undefined)
  if (targetScope !== undefined) {
    const chain = scopeChainOf(targetScope)
    for (const scopeKey of chain) {
      const matched = []
      for (const candidate of providers) {
        if (candidate.scope === scopeKey) matched.push(candidate)
      }
      if (matched.length > 0) return pickBestProvider(matched)
    }
    // Fall back only to unscoped global providers (never hijack a sibling preset's config).
    const unscoped = []
    for (const candidate of providers) {
      if (candidate.scope === undefined) unscoped.push(candidate)
    }
    return pickBestProvider(unscoped)
  }
  const unscoped = []
  for (const candidate of providers) {
    if (candidate.scope === undefined) unscoped.push(candidate)
  }
  if (unscoped.length > 0) return pickBestProvider(unscoped)
  return pickBestProvider(providers)
}

export function registerAcpCodemodeBridge(ctx, config, createDirectTools, state, modelRuntime = null) {
  if (config.codemode === false) return
  const runtime = buildRuntime(ctx, config, createDirectTools, state, modelRuntime)
  const providers = globalThis[CODEMODE_BRIDGE_KEY]?.__providers ?? new Set()
  providers.add(runtime)

  const syncGlobal = () => {
    if (providers.size === 0) {
      delete globalThis[CODEMODE_BRIDGE_KEY]
      return
    }
    globalThis[CODEMODE_BRIDGE_KEY] = {
      version: BRIDGE_VERSION,
      __providers: providers,
      resolve: target => resolveScopedProvider(providers, target),
      describe: params => resolveScopedProvider(providers, params)?.describe(params),
      execute: params => {
        const target = resolveScopedProvider(providers, params)
        return target ? target.execute(params) : executeWithTrace(params)
      },
    }
  }

  syncGlobal()
  ctx.effect(() => async () => {
    providers.delete(runtime)
    syncGlobal()
    await runtime.dispose()
  }, 'pi-tools: acp codemode bridge')
}
