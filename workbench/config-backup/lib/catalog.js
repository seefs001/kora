export const DOMAIN_RULES = {
  roles: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: [],
    restartRecommended: true,
    noteKey: 'rolesLibrary',
  },
  cheat_sheet: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: [],
    restartRecommended: false,
    noteKey: 'cheatSheetPins',
  },
  pi_tools_defaults: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: false,
    includeTables: ['presets'],
    restartRecommended: false,
    noteKey: 'piToolsPresets',
  },
  prompt_shortcut: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: [],
    restartRecommended: false,
    noteKey: 'promptShortcuts',
  },
  acp_workbench: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: ['providers'],
    restartRecommended: true,
    noteKey: 'acpProviders',
  },
  paseo_hub: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: [],
    restartRecommended: true,
    noteKey: 'paseoPairing',
  },
  workspace: {
    category: 'host',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: '*',
    restartRecommended: true,
    noteKey: 'workspacePaths',
  },
  schedule: {
    category: 'host',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: '*',
    restartRecommended: true,
    noteKey: 'scheduleJobs',
  },
  client_preferences: {
    category: 'host',
    defaultSelected: true,
    includeGlobal: false,
    includeTables: ['entries'],
    restartRecommended: false,
    noteKey: 'clientPreferences',
  },
  session_groups: {
    category: 'optional',
    defaultSelected: false,
    includeGlobal: true,
    includeTables: [],
    restartRecommended: false,
    noteKey: 'sessionIds',
  },
  task_board: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: [],
    restartRecommended: true,
    noteKey: 'taskBoardData',
  },
  model_favorites: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: [],
    restartRecommended: false,
    noteKey: 'modelFavorites',
  },
  artifacts: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: '*',
    restartRecommended: false,
    noteKey: 'artifacts',
  },
  compute_agent_prefs: {
    category: 'plugin',
    defaultSelected: true,
    includeGlobal: true,
    includeTables: '*',
    restartRecommended: false,
    noteKey: 'computePrefs',
  },
}

const dynamicDomainRules = new Map()
const dynamicHomeFiles = new Map()
const dynamicCredentialFiles = new Map()

export const EXCLUDED_DOMAINS = new Set([
  'session_projcache',
  'dsh-context',
  'auto_review_log',
  'message_actions',
  'annotations',
  'github_panel',
  'workspace_manager_projects',
])

const EXCLUDED_DOMAIN_RE = /(?:cache|projcache|_log$|^log_|summary)/i

export const HOME_FILES = [
  { id: 'agents-md', relPath: 'AGENTS.md', defaultSelected: true },
  { id: 'home-patch', relPath: 'cordis.patch.yml', defaultSelected: true },
  { id: 'pstack-models-md', relPath: 'pstack-models.md', defaultSelected: true },
]

export const CREDENTIAL_FILES = [
  { id: 'credentials-yaml', relPath: '.credentials.yaml' },
  { id: 'dotenv', relPath: '.env' },
  { id: 'auth-credentials', relPath: 'auth/credentials.json' },
  { id: 'daemon-registry-hub-identity', relPath: 'daemon-registry/hub-identity.json' },
]

function isSafeRelSpecPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0') || relPath.includes('\\')) return false
  if (relPath.startsWith('/') || relPath.endsWith('/')) return false
  const parts = relPath.split('/')
  return parts.every(seg => seg && seg !== '.' && seg !== '..')
}

export function registerDomainRule(name, rule) {
  if (typeof name !== 'string' || !name || !rule || typeof rule !== 'object') return () => {}
  dynamicDomainRules.set(name, { ...rule })
  return () => {
    dynamicDomainRules.delete(name)
  }
}

export function registerHomeFileSpec(spec) {
  if (!spec || typeof spec.id !== 'string' || !spec.id || !isSafeRelSpecPath(spec.relPath)) return () => {}
  const normalized = {
    id: spec.id,
    relPath: spec.relPath,
    defaultSelected: spec.defaultSelected !== false,
    ...(spec.restartRecommended ? { restartRecommended: true } : {}),
  }
  dynamicHomeFiles.set(normalized.id, normalized)
  return () => {
    if (dynamicHomeFiles.get(normalized.id) === normalized) dynamicHomeFiles.delete(normalized.id)
  }
}

export function registerCredentialFileSpec(spec) {
  if (!spec || typeof spec.id !== 'string' || !spec.id || !isSafeRelSpecPath(spec.relPath)) return () => {}
  const normalized = {
    id: spec.id,
    relPath: spec.relPath,
  }
  dynamicCredentialFiles.set(normalized.id, normalized)
  return () => {
    if (dynamicCredentialFiles.get(normalized.id) === normalized) dynamicCredentialFiles.delete(normalized.id)
  }
}

export function getHomeFiles() {
  const merged = new Map(HOME_FILES.map(item => [item.id, item]))
  for (const [id, item] of dynamicHomeFiles) merged.set(id, item)
  return [...merged.values()]
}

export function getCredentialFiles() {
  const merged = new Map(CREDENTIAL_FILES.map(item => [item.id, item]))
  for (const [id, item] of dynamicCredentialFiles) merged.set(id, item)
  return [...merged.values()]
}

export function classifyDomain(name) {
  if (EXCLUDED_DOMAINS.has(name)) return null
  if (dynamicDomainRules.has(name)) return dynamicDomainRules.get(name)
  if (Object.hasOwn(DOMAIN_RULES, name)) return DOMAIN_RULES[name]
  if (EXCLUDED_DOMAIN_RE.test(name)) return null
  return {
    category: 'other',
    defaultSelected: false,
    includeGlobal: true,
    includeTables: '*',
    restartRecommended: true,
    noteKey: 'unknownDomain',
  }
}

export function discoverOpenDomains(storageDomain) {
  if (!storageDomain || typeof storageDomain.get !== 'function') return new Map()
  const names = new Set([...Object.keys(DOMAIN_RULES), ...dynamicDomainRules.keys()])
  if (typeof storageDomain.listNames === 'function') {
    for (const key of storageDomain.listNames()) names.add(key)
  } else if (typeof storageDomain.keys === 'function') {
    for (const key of storageDomain.keys()) names.add(key)
  }
  const found = new Map()
  for (const name of [...names].toSorted()) {
    const domain = storageDomain.get(name)
    if (domain) found.set(name, domain)
  }
  return found
}

function readDomainMetadata(domain) {
  if (!domain || typeof domain.metadata !== 'function') return null
  try {
    return domain.metadata()
  } catch {
    return null
  }
}

export function domainHasGlobal(domain) {
  const meta = readDomainMetadata(domain)
  if (meta) return Boolean(meta.hasGlobal)
  try {
    return domain?.global !== undefined
  } catch {
    return false
  }
}

export function domainTableNames(domain) {
  const meta = readDomainMetadata(domain)
  if (meta && Array.isArray(meta.tables)) return [...meta.tables].toSorted()
  // Lightweight Map-shaped test double fallback when `domain.metadata()` is absent.
  if (domain?.tables instanceof Map) return [...domain.tables.keys()].toSorted()
  return []
}

export function domainVersion(domain) {
  const meta = readDomainMetadata(domain)
  if (meta && Number.isInteger(meta.version)) return meta.version
  return 1
}

export function domainCompatibleVersions(domain) {
  const meta = readDomainMetadata(domain)
  if (meta && Array.isArray(meta.compatibleVersions)) return [...meta.compatibleVersions]
  return []
}

export function selectDomainTables(rule, availableTables) {
  if (rule.includeTables === '*') return [...availableTables]
  if (!Array.isArray(rule.includeTables)) return []
  const available = new Set(availableTables)
  return rule.includeTables.filter(table => available.has(table))
}
