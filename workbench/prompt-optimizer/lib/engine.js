export const MAX_DRAFT_CHARS = 32_000
export const MAX_REFINE_CHARS = 2_000
export const MAX_CUSTOM_MODES = 24
export const MAX_CUSTOM_INSTRUCTION_CHARS = 8_000

const MAX_RECOMMENDED_SKILLS = 4
const VALID_SKILL_ROLES = new Set(['primary', 'companion', 'alternative'])

export const STATIC_SYSTEM_PROMPT = [
  'You are an inline prompt optimizer inside DeepSeek Harness. Rewrite the user draft for clarity before sending; never execute or answer the task.',
  '',
  'Rules:',
  '1. Match the draft language unless asked to translate.',
  '2. Preserve intent, constraints, file paths, symbols, commands, URLs, and @file mentions verbatim. Never fabricate paths or facts.',
  '3. Preserve any leading slash command in the draft. Never prepend or inject any slash skill command the user did not write.',
  '4. Keep the rewrite concise, direct, and structured without inflating scope.',
  '5. Output ONLY <prompt>...</prompt> and <meta>...</meta> with zero extra commentary.',
  '',
  'Output format:',
  '<prompt>',
  'Rewritten prompt only.',
  '</prompt>',
  '<meta>',
  '{"missingChecks":[{"label":"<=24 chars","insertText":"..."}],"summary":"<=100 chars in draft language"}',
  '</meta>',
].join('\n')

export const BUILTIN_MODES = Object.freeze([
  Object.freeze({
    id: 'clear',
    builtin: true,
    instruction: '',
  }),
])

export const BUILTIN_MODE_IDS = new Set(BUILTIN_MODES.map(m => m.id))

export const DEFAULT_SETTINGS = Object.freeze({
  defaultMode: 'clear',
  includeContext: true,
  provider: '',
  model: '',
  reasoningEffort: '',
  customModes: Object.freeze([]),
})

function trimText(value, max) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, max)
}

function slugifyId(raw, fallbackIndex) {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48)
  if (!cleaned || BUILTIN_MODE_IDS.has(cleaned)) return `custom-${fallbackIndex}`
  return cleaned
}

export function normalizeCustomMode(raw, index = 1) {
  if (!raw || typeof raw !== 'object') return null
  const name = trimText(raw.name, 48)
  const skillName = trimText(raw.skillName, 80).replace(/^\/+/, '')
  const instruction = trimText(raw.instruction, MAX_CUSTOM_INSTRUCTION_CHARS)
  if (!name || (!instruction && !skillName)) return null
  const description = trimText(raw.description, 140)
  const id = slugifyId(raw.id || name, index)
  return {
    id,
    builtin: false,
    name,
    description,
    ...(skillName ? { skillName } : {}),
    instruction,
  }
}

export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const customModes = []
  const seen = new Set(BUILTIN_MODE_IDS)
  if (Array.isArray(src.customModes)) {
    for (let i = 0; i < src.customModes.length && customModes.length < MAX_CUSTOM_MODES; i += 1) {
      const normalized = normalizeCustomMode(src.customModes[i], i + 1)
      if (!normalized) continue
      let candidateId = normalized.id
      let suffix = 2
      while (seen.has(candidateId)) {
        candidateId = `${normalized.id.slice(0, 40)}-${suffix}`
        suffix += 1
      }
      seen.add(candidateId)
      customModes.push({ ...normalized, id: candidateId })
    }
  }
  const requestedDefault = trimText(src.defaultMode, 64)
  const defaultMode = seen.has(requestedDefault) ? requestedDefault : 'clear'
  const provider = trimText(src.provider, 120)
  const model = provider ? trimText(src.model, 200) : ''
  const reasoningEffort = provider && model ? trimText(src.reasoningEffort, 64) : ''
  return {
    defaultMode,
    includeContext: typeof src.includeContext === 'boolean' ? src.includeContext : true,
    provider,
    model,
    reasoningEffort,
    customModes,
  }
}

export function listModes(settings) {
  const normalized = normalizeSettings(settings)
  return [
    ...BUILTIN_MODES.map(m => ({
      id: m.id,
      builtin: true,
      name: '',
      description: '',
      instruction: '',
    })),
    ...normalized.customModes.map(m => ({ ...m })),
  ]
}

export function findMode(settings, modeId) {
  const normalized = normalizeSettings(settings)
  const wanted = trimText(modeId, 64) || normalized.defaultMode
  const builtin = BUILTIN_MODES.find(m => m.id === wanted)
  if (builtin) return builtin
  const custom = normalized.customModes.find(m => m.id === wanted)
  if (custom) return custom
  return BUILTIN_MODES[0]
}

export function extractLeadingSlashCommand(text) {
  const match = /^\s*(\/[a-zA-Z0-9][a-zA-Z0-9:_-]{0,63})(?=\s|$)/.exec(String(text ?? ''))
  return match ? match[1] : ''
}

export function buildOptimizationMessages({
  mode,
  draft,
  selectionOnly,
  contextTurns,
  workspaceName,
  cwd,
  previousResult,
  refineInstruction,
}) {
  const userParts = []
  if (workspaceName || cwd) {
    userParts.push(`Workspace: ${workspaceName || cwd}${cwd ? ` (cwd: ${cwd})` : ''}`)
  }
  const customInstruction = trimText(mode?.instruction, MAX_CUSTOM_INSTRUCTION_CHARS)
  if (customInstruction) {
    userParts.push(`Custom rewrite instructions:\n${customInstruction}`)
  }
  if (Array.isArray(contextTurns) && contextTurns.length > 0) {
    const rendered = contextTurns
      .map(turn => `[${turn.role}]: ${turn.text}`)
      .join('\n')
    userParts.push(`Recent conversation context (reference only, do not answer it):\n${rendered}`)
  }
  userParts.push(
    selectionOnly
      ? `Original selected fragment to optimize (rewrite only this fragment so it drops cleanly back in place):\n${draft}`
      : `Original draft prompt to optimize:\n${draft}`,
  )
  if (previousResult && refineInstruction) {
    userParts.push(`Previous optimized version:\n${previousResult}`)
    userParts.push(`User refinement request:\n${refineInstruction}`)
  } else if (refineInstruction) {
    userParts.push(`Additional user preference:\n${refineInstruction}`)
  }

  return {
    system: STATIC_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: userParts.join('\n\n') }] }],
  }
}

function trimPartialClosingTag(text, tag) {
  const maxCheck = Math.min(text.length, tag.length - 1)
  for (let len = maxCheck; len >= 1; len -= 1) {
    if (text.endsWith(tag.slice(0, len))) {
      return text.slice(0, text.length - len)
    }
  }
  return text
}

function stripSingleLeadingNewline(text) {
  if (text.startsWith('\r\n')) return text.slice(2)
  if (text.startsWith('\n')) return text.slice(1)
  return text
}

function stripOuterFence(text) {
  const trimmed = text.trim()
  const match = /^```(?:markdown|md|text|prompt)?\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed)
  return match ? match[1].trim() : trimmed
}

export function extractStreamPreview(raw) {
  const src = String(raw ?? '')
  if (!src) return ''
  const openTag = '<prompt>'
  const closeTag = '</prompt>'
  const openIdx = src.indexOf(openTag)
  if (openIdx >= 0) {
    const afterOpen = stripSingleLeadingNewline(src.slice(openIdx + openTag.length))
    const closeIdx = afterOpen.indexOf(closeTag)
    if (closeIdx >= 0) {
      return afterOpen.slice(0, closeIdx).trimEnd()
    }
    return trimPartialClosingTag(afterOpen, closeTag)
  }
  const lead = src.trimStart()
  if (lead.startsWith('<') && lead.length < openTag.length && openTag.startsWith(lead)) {
    return ''
  }
  const metaIdx = src.indexOf('<meta>')
  if (metaIdx >= 0) return src.slice(0, metaIdx).trimEnd()
  return trimPartialClosingTag(src, '<meta>')
}

function normalizeSlashSkill(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return /^\/[a-zA-Z0-9][a-zA-Z0-9:_-]{0,63}$/.test(normalized) ? normalized : ''
}

function sanitizeMeta(metaObj, existingSlash) {
  const out = {
    recommendedSkills: [],
    suggestedSkill: '',
    suggestedSkillReason: '',
    missingChecks: [],
    summary: '',
  }
  if (!metaObj || typeof metaObj !== 'object') return out
  const seenSkills = new Set()
  if (Array.isArray(metaObj.recommendedSkills)) {
    for (const item of metaObj.recommendedSkills) {
      if (out.recommendedSkills.length >= MAX_RECOMMENDED_SKILLS) break
      if (typeof item === 'string') {
        const skillName = normalizeSlashSkill(item)
        if (!skillName || seenSkills.has(skillName)) continue
        seenSkills.add(skillName)
        out.recommendedSkills.push({
          name: skillName,
          reason: '',
          role: out.recommendedSkills.length === 0 ? 'primary' : 'companion',
        })
        continue
      }
      if (!item || typeof item !== 'object') continue
      const skillName = normalizeSlashSkill(item.name ?? item.skill)
      if (!skillName || seenSkills.has(skillName)) continue
      seenSkills.add(skillName)
      const rawRole = typeof item.role === 'string' ? item.role.trim().toLowerCase() : ''
      const role = VALID_SKILL_ROLES.has(rawRole)
        ? rawRole
        : (out.recommendedSkills.length === 0 ? 'primary' : 'companion')
      out.recommendedSkills.push({
        name: skillName,
        reason: trimText(item.reason, 140),
        role,
      })
    }
  }
  const legacySkill = normalizeSlashSkill(metaObj.suggestedSkill)
  const legacyReason = trimText(metaObj.suggestedSkillReason, 140)
  if (legacySkill && !seenSkills.has(legacySkill) && out.recommendedSkills.length < MAX_RECOMMENDED_SKILLS) {
    seenSkills.add(legacySkill)
    out.recommendedSkills.unshift({
      name: legacySkill,
      reason: legacyReason,
      role: 'primary',
    })
  }
  if (!existingSlash) {
    const primary = out.recommendedSkills.find(item => item.role === 'primary') ?? out.recommendedSkills[0] ?? null
    if (primary) {
      out.suggestedSkill = primary.name
      out.suggestedSkillReason = trimText(primary.reason || legacyReason, 96)
    } else if (legacySkill) {
      out.suggestedSkill = legacySkill
      out.suggestedSkillReason = trimText(legacyReason, 96)
    }
  }
  if (Array.isArray(metaObj.missingChecks)) {
    for (const item of metaObj.missingChecks) {
      if (out.missingChecks.length >= 2) break
      if (!item || typeof item !== 'object') continue
      const label = trimText(item.label, 48)
      const insertText = trimText(item.insertText, 240)
      if (!label || !insertText) continue
      out.missingChecks.push({ label, insertText })
    }
  }
  out.summary = trimText(metaObj.summary, 180)
  return out
}

export function parseOptimizeOutput(raw, originalDraft = '') {
  const src = String(raw ?? '').trim()
  const existingSlash = extractLeadingSlashCommand(originalDraft)
  const promptMatch = /<prompt>([\s\S]*?)<\/prompt>/.exec(src)
  const metaMatch = /<meta>([\s\S]*?)<\/meta>/.exec(src)

  let optimizedPrompt = ''
  if (promptMatch) {
    optimizedPrompt = promptMatch[1].trim()
  } else {
    const openIdx = src.indexOf('<prompt>')
    if (openIdx >= 0) {
      const rest = src.slice(openIdx + '<prompt>'.length)
      const metaIdx = rest.indexOf('<meta>')
      optimizedPrompt = (metaIdx >= 0 ? rest.slice(0, metaIdx) : rest).trim()
    } else {
      const metaIdx = src.indexOf('<meta>')
      const body = metaIdx >= 0 ? src.slice(0, metaIdx) : src
      optimizedPrompt = stripOuterFence(body)
    }
  }

  let parsedMeta = null
  if (metaMatch) {
    const metaText = metaMatch[1].trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    try {
      parsedMeta = JSON.parse(metaText)
    } catch {
      const braceStart = metaText.indexOf('{')
      const braceEnd = metaText.lastIndexOf('}')
      if (braceStart >= 0 && braceEnd > braceStart) {
        try {
          parsedMeta = JSON.parse(metaText.slice(braceStart, braceEnd + 1))
        } catch {}
      }
    }
  }

  const meta = sanitizeMeta(parsedMeta, existingSlash)
  return {
    optimizedPrompt,
    ...meta,
  }
}
