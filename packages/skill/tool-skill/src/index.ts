/**
 * Durable session skill catalog and model-facing `skill` loader tool.
 *
 * @module @deepseek-ai/dsh-tool-skill
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-exec-host-policy'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type UserMessage } from '@deepseek-ai/dsh-session'
import {
  escapeText,
  isModelInvocable,
  isSkillExposure,
  isSkillName,
  isUserInvocable,
  renderSkillContent,
  SkillError,
  type SkillExposure,
  type SkillInvocationSource,
  type SkillResourceBase,
  type SkillSummary,
  type SkillViewOptions,
} from '@deepseek-ai/dsh-skill'

export const name = 'tool-skill'
export const inject = ['agents', 'tools', 'skills', 'workingDirectory']

const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500
const DEFAULT_MAX_CATALOG_SKILLS = 15

const DEFAULT_MANUAL_PREFIXES = ['astrlink-'] as const
const DEFAULT_MANUAL_SKILLS = new Set<string>([
  'surge',
  'telegram-message',
  'rex',
  'setup-pstack',
  'wizard',
  'install-anti-slop',
  'dsh-upgrade-plugin',
  'redaction-placeholders',
  'humanizer',
  'grilling',
  'pr',
  'prototype',
  'theory-of-mind',
  'ui-diff',
  'eval-factory',
  'research-figures',
  'research-writing',
  'research-depth',
  'perfect-docs',
])

interface DomainRule {
  readonly domain: string
  readonly matchSkill: (name: string) => boolean
  readonly pattern: RegExp
}

const DEFAULT_DOMAIN_RULES: readonly DomainRule[] = [
  {
    domain: 'artifacts',
    matchSkill: name => name.startsWith('artifacts-'),
    pattern: /\b(?:artifact|artifacts|foldwork|memorial|canvas|notebook)\b|叠作|画布|作品/iu,
  },
  {
    domain: 'ui-browser',
    matchSkill: name => name === 'ego-browser' || name === 'e2e' || name === 'control-ui' || name === 'control-cli' || name === 'live-ui',
    pattern: /\b(?:browser|cdp|playwright|e2e|screenshot|live-ui|tui)\b|浏览器|截图/iu,
  },
  {
    domain: 'delegation',
    matchSkill: name => name === 'acp-delegate',
    pattern: /\b(?:acpl|acp-delegate)\b|委派/iu,
  },
]

/** Resolved exposure policy for a skill summary. */
export interface ResolvedSkillExposure {
  readonly exposure: SkillExposure
  readonly domains: readonly string[]
}

/** Resolve a skill's effective catalog exposure mode and domain tags. */
export function resolveSkillExposure(
  skill: Pick<SkillSummary, 'name' | 'exposure' | 'domains'>,
  overrides?: Readonly<Record<string, SkillExposure>>,
): ResolvedSkillExposure {
  const override = overrides?.[skill.name]
  if (override !== undefined && isSkillExposure(override)) {
    return { exposure: override, domains: skill.domains ?? [] }
  }
  if (skill.exposure !== undefined && isSkillExposure(skill.exposure)) {
    return { exposure: skill.exposure, domains: skill.domains ?? [] }
  }
  if (DEFAULT_MANUAL_SKILLS.has(skill.name) || DEFAULT_MANUAL_PREFIXES.some(prefix => skill.name.startsWith(prefix))) {
    return { exposure: 'manual', domains: [] }
  }
  for (const rule of DEFAULT_DOMAIN_RULES) {
    if (rule.matchSkill(skill.name)) {
      return { exposure: 'domain', domains: skill.domains && skill.domains.length > 0 ? skill.domains : [rule.domain] }
    }
  }
  return { exposure: 'always', domains: skill.domains ?? [] }
}

function collectDomainCorpus(agent: Agent | undefined, incoming: readonly UserMessage[]): string {
  const chunks: string[] = []
  if (agent !== undefined) {
    const visible = new Set(agent.session.surface.nodes)
    for (let index = 0; index < agent.session.seq; index += 1) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event = agent.session.eventAt(SessionSeq(index))
      if (event === undefined || !visible.has(event.seq) || event.type !== 'user/message') continue
      if (event.data.source.kind !== 'user') continue
      for (const block of event.data.content) {
        if (block.type === 'text') chunks.push(block.text)
      }
    }
  }
  for (const message of incoming) {
    if (message.source.kind !== 'user') continue
    for (const block of message.content) {
      if (block.type === 'text') chunks.push(block.text)
    }
  }
  return chunks.join('\n')
}

function domainMatchesCorpus(domains: readonly string[], corpus: string): boolean {
  if (!corpus || domains.length === 0) return false
  const lowerCorpus = corpus.toLowerCase()
  for (const domain of domains) {
    const builtin = DEFAULT_DOMAIN_RULES.find(rule => rule.domain === domain)
    if (builtin !== undefined) {
      if (builtin.pattern.test(corpus)) return true
      continue
    }
    const token = domain.trim().toLowerCase()
    if (token.length > 0 && lowerCorpus.includes(token)) return true
  }
  return false
}

function compareNames(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/** Filter model-invocable skills according to exposure mode, active session domains, and catalog cap. */
export function filterCatalogSkills(
  skills: readonly SkillSummary[],
  options: {
    readonly corpus?: string | undefined
    readonly maxCatalogSkills?: number | undefined
    readonly overrides?: Readonly<Record<string, SkillExposure>> | undefined
    readonly pinned?: ReadonlySet<string> | undefined
  } = {},
): { readonly visible: SkillSummary[]; readonly hiddenCount: number } {
  const corpus = options.corpus ?? ''
  const maxCatalogSkills = options.maxCatalogSkills ?? DEFAULT_MAX_CATALOG_SKILLS
  const pinned = options.pinned
  const prioritized: { readonly skill: SkillSummary; readonly priority: number }[] = []

  for (const skill of skills) {
    const isPinned = pinned?.has(skill.name) === true
    const resolved = resolveSkillExposure(skill, options.overrides)
    if (isPinned) {
      prioritized.push({ skill, priority: 0 })
      continue
    }
    if (resolved.exposure === 'manual') continue
    if (resolved.exposure === 'domain') {
      if (!domainMatchesCorpus(resolved.domains, corpus)) continue
      prioritized.push({ skill, priority: 1 })
      continue
    }
    const isProject = skill.source === 'project-dsh' || skill.source === 'project-agents'
    prioritized.push({ skill, priority: isProject ? 2 : 3 })
  }

  let selected: SkillSummary[]
  if (prioritized.length <= maxCatalogSkills) {
    selected = prioritized.map(item => item.skill)
  } else {
    selected = prioritized
      .toSorted((left, right) => (
        left.priority - right.priority || compareNames(left.skill.name, right.skill.name)
      ))
      .slice(0, maxCatalogSkills)
      .map(item => item.skill)
      .toSorted((left, right) => compareNames(left.name, right.name))
  }

  return {
    visible: selected,
    hiddenCount: Math.max(0, skills.length - selected.length),
  }
}
/**
 * Durable provider and item records for one published session skill catalog. The catalog is a
 * `catalog`-form context, so it records the entries it published beside the
 * model-facing prose: a consumer presenting the list must not re-parse the
 * `<available_skills>` block, whose framing exists for the model.
 */
export interface SkillCatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  /** Marks a replacement catalog rather than this session's first publication. */
  readonly update?: true
  /** Some discovery failed; entries contain only skills found in this observation. Absence means complete. */
  readonly incomplete?: true
  /** Exactly the entries this message published, in catalog order. */
  readonly entries: readonly { readonly name: string; readonly description: string }[]
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'skill-catalog': SkillCatalogSource
  }
}

/**
 * One lookup's options, with the host-switch decision its filter and rendering both use.
 * @property switchable - whether the agent's model can run tool calls on more than one machine.
 */
interface SkillLookup extends SkillViewOptions {
  readonly switchable: boolean
}

/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(
  skills: SkillSummary[],
  descriptionMaxLength: number,
): SkillCatalogSource['entries'] {
  return skills.map(skill => ({
    name: skill.name,
    description: catalogDescription(skill.description, descriptionMaxLength),
  }))
}

/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /** Exact skill names omitted from this tool's catalog, named loads and user invocations. */
  excludedSkills?: string[]
  /** Maximum number of skills included in the default always-exposed session catalog; default 15. */
  maxCatalogSkills?: number
  /** Optional per-skill exposure overrides keyed by skill name. */
  skillExposure?: Record<string, SkillExposure>
}

/** Validate and default the model-facing skill catalog configuration. */
export const Config: z<Config> = z.object({
  catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH),
  excludedSkills: z.array(z.string()).default([]),
  maxCatalogSkills: z.number().default(DEFAULT_MAX_CATALOG_SKILLS),
  skillExposure: z.dict(z.union(['always', 'domain', 'manual'])).default({}),
})

/**
 * Register the model-facing skill loader and its visibility-matched
 * durable session catalog. The catalog is emitted only when the calling agent
 * resolves this plugin's exact tool registration; a restriction or scoped
 * same-name shadow therefore removes both the schema and its call guidance.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH
  assertPositiveInteger('catalogDescriptionMaxLength', catalogDescriptionMaxLength, 3)
  const maxCatalogSkills = config.maxCatalogSkills ?? DEFAULT_MAX_CATALOG_SKILLS
  assertPositiveInteger('maxCatalogSkills', maxCatalogSkills, 1)
  const skillExposureOverrides = config.skillExposure

  const excludedSkills = new Set(config.excludedSkills)
  for (const name of excludedSkills) {
    if (!isSkillName(name)) throw new RangeError(`invalid excluded skill name "${name}"`)
  }

  // Project skills come from the checkout the agent's tool calls target. The agent is its own scope
  // key, so the lookup resolves the layered registry exactly as this agent's composition sees it. The
  // host-switch decision is taken once, so a list recorded while the lookup awaits changes neither the filter
  // nor the rendered directory of its results.
  const lookupFor = async (agent: Agent, signal: AbortSignal): Promise<SkillLookup> => {
    const canSwitch = ctx.get('execHostPolicy')?.canSwitchHosts(agent.session)
    // Without the service nothing reports a switch, so no host is treated as the agent's only machine.
    const switchable = canSwitch === true
    const hostIsOnlyMachine = canSwitch === false
    const host = ctx.workingDirectory.host(agent.session)
    if (host === undefined) {
      return {
        cwd: await ctx.workingDirectory.ensure(agent, signal),
        switchable,
        signal,
        scope: agent,
        sessionId: agent.session.id,
      }
    }
    return {
      cwd: host.cwd,
      host: host.id,
      hostIsOnlyMachine,
      switchable,
      signal,
      scope: agent,
      sessionId: agent.session.id,
    }
  }

  // On an agent's only machine, a skill qualifies when its resources are in a directory on that host or at a URL,
  // or when it has no resource base.
  const usable = (lookup: SkillViewOptions, skill: SkillSummary): boolean => {
    if (lookup.host === undefined || lookup.hostIsOnlyMachine !== true) return true
    const base = skill.resourceBase
    return base === undefined || base.kind === 'url' || (base.kind === 'directory' && base.host === lookup.host)
  }

  // A base directory names its host only while the agent's model can switch hosts; one without a host is on this machine.
  const located = (base: SkillResourceBase | undefined, lookup: SkillLookup): { resourceBase?: SkillResourceBase } => {
    if (base === undefined) return {}
    if (base.kind !== 'directory') return { resourceBase: { ...base } }
    const execHostPolicy = ctx.get('execHostPolicy')
    if (!lookup.switchable || execHostPolicy === undefined) return { resourceBase: { kind: 'directory', path: base.path } }
    return { resourceBase: { kind: 'directory', path: base.path, host: base.host ?? execHostPolicy.localAlias } }
  }

  const skillTool = defineTool({
    name: 'skill',
    host: 'independent',
    description: 'Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.',
    parameters: {
      name: { type: 'string', required: true, description: 'The exact skill name from the available skills list.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          resourceBase: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'directory' },
                  path: { type: 'string', required: true },
                  host: { type: 'string' },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'url' },
                  url: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'opaque' },
                  description: { type: 'string', required: true },
                },
              },
            ],
          },
          content: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSkillContent(value) }],
    },
    async execute(args, exec) {
      if (!isSkillName(args.name)) {
        throw new ToolArgsError([`invalid skill name "${args.name}"`])
      }
      const lookup = exec.agent === undefined ? { signal: exec.signal, switchable: false } : await lookupFor(exec.agent, exec.signal)
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name && usable(lookup, skill))
      if (!summary || excludedSkills.has(args.name)) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(summary)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      const skill = await ctx.skills.get(args.name, lookup)
      if (!skill || !usable(lookup, skill)) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(skill)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      return {
        name: skill.name,
        provider: skill.provider,
        ...located(skill.resourceBase, lookup),
        content: skill.content,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read', rawInput: args.name }
    },
  })
  ctx.tools.register(skillTool)

  // Only direct user messages can invoke a skill with a leading /name, including skills hidden from
  // the model. Session-level sticky skills registered via `ctx.skills.registerPolicy()` also inject
  // automatically on prompt turns (across Web, CLI, ACP, subagents, and scheduled tasks). Register
  // before the catalog listener so the returning waterfall appends the requested instructions after
  // the catalog. Leave unknown tokens untouched.
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const explicitNames = invokedSkillNames(messages).filter(name => !excludedSkills.has(name))
    const hasStickyPolicy = typeof ctx.skills.hasPolicies === 'function'
      ? ctx.skills.hasPolicies(agent)
      : typeof ctx.skills.resolvePolicy === 'function'
    const shouldCheckSticky = hasStickyPolicy && messages.some(isStickyTriggerMessage)
    if (explicitNames.length === 0 && !shouldCheckSticky) return decision
    signal.throwIfAborted()
    const lookup = await lookupFor(agent, signal)
    const policy = shouldCheckSticky && typeof ctx.skills.resolvePolicy === 'function'
      ? await ctx.skills.resolvePolicy(lookup)
      : undefined
    signal.throwIfAborted()
    const alreadyInjected = new Set<string>()
    for (const message of decision.messages) {
      const src = message.source as { kind?: unknown; name?: unknown } | undefined
      if (src?.kind === 'skill-invocation' && typeof src.name === 'string') {
        alreadyInjected.add(src.name)
      }
    }
    const stickyNames = policy === undefined
      ? []
      : policy.sticky.filter(name => !excludedSkills.has(name) && !policy.muted.has(name))
    const names: string[] = []
    for (const name of [...explicitNames, ...stickyNames]) {
      if (!alreadyInjected.has(name) && !names.includes(name)) names.push(name)
    }
    if (names.length === 0) return decision
    const injections: UserMessage[] = []
    for (const name of names) {
      const skill = await ctx.skills.get(name, lookup)
      signal.throwIfAborted()
      // Unknown names and user-disabled skills stay plain prose: the
      // gesture was never a claim this boundary recognizes. The check sits
      // on the loaded definition — the single lookup that produces what is
      // actually injected.
      if (skill === undefined || !isUserInvocable(skill) || !usable(lookup, skill)) continue
      const source: SkillInvocationSource = { kind: 'skill-invocation', name, form: 'instructions' }
      injections.push(createUserMessage({
        content: [{ type: 'text', text: renderSkillContent({ ...skill, ...located(skill.resourceBase, lookup) }) }],
        source,
      }))
    }
    if (injections.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...injections] }
  })

  // Register after the tool so reverse teardown removes guidance first. The listener shares the
  // tool's registration scope: every Agent under it receives the catalog, including one whose
  // scope restricts or shadows the tool.
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    signal.throwIfAborted()
    const lookup = await lookupFor(agent, signal)
    const snapshot = await ctx.skills.snapshot(lookup)
    signal.throwIfAborted()
    const modelSkills = snapshot.skills.filter(skill => isModelInvocable(skill) && !excludedSkills.has(skill.name) && usable(lookup, skill))
    const corpus = collectDomainCorpus(agent, messages)
    const { visible: skills, hiddenCount } = filterCatalogSkills(modelSkills, {
      corpus,
      maxCatalogSkills,
      overrides: skillExposureOverrides,
    })
    const entries = catalogSourceEntries(skills, catalogDescriptionMaxLength)
    const incomplete = !snapshot.complete
    const digest = digestCatalogEntries(entries, incomplete)
    const history = catalogHistory(agent)
    const existing = catalogMessage(decision.messages)
    if (history.visibleDigest === digest) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    if (incomplete
      && history.visibleIncomplete === false
      && history.visibleEntries !== undefined
      && isStrictCatalogSubset(entries, history.visibleEntries)) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    if (existing !== undefined && digestCatalogEntries(existing.entries, existing.incomplete) === digest) return decision
    if (!history.published && skills.length === 0 && !incomplete) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    const catalog = history.published
      ? renderCatalogUpdate(entries, incomplete, hiddenCount)
      : renderCatalogMessage(entries, incomplete, hiddenCount)
    return {
      ...decision,
      messages: existing === undefined
        ? [...decision.messages, catalog]
        : decision.messages.map(message => message.id === existing.message.id ? catalog : message),
    }
  })
}

function renderCatalogMessage(entries: SkillCatalogSource['entries'], incomplete: boolean, hiddenCount = 0): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        entries.length === 0
          ? 'No skills could be confirmed in this discovery attempt.'
          : 'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        ...hiddenCount > 0 ? [`(${hiddenCount} additional domain/manual skills are omitted from this default catalog and remain invocable via /name or skill({ name }).)`] : [],
        entries.length === 0
          ? 'Wait for an updated catalog before calling the `skill` tool. Do not infer skill instructions from an empty catalog.'
          : "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      entries,
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function renderCatalogUpdate(entries: SkillCatalogSource['entries'], incomplete: boolean, hiddenCount = 0): UserMessage {
  const availability = entries.length === 0
    ? [
      incomplete
        ? 'No skills could be confirmed in this discovery attempt. Do not use names from earlier skill catalogs.'
        : 'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
      'A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.',
    ]
    : [
      'Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        incomplete
          ? 'Skill discovery is incomplete. This catalog of currently available skills replaces every earlier available-skills list in this session:'
          : 'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        ...hiddenCount > 0 ? [`(${hiddenCount} additional domain/manual skills are omitted from this default catalog and remain invocable via /name or skill({ name }).)`] : [],
        ...availability,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function incompleteCatalogNotice(): string {
  return 'Some skills could not be checked. Only confirmed skills are listed; a lower-priority definition of the same name may be selected when a preferred source is unavailable. Discovery will be retried on the next request.'
}

/**
 * Model-facing catalog lines, projected from the same entries the source records.
 * The pseudo-XML escaping belongs to this frame, not to the published fact, so it
 * is applied here and never stored. Names are `isSkillName`-validated and carry
 * no escapable character.
 */
function renderCatalogEntries(entries: SkillCatalogSource['entries']): string[] {
  return entries.map(entry => `- \`${entry.name}\`: ${escapeText(entry.description)}`)
}

/**
 * Catalog identity includes durable entries and completeness so recovery clears
 * a discovery warning even when the entries are unchanged.
 */
function digestCatalogEntries(entries: SkillCatalogSource['entries'], incomplete = false): string {
  // JSON per entry rather than a separator character: every separator is itself
  // a legal description character, so only quoting makes the boundary exact.
  const canonical = entries.map(entry => JSON.stringify([entry.name, entry.description])).join('\n')
  return createHash('sha256')
    .update(incomplete ? 'incomplete\n' : '')
    .update(canonical)
    .digest('hex')
}

/**
 * Seed validation checks the source kind but cannot guarantee catalog fields. Ignore unusable records
 * so a malformed seed cannot block every later turn.
 */
function readCatalogEntries(source: unknown): SkillCatalogSource['entries'] | undefined {
  const entries = (source as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return undefined
  const readable: { name: string; description: string }[] = []
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { name, description } = entry as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || name === '' || typeof description !== 'string') return undefined
    readable.push({ name, description })
  }
  return readable
}

/**
 * Whether `candidate` is a non-empty strict subset of `baseline` with unchanged
 * descriptions. Suppresses immediate full-catalog churn when a transient
 * provider failure drops some skills while a complete catalog is visible.
 */
function isStrictCatalogSubset(
  candidate: SkillCatalogSource['entries'],
  baseline: SkillCatalogSource['entries'],
): boolean {
  if (candidate.length === 0 || candidate.length >= baseline.length) return false
  const byName = new Map(baseline.map(entry => [entry.name, entry.description]))
  return candidate.every(entry => byName.get(entry.name) === entry.description)
}

function catalogHistory(agent: Agent): {
  visibleDigest?: string
  visibleEntries?: SkillCatalogSource['entries']
  visibleIncomplete?: boolean
  published: boolean
} {
  const visible = new Set(agent.session.surface.nodes)
  let published = false
  for (let index = agent.session.seq - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = agent.session.eventAt(SessionSeq(index))
    if (event === undefined) {
      throw new Error(`skill catalog cannot read seq ${String(index)} below the current Session length`)
    }
    if (event.type !== 'user/message' || event.data.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(event.data.source)
    if (entries === undefined) continue
    const visibleIncomplete = event.data.source.incomplete === true
    const digest = digestCatalogEntries(entries, visibleIncomplete)
    published = true
    if (visible.has(event.seq)) return { visibleDigest: digest, visibleEntries: entries, visibleIncomplete, published }
  }
  return { published }
}

function catalogMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; entries: SkillCatalogSource['entries']; incomplete: boolean } | undefined {
  for (const message of messages) {
    if (message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { message, entries, incomplete: message.source.incomplete === true }
  }
  return undefined
}

function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  if (normalized.length <= maxLength) return normalized
  const cut = Math.max(0, maxLength - 3)
  const prefix = normalized.slice(0, cut)
  const safePrefix = /[\uD800-\uDBFF]$/.test(prefix) ? prefix.slice(0, -1) : prefix
  return `${safePrefix}...`
}

function assertPositiveInteger(name: string, value: number, minimum = 1): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`)
  }
}

const SKILL_CJK_PUNCT = '，。？！；：、（）【】「」『』《》〈〉“”‘’'
const SKILL_LEAD = `(?<=^|[\\s,;!?([{${SKILL_CJK_PUNCT}])`
const SKILL_TRAIL_CLASS = `[\\s,;!?)\\]}${SKILL_CJK_PUNCT}]`
const SKILL_TRAIL = `(?=$|${SKILL_TRAIL_CLASS}|[.:](?=$|${SKILL_TRAIL_CLASS}))`
/**
 * A `/name` token (the public skill-name grammar) anywhere in the text,
 * delimited by text edges, whitespace, or prose punctuation — matching the
 * composer decoration and transcript chip matchers. A second `/`, word
 * character, path or URL prefix (`.`, `~`, `@`, `#`, `:`, `\`), or extension
 * suffix (`.md`, `:bar`) breaks the match, keeping paths (`/usr/bin`,
 * `./plan`, `/plan.md`), URLs (`https://a.b/c`), and fractions (`5/8`) out.
 */
const SKILL_GESTURE = new RegExp(`${SKILL_LEAD}\\/([a-z0-9]+(?:-[a-z0-9]+)*)${SKILL_TRAIL}`, 'gu')

/**
 * `/name` gesture tokens from the claimed user messages, deduplicated in
 * first-seen order. Every text block of direct user input is scanned; no
 * other source can forge a gesture.
 * @param messages - the step's claimed batch.
 * @returns candidate skill names, unvalidated against the registry.
 */
function invokedSkillNames(messages: readonly UserMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    if ((message.source as { kind?: unknown }).kind !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match[1]
        if (name !== undefined && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}

/**
 * Whether a claimed step message represents an incoming prompt turn (human,
 * CLI, ACP, subagent relay, or scheduled trigger) rather than an internal
 * retry or passive host context injection.
 */
function isStickyTriggerMessage(message: UserMessage): boolean {
  const source = message.source as { kind?: unknown; form?: unknown } | undefined
  const kind = source?.kind
  if (
    kind === 'retry'
    || kind === 'skill-catalog'
    || kind === 'skill-invocation'
    || kind === 'roles'
    || kind === 'role-reference'
  ) {
    return false
  }
  const form = source?.form
  if (form === 'catalog' || form === 'snapshot' || form === 'notice' || form === 'instructions') {
    return false
  }
  return message.content.length > 0
}
