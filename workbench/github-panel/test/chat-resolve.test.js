import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  extractChatGitHubRefs,
  fetchGlobalAdvisory,
  fetchRepoAdvisory,
  normalizeAdvisoryEntity,
  normalizeGhsaId,
  parseChatRefDescriptor,
  resetPublicAdvisoryRateLimit,
} from '../lib/advisories.js'
import {
  DEFAULT_CHAT_PREVIEW_MODE,
  createChatResolver,
  normalizeChatPreviewMode,
} from '../lib/chat-resolve.js'
import { normalizeHosts } from '../lib/github.js'

describe('advisories extraction and normalization', () => {
  it('extracts issue, pr, global/repo advisory URLs, standalone GHSA, and cross-repo shorthand while excluding fenced code and bare #n', () => {
    const text = [
      'Check https://github.com/octo/app/issues/42 and https://github.com/octo/app/pull/99.',
      'Also see https://github.com/advisories/GHSA-jfh8-c2jp-5v3q and https://github.com/octo/app/security/advisories/GHSA-2222-3333-4444.',
      'Standalone ghsa-5555-6666-7777 and cross-repo acme/core#77 should match.',
      'Bare #123, PR #45, Issue #67, path a/b/c#88, email dev@acme/core#11, and disallowed https://evil.example.com/o/r/issues/1 must be ignored.',
      '```md',
      'https://github.com/octo/app/issues/999',
      'GHSA-8888-9999-cccc',
      'acme/ignored#12',
      '```',
      '~~~txt',
      'https://github.com/octo/app/pull/888',
      '~~~',
    ].join('\n')

    const refs = extractChatGitHubRefs(text, normalizeHosts(['github.com']))
    assert.deepEqual(
      refs.map(r => r.key),
      [
        'item:github.com/octo/app#42',
        'item:github.com/octo/app#99',
        'ghsa:github.com/GHSA-jfh8-c2jp-5v3q',
        'repo-ghsa:github.com/octo/app/GHSA-2222-3333-4444',
        'ghsa:github.com/GHSA-5555-6666-7777',
        'item:github.com/acme/core#77',
      ],
    )
    assert.equal(refs[0].kind, 'issue')
    assert.equal(refs[1].kind, 'pr')
    assert.equal(refs[2].scope, 'global')
    assert.equal(refs[3].scope, 'repository')
    assert.equal(refs[4].ghsaId, 'GHSA-5555-6666-7777')
    assert.equal(refs[5].kind, 'item')
  })

  it('deduplicates repeated mentions and enforces maxRefs', () => {
    const tokens = Array.from({ length: 25 }, (_, i) => `acme/repo#${i + 1}`)
    const refs = extractChatGitHubRefs(`${tokens.join(' ')} acme/repo#1`, normalizeHosts(['github.com']))
    assert.equal(refs.length, 16)
    assert.equal(refs[0].number, 1)
    assert.equal(refs[15].number, 16)
  })

  it('normalizes Global and Repository Security Advisory schemas uniformly', () => {
    const globalEntity = normalizeAdvisoryEntity({
      ghsa_id: 'GHSA-JFH8-C2JP-5V3Q',
      cve_id: 'CVE-2021-44228',
      summary: 'Remote code execution in Log4j',
      severity: 'CRITICAL',
      type: 'reviewed',
      html_url: 'https://github.com/advisories/GHSA-jfh8-c2jp-5v3q',
      cvss: { score: 9.8, vector_string: 'CVSS:3.1/AV:N/AC:L' },
      cvss_severities: {
        cvss_v3: { score: 9.8, vector_string: 'CVSS:3.1/AV:N/AC:L' },
        cvss_v4: { score: 10.0, vector_string: 'CVSS:4.0/AV:N/AC:L' },
      },
      epss: { percentage: 0.975, percentile: 0.999 },
      cwes: [
        { cwe_id: 'CWE-502', name: 'Deserialization' },
        { cwe_id: 'CWE-917', name: 'EL Injection' },
        { cwe_id: 'CWE-20', name: 'Improper Input Validation' },
        { cwe_id: 'CWE-74', name: 'Extra CWE trimmed' },
      ],
      vulnerabilities: Array.from({ length: 6 }, (_, i) => ({
        package: { ecosystem: 'maven', name: `pkg-${i}` },
        vulnerable_version_range: '< 2.15.0',
        first_patched_version: `2.15.${i}`,
      })),
      description: `<p>${'A'.repeat(900)}</p>`,
      published_at: '2021-12-10T00:00:00Z',
      updated_at: '2021-12-15T00:00:00Z',
    }, { scope: 'global', host: 'github.com', fetchedAt: 1000 })

    assert.equal(globalEntity.key, 'ghsa:github.com/GHSA-jfh8-c2jp-5v3q')
    assert.equal(globalEntity.ghsaId, 'GHSA-jfh8-c2jp-5v3q')
    assert.equal(globalEntity.severity, 'critical')
    assert.equal(globalEntity.state, 'reviewed')
    assert.deepEqual(globalEntity.cvss, { score: 10.0, vector: 'CVSS:4.0/AV:N/AC:L', version: '4' })
    assert.equal(globalEntity.cwes.length, 3)
    assert.equal(globalEntity.packages.length, 5)
    assert.equal(globalEntity.packagesTotal, 6)
    assert.equal(globalEntity.packages[0].patchedVersion, '2.15.0')
    assert.ok(globalEntity.descriptionExcerpt.length <= 800)
    assert.ok(!globalEntity.descriptionExcerpt.includes('<p>'))

    const repoEntity = normalizeAdvisoryEntity({
      ghsa_id: 'GHSA-2222-3333-4444',
      cve_id: null,
      summary: 'Repo advisory with patched_versions',
      severity: 'moderate',
      state: 'published',
      withdrawn_at: '2026-01-02T00:00:00Z',
      vulnerabilities: [{
        package: { ecosystem: 'npm', name: 'demo' },
        vulnerable_version_range: '< 1.2.0',
        patched_versions: '1.2.0',
      }],
    }, { scope: 'repository', host: 'github.com', owner: 'octo', repo: 'app', fetchedAt: 2000 })

    assert.equal(repoEntity.key, 'repo-ghsa:github.com/octo/app/GHSA-2222-3333-4444')
    assert.equal(repoEntity.severity, 'medium')
    assert.equal(repoEntity.state, 'withdrawn')
    assert.equal(repoEntity.packages[0].patchedVersion, '1.2.0')
    assert.equal(normalizeGhsaId('ghsa-2222-3333-4444'), 'GHSA-2222-3333-4444')
    assert.equal(normalizeGhsaId('GHSA-1111-0000-aaaa'), null)
  })

  it('enforces DP-3 public unauthenticated fallback privacy boundary and rate-limit circuit breaker', async () => {
    resetPublicAdvisoryRateLimit()
    let fetchCalls = 0
    const unauthErr = Object.assign(new Error('not logged into github.com'), { stderr: 'To get started with GitHub CLI, please run: gh auth login' })

    const entity = await fetchGlobalAdvisory('github.com', 'GHSA-jfh8-c2jp-5v3q', undefined, {
      now: () => 10_000,
      execCli: async () => { throw unauthErr },
      fetchFn: async () => {
        fetchCalls += 1
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'x-ratelimit-remaining': '1', 'x-ratelimit-reset': String(Math.floor((10_000 + 600_000) / 1000)) }),
          json: async () => ({ ghsa_id: 'GHSA-jfh8-c2jp-5v3q', summary: 'Public fallback ok', severity: 'high', type: 'reviewed' }),
        }
      },
    })
    assert.equal(fetchCalls, 1)
    assert.equal(entity.title, 'Public fallback ok')

    await assert.rejects(
      () => fetchGlobalAdvisory('github.com', 'GHSA-2222-3333-4444', undefined, {
        now: () => 20_000,
        execCli: async () => { throw unauthErr },
        fetchFn: async () => {
          fetchCalls += 1
          throw new Error('should not call fetch while rate-limit circuit breaker is open')
        },
      }),
      err => err.httpStatus === 429,
    )
    assert.equal(fetchCalls, 1)

    resetPublicAdvisoryRateLimit()
    await assert.rejects(
      () => fetchGlobalAdvisory('ghe.internal', 'GHSA-2222-3333-4444', undefined, {
        execCli: async () => { throw unauthErr },
        fetchFn: async () => {
          fetchCalls += 1
          throw new Error('GHE host must never fall back to api.github.com')
        },
      }),
    )
    assert.equal(fetchCalls, 1)

    await assert.rejects(
      () => fetchRepoAdvisory({ host: 'github.com', owner: 'private-org', repo: 'secret' }, 'GHSA-2222-3333-4444', undefined, {
        execCli: async () => { throw unauthErr },
        fetchFn: async () => {
          fetchCalls += 1
          throw new Error('Repository advisory must never leak to public API')
        },
      }),
    )
    assert.equal(fetchCalls, 1)
  })
})

describe('chat resolver mode, cooldown zero-popup, negative cache, and deduplication', () => {
  it('defaults chatPreviewMode to auto and validates values', () => {
    assert.equal(DEFAULT_CHAT_PREVIEW_MODE, 'auto')
    assert.equal(normalizeChatPreviewMode(undefined), 'auto')
    assert.equal(normalizeChatPreviewMode('cached'), 'cached')
    assert.equal(normalizeChatPreviewMode('off'), 'off')
    assert.equal(normalizeChatPreviewMode('invalid'), 'auto')
  })

  it('never spawns network calls in off/cached modes or during 1Password cooldown, while serving cached items', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'ghp-chat-test-'))
    try {
      let mentionCalls = 0
      let advCalls = 0
      let cooldownActive = true
      let mode = 'auto'
      const overviewCache = {
        peek(key) {
          if (key !== 'github.com/octo/app') return null
          return {
            repo: { owner: 'octo', name: 'app', fullName: 'octo/app' },
            openPrs: [{ number: 12, title: 'Cached PR', state: 'OPEN', isDraft: false, author: 'alice', additions: 5, deletions: 2, changedFiles: 1, labels: [], commentsCount: 0, url: 'https://github.com/octo/app/pull/12' }],
            openIssues: [],
          }
        },
      }
      const resolver = createChatResolver({
        getAllowedHosts: () => normalizeHosts(['github.com']),
        getChatPreviewMode: () => mode,
        overviewCache,
        ghAuthMonitor: { getSnapshot: () => ({ cooldown: { active: cooldownActive } }) },
        roRoot: tmpRoot,
        resolveGitHubMentions: async () => { mentionCalls += 1; return [] },
        fetchGlobalAdvisory: async () => { advCalls += 1; return null },
      })

      const resCooldown = await resolver.resolve([
        'https://github.com/octo/app/pull/12',
        'https://github.com/octo/app/issues/99',
        'GHSA-jfh8-c2jp-5v3q',
      ])
      assert.equal(resCooldown.cooldown, true)
      assert.equal(mentionCalls, 0)
      assert.equal(advCalls, 0)
      assert.equal(resCooldown.entities['item:github.com/octo/app#12']?.title, 'Cached PR')
      assert.equal(resCooldown.entities['item:github.com/octo/app#99'], undefined)

      cooldownActive = false
      mode = 'cached'
      const resCached = await resolver.resolve(['https://github.com/octo/app/issues/99', 'GHSA-jfh8-c2jp-5v3q'])
      assert.equal(mentionCalls, 0)
      assert.equal(advCalls, 0)
      assert.deepEqual(resCached.entities, {})

      mode = 'off'
      const resOff = await resolver.resolve(['https://github.com/octo/app/pull/12'])
      assert.deepEqual(resOff.entities, {})
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('applies tiered negative caching, clears auth negative cache on retry, deduplicates in-flight requests, and persists advisories to disk', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'ghp-chat-disk-'))
    try {
      const now = 1_000_000
      let advCalls = 0
      let mentionCalls = 0
      let failAuth = true

      const resolver = createChatResolver({
        getAllowedHosts: () => normalizeHosts(['github.com']),
        getChatPreviewMode: () => 'auto',
        ghAuthMonitor: { getSnapshot: () => ({ cooldown: { active: false } }) },
        roRoot: tmpRoot,
        now: () => now,
        resolveGitHubMentions: async refs => {
          mentionCalls += 1
          await new Promise(r => setTimeout(r, 15))
          return refs.map(ref => ({
            refKey: ref.key,
            kind: 'issue',
            host: ref.host,
            owner: ref.owner,
            repo: ref.repo,
            fullName: ref.fullName,
            number: ref.number,
            title: `Issue #${ref.number}`,
            state: 'OPEN',
            author: 'bob',
            labels: [],
            commentsCount: 2,
            url: ref.url,
          }))
        },
        fetchGlobalAdvisory: async (_host, ghsaId) => {
          advCalls += 1
          if (failAuth) {
            const err = new Error('HTTP 401 unauthorized')
            err.httpStatus = 401
            throw err
          }
          return normalizeAdvisoryEntity({
            ghsa_id: ghsaId,
            cve_id: 'CVE-2026-0001',
            summary: 'Disk cached advisory',
            severity: 'high',
            type: 'reviewed',
          }, { scope: 'global', host: 'github.com', fetchedAt: now })
        },
      })

      const [a, b] = await Promise.all([
        resolver.resolve(['https://github.com/octo/app/issues/5']),
        resolver.resolve(['https://github.com/octo/app/issues/5']),
      ])
      assert.equal(mentionCalls, 1)
      assert.equal(a.entities['item:github.com/octo/app#5']?.title, 'Issue #5')
      assert.equal(b.entities['item:github.com/octo/app#5']?.title, 'Issue #5')

      const authMiss1 = await resolver.resolve(['GHSA-jfh8-c2jp-5v3q'])
      assert.equal(advCalls, 1)
      assert.equal(authMiss1.entities['ghsa:github.com/GHSA-jfh8-c2jp-5v3q'], undefined)

      const authMiss2 = await resolver.resolve(['GHSA-jfh8-c2jp-5v3q'])
      assert.equal(advCalls, 1)
      assert.equal(authMiss2.entities['ghsa:github.com/GHSA-jfh8-c2jp-5v3q'], undefined)

      failAuth = false
      resolver.clearAuthNegativeCache()
      const hitAfterRetry = await resolver.resolve(['GHSA-jfh8-c2jp-5v3q'])
      assert.equal(advCalls, 2)
      assert.equal(hitAfterRetry.entities['ghsa:github.com/GHSA-jfh8-c2jp-5v3q']?.title, 'Disk cached advisory')

      await new Promise(r => setTimeout(r, 30))

      let diskResolverCalls = 0
      const diskResolver = createChatResolver({
        getAllowedHosts: () => normalizeHosts(['github.com']),
        getChatPreviewMode: () => 'cached',
        roRoot: tmpRoot,
        now: () => now + 1000,
        fetchGlobalAdvisory: async () => { diskResolverCalls += 1; return null },
      })
      const fromDisk = await diskResolver.resolve([parseChatRefDescriptor('GHSA-jfh8-c2jp-5v3q')])
      assert.equal(diskResolverCalls, 0)
      assert.equal(fromDisk.entities['ghsa:github.com/GHSA-jfh8-c2jp-5v3q']?.title, 'Disk cached advisory')
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
