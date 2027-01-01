import {
  buildGhEnv,
  classifyGhError,
  execResolvedCli,
  normalizeHosts,
  validateRepoTarget,
} from './github.js'

export const DEFAULT_CHAT_REF_LIMIT = 16
export const GHSA_ID_RE = /^GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}$/i
export const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i

const ADVISORY_TIMEOUT_MS = 6_000
const ADVISORY_MAX_BUFFER = 2 * 1024 * 1024
const DESCRIPTION_EXCERPT_LIMIT = 800
const MAX_CWES = 3
const MAX_PACKAGES = 5
const PUBLIC_RATE_LIMIT_RESERVE = 2
const PUBLIC_MIN_BACKOFF_MS = 5 * 60_000
const VALID_SEVERITIES = new Set(['critical', 'high', 'medium', 'low'])
const VALID_REPO_STATES = new Set(['published', 'closed', 'withdrawn', 'draft', 'triage'])
const VALID_GLOBAL_TYPES = new Set(['reviewed', 'unreviewed', 'malware'])

const URL_ITEM_RE = /https?:\/\/([a-z0-9.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(issues|pull)\/([1-9]\d{0,9})(?![0-9A-Za-z_-])/gi
const URL_COMMIT_RE = /https?:\/\/([a-z0-9.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/commit\/([0-9a-f]{7,40})(?![0-9A-Za-z_-])/gi
const URL_GLOBAL_GHSA_RE = /https?:\/\/([a-z0-9.-]+)\/advisories\/(GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4})(?![A-Za-z0-9_-])/gi
const URL_REPO_GHSA_RE = /https?:\/\/([a-z0-9.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/security\/advisories\/(GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4})(?![A-Za-z0-9_-])/gi
const STANDALONE_GHSA_RE = /(^|[^A-Za-z0-9_./:-])(GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4})(?![A-Za-z0-9_-])/gi
const CROSS_REPO_RE = /(^|[^A-Za-z0-9_./:@-])([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]{1,100})#([1-9]\d{0,9})(?![0-9A-Za-z_-])/g
const GENERAL_URL_RE = /https?:\/\/[^\s<>()[\]"']+/gi

let publicRateLimitResetAt = 0

export function resetPublicAdvisoryRateLimit() {
  publicRateLimitResetAt = 0
}

export function getPublicAdvisoryRateLimitResetAt() {
  return publicRateLimitResetAt
}

export function normalizeGhsaId(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!GHSA_ID_RE.test(trimmed)) return null
  return `GHSA-${trimmed.slice(5).toLowerCase()}`
}

export function normalizeCommitSha(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!COMMIT_SHA_RE.test(trimmed)) return null
  return trimmed.toLowerCase()
}

export function stripFencedCodeBlocks(text) {
  if (typeof text !== 'string' || !text) return ''
  const lines = text.split('\n')
  const out = []
  let fence = null
  for (const line of lines) {
    const trimmed = line.trimStart()
    if (!fence) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed)
      if (open) {
        fence = { ch: open[1][0], len: open[1].length }
        out.push('')
        continue
      }
      out.push(line)
    } else {
      const close = new RegExp(`^${fence.ch}{${fence.len},}\\s*$`)
      if (close.test(trimmed)) fence = null
      out.push('')
    }
  }
  return out.join('\n')
}

export function buildItemRefKey(host, owner, repo, number) {
  return `item:${String(host).toLowerCase()}/${String(owner).toLowerCase()}/${String(repo).toLowerCase()}#${number}`
}

export function buildCommitRefKey(host, owner, repo, sha) {
  return `commit:${String(host).toLowerCase()}/${String(owner).toLowerCase()}/${String(repo).toLowerCase()}@${String(sha).toLowerCase()}`
}

export function buildGlobalAdvisoryRefKey(host, ghsaId) {
  return `ghsa:${String(host).toLowerCase()}/${ghsaId}`
}

export function buildRepoAdvisoryRefKey(host, owner, repo, ghsaId) {
  return `repo-ghsa:${String(host).toLowerCase()}/${String(owner).toLowerCase()}/${String(repo).toLowerCase()}/${ghsaId}`
}

function overlapsRange(start, end, ranges) {
  for (const [rStart, rEnd] of ranges) {
    if (start < rEnd && end > rStart) return true
  }
  return false
}

export function extractChatGitHubRefs(text, allowedHosts = normalizeHosts(), options = {}) {
  if (typeof text !== 'string' || !text.trim()) return []
  const hosts = allowedHosts instanceof Set ? allowedHosts : normalizeHosts(allowedHosts)
  const maxRefs = Number.isInteger(options.maxRefs) && options.maxRefs > 0
    ? options.maxRefs
    : DEFAULT_CHAT_REF_LIMIT
  const cleaned = stripFencedCodeBlocks(text)
  const urlSpans = []
  for (const m of cleaned.matchAll(GENERAL_URL_RE)) {
    urlSpans.push([m.index, m.index + m[0].length])
  }

  const hits = []

  for (const m of cleaned.matchAll(URL_ITEM_RE)) {
    const host = m[1].toLowerCase()
    const target = validateRepoTarget(host, m[2], m[3], hosts)
    if (!target) continue
    const number = Number(m[5])
    if (!Number.isSafeInteger(number) || number <= 0) continue
    const kind = m[4].toLowerCase() === 'pull' ? 'pr' : 'issue'
    hits.push({
      index: m.index,
      priority: 1,
      ref: {
        key: buildItemRefKey(target.host, target.owner, target.repo, number),
        kind,
        host: target.host,
        owner: target.owner,
        repo: target.repo,
        fullName: target.fullName,
        number,
        url: `https://${target.host}/${target.owner}/${target.repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
        explicit: true,
        raw: m[0],
      },
    })
  }

  for (const m of cleaned.matchAll(URL_COMMIT_RE)) {
    const host = m[1].toLowerCase()
    const target = validateRepoTarget(host, m[2], m[3], hosts)
    const sha = normalizeCommitSha(m[4])
    if (!target || !sha) continue
    hits.push({
      index: m.index,
      priority: 1,
      ref: {
        key: buildCommitRefKey(target.host, target.owner, target.repo, sha),
        kind: 'commit',
        host: target.host,
        owner: target.owner,
        repo: target.repo,
        fullName: target.fullName,
        sha,
        shortSha: sha.slice(0, 7),
        url: `https://${target.host}/${target.owner}/${target.repo}/commit/${sha}`,
        explicit: true,
        raw: m[0],
      },
    })
  }

  for (const m of cleaned.matchAll(URL_REPO_GHSA_RE)) {
    const host = m[1].toLowerCase()
    const target = validateRepoTarget(host, m[2], m[3], hosts)
    const ghsaId = normalizeGhsaId(m[4])
    if (!target || !ghsaId) continue
    hits.push({
      index: m.index,
      priority: 1,
      ref: {
        key: buildRepoAdvisoryRefKey(target.host, target.owner, target.repo, ghsaId),
        kind: 'advisory',
        scope: 'repository',
        host: target.host,
        owner: target.owner,
        repo: target.repo,
        fullName: target.fullName,
        ghsaId,
        url: `https://${target.host}/${target.owner}/${target.repo}/security/advisories/${ghsaId}`,
        explicit: true,
        raw: m[0],
      },
    })
  }

  for (const m of cleaned.matchAll(URL_GLOBAL_GHSA_RE)) {
    const host = m[1].toLowerCase()
    const ghsaId = normalizeGhsaId(m[2])
    if (!hosts.has(host) || !ghsaId) continue
    hits.push({
      index: m.index,
      priority: 1,
      ref: {
        key: buildGlobalAdvisoryRefKey(host, ghsaId),
        kind: 'advisory',
        scope: 'global',
        host,
        ghsaId,
        url: `https://${host}/advisories/${ghsaId}`,
        explicit: true,
        raw: m[0],
      },
    })
  }

  if (hosts.has('github.com')) {
    for (const m of cleaned.matchAll(STANDALONE_GHSA_RE)) {
      const start = m.index + m[1].length
      const end = start + m[2].length
      if (overlapsRange(start, end, urlSpans)) continue
      const ghsaId = normalizeGhsaId(m[2])
      if (!ghsaId) continue
      hits.push({
        index: start,
        priority: 2,
        ref: {
          key: buildGlobalAdvisoryRefKey('github.com', ghsaId),
          kind: 'advisory',
          scope: 'global',
          host: 'github.com',
          ghsaId,
          url: `https://github.com/advisories/${ghsaId}`,
          explicit: true,
          raw: m[2],
        },
      })
    }

    for (const m of cleaned.matchAll(CROSS_REPO_RE)) {
      const start = m.index + m[1].length
      const rawToken = `${m[2]}/${m[3]}#${m[4]}`
      const end = start + rawToken.length
      if (overlapsRange(start, end, urlSpans)) continue
      const target = validateRepoTarget('github.com', m[2], m[3], hosts)
      const number = Number(m[4])
      if (!target || !Number.isSafeInteger(number) || number <= 0) continue
      hits.push({
        index: start,
        priority: 3,
        ref: {
          key: buildItemRefKey(target.host, target.owner, target.repo, number),
          kind: 'item',
          host: target.host,
          owner: target.owner,
          repo: target.repo,
          fullName: target.fullName,
          number,
          url: `https://${target.host}/${target.owner}/${target.repo}/issues/${number}`,
          explicit: true,
          raw: rawToken,
        },
      })
    }
  }

  hits.sort((a, b) => a.index - b.index || a.priority - b.priority)

  const seen = new Set()
  const out = []
  for (const hit of hits) {
    if (seen.has(hit.ref.key)) continue
    seen.add(hit.ref.key)
    out.push(hit.ref)
    if (out.length >= maxRefs) break
  }
  return out
}

export function parseChatRefDescriptor(input, allowedHosts = normalizeHosts()) {
  const hosts = allowedHosts instanceof Set ? allowedHosts : normalizeHosts(allowedHosts)
  if (typeof input === 'string') {
    return extractChatGitHubRefs(input, hosts, { maxRefs: 1 })[0] ?? null
  }
  if (!input || typeof input !== 'object') return null
  if (typeof input.raw === 'string' && !input.kind) {
    return extractChatGitHubRefs(input.raw, hosts, { maxRefs: 1 })[0] ?? null
  }
  const host = typeof input.host === 'string' && input.host.trim()
    ? input.host.trim().toLowerCase()
    : 'github.com'
  if (!hosts.has(host)) return null

  const kind = typeof input.kind === 'string' ? input.kind.trim().toLowerCase() : ''
  if (kind === 'advisory') {
    const ghsaId = normalizeGhsaId(input.ghsaId ?? input.id)
    if (!ghsaId) return null
    const scope = input.scope === 'repository' || (input.owner && input.repo) ? 'repository' : 'global'
    if (scope === 'repository') {
      const target = validateRepoTarget(host, input.owner, input.repo, hosts)
      if (!target) return null
      return {
        key: buildRepoAdvisoryRefKey(target.host, target.owner, target.repo, ghsaId),
        kind: 'advisory',
        scope: 'repository',
        host: target.host,
        owner: target.owner,
        repo: target.repo,
        fullName: target.fullName,
        ghsaId,
        url: `https://${target.host}/${target.owner}/${target.repo}/security/advisories/${ghsaId}`,
        explicit: true,
      }
    }
    return {
      key: buildGlobalAdvisoryRefKey(host, ghsaId),
      kind: 'advisory',
      scope: 'global',
      host,
      ghsaId,
      url: `https://${host}/advisories/${ghsaId}`,
      explicit: true,
    }
  }

  if (kind === 'commit') {
    const target = validateRepoTarget(host, input.owner, input.repo, hosts)
    const sha = normalizeCommitSha(input.sha ?? input.oid)
    if (!target || !sha) return null
    return {
      key: buildCommitRefKey(target.host, target.owner, target.repo, sha),
      kind: 'commit',
      host: target.host,
      owner: target.owner,
      repo: target.repo,
      fullName: target.fullName,
      sha,
      shortSha: sha.slice(0, 7),
      url: `https://${target.host}/${target.owner}/${target.repo}/commit/${sha}`,
      explicit: true,
    }
  }

  if (kind === 'issue' || kind === 'pr' || kind === 'item') {
    const target = validateRepoTarget(host, input.owner, input.repo, hosts)
    const number = typeof input.number === 'number' ? input.number : Number(input.number)
    if (!target || !Number.isSafeInteger(number) || number <= 0) return null
    return {
      key: buildItemRefKey(target.host, target.owner, target.repo, number),
      kind,
      host: target.host,
      owner: target.owner,
      repo: target.repo,
      fullName: target.fullName,
      number,
      url: `https://${target.host}/${target.owner}/${target.repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
      explicit: true,
    }
  }

  if (typeof input.url === 'string') {
    return extractChatGitHubRefs(input.url, hosts, { maxRefs: 1 })[0] ?? null
  }
  return null
}

function sanitizePlainText(raw, limit = DESCRIPTION_EXCERPT_LIMIT) {
  if (typeof raw !== 'string') return null
  const stripped = raw
    .replace(/<[^>]{1,200}>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  if (!stripped) return null
  if (stripped.length <= limit) return stripped
  return `${stripped.slice(0, limit - 1).trimEnd()}…`
}

function normalizeCvss(raw) {
  const severities = raw?.cvss_severities
  if (severities && typeof severities === 'object') {
    for (const [key, version] of [['cvss_v4', '4'], ['cvss_v3', '3']]) {
      const entry = severities[key]
      if (entry && typeof entry === 'object') {
        const score = typeof entry.score === 'number' && Number.isFinite(entry.score) ? entry.score : null
        const vector = typeof entry.vector_string === 'string' && entry.vector_string.trim()
          ? entry.vector_string.trim()
          : null
        if (score !== null || vector) return { score, vector, version }
      }
    }
  }
  const cvss = raw?.cvss
  if (cvss && typeof cvss === 'object') {
    const score = typeof cvss.score === 'number' && Number.isFinite(cvss.score) ? cvss.score : null
    const vector = typeof cvss.vector_string === 'string' && cvss.vector_string.trim()
      ? cvss.vector_string.trim()
      : null
    if (score !== null || vector) {
      const version = vector?.startsWith('CVSS:4') ? '4' : (vector?.startsWith('CVSS:3') ? '3' : null)
      return { score, vector, version }
    }
  }
  return null
}

function normalizeEpss(raw) {
  const epss = raw?.epss
  if (!epss || typeof epss !== 'object') return null
  const percentage = typeof epss.percentage === 'number' && Number.isFinite(epss.percentage)
    ? epss.percentage
    : null
  const percentile = typeof epss.percentile === 'number' && Number.isFinite(epss.percentile)
    ? epss.percentile
    : null
  if (percentage === null || percentile === null) return null
  return { percentage, percentile }
}

function extractPatchedVersion(vuln) {
  const candidates = [vuln?.first_patched_version, vuln?.patched_versions]
  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.trim()) return cand.trim()
    if (cand && typeof cand === 'object' && typeof cand.identifier === 'string' && cand.identifier.trim()) {
      return cand.identifier.trim()
    }
  }
  return null
}

function normalizePackages(raw) {
  const list = Array.isArray(raw?.vulnerabilities) ? raw.vulnerabilities : []
  const packages = []
  for (const vuln of list) {
    if (packages.length >= MAX_PACKAGES) break
    const pkg = vuln?.package
    const ecosystem = typeof pkg?.ecosystem === 'string' && pkg.ecosystem.trim() ? pkg.ecosystem.trim() : 'other'
    const name = typeof pkg?.name === 'string' && pkg.name.trim() ? pkg.name.trim() : null
    const vulnerableRange = typeof vuln?.vulnerable_version_range === 'string' && vuln.vulnerable_version_range.trim()
      ? vuln.vulnerable_version_range.trim()
      : null
    const patchedVersion = extractPatchedVersion(vuln)
    if (!name && !vulnerableRange && !patchedVersion) continue
    packages.push({ ecosystem, name, vulnerableRange, patchedVersion })
  }
  return { packages, packagesTotal: list.length }
}

function normalizeCwes(raw) {
  const list = Array.isArray(raw?.cwes) ? raw.cwes : []
  const out = []
  for (const entry of list) {
    if (out.length >= MAX_CWES) break
    const id = typeof entry?.cwe_id === 'string' && entry.cwe_id.trim() ? entry.cwe_id.trim() : ''
    if (!id) continue
    const name = typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : id
    out.push({ id, name })
  }
  return out
}

function normalizeAdvisoryState(raw, scope) {
  if (typeof raw?.withdrawn_at === 'string' && raw.withdrawn_at.trim()) return 'withdrawn'
  if (scope === 'repository') {
    const repoState = typeof raw?.state === 'string' ? raw.state.trim().toLowerCase() : ''
    if (VALID_REPO_STATES.has(repoState)) return repoState
    return 'published'
  }
  const globalType = typeof raw?.type === 'string' ? raw.type.trim().toLowerCase() : ''
  if (VALID_GLOBAL_TYPES.has(globalType)) return globalType
  return 'published'
}

export function normalizeAdvisoryEntity(raw, meta = {}) {
  const scope = meta.scope === 'repository' ? 'repository' : 'global'
  const host = typeof meta.host === 'string' && meta.host.trim() ? meta.host.trim().toLowerCase() : 'github.com'
  const ghsaId = normalizeGhsaId(raw?.ghsa_id ?? meta.ghsaId)
  if (!ghsaId) return null
  const owner = scope === 'repository' && typeof meta.owner === 'string' ? meta.owner : undefined
  const repo = scope === 'repository' && typeof meta.repo === 'string' ? meta.repo : undefined
  const fullName = owner && repo ? `${owner}/${repo}` : undefined
  const key = scope === 'repository' && owner && repo
    ? buildRepoAdvisoryRefKey(host, owner, repo, ghsaId)
    : buildGlobalAdvisoryRefKey(host, ghsaId)
  const fallbackUrl = scope === 'repository' && owner && repo
    ? `https://${host}/${owner}/${repo}/security/advisories/${ghsaId}`
    : `https://${host}/advisories/${ghsaId}`
  const htmlUrl = typeof raw?.html_url === 'string' && /^https:\/\//i.test(raw.html_url)
    ? raw.html_url
    : fallbackUrl
  const rawSeverity = typeof raw?.severity === 'string' ? raw.severity.trim().toLowerCase() : ''
  const severity = VALID_SEVERITIES.has(rawSeverity)
    ? rawSeverity
    : (rawSeverity === 'moderate' ? 'medium' : 'unknown')
  const { packages, packagesTotal } = normalizePackages(raw)
  const fetchedAt = typeof meta.fetchedAt === 'number' ? meta.fetchedAt : Date.now()

  return {
    key,
    kind: 'advisory',
    scope,
    host,
    ...(owner ? { owner } : {}),
    ...(repo ? { repo } : {}),
    ...(fullName ? { fullName } : {}),
    url: htmlUrl,
    ghsaId,
    cveId: typeof raw?.cve_id === 'string' && raw.cve_id.trim() ? raw.cve_id.trim() : null,
    title: (typeof raw?.summary === 'string' && raw.summary.trim()) ? raw.summary.trim() : ghsaId,
    severity,
    state: normalizeAdvisoryState(raw, scope),
    cvss: normalizeCvss(raw),
    epss: normalizeEpss(raw),
    cwes: normalizeCwes(raw),
    packages,
    packagesTotal,
    withdrawnAt: typeof raw?.withdrawn_at === 'string' && raw.withdrawn_at.trim() ? raw.withdrawn_at.trim() : null,
    publishedAt: typeof raw?.published_at === 'string' && raw.published_at.trim() ? raw.published_at.trim() : null,
    updatedAt: typeof raw?.updated_at === 'string' && raw.updated_at.trim() ? raw.updated_at.trim() : null,
    sourceCodeLocation: typeof raw?.source_code_location === 'string' && /^https?:\/\//i.test(raw.source_code_location)
      ? raw.source_code_location
      : null,
    descriptionExcerpt: sanitizePlainText(raw?.description, DESCRIPTION_EXCERPT_LIMIT),
    fetchedAt,
  }
}

export function normalizeIssueOrPrEntity(item, fetchedAt = Date.now()) {
  if (!item || typeof item !== 'object') return null
  if (item.unresolved || item.state === 'UNKNOWN') return null
  const kind = item.kind === 'pr' ? 'pr' : (item.kind === 'issue' ? 'issue' : null)
  if (!kind) return null
  const host = typeof item.host === 'string' && item.host ? item.host.toLowerCase() : 'github.com'
  const owner = typeof item.owner === 'string' ? item.owner : ''
  const repo = typeof item.repo === 'string' ? item.repo : ''
  const number = Number(item.number)
  if (!owner || !repo || !Number.isSafeInteger(number) || number <= 0) return null
  const fullName = item.fullName || `${owner}/${repo}`
  const labels = Array.isArray(item.labels)
    ? item.labels
      .filter(l => l && typeof l.name === 'string' && l.name)
      .slice(0, 6)
      .map(l => ({ name: l.name, color: typeof l.color === 'string' && l.color ? l.color : null }))
    : []
  const base = {
    key: buildItemRefKey(host, owner, repo, number),
    kind,
    host,
    owner,
    repo,
    fullName,
    number,
    url: typeof item.url === 'string' && /^https:\/\//i.test(item.url)
      ? item.url
      : `https://${host}/${owner}/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
    title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `${fullName}#${number}`,
    state: typeof item.state === 'string' ? item.state : 'OPEN',
    author: typeof item.author === 'string' ? item.author : '',
    labels,
    commentsCount: typeof item.commentsCount === 'number' ? item.commentsCount : 0,
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
    fetchedAt,
  }
  if (kind === 'pr') {
    return {
      ...base,
      isDraft: Boolean(item.isDraft),
      headRefName: typeof item.headRefName === 'string' ? item.headRefName : '',
      baseRefName: typeof item.baseRefName === 'string' ? item.baseRefName : '',
      reviewDecision: typeof item.reviewDecision === 'string' ? item.reviewDecision : null,
      mergeable: typeof item.mergeable === 'string' && item.mergeable ? item.mergeable : null,
      mergeStateStatus: typeof item.mergeStateStatus === 'string' && item.mergeStateStatus ? item.mergeStateStatus : null,
      checksState: typeof item.checksState === 'string' ? item.checksState : null,
      additions: typeof item.additions === 'number' ? item.additions : 0,
      deletions: typeof item.deletions === 'number' ? item.deletions : 0,
      changedFiles: typeof item.changedFiles === 'number' ? item.changedFiles : 0,
    }
  }
  return {
    ...base,
    stateReason: typeof item.stateReason === 'string' ? item.stateReason : null,
    assignees: Array.isArray(item.assignees) ? item.assignees.filter(a => typeof a === 'string' && a).slice(0, 5) : [],
  }
}

export function normalizeCommitEntity(item, fetchedAt = Date.now()) {
  if (!item || typeof item !== 'object') return null
  if (item.unresolved || item.state === 'UNKNOWN') return null
  if (item.kind && item.kind !== 'commit') return null
  const host = typeof item.host === 'string' && item.host.trim() ? item.host.trim().toLowerCase() : 'github.com'
  const owner = typeof item.owner === 'string' ? item.owner.trim() : ''
  const repo = typeof item.repo === 'string' ? item.repo.trim() : ''
  const sha = normalizeCommitSha(item.sha ?? item.oid)
  if (!owner || !repo || !sha) return null
  const fullName = item.fullName || `${owner}/${repo}`
  const shortSha = normalizeCommitSha(item.shortSha ?? item.abbreviatedOid) ?? sha.slice(0, 7)
  const title = typeof item.title === 'string' && item.title.trim()
    ? item.title.trim()
    : (typeof item.messageHeadline === 'string' && item.messageHeadline.trim() ? item.messageHeadline.trim() : shortSha)
  const author = typeof item.author === 'string'
    ? item.author
    : (item.author?.user?.login || item.author?.name || '')
  const committedAt = typeof item.committedAt === 'string'
    ? item.committedAt
    : (typeof item.committedDate === 'string'
      ? item.committedDate
      : (typeof item.authoredDate === 'string' ? item.authoredDate : null))
  const updatedAt = typeof item.updatedAt === 'string' ? item.updatedAt : committedAt
  const key = typeof item.refKey === 'string' && item.refKey.startsWith('commit:')
    ? item.refKey
    : buildCommitRefKey(host, owner, repo, sha)
  const url = typeof item.url === 'string' && /^https:\/\//i.test(item.url)
    ? item.url
    : (typeof item.commitUrl === 'string' && /^https:\/\//i.test(item.commitUrl)
      ? item.commitUrl
      : `https://${host}/${owner}/${repo}/commit/${sha}`)
  return {
    key,
    kind: 'commit',
    host,
    owner,
    repo,
    fullName,
    sha,
    shortSha,
    url,
    title,
    author,
    committedAt,
    updatedAt,
    checksState: typeof item.checksState === 'string'
      ? item.checksState
      : (typeof item.statusCheckRollup?.state === 'string' ? item.statusCheckRollup.state : null),
    additions: typeof item.additions === 'number' ? item.additions : 0,
    deletions: typeof item.deletions === 'number' ? item.deletions : 0,
    changedFiles: typeof item.changedFiles === 'number'
      ? item.changedFiles
      : (typeof item.changedFilesIfAvailable === 'number' ? item.changedFilesIfAvailable : 0),
    fetchedAt,
  }
}

export function extractHttpStatusFromError(error) {
  if (typeof error?.httpStatus === 'number' && error.httpStatus >= 100) return error.httpStatus
  const text = `${error?.stderr ?? ''}\n${error?.stdout ?? ''}\n${error?.message ?? ''}`
  const m = /\bHTTP\s+(\d{3})\b/i.exec(text)
  if (m) return Number(m[1])
  const cls = classifyGhError(error, 'github.com')
  if (cls.authState === 'not-found') return 404
  if (cls.authState === 'unauthenticated') return 401
  if (cls.authState === 'rate-limited') return 429
  return 0
}

function makeHttpError(message, httpStatus, extra = {}) {
  const err = new Error(message)
  err.httpStatus = httpStatus
  Object.assign(err, extra)
  return err
}

async function runGhAdvisoryApi(host, endpoint, signal, deps = {}) {
  const execCli = deps.execCli ?? execResolvedCli
  const combined = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(ADVISORY_TIMEOUT_MS)])
    : AbortSignal.timeout(ADVISORY_TIMEOUT_MS)
  const { stdout } = await execCli(
    'gh',
    [
      'api',
      '--hostname', host,
      '-H', 'Accept: application/vnd.github+json',
      '-H', 'X-GitHub-Api-Version: 2022-11-28',
      endpoint,
    ],
    {
      env: buildGhEnv(),
      maxBuffer: ADVISORY_MAX_BUFFER,
      signal: combined,
      encoding: 'utf8',
    },
  )
  return JSON.parse(stdout)
}

export async function fetchGlobalAdvisoryPublic(ghsaId, signal, deps = {}) {
  const normalized = normalizeGhsaId(ghsaId)
  if (!normalized) throw makeHttpError('Invalid GHSA identifier.', 400)
  const now = (deps.now ?? Date.now)()
  if (now < publicRateLimitResetAt) {
    throw makeHttpError('GitHub public advisory rate limit cooling down.', 429, {
      authState: 'rate-limited',
      rateLimitResetAt: publicRateLimitResetAt,
    })
  }
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    throw makeHttpError('Fetch API unavailable.', 503, { authState: 'unavailable' })
  }
  const combined = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(ADVISORY_TIMEOUT_MS)])
    : AbortSignal.timeout(ADVISORY_TIMEOUT_MS)
  const res = await fetchFn(`https://api.github.com/advisories/${encodeURIComponent(normalized)}`, {
    method: 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'dsh-github-panel',
    },
    signal: combined,
  })
  const remRaw = res.headers?.get?.('x-ratelimit-remaining')
  const resetRaw = res.headers?.get?.('x-ratelimit-reset')
  const remaining = remRaw !== null && remRaw !== undefined && remRaw !== '' ? Number(remRaw) : NaN
  const resetEpochSec = resetRaw !== null && resetRaw !== undefined && resetRaw !== '' ? Number(resetRaw) : NaN
  const resetMs = Number.isFinite(resetEpochSec) && resetEpochSec > 0
    ? Math.max(resetEpochSec * 1000, now + PUBLIC_MIN_BACKOFF_MS)
    : now + PUBLIC_MIN_BACKOFF_MS
  if ((Number.isFinite(remaining) && remaining <= PUBLIC_RATE_LIMIT_RESERVE) || res.status === 429 || (res.status === 403 && remaining === 0)) {
    publicRateLimitResetAt = Math.max(publicRateLimitResetAt, resetMs)
  }
  if (!res.ok) {
    const isRateLimit = res.status === 429 || (res.status === 403 && Number.isFinite(remaining) && remaining <= PUBLIC_RATE_LIMIT_RESERVE)
    throw makeHttpError(`GitHub API returned HTTP ${res.status}.`, isRateLimit ? 429 : res.status, {
      authState: isRateLimit ? 'rate-limited' : (res.status === 404 ? 'not-found' : (res.status === 401 || res.status === 403 ? 'unauthenticated' : 'error')),
      ...(isRateLimit ? { rateLimitResetAt: publicRateLimitResetAt } : {}),
    })
  }
  const raw = await res.json()
  return normalizeAdvisoryEntity(raw, { scope: 'global', host: 'github.com', ghsaId: normalized, fetchedAt: now })
}

export async function fetchGlobalAdvisory(host, ghsaId, signal, deps = {}) {
  const normalized = normalizeGhsaId(ghsaId)
  const cleanHost = typeof host === 'string' && host.trim() ? host.trim().toLowerCase() : 'github.com'
  if (!normalized) throw makeHttpError('Invalid GHSA identifier.', 400)
  const now = (deps.now ?? Date.now)()
  try {
    const raw = await runGhAdvisoryApi(cleanHost, `/advisories/${encodeURIComponent(normalized)}`, signal, deps)
    return normalizeAdvisoryEntity(raw, { scope: 'global', host: cleanHost, ghsaId: normalized, fetchedAt: now })
  } catch (error) {
    const failure = classifyGhError(error, cleanHost)
    const allowPublicFallback = deps.allowPublicFallback !== false
      && cleanHost === 'github.com'
      && (failure.authState === 'unauthenticated' || failure.authState === 'unavailable')
    if (!allowPublicFallback) throw error
    return await fetchGlobalAdvisoryPublic(normalized, signal, deps)
  }
}

export async function fetchRepoAdvisory(target, ghsaId, signal, deps = {}) {
  const normalized = normalizeGhsaId(ghsaId)
  if (!target?.host || !target?.owner || !target?.repo || !normalized) {
    throw makeHttpError('Invalid repository advisory target.', 400)
  }
  const now = (deps.now ?? Date.now)()
  const endpoint = `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/security-advisories/${encodeURIComponent(normalized)}`
  const raw = await runGhAdvisoryApi(target.host, endpoint, signal, deps)
  return normalizeAdvisoryEntity(raw, {
    scope: 'repository',
    host: target.host,
    owner: target.owner,
    repo: target.repo,
    ghsaId: normalized,
    fetchedAt: now,
  })
}
