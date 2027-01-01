import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildCommitRefKey,
  extractChatGitHubRefs,
  normalizeAdvisoryEntity,
  normalizeCommitEntity,
  normalizeIssueOrPrEntity,
  parseChatRefDescriptor,
} from '../lib/advisories.js'
import { createGitHubDiskCache } from '../lib/cache.js'
import {
  GQL_CHUNK,
  MAX_BATCH_REFS,
  MAX_GQL_CHUNK_CONCURRENCY,
  createChatResolver,
} from '../lib/chat-resolve.js'
import {
  buildMentionGraphqlQuery,
  detectGitHubRepo,
  listGitHubRemotes,
  normalizeHosts,
  parseGitRemotesOutput,
  resolveGitHubMentions,
} from '../lib/github.js'
import {
  GITHUB_FETCH_FORMAT_HINT,
  GITHUB_FETCH_TOOL,
  GITHUB_REPO_LINK_CONTRACT,
  ITEM_DETAIL_PATH,
  apply,
  createGitHubFetchFormatHintTracker,
  createItemDetailHandler,
  formatGitHubRepoPromptContext,
} from '../lib/index.js'

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-gh-w2-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }))
}

function runRealGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
}

function makeMockResponse() {
  let status = 200
  let headers = {}
  let body = ''
  const res = {
    writableEnded: false,
    on() {},
    off() {},
    writeHead(code, hdrs = {}) {
      status = code
      headers = hdrs
    },
    end(chunk = '') {
      if (chunk) body += String(chunk)
      res.writableEnded = true
    },
  }
  return {
    res,
    getStatus: () => status,
    getHeaders: () => headers,
    getJson: () => (body ? JSON.parse(body) : null),
  }
}

describe('W2 multi-remote detection and GraphQL entities', () => {
  it('retains all allowed GitHub remotes in detectGitHubRepo with upstream prioritized and excludes disallowed hosts', async () => {
    const parsedRemotes = parseGitRemotesOutput([
      'origin\thttps://github.com/seefs001/new-api.git (fetch)',
      'origin\thttps://github.com/seefs001/new-api.git (push)',
      'upstream\thttps://github.com/QuantumNous/new-api.git (fetch)',
      'upstream\thttps://github.com/QuantumNous/new-api.git (push)',
      'gitlab\thttps://gitlab.com/other/new-api.git (fetch)',
    ].join('\n'))
    const listed = listGitHubRemotes(parsedRemotes, normalizeHosts(['github.com']), 'origin')
    assert.deepEqual(
      listed.map(r => `${r.remoteName}=${r.fullName}`),
      ['upstream=QuantumNous/new-api', 'origin=seefs001/new-api'],
    )

    await withTempDir(async base => {
      const repoDir = path.join(base, 'fork-repo')
      mkdirSync(repoDir)
      runRealGit(repoDir, ['init', '-b', 'main'])
      runRealGit(repoDir, ['config', 'user.email', 'test@example.com'])
      runRealGit(repoDir, ['config', 'user.name', 'Test'])
      runRealGit(repoDir, ['remote', 'add', 'origin', 'https://github.com/seefs001/new-api.git'])
      runRealGit(repoDir, ['remote', 'add', 'upstream', 'https://github.com/QuantumNous/new-api.git'])
      runRealGit(repoDir, ['remote', 'add', 'mirror', 'https://gitlab.com/someone/new-api.git'])
      writeFileSync(path.join(repoDir, 'README.md'), 'hi\n')
      runRealGit(repoDir, ['add', 'README.md'])
      runRealGit(repoDir, ['commit', '-m', 'init'])

      const detected = await detectGitHubRepo(repoDir, normalizeHosts(['github.com']))
      assert.ok(detected)
      assert.equal(detected.fullName, 'seefs001/new-api')
      assert.ok(Array.isArray(detected.remotes))
      assert.equal(detected.remotes.length, 2)
      assert.deepEqual(
        detected.remotes.map(r => ({ remoteName: r.remoteName, fullName: r.fullName, host: r.host })),
        [
          { remoteName: 'upstream', fullName: 'QuantumNous/new-api', host: 'github.com' },
          { remoteName: 'origin', fullName: 'seefs001/new-api', host: 'github.com' },
        ],
      )
    })
  })

  it('includes mergeable/mergeStateStatus and Commit alias queries in buildMentionGraphqlQuery and resolves them via resolveGitHubMentions', async () => {
    const prRef = parseChatRefDescriptor('https://github.com/octo/app/pull/88', normalizeHosts())
    const commitRef = parseChatRefDescriptor('https://github.com/octo/app/commit/a1b2c3d4e5', normalizeHosts())
    assert.ok(prRef && commitRef)

    const query = buildMentionGraphqlQuery([prRef, commitRef])
    assert.match(query, /\bmergeable\b/)
    assert.match(query, /\bmergeStateStatus\b/)
    assert.match(query, /c1: repository\(owner: "octo", name: "app"\)/)
    assert.match(query, /commit: object\(expression: "a1b2c3d4e5"\)/)
    assert.match(query, /\.\.\. on Commit/)

    const resolved = await resolveGitHubMentions([prRef, commitRef], undefined, {
      throwOnError: true,
      runGraphql: async () => ({
        data: {
          m0: {
            nameWithOwner: 'octo/app',
            item: {
              __typename: 'PullRequest',
              number: 88,
              title: 'Conflicting PR',
              url: 'https://github.com/octo/app/pull/88',
              state: 'OPEN',
              isDraft: false,
              headRefName: 'feat/conflict',
              baseRefName: 'main',
              reviewDecision: 'CHANGES_REQUESTED',
              mergeable: 'CONFLICTING',
              mergeStateStatus: 'DIRTY',
              additions: 40,
              deletions: 12,
              changedFiles: 3,
              author: { login: 'alice' },
              comments: { totalCount: 4 },
              labels: { nodes: [{ name: 'bug', color: 'd73a4a' }] },
              commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
            },
          },
          c1: {
            nameWithOwner: 'octo/app',
            commit: {
              __typename: 'Commit',
              oid: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
              abbreviatedOid: 'a1b2c3d',
              commitUrl: 'https://github.com/octo/app/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
              messageHeadline: 'fix: prevent negative cache pollution',
              committedDate: '2027-01-01T08:00:00Z',
              additions: 18,
              deletions: 5,
              changedFilesIfAvailable: 2,
              author: { name: 'Alice', user: { login: 'alice' } },
              statusCheckRollup: { state: 'SUCCESS' },
            },
          },
        },
      }),
    })

    assert.equal(resolved.length, 2)
    const prEntity = normalizeIssueOrPrEntity(resolved[0], 1000)
    assert.ok(prEntity)
    assert.equal(prEntity.mergeable, 'CONFLICTING')
    assert.equal(prEntity.mergeStateStatus, 'DIRTY')
    assert.equal(prEntity.checksState, 'FAILURE')

    const commitEntity = normalizeCommitEntity(resolved[1], 1000)
    assert.ok(commitEntity)
    assert.equal(commitEntity.kind, 'commit')
    assert.equal(commitEntity.key, buildCommitRefKey('github.com', 'octo', 'app', 'a1b2c3d4e5'))
    assert.equal(commitEntity.sha, 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678')
    assert.equal(commitEntity.shortSha, 'a1b2c3d')
    assert.equal(commitEntity.title, 'fix: prevent negative cache pollution')
    assert.equal(commitEntity.author, 'alice')
    assert.equal(commitEntity.checksState, 'SUCCESS')
    assert.equal(commitEntity.additions, 18)
    assert.equal(commitEntity.deletions, 5)
    assert.equal(commitEntity.changedFiles, 2)
  })

  it('extracts and parses /commit/<sha> descriptors while ignoring fenced code and invalid SHAs', () => {
    const text = [
      'Fixed in https://github.com/octo/app/commit/DeadBeef1234 and https://github.com/octo/app/commit/1234567.',
      'Ignore short https://github.com/octo/app/commit/12345 and non-hex https://github.com/octo/app/commit/zzzzzzz.',
      '```txt',
      'https://github.com/octo/app/commit/abcdef123456',
      '```',
    ].join('\n')
    const refs = extractChatGitHubRefs(text, normalizeHosts(['github.com']))
    assert.deepEqual(
      refs.map(r => ({ key: r.key, kind: r.kind, sha: r.sha, shortSha: r.shortSha })),
      [
        { key: 'commit:github.com/octo/app@deadbeef1234', kind: 'commit', sha: 'deadbeef1234', shortSha: 'deadbee' },
        { key: 'commit:github.com/octo/app@1234567', kind: 'commit', sha: '1234567', shortSha: '1234567' },
      ],
    )

    const structured = parseChatRefDescriptor({
      kind: 'commit',
      host: 'github.com',
      owner: 'octo',
      repo: 'app',
      sha: 'ABCDEF0123456789',
    }, normalizeHosts(['github.com']))
    assert.ok(structured)
    assert.equal(structured.key, 'commit:github.com/octo/app@abcdef0123456789')
    assert.equal(structured.shortSha, 'abcdef0')
  })
})

describe('W2 chunked batch resolution (40 cap, 15/chunk, concurrency 2, chunk fault isolation)', () => {
  it('splits 39 refs into 15+15+9 with max concurrency 2 and isolates a single chunk failure from polluting other chunks', async () => {
    assert.equal(MAX_BATCH_REFS, 40)
    assert.equal(GQL_CHUNK, 15)
    assert.equal(MAX_GQL_CHUNK_CONCURRENCY, 2)

    const chunkSizes = []
    let active = 0
    let maxActive = 0
    let callIndex = 0
    const now = 5_000_000

    const resolver = createChatResolver({
      getAllowedHosts: () => normalizeHosts(['github.com']),
      getChatPreviewMode: () => 'auto',
      ghAuthMonitor: { getSnapshot: () => ({ cooldown: { active: false } }) },
      now: () => now,
      resolveGitHubMentions: async refs => {
        const myCall = ++callIndex
        chunkSizes.push(refs.length)
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, 20))
        active -= 1
        if (myCall === 2) {
          const err = new Error('HTTP 502 upstream gateway error')
          err.httpStatus = 502
          throw err
        }
        return refs.map(ref => ({
          refKey: ref.key,
          kind: 'pr',
          host: ref.host,
          owner: ref.owner,
          repo: ref.repo,
          fullName: ref.fullName,
          number: ref.number,
          title: `PR #${ref.number}`,
          state: 'OPEN',
          isDraft: false,
          mergeable: ref.number === 1 ? 'CONFLICTING' : 'MERGEABLE',
          mergeStateStatus: ref.number === 1 ? 'DIRTY' : 'CLEAN',
          author: 'octocat',
          labels: [],
          commentsCount: 0,
          url: ref.url,
        }))
      },
    })

    const refs39 = Array.from({ length: 39 }, (_, i) => `https://github.com/octo/app/pull/${i + 1}`)
    const first = await resolver.resolve(refs39)

    assert.deepEqual(chunkSizes, [15, 15, 9])
    assert.ok(maxActive <= 2, `expected concurrency <= 2, got ${maxActive}`)
    assert.equal(Object.keys(first.entities).length, 24)

    for (let n = 1; n <= 15; n += 1) {
      assert.ok(first.entities[`item:github.com/octo/app#${n}`], `chunk 1 item #${n} should succeed`)
    }
    for (let n = 16; n <= 30; n += 1) {
      assert.equal(first.entities[`item:github.com/octo/app#${n}`], undefined, `chunk 2 item #${n} failed`)
    }
    for (let n = 31; n <= 39; n += 1) {
      assert.ok(first.entities[`item:github.com/octo/app#${n}`], `chunk 3 item #${n} should succeed`)
    }
    assert.equal(first.entities['item:github.com/octo/app#1'].mergeable, 'CONFLICTING')
    assert.equal(first.entities['item:github.com/octo/app#1'].mergeStateStatus, 'DIRTY')

    const stats = resolver.getStats()
    assert.equal(stats.entities, 24)
    assert.equal(stats.negative, 15)
    assert.equal(stats.inflight, 0)

    const second = await resolver.resolve(refs39)
    assert.equal(callIndex, 3, 'healthy chunks hit entity cache and failed chunk hits negative cache without extra calls')
    assert.equal(Object.keys(second.entities).length, 24)
  })

  it('resolves and caches Commit entities through chat-resolve', async () => {
    let calls = 0
    const resolver = createChatResolver({
      getAllowedHosts: () => normalizeHosts(['github.com']),
      getChatPreviewMode: () => 'auto',
      ghAuthMonitor: { getSnapshot: () => ({ cooldown: { active: false } }) },
      now: () => 2_000_000,
      resolveGitHubMentions: async refs => {
        calls += 1
        assert.equal(refs.length, 1)
        assert.equal(refs[0].kind, 'commit')
        assert.equal(refs[0].sha, 'abc1234')
        return [{
          refKey: refs[0].key,
          kind: 'commit',
          host: 'github.com',
          owner: 'octo',
          repo: 'app',
          fullName: 'octo/app',
          sha: 'abc1234567890abcdef1234567890abcdef12345',
          shortSha: 'abc1234',
          title: 'feat: add commit hover entity',
          url: 'https://github.com/octo/app/commit/abc1234567890abcdef1234567890abcdef12345',
          author: 'bob',
          committedAt: '2027-01-01T09:00:00Z',
          checksState: 'SUCCESS',
          additions: 10,
          deletions: 2,
          changedFiles: 1,
        }]
      },
    })

    const res1 = await resolver.resolve(['https://github.com/octo/app/commit/abc1234'])
    const entity = res1.entities['commit:github.com/octo/app@abc1234']
    assert.ok(entity)
    assert.equal(entity.kind, 'commit')
    assert.equal(entity.sha, 'abc1234567890abcdef1234567890abcdef12345')
    assert.equal(entity.shortSha, 'abc1234')
    assert.equal(entity.title, 'feat: add commit hover entity')

    const res2 = await resolver.resolve(['https://github.com/octo/app/commit/abc1234'])
    assert.equal(calls, 1)
    assert.equal(res2.entities['commit:github.com/octo/app@abc1234']?.title, 'feat: add commit hover entity')
  })
})

describe('W2 two-layer prompt contracts and /github-panel/item-detail endpoint', () => {
  it('enforces exact byte budgets and formats github-panel:repo for non-GitHub, single-remote, and multi-remote targets', () => {
    assert.equal(Buffer.byteLength(GITHUB_REPO_LINK_CONTRACT, 'utf8'), 226)
    assert.equal(Buffer.byteLength(GITHUB_FETCH_FORMAT_HINT, 'utf8'), 127)

    assert.equal(formatGitHubRepoPromptContext(null), '')
    assert.equal(formatGitHubRepoPromptContext(undefined), '')
    assert.equal(formatGitHubRepoPromptContext({}), '')

    const single = formatGitHubRepoPromptContext({
      host: 'github.com',
      owner: 'octo',
      repo: 'app',
      fullName: 'octo/app',
      url: 'https://github.com/octo/app',
      remotes: [{ remoteName: 'origin', host: 'github.com', owner: 'octo', repo: 'app', fullName: 'octo/app', url: 'https://github.com/octo/app' }],
    })
    assert.equal(single, `GitHub repo: octo/app (https://github.com/octo/app).\n${GITHUB_REPO_LINK_CONTRACT}`)

    const multi = formatGitHubRepoPromptContext({
      host: 'github.com',
      owner: 'seefs001',
      repo: 'new-api',
      fullName: 'seefs001/new-api',
      url: 'https://github.com/seefs001/new-api',
      remotes: [
        { remoteName: 'upstream', host: 'github.com', owner: 'QuantumNous', repo: 'new-api', fullName: 'QuantumNous/new-api', url: 'https://github.com/QuantumNous/new-api' },
        { remoteName: 'origin', host: 'github.com', owner: 'seefs001', repo: 'new-api', fullName: 'seefs001/new-api', url: 'https://github.com/seefs001/new-api' },
      ],
    })
    assert.equal(multi, `GitHub repos: upstream=QuantumNous/new-api, origin=seefs001/new-api.\n${GITHUB_REPO_LINK_CONTRACT}`)
  })

  it('attaches 127 B _formatHint only on first github_fetch call in non-Git sessions without mutating Tier 2 github-panel:repo', async () => {
    const tracker = createGitHubFetchFormatHintTracker()
    const firstNonGit = tracker.applyHint({ kind: 'pr', repo: 'octo/app' }, { sessionTarget: null, sessionId: 'sess-1' })
    assert.equal(firstNonGit._formatHint, GITHUB_FETCH_FORMAT_HINT)
    const secondNonGit = tracker.applyHint({ kind: 'issue', repo: 'octo/app' }, { sessionTarget: null, sessionId: 'sess-1' })
    assert.equal('_formatHint' in secondNonGit, false)
    const gitSession = tracker.applyHint({ kind: 'pr', repo: 'octo/app' }, { sessionTarget: { fullName: 'octo/app' }, sessionId: 'sess-2' })
    assert.equal('_formatHint' in gitSession, false)

    await withTempDir(async base => {
      const prevDshHome = process.env.DSH_HOME
      const dshHome = path.join(base, 'dsh-home')
      const nonGitCwd = path.join(base, 'plain-workspace')
      mkdirSync(dshHome, { recursive: true })
      mkdirSync(nonGitCwd, { recursive: true })
      process.env.DSH_HOME = dshHome

      const disposers = []
      let registeredContext = null
      let registeredTool = null
      const registeredRoutes = new Map()
      const mockCtx = {
        logger: { warn() {}, info() {}, debug() {} },
        workingDirectory: { get: session => session?.cwd ?? '' },
        storageDomain: { open: async () => ({ global: { get: () => ({ sessions: {} }), set: async () => {} }, close: async () => {} }) },
        effect(fn) {
          const cleanup = fn()
          if (typeof cleanup === 'function') disposers.push(cleanup)
        },
        on() {},
        inject(deps, cb) {
          if (deps.includes('systemPrompt')) {
            cb({
              effect: fn => { fn() },
              systemPrompt: { context: def => { registeredContext = def } },
            })
          }
          if (deps.includes('tools')) {
            cb({
              on() {},
              effect: fn => { fn() },
              tools: { register: def => { if (def.name === GITHUB_FETCH_TOOL) registeredTool = def } },
            })
          }
          if (deps.includes('webServer')) {
            cb({
              effect: fn => { fn() },
              webServer: { register: def => { registeredRoutes.set(def.path, def) } },
            })
          }
        },
      }

      try {
        apply(mockCtx, { hosts: ['github.com'] })
        assert.ok(registeredContext, 'github-panel:repo context should be registered')
        assert.ok(registeredTool, 'github_fetch tool should be registered')
        assert.ok(registeredRoutes.has(ITEM_DETAIL_PATH), '/github-panel/item-detail route should be registered')
        assert.equal(registeredTool.output.schema.properties._formatHint?.type, 'string')

        const diskCache = createGitHubDiskCache()
        const target = { host: 'github.com', owner: 'octo', repo: 'app', fullName: 'octo/app', url: 'https://github.com/octo/app' }
        await diskCache.writeOverview(target, {
          linked: true,
          authState: 'ready',
          fetchedAt: Date.now(),
          repo: { fullName: 'octo/app', defaultBranch: 'main' },
          pullRequests: [],
          pullRequestsTotal: 2,
          issues: [],
          issuesTotal: 3,
          latestRelease: null,
        })

        const nonGitSession = { id: 'session-nongit-1', cwd: nonGitCwd, header: { id: 'session-nongit-1', cwd: nonGitCwd } }
        assert.equal(registeredContext.text({ agent: { session: nonGitSession } }), '')

        const firstResult = await registeredTool.execute(
          { kind: 'overview', repo: 'octo/app' },
          { agent: { session: nonGitSession } },
        )
        assert.equal(firstResult.cached, true)
        assert.equal(firstResult._formatHint, GITHUB_FETCH_FORMAT_HINT)
        assert.equal(
          registeredContext.text({ agent: { session: nonGitSession } }),
          '',
          'Tier 2 github-panel:repo must stay empty after github_fetch in a non-Git workspace',
        )

        const secondResult = await registeredTool.execute(
          { kind: 'overview', repo: 'octo/app' },
          { agent: { session: nonGitSession } },
        )
        assert.equal('_formatHint' in secondResult, false)
      } finally {
        for (const dispose of disposers) await dispose()
        if (prevDshHome === undefined) delete process.env.DSH_HOME
        else process.env.DSH_HOME = prevDshHome
      }
    })
  })

  it('serves read-only /github-panel/item-detail for PR (with partial degradation), Issue, Commit, Advisory, and rejects invalid requests', async () => {
    const ownerPeer = { principal: { kind: 'owner' } }
    const makeSignal = () => ({ signal: new AbortController().signal, cleanup() {} })

    const handler = createItemDetailHandler({
      getAllowedHosts: () => normalizeHosts(['github.com']),
      makeSignal,
      loadPrDetail: async (_target, num) => ({
        kind: 'pr',
        number: num,
        title: `PR #${num}`,
        state: 'OPEN',
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        files: [{ path: 'lib/index.js', additions: 10, deletions: 2, changeType: 'MODIFIED' }],
        fetchedAt: 1001,
      }),
      loadPrReviews: async () => { throw new Error('HTTP 500 reviews unavailable') },
      loadPrChecks: async (_target, num) => ({
        number: num,
        summary: { total: 2, passed: 1, failed: 1, pending: 0 },
        checks: [{ name: 'test', conclusion: 'failure' }],
      }),
      loadIssueDetail: async (_target, num) => ({
        kind: 'issue',
        number: num,
        title: `Issue #${num}`,
        state: 'OPEN',
        fetchedAt: 1002,
      }),
      resolveCommit: async (target, sha) => normalizeCommitEntity({
        kind: 'commit',
        host: target.host,
        owner: target.owner,
        repo: target.repo,
        sha,
        title: 'chore: commit detail',
        author: 'alice',
      }, 1003),
      loadGlobalAdvisory: async (host, ghsaId) => normalizeAdvisoryEntity({
        ghsa_id: ghsaId,
        summary: 'Advisory detail',
        severity: 'high',
        type: 'reviewed',
      }, { scope: 'global', host, fetchedAt: 1004 }),
    })

    const prRes = makeMockResponse()
    await handler({ method: 'GET', url: `${ITEM_DETAIL_PATH}?kind=pr&host=github.com&owner=octo&repo=app&number=42` }, prRes.res, ownerPeer)
    assert.equal(prRes.getStatus(), 200)
    const prBody = prRes.getJson()
    assert.equal(prBody.ok, true)
    assert.equal(prBody.value.kind, 'pr')
    assert.equal(prBody.value.detail.mergeable, 'CONFLICTING')
    assert.equal(prBody.value.reviews, null)
    assert.ok(prBody.value.reviewsError)
    assert.equal(prBody.value.checks.summary.failed, 1)

    const issueRes = makeMockResponse()
    await handler({ method: 'GET', url: `${ITEM_DETAIL_PATH}?kind=issue&host=github.com&owner=octo&repo=app&number=7` }, issueRes.res, ownerPeer)
    assert.equal(issueRes.getStatus(), 200)
    assert.equal(issueRes.getJson().value.detail.title, 'Issue #7')

    const commitRes = makeMockResponse()
    await handler({ method: 'GET', url: `${ITEM_DETAIL_PATH}?kind=commit&host=github.com&owner=octo&repo=app&sha=a1b2c3d` }, commitRes.res, ownerPeer)
    assert.equal(commitRes.getStatus(), 200)
    assert.equal(commitRes.getJson().value.detail.shortSha, 'a1b2c3d')

    const advRes = makeMockResponse()
    await handler({ method: 'GET', url: `${ITEM_DETAIL_PATH}?kind=advisory&ghsaId=GHSA-jfh8-c2jp-5v3q` }, advRes.res, ownerPeer)
    assert.equal(advRes.getStatus(), 200)
    assert.equal(advRes.getJson().value.detail.ghsaId, 'GHSA-jfh8-c2jp-5v3q')

    const badHostRes = makeMockResponse()
    await handler({ method: 'GET', url: `${ITEM_DETAIL_PATH}?kind=pr&host=evil.example&owner=octo&repo=app&number=1` }, badHostRes.res, ownerPeer)
    assert.equal(badHostRes.getStatus(), 400)

    const methodRes = makeMockResponse()
    await handler({ method: 'POST', url: ITEM_DETAIL_PATH }, methodRes.res, ownerPeer)
    assert.equal(methodRes.getStatus(), 405)

    const unauthRes = makeMockResponse()
    await handler({ method: 'GET', url: ITEM_DETAIL_PATH }, unauthRes.res, { principal: { kind: 'guest' } })
    assert.equal(unauthRes.getStatus(), 403)
  })
})
