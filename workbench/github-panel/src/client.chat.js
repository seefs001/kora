window.__ModuleLoader__.load({
  id: 'dsh-github-panel',
  chunk: 'client.chat.js',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      Button, HoverCard, HoverCardGroup, Modal, ReferenceChip, StateDot,
      IconChevronDownOutlineRegular, IconCopyOutlineRegular,
      IconLinkOutlineRegular, IconQuoteOutlineRegular,
      IconRightUpOutlineRegular, IconShieldOutlineRegular, IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')

    const MAX_TURN_REFS = 100
    const MAX_BATCH = 40
    const MAX_ENTRIES = 512
    const MAX_SESSIONS = 12
    const BATCH_MS = 50
    const P1_BATCH_MS = 180
    const ENTITY_TTL_MS = 3 * 60_000
    const ADVISORY_TTL_MS = 30 * 60_000
    const MISS_TTL_MS = 60_000
    const COOLDOWN_TTL_MS = 30_000
    const INLINE_HOVER_WIDTH = '348px'
    const INLINE_HOVER_STYLE = { '--dsh-hover-card-inline-width': INLINE_HOVER_WIDTH }
    const DEFAULT_ALLOWED_HOSTS = new Set(['github.com'])
    const SEV_RANK = { critical: 4, high: 3, medium: 2, low: 1, unknown: 0 }
    const GHSA_P = 'GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}'
    const TOKEN_RE = new RegExp(`https?://([a-z0-9.-]+)/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/(issues|pull)/([1-9]\\d{0,9})(?![0-9A-Za-z_-])|https?://([a-z0-9.-]+)/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/commit/([0-9a-f]{7,40})(?![0-9A-Za-z_-])|https?://([a-z0-9.-]+)/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/security/advisories/(${GHSA_P})(?![0-9A-Za-z_-])|https?://([a-z0-9.-]+)/advisories/(${GHSA_P})(?![0-9A-Za-z_-])|(${GHSA_P})(?![0-9A-Za-z_-])|([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/([A-Za-z0-9._-]{1,100})#([1-9]\\d{0,9})(?![0-9A-Za-z_-])`, 'gi')
    const SHORT_REF_RE = new RegExp(`^(?:(?:(?:pr|pull\\s*request|issue|commit)\\s*)?#[1-9]\\d{0,9}|[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)?#[1-9]\\d{0,9}|[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)?@[0-9a-f]{7,40}|[0-9a-f]{7,12}|${GHSA_P}|CVE-\\d{4}-\\d{4,})$`, 'i')

    const DICTS = {
      en: {
        sumCnt: '{n} GitHub references', sumSev: '{n} {sev}',
        sumPrefix: 'Mentioned {kinds}',
        kPr: '{n} PR', kPrs: '{n} PRs', kIssue: '{n} Issue', kIssues: '{n} Issues',
        kCommit: '{n} Commit', kCommits: '{n} Commits', kAdv: '{n} Advisory', kAdvs: '{n} Advisories',
        stOpen: '{n} open', stMerged: '{n} merged', stClosed: '{n} closed', stConflict: '{n} conflicting',
        fAll: 'All', fPr: 'PR', fIssue: 'Issue', fOpen: 'Open', fMerged: 'Merged', fConflict: 'Conflict', fCommit: 'Commit', fAdv: 'Advisory',
        pr: 'Pull Request', issue: 'Issue', commit: 'Commit', adv: 'Security Advisory', radv: 'Repo Advisory',
        sOpen: 'Open', sClosed: 'Closed', sMerged: 'Merged', sDraft: 'Draft', sConflict: 'Conflict',
        sPub: 'Published', sRev: 'Reviewed', sUnrev: 'Unreviewed', sMal: 'Malware', sWith: 'Withdrawn', sTri: 'Triage',
        sevCritical: 'Critical', sevHigh: 'High', sevMedium: 'Medium', sevLow: 'Low', sevUnknown: 'Unknown',
        rApp: 'Approved', rChg: 'Changes requested', rReq: 'Review required',
        cOk: 'Passing', cFail: 'Failing', cPend: 'Pending',
        conflict: 'Conflicts', conflictDesc: 'Merge conflicts',
        repo: 'Repo', author: 'Author', branch: 'Branch', changes: 'Changes', comments: 'Comments', commitSha: 'Commit',
        cvss: 'CVSS', epss: 'EPSS', pkgs: 'Affected packages', noFix: 'No fix', morePkg: '+{n} more',
        summary: 'Summary', open: 'Open on GitHub', openShort: 'GitHub', expandRight: 'Open in panel',
        copyUrl: 'Copy URL', copyCve: 'Copy CVE', copyGhsa: 'Copy GHSA',
        cite: 'Add to composer', checks: 'CI Checks', hideChecks: 'Hide Checks', close: 'Close',
        updated: 'Updated', published: 'Published', committed: 'Committed', files: '{n} files',
        expand: 'Show GitHub references', collapse: 'Hide GitHub references', filterLabel: 'Filter GitHub references',
      },
      zh: {
        sumCnt: '{n} 个 GitHub 引用', sumSev: '含 {n} {sev}',
        sumPrefix: '提及 {kinds}',
        kPr: '{n} 个 PR', kPrs: '{n} 个 PR', kIssue: '{n} 个 Issue', kIssues: '{n} 个 Issue',
        kCommit: '{n} 个 Commit', kCommits: '{n} 个 Commit', kAdv: '{n} 条安全公告', kAdvs: '{n} 条安全公告',
        stOpen: '{n} 开启', stMerged: '{n} 已合并', stClosed: '{n} 已关闭', stConflict: '{n} 冲突',
        fAll: '全部', fPr: 'PR', fIssue: 'Issue', fOpen: '开启', fMerged: '已合并', fConflict: '冲突', fCommit: 'Commit', fAdv: '安全公告',
        pr: 'Pull Request', issue: 'Issue', commit: 'Commit', adv: '安全公告', radv: '仓库安全公告',
        sOpen: '开启', sClosed: '已关闭', sMerged: '已合并', sDraft: '草稿', sConflict: '冲突',
        sPub: '已发布', sRev: '已审核', sUnrev: '未审核', sMal: '恶意软件', sWith: '已撤回', sTri: '待分诊',
        sevCritical: '严重', sevHigh: '高危', sevMedium: '中危', sevLow: '低危', sevUnknown: '未知',
        rApp: '已批准', rChg: '需修改', rReq: '待审阅',
        cOk: 'CI 通过', cFail: 'CI 失败', cPend: 'CI 运行中',
        conflict: '合并状态', conflictDesc: '存在合并冲突',
        repo: '仓库', author: '作者', branch: '分支', changes: '变更', comments: '评论', commitSha: '提交',
        cvss: 'CVSS', epss: 'EPSS', pkgs: '受影响包', noFix: '暂无修复', morePkg: '另有 {n} 个包',
        summary: '摘要', open: 'GitHub 打开', openShort: 'GitHub 打开', expandRight: '右栏展开',
        copyUrl: '复制链接', copyCve: '复制 CVE', copyGhsa: '复制 GHSA',
        cite: '引用到输入框', checks: 'CI 检查', hideChecks: '收起检查', close: '关闭',
        updated: '更新于', published: '发布于', committed: '提交于', files: '{n} 个文件',
        expand: '展开 GitHub 引用', collapse: '收起 GitHub 引用', filterLabel: '筛选 GitHub 引用',
      },
    }

    const fmt = (tpl, vars) => (vars ? String(tpl ?? '').replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : String(tpl ?? ''))
    const isHttps = u => typeof u === 'string' && /^https:\/\//i.test(u)
    const normGhsa = s => `GHSA-${s.slice(5).toLowerCase()}`
    const isCoarse = () => { try { return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)')?.matches) } catch { return false } }
    const normHostsSet = raw => {
      const s = new Set()
      if (raw instanceof Set || Array.isArray(raw)) {
        for (const h of raw) {
          const c = typeof h === 'string' ? h.trim().toLowerCase() : ''
          if (c) s.add(c)
        }
      }
      if (!s.size) s.add('github.com')
      return s
    }
    const isPrConflicting = e => Boolean(
      e && e.kind === 'pr' && e.state !== 'MERGED' && e.state !== 'CLOSED'
      && (e.mergeable === 'CONFLICTING' || e.mergeStateStatus === 'DIRTY'),
    )
    const isShortInlineText = (text, isInlineToken) => {
      if (isInlineToken) return true
      const trimmed = typeof text === 'string' ? text.trim() : ''
      if (!trimmed || /^https?:\/\//i.test(trimmed)) return true
      return SHORT_REF_RE.test(trimmed)
    }

    function stripFences(text) {
      if (typeof text !== 'string' || !text) return ''
      const out = []
      let fence = null
      for (const line of text.split('\n')) {
        const trimmed = line.trimStart()
        if (!fence) {
          const open = /^(`{3,}|~{3,})/.exec(trimmed)
          if (open) { fence = { ch: open[1][0], len: open[1].length }; out.push(''); continue }
          out.push(line)
        } else {
          if (new RegExp(`^${fence.ch}{${fence.len},}\\s*$`).test(trimmed)) fence = null
          out.push('')
        }
      }
      return out.join('\n')
    }

    function extractRefsFromText(text, maxRefs = MAX_TURN_REFS, allowedHosts = DEFAULT_ALLOWED_HOSTS) {
      if (typeof text !== 'string' || !text.trim()) return []
      const hosts = allowedHosts ? normHostsSet(allowedHosts) : DEFAULT_ALLOWED_HOSTS
      const cleaned = stripFences(text)
      const seen = new Set()
      const out = []
      TOKEN_RE.lastIndex = 0
      for (let m = TOKEN_RE.exec(cleaned); m; m = TOKEN_RE.exec(cleaned)) {
        let ref = null
        if (m[1]) {
          const host = m[1].toLowerCase(), owner = m[2], repo = m[3], kind = m[4].toLowerCase() === 'pull' ? 'pr' : 'issue', number = Number(m[5])
          if (hosts.has(host) && Number.isSafeInteger(number) && number > 0) {
            ref = { key: `item:${host}/${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`, kind, host, owner, repo, fullName: `${owner}/${repo}`, number, url: `https://${host}/${owner}/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}` }
          }
        } else if (m[6]) {
          const host = m[6].toLowerCase(), owner = m[7], repo = m[8], sha = m[9].toLowerCase()
          if (hosts.has(host)) {
            ref = { key: `commit:${host}/${owner.toLowerCase()}/${repo.toLowerCase()}@${sha}`, kind: 'commit', host, owner, repo, fullName: `${owner}/${repo}`, sha, shortSha: sha.slice(0, 7), url: `https://${host}/${owner}/${repo}/commit/${sha}` }
          }
        } else if (m[10]) {
          const host = m[10].toLowerCase(), owner = m[11], repo = m[12], ghsaId = normGhsa(m[13])
          if (hosts.has(host)) {
            ref = { key: `repo-ghsa:${host}/${owner.toLowerCase()}/${repo.toLowerCase()}/${ghsaId}`, kind: 'advisory', scope: 'repository', host, owner, repo, fullName: `${owner}/${repo}`, ghsaId, url: `https://${host}/${owner}/${repo}/security/advisories/${ghsaId}` }
          }
        } else if (m[14]) {
          const host = m[14].toLowerCase(), ghsaId = normGhsa(m[15])
          if (hosts.has(host)) {
            ref = { key: `ghsa:${host}/${ghsaId}`, kind: 'advisory', scope: 'global', host, ghsaId, url: `https://${host}/advisories/${ghsaId}` }
          }
        } else if (m[16]) {
          if (!hosts.has('github.com') || (m.index > 0 && /[A-Za-z0-9_./:-]/.test(cleaned[m.index - 1]))) continue
          const ghsaId = normGhsa(m[16])
          ref = { key: `ghsa:github.com/${ghsaId}`, kind: 'advisory', scope: 'global', host: 'github.com', ghsaId, url: `https://github.com/advisories/${ghsaId}` }
        } else if (m[17]) {
          if (!hosts.has('github.com') || (m.index > 0 && /[A-Za-z0-9_./:@-]/.test(cleaned[m.index - 1]))) continue
          const owner = m[17], repo = m[18], number = Number(m[19])
          if (Number.isSafeInteger(number) && number > 0) {
            ref = { key: `item:github.com/${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`, kind: 'item', host: 'github.com', owner, repo, fullName: `${owner}/${repo}`, number, url: `https://github.com/${owner}/${repo}/issues/${number}` }
          }
        }
        if (ref && !seen.has(ref.key)) {
          seen.add(ref.key)
          out.push(ref)
          if (out.length >= maxRefs) break
        }
      }
      return out
    }

    function collectTurnText(snapshot, turnNum) {
      const keys = snapshot?.locations?.getTurn?.(turnNum)
      if (!Array.isArray(keys) || keys.length === 0) return ''
      const parts = []
      for (const key of keys) {
        const node = snapshot.nodes?.get?.(key)
        if (!node?.data) continue
        if (node.kind === 'user') {
          const c = node.data.content
          if (typeof c === 'string') parts.push(c)
          else if (Array.isArray(c)) { for (const p of c) if (p?.type === 'text' && typeof p.text === 'string') parts.push(p.text) }
        } else if (node.kind === 'assistant-step' && Array.isArray(node.data.blocks)) {
          for (const b of node.data.blocks) if (b?.kind === 'text' && typeof b.text === 'string') parts.push(b.text)
        }
      }
      return parts.join('\n')
    }

    function createStore(opts = {}) {
      const nowFn = typeof opts.now === 'function' ? opts.now : Date.now
      const maxEntries = typeof opts.maxEntries === 'number' && opts.maxEntries > 0 ? opts.maxEntries : MAX_ENTRIES
      const entityTtlMs = typeof opts.entityTtlMs === 'number' && opts.entityTtlMs > 0 ? opts.entityTtlMs : ENTITY_TTL_MS
      const advisoryTtlMs = typeof opts.advisoryTtlMs === 'number' && opts.advisoryTtlMs > 0 ? opts.advisoryTtlMs : ADVISORY_TTL_MS
      const missTtlMs = typeof opts.missTtlMs === 'number' && opts.missTtlMs > 0 ? opts.missTtlMs : MISS_TTL_MS
      const cooldownTtlMs = typeof opts.cooldownTtlMs === 'number' && opts.cooldownTtlMs > 0 ? opts.cooldownTtlMs : COOLDOWN_TTL_MS
      const p0DelayMs = typeof opts.batchMs === 'number' && opts.batchMs >= 0 ? opts.batchMs : BATCH_MS
      const p1DelayMs = typeof opts.p1BatchMs === 'number' && opts.p1BatchMs >= 0 ? opts.p1BatchMs : P1_BATCH_MS

      let allowedHosts = normHostsSet(opts.allowedHosts)
      const sessions = new Map()
      const subs = new Set()
      let ver = 0
      let resetEpoch = 0
      let mode = typeof opts.chatPreviewMode === 'string' && opts.chatPreviewMode ? opts.chatPreviewMode : 'auto'
      let dead = false
      let observer = null
      const observed = new Map()
      const emit = () => { ver += 1; for (const fn of subs) fn() }

      const isHostAllowed = host => typeof host === 'string' && allowedHosts.has(host.trim().toLowerCase())

      const touch = sid => {
        const k = sid || '_'
        let b = sessions.get(k)
        if (b) { sessions.delete(k); sessions.set(k, b); return b }
        b = { map: new Map(), q0: new Map(), q1: new Map(), t0: null, t1: null, inflight0: 0, ctrls: new Set(), inline: new Map() }
        sessions.set(k, b)
        while (sessions.size > MAX_SESSIONS) {
          const oldK = sessions.keys().next().value
          const old = sessions.get(oldK)
          if (old?.t0) clearTimeout(old.t0)
          if (old?.t1) clearTimeout(old.t1)
          old?.ctrls?.forEach(c => c.abort())
          sessions.delete(oldK)
        }
        return b
      }
      const put = (b, k, v) => {
        if (b.map.has(k)) b.map.delete(k)
        b.map.set(k, v)
        while (b.map.size > maxEntries) b.map.delete(b.map.keys().next().value)
      }
      const abortAll = () => {
        for (const b of sessions.values()) {
          if (b.t0) { clearTimeout(b.t0); b.t0 = null }
          if (b.t1) { clearTimeout(b.t1); b.t1 = null }
          b.q0.clear()
          b.q1.clear()
          b.ctrls.forEach(c => c.abort())
          b.ctrls.clear()
        }
      }
      const scheduleP0 = (sid, b) => {
        if (dead || mode === 'off' || b.t0 || b.q0.size === 0) return
        let fired = false
        const id = setTimeout(() => { fired = true; b.t0 = null; void flushQueue(sid, b, 'p0') }, p0DelayMs)
        if (!fired) b.t0 = id
      }
      const scheduleP1 = (sid, b) => {
        if (dead || mode === 'off' || b.t1 || b.q1.size === 0) return
        let fired = false
        const id = setTimeout(() => { fired = true; b.t1 = null; void flushQueue(sid, b, 'p1') }, p1DelayMs)
        if (!fired) b.t1 = id
      }
      const flushQueue = async (sid, b, prio) => {
        if (prio === 'p0') b.t0 = null
        else b.t1 = null
        if (dead || mode === 'off') { b.q0.clear(); b.q1.clear(); return }
        if (typeof document !== 'undefined' && document.hidden) return
        if (prio === 'p1' && (b.q0.size > 0 || b.inflight0 > 0)) {
          if (b.q0.size > 0 && !b.t0) scheduleP0(sid, b)
          return
        }
        const q = prio === 'p0' ? b.q0 : b.q1
        if (q.size === 0) return
        const items = [...q.values()]
        q.clear()
        if (prio === 'p0') b.inflight0 += 1
        try {
          for (let i = 0; i < items.length; i += MAX_BATCH) {
            const slice = items.slice(i, i + MAX_BATCH)
            const ctrl = new AbortController()
            b.ctrls.add(ctrl)
            try {
              const res = await fetch('github-panel/resolve', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ sessionId: sid === '_' ? '' : sid, refs: slice }),
                cache: 'no-store',
                signal: ctrl.signal,
              })
              const json = await res.json().catch(() => null)
              const tNow = nowFn()
              if (res.ok && json?.ok && json.value) {
                if (typeof json.value.mode === 'string') mode = json.value.mode
                const isCooldown = Boolean(json.value.cooldown)
                const ent = json.value.entities && typeof json.value.entities === 'object' ? json.value.entities : {}
                for (const r of slice) {
                  if (ent[r.key]) {
                    const ttl = ent[r.key].kind === 'advisory' ? advisoryTtlMs : entityTtlMs
                    put(b, r.key, { s: 'hit', e: ent[r.key], exp: tNow + ttl })
                  } else {
                    put(b, r.key, { s: 'miss', e: null, exp: tNow + (isCooldown ? cooldownTtlMs : missTtlMs), reason: isCooldown ? 'cooldown' : 'miss' })
                  }
                }
              } else {
                for (const r of slice) put(b, r.key, { s: 'miss', e: null, exp: tNow + missTtlMs, reason: 'error' })
              }
              emit()
            } catch (err) {
              if (err?.name === 'AbortError') {
                for (const r of slice) if (b.map.get(r.key)?.s === 'pending') b.map.delete(r.key)
              } else {
                const tNow = nowFn()
                for (const r of slice) put(b, r.key, { s: 'miss', e: null, exp: tNow + missTtlMs, reason: 'error' })
                emit()
              }
            } finally {
              b.ctrls.delete(ctrl)
            }
          }
        } finally {
          if (prio === 'p0') b.inflight0 = Math.max(0, b.inflight0 - 1)
          if (b.q0.size > 0) scheduleP0(sid, b)
          else if (b.q1.size > 0 && b.inflight0 === 0) scheduleP1(sid, b)
        }
      }
      const request = (sid, refs, reqOpts) => {
        if (dead || mode === 'off' || !Array.isArray(refs) || !refs.length) return
        const prio = reqOpts?.priority === 'p1' ? 'p1' : 'p0'
        const k = sid || '_'
        const b = touch(k)
        const tNow = nowFn()
        let added0 = false
        let added1 = false
        for (const r of refs) {
          if (!r?.key || !isHostAllowed(r.host)) continue
          const cur = b.map.get(r.key)
          if (cur) {
            if (cur.s !== 'pending' && tNow < cur.exp) continue
            if (cur.s === 'pending') {
              if (prio === 'p0' && b.q1.has(r.key)) {
                b.q1.delete(r.key)
                b.q0.set(r.key, r)
                added0 = true
              }
              continue
            }
            b.map.delete(r.key)
          }
          put(b, r.key, { s: 'pending', e: null, exp: tNow + 30_000 })
          if (prio === 'p0') {
            b.q1.delete(r.key)
            b.q0.set(r.key, r)
            added0 = true
          } else {
            b.q1.set(r.key, r)
            added1 = true
          }
        }
        if (added0) scheduleP0(k, b)
        if (added1) scheduleP1(k, b)
      }
      const ensureObserver = () => {
        if (observer || dead) return observer
        const IO = typeof globalThis !== 'undefined' ? globalThis.IntersectionObserver : undefined
        if (typeof IO !== 'function') return null
        observer = new IO(entries => {
          if (dead) return
          for (const entry of entries) {
            const rec = observed.get(entry.target)
            if (!rec) continue
            if (entry.isIntersecting) {
              request(rec.sid, rec.refs, { priority: 'p0' })
              observer?.unobserve(entry.target)
              observed.delete(entry.target)
            } else {
              request(rec.sid, rec.refs, { priority: 'p1' })
            }
          }
        }, { rootMargin: '120px 0px' })
        return observer
      }
      const observe = (el, sid, refs) => {
        if (dead || mode === 'off' || !Array.isArray(refs) || !refs.length) return () => {}
        const allowed = refs.filter(r => r?.key && isHostAllowed(r.host))
        if (!allowed.length) return () => {}
        const io = el ? ensureObserver() : null
        if (!io) {
          request(sid, allowed, { priority: 'p0' })
          return () => {}
        }
        observed.set(el, { sid: sid || '_', refs: allowed })
        io.observe(el)
        return () => {
          io.unobserve(el)
          observed.delete(el)
        }
      }
      const get = (sid, key) => {
        if (mode === 'off') return null
        const b = sessions.get(sid || '_')
        if (!b) return null
        const entry = b.map.get(key)
        if (!entry || entry.s !== 'hit') return null
        if (nowFn() >= entry.exp) {
          b.map.delete(key)
          return null
        }
        b.map.delete(key)
        b.map.set(key, entry)
        return entry.e
      }
      const status = (sid, key) => {
        if (mode === 'off') return 'off'
        const b = sessions.get(sid || '_')
        if (!b) return 'idle'
        const entry = b.map.get(key)
        if (!entry) return 'idle'
        if (entry.s !== 'pending' && nowFn() >= entry.exp) {
          b.map.delete(key)
          return 'idle'
        }
        if (entry.s === 'hit') return 'hit'
        if (entry.s === 'pending') return 'pending'
        return entry.reason === 'cooldown' ? 'cooldown' : 'miss'
      }
      const markInline = (sid, key) => {
        if (!key) return () => {}
        const k = sid || '_'
        const b = touch(k)
        const prev = b.inline.get(key) ?? 0
        b.inline.set(key, prev + 1)
        if (prev === 0) emit()
        let cleaned = false
        return () => {
          if (cleaned) return
          cleaned = true
          const curBucket = sessions.get(k)
          if (!curBucket) return
          const cur = curBucket.inline.get(key) ?? 0
          if (cur <= 1) {
            curBucket.inline.delete(key)
            if (cur === 1) emit()
          } else {
            curBucket.inline.set(key, cur - 1)
          }
        }
      }
      const isInlineRendered = (sid, key) => (sessions.get(sid || '_')?.inline.get(key) ?? 0) > 0
      const setAllowedHosts = nextHosts => {
        const next = normHostsSet(nextHosts)
        const prevSig = [...allowedHosts].sort().join('\n')
        const nextSig = [...next].sort().join('\n')
        if (prevSig === nextSig) return
        allowedHosts = next
        for (const b of sessions.values()) {
          for (const [k, v] of b.map.entries()) {
            const host = v?.e?.host
            if (host && !allowedHosts.has(host.toLowerCase())) b.map.delete(k)
          }
          for (const [k, r] of b.q0.entries()) if (!isHostAllowed(r.host)) b.q0.delete(k)
          for (const [k, r] of b.q1.entries()) if (!isHostAllowed(r.host)) b.q1.delete(k)
        }
        resetEpoch += 1
        emit()
      }
      const setMode = nextMode => {
        if (typeof nextMode !== 'string' || !nextMode || nextMode === mode) return
        clearAll(nextMode)
      }
      const clearAll = nextMode => {
        if (typeof nextMode === 'string') mode = nextMode
        abortAll()
        for (const b of sessions.values()) {
          b.map.clear()
          b.q0.clear()
          b.q1.clear()
        }
        resetEpoch += 1
        emit()
      }
      const onVis = () => { if (typeof document !== 'undefined' && document.hidden) abortAll() }
      const onCfg = e => {
        const d = e?.detail
        if (Array.isArray(d?.hosts)) setAllowedHosts(d.hosts)
        if (typeof d?.chatPreviewMode === 'string') clearAll(d.chatPreviewMode)
        else if (!Array.isArray(d?.hosts)) clearAll()
      }
      const onRetry = () => clearAll()
      if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVis)
      if (typeof window !== 'undefined') {
        window.addEventListener?.('dsh-github-panel:config-changed', onCfg)
        window.addEventListener?.('dsh-github-panel:auth-retried', onRetry)
      }
      return {
        sub: fn => { subs.add(fn); return () => subs.delete(fn) },
        ver: () => ver,
        epoch: () => resetEpoch,
        request,
        observe,
        get,
        status,
        markInline,
        isInlineRendered,
        isHostAllowed,
        getAllowedHosts: () => allowedHosts,
        setAllowedHosts,
        setMode,
        getMode: () => mode,
        clearAll,
        dispose() {
          dead = true
          abortAll()
          observer?.disconnect()
          observer = null
          observed.clear()
          sessions.clear()
          subs.clear()
          if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVis)
          if (typeof window !== 'undefined') {
            window.removeEventListener?.('dsh-github-panel:config-changed', onCfg)
            window.removeEventListener?.('dsh-github-panel:auth-retried', onRetry)
          }
        },
      }
    }

    function createChatViews(deps) {
      const { openExternal, copyText, insertReference, getInputActions, readLocale, subscribeLocale, formatAgo, LazyChecksDrawer, openItemDetail, allowedHosts, chatPreviewMode, now, storeOptions, t: baseT } = deps
      const store = createStore({ ...storeOptions, allowedHosts, chatPreviewMode, now })
      const useLoc = () => React.useSyncExternalStore(subscribeLocale || (() => () => {}), readLocale || (() => 'en'), () => 'en')
      const makeT = loc => {
        const d = typeof loc === 'string' && loc.toLowerCase().startsWith('zh') ? DICTS.zh : DICTS.en
        return (k, v) => fmt(d[k] ?? DICTS.en[k] ?? baseT?.(k) ?? k, v)
      }
      const stLabel = (e, t) => {
        if (e.kind === 'pr') return e.state === 'MERGED' ? t('sMerged') : (e.state === 'CLOSED' ? t('sClosed') : (e.isDraft ? t('sDraft') : t('sOpen')))
        if (e.kind === 'issue') return e.state === 'CLOSED' ? t('sClosed') : t('sOpen')
        if (e.kind === 'commit') return t('commit')
        const m = { published: 'sPub', reviewed: 'sRev', unreviewed: 'sUnrev', malware: 'sMal', withdrawn: 'sWith', closed: 'sClosed', draft: 'sDraft', triage: 'sTri' }
        return t(m[e.state] || 'sPub')
      }
      const sevLabel = (s, t) => t({ critical: 'sevCritical', high: 'sevHigh', medium: 'sevMedium', low: 'sevLow' }[s] || 'sevUnknown')
      const toneOf = e => {
        if (e.kind === 'advisory') return (e.state === 'withdrawn' || e.state === 'closed') ? 'm' : ((e.severity === 'critical' || e.severity === 'high') ? 'e' : (e.severity === 'medium' ? 'w' : 'm'))
        if (e.kind === 'pr') return e.state === 'MERGED' ? 'b' : ((e.state === 'CLOSED' || e.isDraft) ? 'm' : 'o')
        if (e.kind === 'commit') return e.checksState === 'SUCCESS' ? 'o' : ((e.checksState === 'FAILURE' || e.checksState === 'ERROR') ? 'e' : 'b')
        return e.state === 'OPEN' ? 'o' : 'm'
      }
      const chkDot = s => (s === 'SUCCESS' ? 'done' : ((s === 'FAILURE' || s === 'ERROR') ? 'error' : ((s === 'PENDING' || s === 'EXPECTED') ? 'ongoing' : null)))
      const effectiveChecksState = e => {
        if (!e || !e.checksState) return null
        if (e.kind === 'commit') return e.checksState
        if (e.kind !== 'pr') return null
        if (e.state === 'OPEN') return e.checksState
        const s = String(e.checksState).toUpperCase()
        return (s === 'SUCCESS' || s === 'FAILURE' || s === 'ERROR') ? s : null
      }
      const idOf = e => (e.kind === 'advisory' ? (e.cveId || e.ghsaId) : (e.kind === 'commit' ? `${e.fullName}@${e.shortSha || e.sha?.slice(0, 7) || ''}` : `${e.fullName}#${e.number}`))
      const shortId = e => (e.kind === 'advisory' ? e.ghsaId : (e.kind === 'commit' ? `${e.repo || e.fullName}@${e.shortSha || e.sha?.slice(0, 7) || ''}` : `${e.repo || e.fullName}#${e.number}`))

      function IconPullRequestSvg({ size = 14, merged = false }) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        },
        h('circle', { cx: 4.5, cy: 3.5, r: 1.5 }),
        h('circle', { cx: 4.5, cy: 12.5, r: 1.5 }),
        h('circle', { cx: 11.5, cy: 12.5, r: 1.5 }),
        merged
          ? h('path', { d: 'M4.5 5v6M4.5 5.2c0 2.8 7 2.3 7 5.8' })
          : h('path', { d: 'M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H8M9.5 3 8 4.5 9.5 6' }))
      }

      function IconIssueSvg({ size = 14, closed = false }) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        },
        h('circle', { cx: 8, cy: 8, r: 5.75 }),
        closed
          ? h('path', { d: 'M5.6 8.2 7.2 9.8 10.6 6.4' })
          : h('circle', { cx: 8, cy: 8, r: 1.25, fill: 'currentColor', stroke: 'none' }))
      }

      function IconCommitSvg({ size = 14 }) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        },
        h('circle', { cx: 8, cy: 8, r: 2.5 }),
        h('path', { d: 'M2 8h3.5M10.5 8H14' }))
      }

      function IconPanelRightSvg({ size = 12 }) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        },
        h('rect', { x: 2.25, y: 2.75, width: 11.5, height: 10.5, rx: 2 }),
        h('path', { d: 'M10 2.75v10.5' }))
      }

      function Ico({ e, sz = 14 }) {
        const cls = `ghc-i ghc-t-${toneOf(e)}`
        if (e.kind === 'advisory') {
          const C = (e.severity === 'critical' || e.severity === 'high') ? IconWarningTriangleOutlineRegular : IconShieldOutlineRegular
          return h('span', { className: cls, 'aria-hidden': true }, C ? h(C, { size: sz }) : '#')
        }
        if (e.kind === 'pr') {
          return h('span', { className: cls, 'aria-hidden': true }, h(IconPullRequestSvg, { size: sz, merged: e.state === 'MERGED' }))
        }
        if (e.kind === 'commit') {
          return h('span', { className: cls, 'aria-hidden': true }, h(IconCommitSvg, { size: sz }))
        }
        return h('span', { className: cls, 'aria-hidden': true }, h(IconIssueSvg, { size: sz, closed: e.state === 'CLOSED' }))
      }

      function renderHoverActions(e, t, onExpandRight) {
        const okUrl = isHttps(e?.url)
        if (!okUrl && typeof onExpandRight !== 'function') return null
        return h('span', { className: 'ghc-hv-acts' },
          okUrl && h('button', {
            type: 'button',
            className: 'ghc-hv-btn',
            'data-ghc-action': 'open-github',
            onClick: ev => { ev.preventDefault(); ev.stopPropagation(); openExternal(e.url) },
          }, IconRightUpOutlineRegular ? h(IconRightUpOutlineRegular, { size: 12 }) : null, t('openShort')),
          typeof onExpandRight === 'function' && h('button', {
            type: 'button',
            className: 'ghc-hv-btn',
            'data-ghc-action': 'open-panel',
            onClick: ev => { ev.preventDefault(); ev.stopPropagation(); onExpandRight(e) },
          }, h(IconPanelRightSvg, { size: 12 }), t('expandRight')))
      }

      function buildHoverBody(e, t, hoverOpts = {}) {
        const inlineMode = hoverOpts.mode === 'inline'
        const onExpandRight = hoverOpts.onExpandRight
        const adv = e.kind === 'advisory', pr = e.kind === 'pr', commit = e.kind === 'commit'
        const conflicting = isPrConflicting(e)
        const actions = renderHoverActions(e, t, onExpandRight)

        if (adv) {
          const pkg = e.packages?.[0]
          const rows = [
            e.cvss?.score != null && [t('cvss'), e.cvss.score.toFixed(1), 'ghc-hv-mo'],
            e.epss && [t('epss'), `${(e.epss.percentage * 100).toFixed(2)}%`, 'ghc-hv-mo'],
            e.cveId && ['CVE', e.cveId, 'ghc-hv-mo'],
            pkg?.name && [t('pkgs'), `${pkg.name}${pkg.patchedVersion ? ` → ${pkg.patchedVersion}` : ''}`, 'ghc-hv-mo'],
          ].filter(Boolean)
          if (!inlineMode && !rows.length && !e.descriptionExcerpt) return null
          return h('div', { className: `ghc-hv${inlineMode ? ' ghc-hv-inline' : ''}`, 'data-ghc-hover': 'advisory' },
            h('div', { className: 'ghc-hv-hd' },
              h('span', { className: `ghc-p ghc-p-${toneOf(e)}` }, `${sevLabel(e.severity, t)} · ${stLabel(e, t)}`),
              actions || (e.publishedAt && h('span', { className: 'ghc-hv-sub' }, formatAgo ? formatAgo(e.publishedAt) : e.publishedAt))),
            inlineMode && e.title && h('div', { className: 'ghc-hv-title' }, e.title),
            rows.length > 0 && h('dl', { className: 'ghc-hv-dl' }, rows.map(([k, v, cls], i) => h(React.Fragment, { key: i }, h('dt', null, k), h('dd', cls ? { className: cls } : null, v)))),
            e.descriptionExcerpt && h('div', { className: 'ghc-he' }, e.descriptionExcerpt.slice(0, 200)))
        }

        const effChecks = effectiveChecksState(e)
        const dot = effChecks ? chkDot(effChecks) : null
        const chkTxt = effChecks === 'SUCCESS' ? t('cOk') : ((effChecks === 'FAILURE' || effChecks === 'ERROR') ? t('cFail') : ((effChecks === 'PENDING' || effChecks === 'EXPECTED') ? t('cPend') : null))
        const revTxt = pr ? ({ APPROVED: t('rApp'), CHANGES_REQUESTED: t('rChg'), REVIEW_REQUIRED: t('rReq') }[e.reviewDecision] || null) : null
        const branchTxt = pr && (e.headRefName || e.baseRefName)
          ? (e.baseRefName ? `${e.headRefName || '?'} → ${e.baseRefName}` : e.headRefName)
          : null
        const hasDiff = (pr || commit) && (e.additions > 0 || e.deletions > 0 || e.changedFiles > 0)
        const diffEl = hasDiff
          ? h('span', { className: 'ghm-in' },
            (e.additions > 0 || e.deletions > 0) && h(React.Fragment, null, h('span', { className: 'ghm-a' }, `+${e.additions}`), h('span', { className: 'ghm-d' }, `-${e.deletions}`)),
            e.changedFiles > 0 ? `${e.additions > 0 || e.deletions > 0 ? ' · ' : ''}${t('files', { n: e.changedFiles })}` : '')
          : null
        const rows = [
          e.author && [t('author'), `@${e.author}`],
          branchTxt && [t('branch'), branchTxt, 'ghc-hv-mo'],
          inlineMode
            ? (diffEl && [t('changes'), diffEl, 'ghc-hv-mo'])
            : ((pr || commit) && e.changedFiles > 0 && [t('changes'), t('files', { n: e.changedFiles }), 'ghc-hv-mo']),
          pr && revTxt && ['Review', revTxt],
          (pr || commit) && chkTxt && ['CI', h('span', { className: 'ghm-in' }, dot && StateDot ? h(StateDot, { state: dot, size: dot === 'ongoing' ? 11 : 8 }) : null, chkTxt)],
          conflicting && [t('conflict'), h('span', { className: 'ghc-p ghc-p-e' }, t('conflictDesc'))],
          (e.updatedAt || e.committedAt) && [t(commit ? 'committed' : 'updated'), formatAgo ? formatAgo(e.updatedAt || e.committedAt) : (e.updatedAt || e.committedAt)],
        ].filter(Boolean)
        const labels = Array.isArray(e.labels) ? e.labels.slice(0, inlineMode ? 4 : 3) : []
        if (!inlineMode && !rows.length && !labels.length) return null
        return h('div', { className: `ghc-hv${inlineMode ? ' ghc-hv-inline' : ''}`, 'data-ghc-hover': e.kind },
          h('div', { className: 'ghc-hv-hd' },
            h('span', { className: 'ghc-hv-idline' },
              inlineMode && h(Ico, { e, sz: 13 }),
              h('span', { className: 'ghc-id ghc-hv-repo' }, inlineMode ? idOf(e) : (e.fullName || idOf(e)))),
            actions),
          inlineMode && e.title && h('div', { className: 'ghc-hv-title' }, e.title),
          inlineMode && h('div', { className: 'ghc-hv-badges' },
            h('span', { className: `ghc-p ghc-p-${toneOf(e)}` }, stLabel(e, t)),
            conflicting && h('span', { className: 'ghc-p ghc-p-e' }, t('sConflict'))),
          rows.length > 0 && h('dl', { className: 'ghc-hv-dl' }, rows.map(([k, v, cls], i) => h(React.Fragment, { key: i }, h('dt', null, k), h('dd', cls ? { className: cls } : null, v)))),
          labels.length > 0 && h('div', { className: 'ghc-hv-tags' }, labels.map(l => h('span', { key: l.name }, l.name))))
      }

      function EntityModal({ e, sessionId, onClose, t }) {
        const [showChecks, setShowChecks] = React.useState(false)
        React.useEffect(() => { setShowChecks(false) }, [e?.key])
        if (!e) return null
        const pr = e.kind === 'pr', adv = e.kind === 'advisory', commit = e.kind === 'commit', okUrl = isHttps(e.url)
        const conflicting = isPrConflicting(e)
        const inputActions = sessionId && getInputActions ? getInputActions(sessionId) : null
        const kindTxt = pr ? t('pr') : (commit ? t('commit') : (adv ? t(e.scope === 'repository' ? 'radv' : 'adv') : t('issue')))
        const citeTxt = e.url || (adv ? e.ghsaId : (commit ? `${e.fullName}@${e.shortSha || e.sha?.slice(0, 7)}` : `${e.fullName}#${e.number}`))
        const revTxt = { APPROVED: t('rApp'), CHANGES_REQUESTED: t('rChg'), REVIEW_REQUIRED: t('rReq') }[e.reviewDecision] || null
        const effChecks = effectiveChecksState(e)
        const dot = effChecks ? chkDot(effChecks) : null
        const chkTxt = effChecks === 'SUCCESS' ? t('cOk') : ((effChecks === 'FAILURE' || effChecks === 'ERROR') ? t('cFail') : ((effChecks === 'PENDING' || effChecks === 'EXPECTED') ? t('cPend') : null))
        const rows = [
          e.fullName && [t('repo'), e.fullName],
          commit && e.sha && [t('commitSha'), e.sha.slice(0, 12), 'ghm-mo'],
          !adv && e.author && [t('author'), `@${e.author}`],
          pr && (e.headRefName || e.baseRefName) && [t('branch'), `${e.headRefName || '?'} → ${e.baseRefName || '?'}`, 'ghm-mo'],
          (pr || commit) && [t('changes'), h(React.Fragment, null, h('span', { className: 'ghm-a' }, `+${e.additions ?? 0}`), ' ', h('span', { className: 'ghm-d' }, `-${e.deletions ?? 0}`), e.changedFiles > 0 ? ` · ${t('files', { n: e.changedFiles })}` : ''), 'ghm-mo'],
          (pr || commit) && chkTxt && ['CI', h('span', { className: 'ghm-in' }, dot && StateDot ? h(StateDot, { state: dot, size: 10 }) : null, chkTxt)],
          pr && revTxt && ['Review', revTxt],
          conflicting && [t('conflict'), h('span', { className: 'ghc-p ghc-p-e' }, t('conflictDesc'))],
          !adv && !commit && [t('comments'), String(e.commentsCount ?? 0)],
          adv && ['GHSA', e.ghsaId, 'ghm-mo'],
          adv && e.cveId && ['CVE', e.cveId, 'ghm-mo'],
          adv && e.cvss && (e.cvss.score != null || e.cvss.vector) && [e.cvss.version ? `${t('cvss')} v${e.cvss.version}` : t('cvss'), [e.cvss.score != null ? e.cvss.score.toFixed(1) : '', e.cvss.vector || ''].filter(Boolean).join(' · '), 'ghm-mo'],
          adv && e.epss && [t('epss'), `${(e.epss.percentage * 100).toFixed(2)}% (P${Math.round(e.epss.percentile * 100)})`, 'ghm-mo'],
          e.publishedAt && [t('published'), formatAgo ? formatAgo(e.publishedAt) : e.publishedAt],
          commit && e.committedAt && [t('committed'), formatAgo ? formatAgo(e.committedAt) : e.committedAt],
          !commit && e.updatedAt && [t('updated'), formatAgo ? formatAgo(e.updatedAt) : e.updatedAt],
        ].filter(Boolean)
        const tags = adv ? (e.cwes || []).map(c => ({ k: c.id, l: `${c.id} · ${c.name}` })) : (e.labels || []).map(l => ({ k: l.name, l: l.name }))
        const footer = h('div', { className: 'ghm-f' },
          h('div', { className: 'ghm-fg' },
            pr && LazyChecksDrawer && h(Button, { size: 'sm', variant: 'outline', onClick: () => setShowChecks(v => !v) }, t(showChecks ? 'hideChecks' : 'checks')),
            adv && e.cveId && h(Button, { size: 'sm', variant: 'outline', onClick: () => void copyText(e.cveId, baseT) }, IconCopyOutlineRegular ? h(IconCopyOutlineRegular, { size: 13 }) : null, t('copyCve')),
            adv && h(Button, { size: 'sm', variant: 'outline', onClick: () => void copyText(e.ghsaId, baseT) }, IconCopyOutlineRegular ? h(IconCopyOutlineRegular, { size: 13 }) : null, t('copyGhsa')),
            !adv && okUrl && h(Button, { size: 'sm', variant: 'outline', onClick: () => void copyText(e.url, baseT) }, IconCopyOutlineRegular ? h(IconCopyOutlineRegular, { size: 13 }) : null, t('copyUrl')),
            inputActions && h(Button, { size: 'sm', variant: 'outline', onClick: () => { insertReference(inputActions, citeTxt, baseT); onClose() } }, IconQuoteOutlineRegular ? h(IconQuoteOutlineRegular, { size: 13 }) : null, t('cite'))),
          h('div', { className: 'ghm-fg' },
            okUrl && h(Button, { size: 'sm', variant: 'primary', onClick: () => openExternal(e.url) }, t('open'), IconRightUpOutlineRegular ? h(IconRightUpOutlineRegular, { size: 13 }) : null)))
        return h(Modal, { open: true, onClose, title: `${kindTxt} · ${shortId(e)}`, closeLabel: t('close'), className: 'ghm-w', footer },
          h('div', { className: 'ghm-b' },
            h('div', { className: 'ghm-hd' },
              h('span', { className: 'ghm-k' }, h(Ico, { e, sz: 14 }), kindTxt),
              h('span', { className: `ghc-p ghc-p-${toneOf(e)}` }, adv ? `${sevLabel(e.severity, t)} · ${stLabel(e, t)}` : stLabel(e, t)),
              conflicting && h('span', { className: 'ghc-p ghc-p-e' }, t('sConflict')),
              h('span', { className: 'ghc-id ghm-r' }, idOf(e))),
            h('div', { className: 'ghm-t' }, e.title),
            h('dl', { className: 'ghm-g' }, rows.map(([k, v, cls], i) => h(React.Fragment, { key: i }, h('dt', null, k), h('dd', cls ? { className: cls } : null, v)))),
            tags.length > 0 && h('div', { className: 'ghm-tg' }, tags.map(x => h('span', { key: x.k }, x.l))),
            adv && e.packages?.length > 0 && h('div', { className: 'ghm-s' },
              h('div', { className: 'ghm-st' }, t('pkgs')),
              h('ul', { className: 'ghm-pk' }, e.packages.map((p, i) => h('li', { key: `${p.ecosystem}:${p.name || i}` },
                h('span', null, h('span', { className: 'ghm-ec' }, p.ecosystem), ' ', p.name || '—'),
                h('span', { className: 'ghm-mo' }, `${p.vulnerableRange || '*'} → `, h('strong', null, p.patchedVersion || t('noFix')))))),
              e.packagesTotal > e.packages.length && h('div', { className: 'ghm-ec' }, t('morePkg', { n: e.packagesTotal - e.packages.length }))),
            adv && e.descriptionExcerpt && h('div', { className: 'ghm-s' },
              h('div', { className: 'ghm-st' }, t('summary')),
              h('p', { className: 'ghm-ex' }, e.descriptionExcerpt)),
            pr && showChecks && LazyChecksDrawer && h('div', { className: 'ghm-ck' }, h(LazyChecksDrawer, { sessionId: sessionId || '', pr: e, inputActions, t: baseT }))))
      }

      function Row({ e, onOpen, t }) {
        const adv = e.kind === 'advisory', pr = e.kind === 'pr', commit = e.kind === 'commit'
        const conflicting = isPrConflicting(e)
        const dot = (pr && e.state === 'OPEN') || commit ? chkDot(e.checksState) : null
        const fix = adv ? e.packages?.find(p => p.patchedVersion)?.patchedVersion : null
        const meta = adv
          ? [e.cvss?.score != null && `CVSS ${e.cvss.score.toFixed(1)}`, fix ? `→ ${fix}` : (e.state === 'withdrawn' ? t('sWith') : '')]
          : (pr || commit
            ? [(e.additions > 0 || e.deletions > 0) && `+${e.additions} -${e.deletions}`, stLabel(e, t)]
            : [e.commentsCount > 0 && `${e.commentsCount}`, stLabel(e, t)])
        const sec = meta.filter(Boolean).join(' · ')
        const btn = h('button', { type: 'button', className: 'ghc-r', onClick: () => onOpen(e), 'aria-label': `${idOf(e)} ${e.title}` },
          h(Ico, { e, sz: 14 }),
          h('span', { className: 'ghc-m' }, h('span', { className: 'ghc-id' }, shortId(e)), h('span', { className: 'ghc-tt' }, e.title)),
          h('span', { className: 'ghc-rt' },
            adv && h('span', { className: `ghc-p ghc-p-${toneOf(e)}` }, sevLabel(e.severity, t)),
            conflicting && h('span', { className: 'ghc-p ghc-p-e' }, t('sConflict')),
            dot && StateDot ? h(StateDot, { state: dot, size: dot === 'ongoing' ? 11 : 8 }) : null,
            sec && h('span', { className: 'ghc-mt' }, sec)))
        const hoverContent = HoverCard && !isCoarse() ? buildHoverBody(e, t, { mode: 'row', onExpandRight: onOpen }) : null
        if (!hoverContent) return btn
        return h(HoverCard, { grouped: true, surface: 'theme', openDelayMs: 420, style: INLINE_HOVER_STYLE, anchor: btn, content: hoverContent })
      }

      function computeStats(items) {
        let prs = 0, issues = 0, commits = 0, advisories = 0
        let open = 0, merged = 0, closed = 0, conflict = 0
        let topSev = '', topOrd = 0, topSevCnt = 0
        for (const e of items) {
          if (e.kind === 'pr') {
            prs += 1
            if (e.state === 'MERGED') merged += 1
            else if (e.state === 'CLOSED') closed += 1
            else open += 1
            if (isPrConflicting(e)) conflict += 1
          } else if (e.kind === 'issue') {
            issues += 1
            if (e.state === 'CLOSED') closed += 1
            else open += 1
          } else if (e.kind === 'commit') {
            commits += 1
          } else if (e.kind === 'advisory') {
            advisories += 1
            if (e.state !== 'withdrawn') {
              const o = SEV_RANK[e.severity] ?? 0
              if (o > topOrd) { topOrd = o; topSev = e.severity; topSevCnt = 1 } else if (o === topOrd && o > 0) topSevCnt += 1
            }
          }
        }
        return { total: items.length, prs, issues, commits, advisories, open, merged, closed, conflict, topSev, topOrd, topSevCnt }
      }

      function summaryOf(items, t, loc) {
        const st = computeStats(items)
        const kinds = []
        if (st.prs > 0) kinds.push(t(st.prs === 1 ? 'kPr' : 'kPrs', { n: st.prs }))
        if (st.issues > 0) kinds.push(t(st.issues === 1 ? 'kIssue' : 'kIssues', { n: st.issues }))
        if (st.commits > 0) kinds.push(t(st.commits === 1 ? 'kCommit' : 'kCommits', { n: st.commits }))
        if (st.advisories > 0) kinds.push(t(st.advisories === 1 ? 'kAdv' : 'kAdvs', { n: st.advisories }))
        const head = kinds.length > 0 ? t('sumPrefix', { kinds: kinds.join(' · ') }) : t('sumCnt', { n: st.total })
        const details = []
        if (st.open > 0) details.push(t('stOpen', { n: st.open }))
        if (st.merged > 0) details.push(t('stMerged', { n: st.merged }))
        if (st.closed > 0) details.push(t('stClosed', { n: st.closed }))
        if (st.conflict > 0) details.push(t('stConflict', { n: st.conflict }))
        if (st.topSev && st.topOrd >= 2) details.push(t('sumSev', { n: st.topSevCnt, sev: sevLabel(st.topSev, t) }))
        if (!details.length) return head
        const isZh = typeof loc === 'string' && loc.toLowerCase().startsWith('zh')
        return isZh ? `${head}（${details.join(' · ')}）` : `${head} (${details.join(' · ')})`
      }

      function GitHubInlineLink({ sessionId, href, text, children, imageOnly, match, token, defaultAnchor, fallback, isInlineToken }) {
        const loc = useLoc()
        const t = React.useMemo(() => makeT(loc), [loc])
        const [modalOpen, setModalOpen] = React.useState(false)
        const obsRef = React.useRef(null)
        const inlineTok = Boolean(isInlineToken || token)
        const ref = React.useMemo(() => {
          const explicit = match?.data?.ref ?? token?.data?.ref
          if (explicit?.key) return explicit
          const candidate = href || text || ''
          return candidate ? (extractRefsFromText(candidate, 1, store.getAllowedHosts())[0] ?? null) : null
        }, [match?.data?.ref, token?.data?.ref, href, text])
        const ver = React.useSyncExternalStore(store.sub, store.ver, store.ver)
        const e = React.useMemo(() => { void ver; return ref?.key ? store.get(sessionId, ref.key) : null }, [ref, sessionId, ver])
        const st = React.useMemo(() => { void ver; return ref?.key ? store.status(sessionId, ref.key) : 'idle' }, [ref, sessionId, ver])

        React.useEffect(() => {
          if (imageOnly || !ref?.key || e || st === 'miss' || st === 'cooldown' || st === 'off') return
          return store.observe(obsRef.current, sessionId, [ref])
        }, [imageOnly, sessionId, ref, e, st])

        React.useEffect(() => {
          if (!e?.key) return
          return store.markInline(sessionId, e.key)
        }, [sessionId, e?.key])

        const nativeFallback = defaultAnchor ?? fallback ?? (isHttps(href)
          ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, children ?? text)
          : (children ?? text ?? null))

        if (imageOnly || !ref?.key || !store.isHostAllowed(ref.host)) return nativeFallback
        if (!e) {
          if (st === 'miss' || st === 'cooldown' || st === 'off') return nativeFallback
          return h('span', { ref: obsRef, className: 'ghc-il-obs', 'data-ghc-pending': '1' }, nativeFallback)
        }

        const targetUrl = isHttps(href) ? href : (isHttps(e.url) ? e.url : undefined)
        const openDetail = item => {
          const target = item || e
          if (typeof openItemDetail === 'function' && openItemDetail(target, sessionId) !== false) return
          setModalOpen(true)
        }
        const onClick = ev => {
          if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || (typeof ev.button === 'number' && ev.button !== 0)) return
          ev.preventDefault()
          openDetail(e)
        }
        const shortMode = isShortInlineText(text, inlineTok)
        const trimmed = typeof text === 'string' ? text.trim() : ''
        const pillLabel = (!trimmed || /^https?:\/\//i.test(trimmed)) ? shortId(e) : trimmed
        const conflicting = isPrConflicting(e)
        const anchor = shortMode
          ? h('a', {
            href: targetUrl,
            target: targetUrl ? '_blank' : undefined,
            rel: targetUrl ? 'noopener noreferrer' : undefined,
            className: 'ghc-il-pill',
            'data-ghc-inline': 'pill',
            'data-ghc-tone': toneOf(e),
            onClick,
          },
          h(Ico, { e, sz: 12 }),
          h('span', { className: 'ghc-il-lbl' }, pillLabel),
          conflicting && h('span', { className: 'ghc-il-cfl', title: t('conflictDesc'), 'aria-label': t('sConflict') }))
          : h('a', {
            href: targetUrl,
            target: targetUrl ? '_blank' : undefined,
            rel: targetUrl ? 'noopener noreferrer' : undefined,
            className: 'ghc-il-long',
            'data-ghc-inline': 'long',
            'data-ghc-tone': toneOf(e),
            onClick,
          },
          h('span', { className: 'ghc-il-long-ico' }, h(Ico, { e, sz: 13 })),
          children ?? text)

        const hoverContent = HoverCard && !isCoarse()
          ? buildHoverBody(e, t, { mode: 'inline', onExpandRight: openDetail })
          : null
        const rendered = hoverContent
          ? h(HoverCard, { inline: true, grouped: true, surface: 'theme', openDelayMs: 320, style: INLINE_HOVER_STYLE, anchor, content: hoverContent })
          : anchor
        return h(React.Fragment, null, rendered, modalOpen && h(EntityModal, { e, sessionId, onClose: () => setModalOpen(false), t }))
      }

      function GitHubTurnTailCard({ sessionId, turn, useChat }) {
        const loc = useLoc()
        const t = React.useMemo(() => makeT(loc), [loc])
        const turnNum = typeof turn === 'number' ? turn : turn?.turn
        const closed = typeof turn === 'object' && turn?.status === 'closed'
        const listId = React.useId()
        const sentinelRef = React.useRef(null)
        const [exp, setExp] = React.useState(false)
        const [filter, setFilter] = React.useState('all')
        const [active, setActive] = React.useState(null)
        const cache = React.useRef({ k: '', txt: '' })
        const fKey = `${sessionId || ''}:${turnNum ?? ''}`
        if (cache.current.k !== fKey) cache.current = { k: fKey, txt: '' }
        const useReadChat = typeof useChat === 'function' ? useChat : () => ''
        const txt = useReadChat(snap => {
          if (closed && cache.current.txt) return cache.current.txt
          const next = collectTurnText(snap, turnNum)
          if (closed && next) cache.current.txt = next
          return next
        })
        const ver = React.useSyncExternalStore(store.sub, store.ver, store.ver)
        const epoch = store.epoch()
        const refs = React.useMemo(() => { void epoch; return extractRefsFromText(txt, MAX_TURN_REFS, store.getAllowedHosts()) }, [txt, epoch])
        const refsKey = React.useMemo(() => refs.map(r => r.key).join('\n'), [refs])
        const hasIdle = React.useMemo(() => {
          void ver
          return refs.some(r => store.status(sessionId, r.key) === 'idle')
        }, [refs, sessionId, ver])

        React.useEffect(() => {
          if (!refs.length) return
          const idleRefs = refs.filter(r => store.status(sessionId, r.key) === 'idle')
          if (!idleRefs.length) return
          return store.observe(sentinelRef.current, sessionId, idleRefs)
        }, [sessionId, refsKey, epoch, hasIdle])

        const items = React.useMemo(() => { void ver; return refs.map(r => store.get(sessionId, r.key)).filter(Boolean) }, [refs, sessionId, ver])
        const allInlineDeduped = React.useMemo(() => {
          void ver
          return items.length >= 1 && items.length <= 3 && refs.length <= 3 && items.every(e => store.isInlineRendered(sessionId, e.key))
        }, [items, refs.length, sessionId, ver])

        const openDetail = item => {
          if (typeof openItemDetail === 'function' && openItemDetail(item, sessionId) !== false) return
          setActive(item)
        }

        if (allInlineDeduped) return active ? h(EntityModal, { e: active, sessionId, onClose: () => setActive(null), t }) : null
        if (!items.length) {
          const hasIO = typeof globalThis !== 'undefined' && typeof globalThis.IntersectionObserver === 'function'
          const sentinel = hasIdle && hasIO ? h('span', { ref: sentinelRef, className: 'ghc-obs', 'aria-hidden': true }) : null
          if (!sentinel && !active) return null
          return h(React.Fragment, null, sentinel, active && h(EntityModal, { e: active, sessionId, onClose: () => setActive(null), t }))
        }
        if (items.length === 1) {
          return h(React.Fragment, null,
            h('div', { className: 'ghc', 'data-turn-card': '', 'data-single': 'true', 'data-ghp-chat-card': '1' },
              h(HoverCardGroup || React.Fragment, null, h(Row, { e: items[0], onOpen: openDetail, t }))),
            active && h(EntityModal, { e: active, sessionId, onClose: () => setActive(null), t }))
        }

        const stats = computeStats(items)
        const showFilters = items.length >= 4
        const filterTabs = showFilters ? [
          { id: 'all', label: t('fAll'), count: stats.total },
          stats.prs > 0 && { id: 'pr', label: t('fPr'), count: stats.prs },
          stats.issues > 0 && { id: 'issue', label: t('fIssue'), count: stats.issues },
          stats.open > 0 && { id: 'open', label: t('fOpen'), count: stats.open },
          stats.merged > 0 && { id: 'merged', label: t('fMerged'), count: stats.merged },
          stats.conflict > 0 && { id: 'conflict', label: t('fConflict'), count: stats.conflict },
          stats.commits > 0 && { id: 'commit', label: t('fCommit'), count: stats.commits },
          stats.advisories > 0 && { id: 'advisory', label: t('fAdv'), count: stats.advisories },
        ].filter(Boolean) : []
        const activeFilter = filterTabs.some(tab => tab.id === filter) ? filter : 'all'
        const visibleItems = activeFilter === 'all' ? items : items.filter(e => {
          if (activeFilter === 'pr') return e.kind === 'pr'
          if (activeFilter === 'issue') return e.kind === 'issue'
          if (activeFilter === 'open') return (e.kind === 'pr' || e.kind === 'issue') && e.state === 'OPEN'
          if (activeFilter === 'merged') return e.kind === 'pr' && e.state === 'MERGED'
          if (activeFilter === 'conflict') return isPrConflicting(e)
          if (activeFilter === 'commit') return e.kind === 'commit'
          if (activeFilter === 'advisory') return e.kind === 'advisory'
          return true
        })
        const bad = stats.conflict > 0 || items.some(e => e.kind === 'advisory' && e.state !== 'withdrawn' && (e.severity === 'critical' || e.severity === 'high'))
        return h(React.Fragment, null,
          h('div', { className: 'ghc', 'data-turn-card': '', 'data-expanded': exp || undefined, 'data-total': items.length, 'data-ghp-chat-card': '1' },
            h('button', { type: 'button', className: 'ghc-h', 'aria-expanded': exp, 'aria-controls': listId, 'aria-label': t(exp ? 'collapse' : 'expand'), onClick: () => setExp(v => !v) },
              h('span', { className: 'ghc-m' },
                h('span', { className: `ghc-i ${bad ? 'ghc-t-e' : 'ghc-t-m'}`, 'aria-hidden': true },
                  bad && IconWarningTriangleOutlineRegular ? h(IconWarningTriangleOutlineRegular, { size: 14 }) : (IconLinkOutlineRegular ? h(IconLinkOutlineRegular, { size: 14 }) : '#')),
                h('span', { className: 'ghc-tt' }, summaryOf(items, t, loc))),
              h('span', { className: 'ghc-cv', 'data-open': exp ? 'true' : 'false', 'aria-hidden': true }, IconChevronDownOutlineRegular ? h(IconChevronDownOutlineRegular, { size: 14 }) : '▾')),
            exp && showFilters && filterTabs.length > 1 && h('div', { className: 'ghc-flt', role: 'group', 'aria-label': t('filterLabel') },
              filterTabs.map(tab => h('button', {
                key: tab.id,
                type: 'button',
                className: `ghc-flt-b${activeFilter === tab.id ? ' ghc-flt-on' : ''}${tab.id === 'conflict' ? ' ghc-flt-cfl' : ''}`,
                'aria-pressed': activeFilter === tab.id,
                'data-ghc-filter': tab.id,
                onClick: () => setFilter(tab.id),
              }, tab.label, h('span', { className: 'ghc-flt-n' }, String(tab.count))))),
            exp && h(HoverCardGroup || React.Fragment, null, h('ul', { id: listId, className: 'ghc-l', 'data-ghc-scrollable': showFilters ? 'true' : undefined }, visibleItems.map(e => h('li', { key: e.key }, h(Row, { e, onOpen: openDetail, t })))))),
          active && h(EntityModal, { e: active, sessionId, onClose: () => setActive(null), t }))
      }

      function GitHubUserTextNode({ node, raw, interactive, sessionId }) {
        const loc = useLoc()
        const t = React.useMemo(() => makeT(loc), [loc])
        const [open, setOpen] = React.useState(false)
        const rawText = node?.data?.raw || raw || ''
        const ver = React.useSyncExternalStore(store.sub, store.ver, store.ver)
        const epoch = store.epoch()
        const ref = React.useMemo(() => { void epoch; return node?.data?.ref ?? (rawText ? extractRefsFromText(rawText, 1, store.getAllowedHosts())[0] ?? null : null) }, [node?.data?.ref, rawText, epoch])
        React.useEffect(() => { if (ref?.key && store.status(sessionId, ref.key) === 'idle') store.request(sessionId, [ref]) }, [sessionId, ref, epoch])
        const e = React.useMemo(() => { void ver; return ref?.key ? store.get(sessionId, ref.key) : null }, [ref, sessionId, ver])
        const fb = ref?.kind === 'advisory' ? ref.ghsaId : (ref?.kind === 'commit' ? `${ref.fullName}@${ref.shortSha}` : (ref?.fullName && ref?.number ? `${ref.fullName}#${ref.number}` : (raw || '')))
        const label = e ? (e.kind === 'advisory' ? `${e.ghsaId} · ${sevLabel(e.severity, t)}` : `${shortId(e)} · ${stLabel(e, t)}`) : fb
        const title = e ? `${idOf(e)} — ${e.title}` : (raw || fb)
        const onActivate = interactive === false ? undefined : () => {
          if (e) {
            if (typeof openItemDetail === 'function' && openItemDetail(e, sessionId) !== false) return
            setOpen(true)
          } else if (isHttps(ref?.url)) openExternal(ref.url)
        }
        const chip = ReferenceChip
          ? h(ReferenceChip, { label, title, onActivate })
          : h('button', { type: 'button', className: 'ghc-ch', title, disabled: !onActivate, onClick: onActivate }, label)
        return h(React.Fragment, null, chip, open && e && h(EntityModal, { e, sessionId, onClose: () => setOpen(false), t }))
      }

      return { GitHubTurnTailCard, GitHubInlineLink, GitHubUserTextNode, buildHoverBody, summaryOf, store, dispose: () => store.dispose() }
    }

    return { createChatViews, createStore, extractRefsFromText, collectTurnText, isPrConflicting }
  },
  meta: () => ({
    stylesheets: {
      'client.chat.css': {
        text: () => `.ghc,.ghc-hv,.ghm-b{--g1:var(--dsw-alias-label-primary);--g2:var(--dsw-alias-label-secondary);--g3:var(--dsw-alias-label-tertiary);--ge:var(--dsw-alias-state-error-primary);--gw:var(--dsw-alias-state-warn-primary);--gs:var(--dsw-alias-state-success-primary);--gb:var(--dsw-alias-state-business-primary)}.ghc-il-pill,.ghc-il-long{--g1:var(--dsw-alias-label-primary);--g2:var(--dsw-alias-label-secondary);--g3:var(--dsw-alias-label-tertiary);--ge:var(--dsw-alias-state-error-primary);--gw:var(--dsw-alias-state-warn-primary);--gs:var(--dsw-alias-state-success-primary);--gb:var(--dsw-alias-state-business-primary)}.ghc-obs{display:block;height:0;overflow:hidden;pointer-events:none}.ghc-il-obs{display:inline}.ghc-il-pill{display:inline-flex;align-items:center;gap:3px;max-width:100%;padding:0 6px;margin:0 1px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;corner-shape:round;background:color-mix(in srgb,var(--dsw-alias-card-fill) 88%,transparent);color:var(--g1);font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:.86em;font-weight:500;line-height:1.35;vertical-align:-.08em;text-decoration:none;white-space:nowrap;cursor:pointer;transition:background-color 120ms ease,border-color 120ms ease}.ghc-il-pill:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2))}.ghc-il-pill:focus-visible,.ghc-il-long:focus-visible,.ghc-hv-btn:focus-visible,.ghc-flt-b:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--gb));outline-offset:1px}.ghc-il-lbl{min-width:0;overflow:hidden;text-overflow:ellipsis}.ghc-il-cfl{width:5px;height:5px;border-radius:999px;background:var(--ge);flex:none}.ghc-il-long{display:inline;color:var(--dsw-alias-brand-primary,var(--gb));text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 38%,transparent);text-underline-offset:2px;cursor:pointer}.ghc-il-long:hover{text-decoration-color:currentColor}.ghc-il-long-ico{display:inline-flex;align-items:center;vertical-align:-.14em;margin-right:3px}.ghc{container-type:inline-size;display:flex;flex-direction:column;min-width:0;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-card-fill);color:var(--g1);font:var(--dsw-font-xs-13);overflow:hidden}.ghc-h,.ghc-r{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;min-width:0;min-height:34px;padding:6px 10px;border:0;background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer;overflow:hidden;transition:background-color 120ms ease}.ghc-h{justify-content:space-between}.ghc-h:focus-visible,.ghc-r:focus-visible,.ghc-ch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--gb));outline-offset:-2px}@media (hover:hover){.ghc-h:hover,.ghc-r:hover{background:var(--dsw-alias-interactive-bg-hover)}}.ghc-m{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;overflow:hidden}.ghc-tt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.ghc-id{flex:none;color:var(--g2);font:var(--dsw-font-xxs-12);font-family:var(--ds-font-family-code,ui-monospace,monospace)}.ghc-rt{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto}.ghc-mt{color:var(--g3);font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums;white-space:nowrap}.ghc-i{display:inline-flex;align-items:center;justify-content:center;flex:none;line-height:1}.ghc-t-o{color:var(--gs)}.ghc-t-b{color:var(--gb)}.ghc-t-e{color:var(--ge)}.ghc-t-w{color:var(--gw)}.ghc-t-m{color:var(--g3)}.ghc-p{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;corner-shape:round;font:var(--dsw-font-xxs-12);font-weight:500;line-height:16px;white-space:nowrap}.ghc-p-o{color:var(--gs);background:color-mix(in srgb,var(--gs) 12%,transparent)}.ghc-p-b{color:var(--gb);background:color-mix(in srgb,var(--gb) 12%,transparent)}.ghc-p-e{color:var(--ge);background:color-mix(in srgb,var(--ge) 12%,transparent)}.ghc-p-w{color:var(--gw);background:color-mix(in srgb,var(--gw) 14%,transparent)}.ghc-p-m{color:var(--g2);background:color-mix(in srgb,var(--g3) 14%,transparent)}.ghc-cv{display:inline-flex;flex:none;color:var(--g3);transform:rotate(-90deg);transition:transform 120ms ease}.ghc-cv[data-open=true]{transform:none}.ghc-flt{display:flex;align-items:center;flex-wrap:wrap;gap:4px;padding:6px 10px;border-top:.5px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-card-fill) 60%,transparent)}.ghc-flt-b{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;corner-shape:round;background:0 0;color:var(--g2);font:var(--dsw-font-xxs-12);line-height:16px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease,border-color 120ms ease}.ghc-flt-b:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--g1)}.ghc-flt-on{background:color-mix(in srgb,var(--gb) 14%,transparent);border-color:color-mix(in srgb,var(--gb) 38%,transparent);color:var(--gb);font-weight:500}.ghc-flt-cfl.ghc-flt-on{background:color-mix(in srgb,var(--ge) 14%,transparent);border-color:color-mix(in srgb,var(--ge) 38%,transparent);color:var(--ge)}.ghc-flt-n{opacity:.75;font-variant-numeric:tabular-nums}.ghc-l{list-style:none;margin:0;padding:0;max-height:280px;overflow-y:auto;overscroll-behavior:contain;border-top:.5px solid var(--dsw-alias-border-l1)}.ghc-l>li+li{border-top:.5px solid var(--dsw-alias-border-l1)}.ghc-hv{display:flex;flex-direction:column;gap:6px;width:100%;min-width:0;max-width:100%;font:var(--dsw-font-xs-13);color:var(--g1)}.ghc-hv-inline{--dsh-hover-card-inline-width:348px}.ghc-hv-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}.ghc-hv-idline{display:inline-flex;align-items:center;gap:5px;min-width:0;flex:1 1 auto;overflow:hidden}.ghc-hv-repo{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ghc-hv-acts{display:inline-flex;align-items:center;gap:4px;flex:none}.ghc-hv-btn{display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs,6px);background:var(--dsw-alias-card-fill);color:var(--g2);font:var(--dsw-font-xxs-12);line-height:16px;white-space:nowrap;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}.ghc-hv-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--g1)}.ghc-hv-title{font-size:13px;line-height:18px;font-weight:600;color:var(--g1);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.ghc-hv-badges{display:flex;align-items:center;flex-wrap:wrap;gap:4px}.ghc-hv-sub{flex:none;color:var(--g3);font:var(--dsw-font-xxs-12);white-space:nowrap}.ghc-hv-dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:3px 8px;margin:0;font:var(--dsw-font-xxs-12);line-height:16px}.ghc-hv-dl dt{color:var(--g3);white-space:nowrap}.ghc-hv-dl dd{margin:0;min-width:0;color:var(--g1);overflow-wrap:anywhere}.ghc-hv-mo{font-family:var(--ds-font-family-code,ui-monospace,monospace)}.ghc-hv-tags{display:flex;flex-wrap:wrap;gap:4px;min-width:0}.ghc-hv-tags>span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 6px;border-radius:999px;corner-shape:round;border:.5px solid var(--dsw-alias-border-l2);font:var(--dsw-font-xxs-12);color:var(--g2)}.ghc-he{font:var(--dsw-font-xxs-12);color:var(--g2);line-height:17px;white-space:pre-wrap;overflow-wrap:anywhere}.ghc-ch{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:1px 7px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;corner-shape:round;background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);line-height:18px;vertical-align:middle;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}.ghm-w{width:min(600px,94vw)}.ghm-b{display:flex;flex-direction:column;gap:10px;min-width:0;font:var(--dsw-font-xs-13);color:var(--g1)}.ghm-hd,.ghm-f,.ghm-fg{display:flex;align-items:center;flex-wrap:wrap;gap:6px}.ghm-f{justify-content:space-between;width:100%}.ghm-k,.ghm-in{display:inline-flex;align-items:center;gap:5px;color:var(--g2);font-weight:500}.ghm-r{margin-left:auto}.ghm-t{font-size:15px;line-height:22px;font-weight:600;overflow-wrap:anywhere}.ghm-g{display:grid;grid-template-columns:minmax(72px,auto) 1fr;gap:5px 12px;margin:0;padding:10px 12px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-markdown-code-block)}.ghm-g dt{color:var(--g3);font:var(--dsw-font-xxs-12)}.ghm-g dd{margin:0;min-width:0;overflow-wrap:anywhere;font:var(--dsw-font-xxs-12)}.ghm-mo{font-family:var(--ds-font-family-code,ui-monospace,monospace)}.ghm-a{color:var(--gs)}.ghm-d{color:var(--ge)}.ghm-tg{display:flex;flex-wrap:wrap;gap:5px}.ghm-tg>span{padding:2px 8px;border-radius:999px;corner-shape:round;border:.5px solid var(--dsw-alias-border-l2);font:var(--dsw-font-xxs-12);color:var(--g2)}.ghm-s{display:flex;flex-direction:column;gap:5px}.ghm-st{font:var(--dsw-font-xxs-12);font-weight:600;color:var(--g2)}.ghm-pk{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}.ghm-pk>li{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:5px 8px;border-radius:var(--dsw-radius-xs,6px);background:var(--dsw-alias-markdown-code-block);font:var(--dsw-font-xxs-12)}.ghm-ec{color:var(--g3);font:var(--dsw-font-xxs-12)}.ghm-ex{margin:0;white-space:pre-wrap;line-height:19px;color:var(--g2);overflow-wrap:anywhere}.ghm-ck{border-top:.5px solid var(--dsw-alias-border-l1);padding-top:10px}@container (max-width:460px){.ghc-mt{display:none}.ghc-id{max-width:110px;overflow:hidden;text-overflow:ellipsis}}@media (pointer:coarse){.ghc-h,.ghc-r{min-height:44px}}@media (prefers-reduced-motion:reduce){.ghc-h,.ghc-r,.ghc-cv,.ghc-il-pill,.ghc-hv-btn,.ghc-flt-b{transition:none}}`,
      },
    },
  }),
})
