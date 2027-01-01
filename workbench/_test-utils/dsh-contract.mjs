import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildCosProposeParametersSchema,
  COS_ACTION_OPS,
  COS_CANONICAL_TOOL_NAMES,
  COS_LEGACY_TOOL_NAMES,
} from '../_shared/cos-action-contract.js'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const PRIMITIVES_ENTRY = resolve(REPO_ROOT, 'packages/client/ui-primitives/src/client/index.ts')

export const CLIENT_CHUNK_RE = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/
export const PRIMITIVES_MODULE = '@deepseek-ai/dsh-client-ui-primitives'
const PRIMITIVE_META_PROPS = new Set(['__esModule', 'default', 'then', 'prototype', 'toJSON'])

function collectExports(entryPath, out = new Set(), seen = new Set()) {
  const abs = resolve(entryPath)
  if (seen.has(abs)) return out
  seen.add(abs)
  const src = readFileSync(abs, 'utf8')
  for (const match of src.matchAll(/^export\s+\*\s+from\s+['"]([^'"]+)['"]/gm)) {
    collectExports(resolve(dirname(abs), match[1]), out, seen)
  }
  for (const match of src.matchAll(/^export\s+(?!type\b)(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/gm)) {
    out.add(match[1])
  }
  for (const match of src.matchAll(/^export\s+\{([^}]+)\}/gm)) {
    for (const part of match[1].split(',')) {
      const cleaned = part.trim()
      if (!cleaned || /^type\s+/.test(cleaned)) continue
      const name = cleaned.split(/\s+as\s+/).pop().trim()
      if (name) out.add(name)
    }
  }
  return out
}

const DSH_PRIMITIVES_EXPORTS = collectExports(PRIMITIVES_ENTRY)

const CORDIS_CTX_BUILTINS = new Set([
  'accessor',
  'bail',
  'baseUrl',
  'effect',
  'emit',
  'events',
  'extend',
  'fiber',
  'get',
  'inject',
  'intercept',
  'isolate',
  'logger',
  'mixin',
  'on',
  'once',
  'parallel',
  'plugin',
  'provide',
  'reflect',
  'registry',
  'runtime',
  'serial',
  'set',
  'waterfall',
])

const KNOWN_NESTED_SERVICES = {
  std: new Set(['timer']),
  forge: new Set(['status', 'actions', 'code', 'review', 'discussion', 'viewer']),
  uiSession: new Set(['sessionStatus']),
  remote: new Set(['session', 'skills', 'forgePanel', 'sessionStatus', 'userQuestions', 'toolResults']),
}

const RESERVED_PROPS = new Set(['prototype', 'then'])

function isSpecialProp(prop) {
  return typeof prop === 'symbol'
    || RESERVED_PROPS.has(prop)
    || String(parseInt(prop, 10)) === prop
    || prop.startsWith('_')
}

export function normalizeInject(inject) {
  const out = new Set()
  if (Array.isArray(inject)) {
    for (const item of inject) if (typeof item === 'string') out.add(item)
  } else if (inject && typeof inject === 'object') {
    for (const key of Object.keys(inject)) out.add(key)
  }
  return out
}

export function guardContext(ctx, allowed) {
  if (!ctx || typeof ctx !== 'object') return ctx
  return new Proxy(ctx, {
    get(target, prop, receiver) {
      if (isSpecialProp(prop)) return Reflect.get(target, prop, receiver)
      if (prop === 'inject') {
        const rawInject = Reflect.get(target, prop, receiver)
        if (typeof rawInject !== 'function') return rawInject
        return (deps, callback, ...rest) => {
          const merged = new Set(allowed)
          for (const dep of normalizeInject(deps)) merged.add(dep)
          const wrappedCb = typeof callback === 'function'
            ? (childCtx, ...cbRest) => callback(guardContext(childCtx, merged), ...cbRest)
            : callback
          return rawInject.call(target, deps, wrappedCb, ...rest)
        }
      }
      if (CORDIS_CTX_BUILTINS.has(prop)) return Reflect.get(target, prop, receiver)
      if (!allowed.has(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      const value = Reflect.get(target, prop, receiver)
      const nestedKnown = KNOWN_NESTED_SERVICES[prop]
      if (!nestedKnown || !value || typeof value !== 'object') return value
      return new Proxy(value, {
        get(subTarget, subProp, subReceiver) {
          if (typeof subProp === 'string' && nestedKnown.has(subProp) && !allowed.has(`${prop}:${subProp}`)) {
            throw new Error(`cannot get property "${prop}:${subProp}" without inject`)
          }
          return Reflect.get(subTarget, subProp, subReceiver)
        },
      })
    },
  })
}

export function guardPrimitives(stub) {
  if (!stub || typeof stub !== 'object') return stub
  for (const key of Object.keys(stub)) {
    if (!PRIMITIVE_META_PROPS.has(key) && !DSH_PRIMITIVES_EXPORTS.has(key)) {
      throw new Error(`test stub defines nonexistent ${PRIMITIVES_MODULE} export "${key}"`)
    }
  }
  return new Proxy(stub, {
    get(target, prop, receiver) {
      if (typeof prop !== 'string' || PRIMITIVE_META_PROPS.has(prop)) {
        return Reflect.get(target, prop, receiver)
      }
      if (!DSH_PRIMITIVES_EXPORTS.has(prop)) {
        throw new Error(`client accessed nonexistent ${PRIMITIVES_MODULE} export "${prop}"`)
      }
      return Reflect.get(target, prop, receiver)
    },
  })
}

/**
 * Controlled registry of cross-plugin `Symbol.for(...)` buses allowed in `workbench/`.
 * Single-owner buses (`exclusive: true`) may only appear in their canonical `_shared/` module;
 * any unregistered `Symbol.for(...)` bus is rejected by `checkCrossPluginBuses()`.
 */
export const CROSS_PLUGIN_BUSES = Object.freeze({
  'dsh-plugins.dsh-fs.bus.v1': Object.freeze({
    owner: 'workbench/_shared/dsh-fs.js',
    exclusive: true,
    scope: 'server',
  }),
  'dsh-plugins.session-lifecycle.v1': Object.freeze({
    owner: 'workbench/_shared/session-lifecycle.js',
    exclusive: true,
    scope: 'server',
  }),
  'dsh-plugins.prompt-section-roles.v1': Object.freeze({
    owner: 'workbench/_shared/prompt-policy.js',
    scope: 'server',
  }),
  'dsh-plugins.acp-workbench.v1': Object.freeze({
    owner: 'workbench/acp-workbench/lib/index.js',
    scope: 'server',
  }),
  'dsh-acp-workbench:execute-hook': Object.freeze({
    owner: 'workbench/acp-workbench/lib/native.js',
    exclusive: true,
    scope: 'server',
  }),
  'dsh-acp-workbench:executor-bridge': Object.freeze({
    owner: 'workbench/acp-workbench/lib/native.js',
    exclusive: true,
    scope: 'server',
  }),
  'dsh-plugins.artifacts.v1': Object.freeze({
    owner: 'workbench/artifacts/lib/index.js',
    scope: 'server',
  }),
  'dsh-plugins.chief-of-staff.v1': Object.freeze({
    owner: 'workbench/chief-of-staff/lib/server/paths.js',
    scope: 'server',
  }),
  'dsh-plugins.codemode-bridge.v1': Object.freeze({
    owner: 'workbench/pi-tools/lib/acp-codemode.js',
    scope: 'server',
  }),
  'dsh-plugins.event-router.v1': Object.freeze({
    owner: 'workbench/event-router/lib/index.js',
    scope: 'server',
  }),
  'dsh-plugins.github-panel.v1': Object.freeze({
    owner: 'workbench/github-panel/lib/index.js',
    scope: 'server',
  }),
  'dsh-plugins.pi-ai-request-transforms': Object.freeze({
    owner: 'workbench/pi-tools/lib/pi-ai-hook.js',
    exclusive: true,
    scope: 'server',
  }),
  'dsh-plugins.pi-codemode-models-sync.v1': Object.freeze({
    owner: 'workbench/pi-tools/lib/codemode-models.js',
    exclusive: true,
    scope: 'server',
  }),
  'dsh-plugins.pi-tools.context-route-owner': Object.freeze({
    owner: 'workbench/pi-tools/lib/context-report.js',
    exclusive: true,
    scope: 'server',
  }),
  'dsh-plugins.roles.v1': Object.freeze({
    owner: 'workbench/roles/lib/index.js',
    scope: 'server',
  }),
  'dsh-plugins.session-facets.v1': Object.freeze({
    owner: 'workbench/session-groups/lib/facets.js',
    scope: 'server',
  }),
  'dsh-plugins.task-board.v1': Object.freeze({
    owner: 'workbench/task-board/lib/index.js',
    scope: 'server',
  }),
  'dsh-plugins.workspace-projects.v1': Object.freeze({
    owner: 'workbench/workspace-manager/lib/projects.js',
    scope: 'server',
  }),
  'dsh-plugins.dsh-fs.client-events.v1': Object.freeze({
    owner: 'workbench/_shared/dsh-fs.js',
    scope: 'client',
  }),
  'dsh-plugins.notice-dock.v1': Object.freeze({
    owner: 'workbench/event-router/src/client.js',
    scope: 'client',
  }),
  'dsh-plugins.panel-nav.v1': Object.freeze({
    owner: 'packages/client/ui-layout',
    scope: 'client',
  }),
  'dsh-plugins.task-board-bridge.v1': Object.freeze({
    owner: 'workbench/task-board/src/client.js',
    scope: 'client',
  }),
})

export const RETIRED_GHOST_TOOLS = Object.freeze([
  'subagent_antigravity',
  'subagent_cursor',
  'subagent_acp_claude_code',
  'todo_write',
  'create_todo',
  'read_todos',
  'write_todos',
])

export const PHASE4_SOFT_RETIRED_TOOLS = Object.freeze([
  'board_read',
  'board_write',
  'roles',
  'session_groups',
  'model_favorites',
  'cheat_sheet',
  'paseo_hub',
  'paseo_hub_write',
  'list_providers',
  'read_agent_result',
])

function walkWorkbenchSourceFiles(dir, rootDir, out = []) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git' || name === 'test' || name === 'tests' || name === '_test-utils' || name === 'dist') {
      continue
    }
    const full = join(dir, name)
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      walkWorkbenchSourceFiles(full, rootDir, out)
      continue
    }
    if (!/\.(?:m?js|cjs|ts)$/.test(name)) continue
    const rel = relative(rootDir, full).replaceAll('\\', '/')
    // Skip compiled client bundles (`workbench/<pkg>/lib/client*.js` and `workbench/<pkg>/client*.js`).
    if (/^workbench\/[^/]+\/(?:lib\/)?client(?:\.[^/]+)?\.js$/.test(rel)) continue
    if (/\.(?:test|spec)\.(?:m?js|cjs|ts)$/.test(name)) continue
    out.push({ abs: full, rel })
  }
  return out
}

const SYMBOL_FOR_RE = /Symbol\.for\(\s*(['"])([^'"]+)\1\s*\)/g

export function checkCrossPluginBuses(repoRoot = REPO_ROOT) {
  const violations = []
  const files = walkWorkbenchSourceFiles(join(repoRoot, 'workbench'), repoRoot)
  for (const file of files) {
    const src = readFileSync(file.abs, 'utf8')
    SYMBOL_FOR_RE.lastIndex = 0
    let match
    while ((match = SYMBOL_FOR_RE.exec(src)) !== null) {
      const busKey = match[2]
      const spec = CROSS_PLUGIN_BUSES[busKey]
      const line = src.slice(0, match.index).split('\n').length
      if (!spec) {
        violations.push(
          `${file.rel}:${line}: unregistered cross-plugin bus Symbol.for("${busKey}"). `
          + 'Prefer ctx.provide()/ctx.inject() or register in workbench/_test-utils/dsh-contract.mjs CROSS_PLUGIN_BUSES.',
        )
        continue
      }
      if (spec.exclusive && file.rel !== spec.owner) {
        violations.push(
          `${file.rel}:${line}: exclusive bus Symbol.for("${busKey}") may only be defined in ${spec.owner}.`,
        )
      }
    }
  }
  return violations
}

function parseCordisPatchToolLists(yamlText) {
  const sections = {
    scopedTools: [],
    excludedGlobalTools: [],
    globalTools: [],
    codemodeTools: [],
    optInTools: [],
  }
  let current = null
  const lines = yamlText.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const secMatch = line.match(/^\s+(scopedTools|excludedGlobalTools|globalTools|codemodeTools|optInTools):\s*$/)
    if (secMatch) {
      current = secMatch[1]
      continue
    }
    if (!current) continue
    if (/^\s*(?:#.*)?$/.test(line)) continue
    const itemMatch = line.match(/^\s+-\s+([A-Za-z0-9_.-]+)\s*(?:#.*)?$/)
    if (itemMatch) {
      sections[current].push({ name: itemMatch[1], line: i + 1 })
    } else {
      current = null
    }
  }
  return sections
}

export function checkCordisPatchRetiredTools(repoRoot = REPO_ROOT) {
  const violations = []
  const patchRel = 'packages/bundle/workbench/cordis.patch.yml'
  const patchAbs = join(repoRoot, patchRel)
  const yamlText = readFileSync(patchAbs, 'utf8')
  const lists = parseCordisPatchToolLists(yamlText)
  const ghostSet = new Set(RETIRED_GHOST_TOOLS)
  const softRetiredSet = new Set(PHASE4_SOFT_RETIRED_TOOLS)
  const optInSet = new Set(lists.optInTools.map(item => item.name))
  const excludedSet = new Set(lists.excludedGlobalTools.map(item => item.name))

  for (const [sectionName, items] of Object.entries(lists)) {
    for (const item of items) {
      if (ghostSet.has(item.name)) {
        violations.push(
          `${patchRel}:${item.line}: retired ghost tool "${item.name}" must not appear in ${sectionName}.`,
        )
      }
      if ((sectionName === 'scopedTools' || sectionName === 'globalTools') && softRetiredSet.has(item.name)) {
        violations.push(
          `${patchRel}:${item.line}: Phase 4 soft-retired DSH-FS tool "${item.name}" must not be active by default in ${sectionName}.`,
        )
      }
      if (sectionName === 'codemodeTools' && softRetiredSet.has(item.name) && !optInSet.has(item.name) && !excludedSet.has(item.name)) {
        violations.push(
          `${patchRel}:${item.line}: Phase 4 soft-retired DSH-FS tool "${item.name}" in codemodeTools must also be gated in optInTools or excludedGlobalTools.`,
        )
      }
    }
  }

  return violations
}

export function checkCosActionContract(repoRoot = REPO_ROOT) {
  const violations = []
  const canonicalOps = [...COS_ACTION_OPS]
  const canonicalSet = new Set(canonicalOps)

  const parsersRel = 'workbench/chief-of-staff/lib/server/parsers.js'
  const actionCardsRel = 'workbench/chief-of-staff/lib/server/action-cards.js'
  const toolsRel = 'workbench/chief-of-staff/lib/server/tools.js'
  const clientChatRel = 'workbench/chief-of-staff/src/client.chat.js'
  const clientRel = 'workbench/chief-of-staff/src/client.js'

  const parsersSrc = readFileSync(join(repoRoot, parsersRel), 'utf8')
  const actionCardsSrc = readFileSync(join(repoRoot, actionCardsRel), 'utf8')
  const toolsSrc = readFileSync(join(repoRoot, toolsRel), 'utf8')
  const clientChatSrc = readFileSync(join(repoRoot, clientChatRel), 'utf8')
  const clientSrc = readFileSync(join(repoRoot, clientRel), 'utf8')

  if (!parsersSrc.includes('cos-action-contract.js')) {
    violations.push(`${parsersRel}: must import COS_ACTION_OPS contract from workbench/_shared/cos-action-contract.js.`)
  }
  if (!actionCardsSrc.includes('cos-action-contract.js')) {
    violations.push(`${actionCardsRel}: must import COS_ACTION_OPS contract from workbench/_shared/cos-action-contract.js.`)
  }
  if (!toolsSrc.includes('cos-action-contract.js') || !toolsSrc.includes('buildCosProposeParametersSchema')) {
    violations.push(`${toolsRel}: must import buildCosProposeParametersSchema from workbench/_shared/cos-action-contract.js.`)
  }

  // 1. Server action-card executor coverage
  for (const op of canonicalOps) {
    const handledDirectly = actionCardsSrc.includes(`'${op}'`)
    const handledViaPrGroup = ['pr_comment', 'pr_approve', 'pr_merge', 'pr_fix_ci'].includes(op) && actionCardsSrc.includes('PR_ACTION_OPS.has(item.op)')
    if (!handledDirectly && !handledViaPrGroup) {
      violations.push(`${actionCardsRel}: server executor missing handler for COS_ACTION_OPS entry "${op}".`)
    }
  }

  // 2. Client COS_ACTION_OPS parity (client.chat.js)
  const clientSetMatch = clientChatSrc.match(/const\s+COS_ACTION_OPS\s*=\s*new\s+Set\(\[([\s\S]*?)\]\)/)
  if (!clientSetMatch) {
    violations.push(`${clientChatRel}: unable to locate COS_ACTION_OPS Set declaration.`)
  } else {
    const clientOps = [...clientSetMatch[1].matchAll(/'([a-z0-9_]+)'/g)].map(m => m[1])
    const clientOpSet = new Set(clientOps)
    for (const op of canonicalOps) {
      if (!clientOpSet.has(op)) {
        violations.push(`${clientChatRel}: client COS_ACTION_OPS is missing server/contract op "${op}".`)
      }
    }
    for (const op of clientOps) {
      if (!canonicalSet.has(op)) {
        violations.push(`${clientChatRel}: client COS_ACTION_OPS contains unknown op "${op}" not in cos-action-contract.js.`)
      }
    }
  }

  // 2b. Client locale labels (EN + ZH) for every op (extracted copy chunk or client.chat.js)
  const clientChatCopyRel = 'workbench/chief-of-staff/src/client.chat-copy.js'
  let clientCopySrc = clientChatSrc
  let clientCopySourceRel = clientChatRel
  try {
    clientCopySrc = readFileSync(join(repoRoot, clientChatCopyRel), 'utf8')
    clientCopySourceRel = clientChatCopyRel
  } catch {}
  for (const op of canonicalOps) {
    const labelMatches = clientCopySrc.match(new RegExp(`\\bacOp_${op}\\s*:`, 'g')) ?? []
    if (labelMatches.length < 2) {
      violations.push(`${clientCopySourceRel}: expected EN and ZH locale keys for "acOp_${op}" (found ${labelMatches.length}).`)
    }
  }

  // 2c. Client CosToolRow registration covers every canonical CoS tool
  const toolKeyMatch = clientSrc.match(/for\s*\(\s*const\s+toolKey\s+of\s*\[([\s\S]*?)\]\s*\)/)
  if (!toolKeyMatch) {
    violations.push(`${clientRel}: unable to locate CosToolRow toolKey registration list.`)
  } else {
    const registeredClientTools = new Set([...toolKeyMatch[1].matchAll(/'([a-z0-9_]+)'/g)].map(m => m[1]))
    for (const toolName of COS_CANONICAL_TOOL_NAMES) {
      if (!registeredClientTools.has(toolName)) {
        violations.push(`${clientRel}: CosToolRow registration list is missing canonical tool "${toolName}".`)
      }
    }
  }

  // 3. Tool schema parity (cos_propose schema enum === COS_ACTION_OPS, canonical tools registered)
  const proposeSchema = buildCosProposeParametersSchema()
  const schemaOps = proposeSchema?.properties?.actions?.items?.properties?.op?.enum ?? []
  const schemaOpSet = new Set(schemaOps)
  if (schemaOps.length !== canonicalOps.length || canonicalOps.some(op => !schemaOpSet.has(op))) {
    violations.push(`${toolsRel}: cos_propose op.enum diverges from COS_ACTION_OPS in cos-action-contract.js.`)
  }
  const registeredServerTools = new Set([...toolsSrc.matchAll(/name:\s*'(cos_[a-z0-9_]+)'/g)].map(m => m[1]))
  for (const toolName of COS_CANONICAL_TOOL_NAMES) {
    if (!registeredServerTools.has(toolName)) {
      violations.push(`${toolsRel}: canonical tool "${toolName}" is not registered.`)
    }
  }
  for (const legacyTool of COS_LEGACY_TOOL_NAMES) {
    if (registeredServerTools.has(legacyTool)) {
      violations.push(`${toolsRel}: converged legacy tool "${legacyTool}" should not be separately registered.`)
    }
  }

  return violations
}

export function runDshContractChecks(repoRoot = REPO_ROOT) {
  const busViolations = checkCrossPluginBuses(repoRoot)
  const patchViolations = checkCordisPatchRetiredTools(repoRoot)
  const cosContractViolations = checkCosActionContract(repoRoot)
  return {
    ok: busViolations.length === 0 && patchViolations.length === 0 && cosContractViolations.length === 0,
    busViolations,
    patchViolations,
    cosContractViolations,
    violations: [...busViolations, ...patchViolations, ...cosContractViolations],
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = runDshContractChecks(REPO_ROOT)
  if (!result.ok) {
    for (const issue of result.violations) console.error(`[dsh-contract] FAIL: ${issue}`)
    process.exit(1)
  }
  console.log(
    `[dsh-contract] PASS: ${Object.keys(CROSS_PLUGIN_BUSES).length} cross-plugin buses, cordis.patch.yml retired-tool checks, and ${COS_ACTION_OPS.length} CoS 3-end action ops verified.`,
  )
}
