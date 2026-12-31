window.__ModuleLoader__.load({
  id: 'dsh-github-panel',
  chunk: 'client.chat.js',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      Button, HoverCard, HoverCardGroup, Modal, ReferenceChip, StateDot,
      IconChevronDownOutlineRegular, IconCopyOutlineRegular, IconGitBranchOutlineRegular,
      IconGoalOutlineRegular, IconLinkOutlineRegular, IconQuoteOutlineRegular,
      IconRightUpOutlineRegular, IconShieldOutlineRegular, IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')

    const MAX_TURN_REFS = 16
    const MAX_BATCH = 20
    const MAX_ENTRIES = 200
    const MAX_SESSIONS = 12
    const BATCH_MS = 50
    const SEV_RANK = { critical: 4, high: 3, medium: 2, low: 1, unknown: 0 }
    const GHSA_P = 'GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}'
    const TOKEN_RE = new RegExp(`https?://([a-z0-9.-]+)/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/(issues|pull)/([1-9]\\d{0,9})(?![0-9A-Za-z_-])|https?://([a-z0-9.-]+)/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/security/advisories/(${GHSA_P})(?![A-Za-z0-9_-])|https?://([a-z0-9.-]+)/advisories/(${GHSA_P})(?![A-Za-z0-9_-])|(${GHSA_P})(?![A-Za-z0-9_-])|([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/([A-Za-z0-9._-]{1,100})#([1-9]\\d{0,9})(?![0-9A-Za-z_-])`, 'gi')

    const DICTS = {
      en: {
        sumCnt: '{n} GitHub references', sumSev: '{n} {sev}',
        pr: 'Pull Request', issue: 'Issue', adv: 'Security Advisory', radv: 'Repo Advisory',
        sOpen: 'Open', sClosed: 'Closed', sMerged: 'Merged', sDraft: 'Draft',
        sPub: 'Published', sRev: 'Reviewed', sUnrev: 'Unreviewed', sMal: 'Malware', sWith: 'Withdrawn', sTri: 'Triage',
        sevCritical: 'Critical', sevHigh: 'High', sevMedium: 'Medium', sevLow: 'Low', sevUnknown: 'Unknown',
        rApp: 'Approved', rChg: 'Changes requested', rReq: 'Review required',
        cOk: 'Passing', cFail: 'Failing', cPend: 'Pending',
        repo: 'Repo', author: 'Author', branch: 'Branch', changes: 'Changes', comments: 'Comments',
        cvss: 'CVSS', epss: 'EPSS', pkgs: 'Affected packages', noFix: 'No fix', morePkg: '+{n} more',
        summary: 'Summary', open: 'Open on GitHub', copyUrl: 'Copy URL', copyCve: 'Copy CVE', copyGhsa: 'Copy GHSA',
        cite: 'Add to composer', checks: 'CI Checks', hideChecks: 'Hide Checks', close: 'Close',
        updated: 'Updated', published: 'Published', files: '{n} files',
        expand: 'Show GitHub references', collapse: 'Hide GitHub references',
      },
      zh: {
        sumCnt: '{n} 个 GitHub 引用', sumSev: '含 {n} {sev}',
        pr: 'Pull Request', issue: 'Issue', adv: '安全公告', radv: '仓库安全公告',
        sOpen: '开放', sClosed: '已关闭', sMerged: '已合并', sDraft: '草稿',
        sPub: '已发布', sRev: '已审核', sUnrev: '未审核', sMal: '恶意软件', sWith: '已撤回', sTri: '待分诊',
        sevCritical: '严重', sevHigh: '高危', sevMedium: '中危', sevLow: '低危', sevUnknown: '未知',
        rApp: '已批准', rChg: '需修改', rReq: '待审阅',
        cOk: 'CI 通过', cFail: 'CI 失败', cPend: 'CI 运行中',
        repo: '仓库', author: '作者', branch: '分支', changes: '变更', comments: '评论',
        cvss: 'CVSS', epss: 'EPSS', pkgs: '受影响包', noFix: '暂无修复', morePkg: '另有 {n} 个包',
        summary: '摘要', open: '在 GitHub 打开', copyUrl: '复制链接', copyCve: '复制 CVE', copyGhsa: '复制 GHSA',
        cite: '引用到输入框', checks: 'CI 检查', hideChecks: '收起检查', close: '关闭',
        updated: '更新于', published: '发布于', files: '{n} 个文件',
        expand: '展开 GitHub 引用', collapse: '收起 GitHub 引用',
      },
    }

    const fmt = (tpl, vars) => (vars ? String(tpl ?? '').replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : String(tpl ?? ''))
    const isHttps = u => typeof u === 'string' && /^https:\/\//i.test(u)
    const normGhsa = s => `GHSA-${s.slice(5).toLowerCase()}`
    const isCoarse = () => { try { return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)')?.matches) } catch { return false } }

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

    function extractRefsFromText(text, maxRefs = MAX_TURN_REFS) {
      if (typeof text !== 'string' || !text.trim()) return []
      const cleaned = stripFences(text)
      const seen = new Set()
      const out = []
      TOKEN_RE.lastIndex = 0
      for (let m = TOKEN_RE.exec(cleaned); m; m = TOKEN_RE.exec(cleaned)) {
        let ref = null
        if (m[1]) {
          const host = m[1].toLowerCase(), owner = m[2], repo = m[3], kind = m[4].toLowerCase() === 'pull' ? 'pr' : 'issue', number = Number(m[5])
          if (Number.isSafeInteger(number) && number > 0) {
            ref = { key: `item:${host}/${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`, kind, host, owner, repo, fullName: `${owner}/${repo}`, number, url: `https://${host}/${owner}/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}` }
          }
        } else if (m[6]) {
          const host = m[6].toLowerCase(), owner = m[7], repo = m[8], ghsaId = normGhsa(m[9])
          ref = { key: `repo-ghsa:${host}/${owner.toLowerCase()}/${repo.toLowerCase()}/${ghsaId}`, kind: 'advisory', scope: 'repository', host, owner, repo, fullName: `${owner}/${repo}`, ghsaId, url: `https://${host}/${owner}/${repo}/security/advisories/${ghsaId}` }
        } else if (m[10]) {
          const host = m[10].toLowerCase(), ghsaId = normGhsa(m[11])
          ref = { key: `ghsa:${host}/${ghsaId}`, kind: 'advisory', scope: 'global', host, ghsaId, url: `https://${host}/advisories/${ghsaId}` }
        } else if (m[12]) {
          if (m.index > 0 && /[A-Za-z0-9_./:-]/.test(cleaned[m.index - 1])) continue
          const ghsaId = normGhsa(m[12])
          ref = { key: `ghsa:github.com/${ghsaId}`, kind: 'advisory', scope: 'global', host: 'github.com', ghsaId, url: `https://github.com/advisories/${ghsaId}` }
        } else if (m[13]) {
          if (m.index > 0 && /[A-Za-z0-9_./:@-]/.test(cleaned[m.index - 1])) continue
          const owner = m[13], repo = m[14], number = Number(m[15])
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

    function createStore() {
      const sessions = new Map()
      const subs = new Set()
      let ver = 0
      let mode = 'auto'
      let dead = false
      const emit = () => { ver += 1; for (const fn of subs) fn() }

      const touch = sid => {
        const k = sid || '_'
        let b = sessions.get(k)
        if (b) { sessions.delete(k); sessions.set(k, b); return b }
        b = { map: new Map(), q: new Map(), t: null, ctrls: new Set() }
        sessions.set(k, b)
        while (sessions.size > MAX_SESSIONS) {
          const oldK = sessions.keys().next().value
          const old = sessions.get(oldK)
          if (old?.t) clearTimeout(old.t)
          old?.ctrls?.forEach(c => c.abort())
          sessions.delete(oldK)
        }
        return b
      }
      const put = (b, k, v) => {
        if (b.map.has(k)) b.map.delete(k)
        b.map.set(k, v)
        while (b.map.size > MAX_ENTRIES) b.map.delete(b.map.keys().next().value)
      }
      const abortAll = () => {
        for (const b of sessions.values()) {
          if (b.t) { clearTimeout(b.t); b.t = null }
          b.ctrls.forEach(c => c.abort())
          b.ctrls.clear()
        }
      }
      const flush = async (sid, b) => {
        b.t = null
        if (dead || mode === 'off') { b.q.clear(); return }
        if (typeof document !== 'undefined' && document.hidden) return
        const items = [...b.q.values()]
        b.q.clear()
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
            if (res.ok && json?.ok && json.value) {
              if (typeof json.value.mode === 'string') mode = json.value.mode
              const ent = json.value.entities && typeof json.value.entities === 'object' ? json.value.entities : {}
              for (const r of slice) put(b, r.key, ent[r.key] ? { s: 1, e: ent[r.key] } : { s: 0, e: null })
            } else {
              for (const r of slice) put(b, r.key, { s: 0, e: null })
            }
            emit()
          } catch (err) {
            if (err?.name === 'AbortError') {
              for (const r of slice) if (b.map.get(r.key)?.s === 2) b.map.delete(r.key)
            } else {
              for (const r of slice) put(b, r.key, { s: 0, e: null })
              emit()
            }
          } finally {
            b.ctrls.delete(ctrl)
          }
        }
      }
      const request = (sid, refs) => {
        if (dead || mode === 'off' || !Array.isArray(refs) || !refs.length) return
        const k = sid || '_'
        const b = touch(k)
        let added = false
        for (const r of refs) {
          if (!r?.key || b.map.has(r.key)) continue
          put(b, r.key, { s: 2, e: null })
          b.q.set(r.key, r)
          added = true
        }
        if (added && !b.t) b.t = setTimeout(() => { void flush(k, b) }, BATCH_MS)
      }
      const get = (sid, key) => (mode === 'off' ? null : (sessions.get(sid || '_')?.map.get(key)?.e ?? null))
      const clearAll = nextMode => { if (typeof nextMode === 'string') mode = nextMode; abortAll(); sessions.clear(); emit() }
      const onVis = () => { if (typeof document !== 'undefined' && document.hidden) abortAll() }
      const onCfg = e => clearAll(typeof e?.detail?.chatPreviewMode === 'string' ? e.detail.chatPreviewMode : undefined)
      const onRetry = () => clearAll()
      if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVis)
      if (typeof window !== 'undefined') {
        window.addEventListener?.('dsh-github-panel:config-changed', onCfg)
        window.addEventListener?.('dsh-github-panel:auth-retried', onRetry)
      }
      return {
        sub: fn => { subs.add(fn); return () => subs.delete(fn) },
        ver: () => ver,
        request,
        get,
        clearAll,
        dispose() {
          dead = true
          abortAll()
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
      const { openExternal, copyText, insertReference, getInputActions, readLocale, subscribeLocale, formatAgo, LazyChecksDrawer, t: baseT } = deps
      const store = createStore()
      const useLoc = () => React.useSyncExternalStore(subscribeLocale || (() => () => {}), readLocale || (() => 'en'), () => 'en')
      const makeT = loc => {
        const d = typeof loc === 'string' && loc.toLowerCase().startsWith('zh') ? DICTS.zh : DICTS.en
        return (k, v) => fmt(d[k] ?? DICTS.en[k] ?? baseT?.(k) ?? k, v)
      }
      const stLabel = (e, t) => {
        if (e.kind === 'pr') return e.state === 'MERGED' ? t('sMerged') : (e.state === 'CLOSED' ? t('sClosed') : (e.isDraft ? t('sDraft') : t('sOpen')))
        if (e.kind === 'issue') return e.state === 'CLOSED' ? t('sClosed') : t('sOpen')
        const m = { published: 'sPub', reviewed: 'sRev', unreviewed: 'sUnrev', malware: 'sMal', withdrawn: 'sWith', closed: 'sClosed', draft: 'sDraft', triage: 'sTri' }
        return t(m[e.state] || 'sPub')
      }
      const sevLabel = (s, t) => t({ critical: 'sevCritical', high: 'sevHigh', medium: 'sevMedium', low: 'sevLow' }[s] || 'sevUnknown')
      const toneOf = e => {
        if (e.kind === 'advisory') return (e.state === 'withdrawn' || e.state === 'closed') ? 'm' : ((e.severity === 'critical' || e.severity === 'high') ? 'e' : (e.severity === 'medium' ? 'w' : 'm'))
        if (e.kind === 'pr') return e.state === 'MERGED' ? 'b' : ((e.state === 'CLOSED' || e.isDraft) ? 'm' : 'o')
        return e.state === 'OPEN' ? 'o' : 'm'
      }
      const chkDot = s => (s === 'SUCCESS' ? 'done' : ((s === 'FAILURE' || s === 'ERROR') ? 'error' : ((s === 'PENDING' || s === 'EXPECTED') ? 'ongoing' : null)))
      const idOf = e => (e.kind === 'advisory' ? (e.cveId || e.ghsaId) : `${e.fullName}#${e.number}`)
      const shortId = e => (e.kind === 'advisory' ? e.ghsaId : `${e.repo || e.fullName}#${e.number}`)

      function Ico({ e, sz = 14 }) {
        const cls = `ghc-i ghc-t-${toneOf(e)}`
        const C = e.kind === 'advisory'
          ? ((e.severity === 'critical' || e.severity === 'high') ? IconWarningTriangleOutlineRegular : IconShieldOutlineRegular)
          : (e.kind === 'pr' ? IconGitBranchOutlineRegular : IconGoalOutlineRegular)
        return h('span', { className: cls, 'aria-hidden': true }, C ? h(C, { size: sz }) : '#')
      }

      function HoverBody({ e, t }) {
        const adv = e.kind === 'advisory', pr = e.kind === 'pr', pkg = adv ? e.packages?.[0] : null
        const meta = adv
          ? [e.cvss?.score != null && `CVSS ${e.cvss.score.toFixed(1)}`, e.cveId && e.ghsaId, pkg?.name && `${pkg.name}${pkg.patchedVersion ? ` → ${pkg.patchedVersion}` : ''}`]
          : (pr
            ? [e.author && `@${e.author}`, (e.additions > 0 || e.deletions > 0) && `+${e.additions} -${e.deletions}`, e.headRefName]
            : [e.author && `@${e.author}`, e.commentsCount > 0 && `${e.commentsCount} ${t('comments')}`])
        return h('div', { className: 'ghc-hv' },
          h('div', { className: 'ghc-ht' },
            h(Ico, { e, sz: 13 }),
            h('span', { className: 'ghc-id' }, idOf(e)),
            h('span', { className: `ghc-p ghc-p-${toneOf(e)}` }, adv ? sevLabel(e.severity, t) : stLabel(e, t))),
          h('div', { className: 'ghc-h1' }, e.title),
          meta.some(Boolean) && h('div', { className: 'ghc-hm' }, meta.filter(Boolean).map((x, i) => h('span', { key: i }, x))),
          adv && e.descriptionExcerpt && h('div', { className: 'ghc-he' }, e.descriptionExcerpt.slice(0, 220)))
      }

      function EntityModal({ e, sessionId, onClose, t }) {
        const [showChecks, setShowChecks] = React.useState(false)
        React.useEffect(() => { setShowChecks(false) }, [e?.key])
        if (!e) return null
        const pr = e.kind === 'pr', adv = e.kind === 'advisory', okUrl = isHttps(e.url)
        const inputActions = sessionId && getInputActions ? getInputActions(sessionId) : null
        const kindTxt = pr ? t('pr') : (adv ? t(e.scope === 'repository' ? 'radv' : 'adv') : t('issue'))
        const citeTxt = e.url || (adv ? e.ghsaId : `${e.fullName}#${e.number}`)
        const revTxt = { APPROVED: t('rApp'), CHANGES_REQUESTED: t('rChg'), REVIEW_REQUIRED: t('rReq') }[e.reviewDecision] || null
        const dot = pr ? chkDot(e.checksState) : null
        const chkTxt = e.checksState === 'SUCCESS' ? t('cOk') : ((e.checksState === 'FAILURE' || e.checksState === 'ERROR') ? t('cFail') : ((e.checksState === 'PENDING' || e.checksState === 'EXPECTED') ? t('cPend') : null))
        const rows = [
          e.fullName && [t('repo'), e.fullName],
          !adv && e.author && [t('author'), `@${e.author}`],
          pr && (e.headRefName || e.baseRefName) && [t('branch'), `${e.headRefName || '?'} → ${e.baseRefName || '?'}`, 'ghm-mo'],
          pr && [t('changes'), h(React.Fragment, null, h('span', { className: 'ghm-a' }, `+${e.additions}`), ' ', h('span', { className: 'ghm-d' }, `-${e.deletions}`), e.changedFiles > 0 ? ` · ${t('files', { n: e.changedFiles })}` : ''), 'ghm-mo'],
          pr && chkTxt && ['CI', h('span', { className: 'ghm-in' }, dot && StateDot ? h(StateDot, { state: dot, size: 10 }) : null, chkTxt)],
          pr && revTxt && ['Review', revTxt],
          !adv && [t('comments'), String(e.commentsCount ?? 0)],
          adv && ['GHSA', e.ghsaId, 'ghm-mo'],
          adv && e.cveId && ['CVE', e.cveId, 'ghm-mo'],
          adv && e.cvss && (e.cvss.score != null || e.cvss.vector) && [e.cvss.version ? `${t('cvss')} v${e.cvss.version}` : t('cvss'), [e.cvss.score != null ? e.cvss.score.toFixed(1) : '', e.cvss.vector || ''].filter(Boolean).join(' · '), 'ghm-mo'],
          adv && e.epss && [t('epss'), `${(e.epss.percentage * 100).toFixed(2)}% (P${Math.round(e.epss.percentile * 100)})`, 'ghm-mo'],
          e.publishedAt && [t('published'), formatAgo ? formatAgo(e.publishedAt) : e.publishedAt],
          e.updatedAt && [t('updated'), formatAgo ? formatAgo(e.updatedAt) : e.updatedAt],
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
        const adv = e.kind === 'advisory', pr = e.kind === 'pr', dot = pr ? chkDot(e.checksState) : null
        const fix = adv ? e.packages?.find(p => p.patchedVersion)?.patchedVersion : null
        const meta = adv
          ? [e.cvss?.score != null && `CVSS ${e.cvss.score.toFixed(1)}`, fix ? `→ ${fix}` : (e.state === 'withdrawn' ? t('sWith') : '')]
          : (pr ? [(e.additions > 0 || e.deletions > 0) && `+${e.additions} -${e.deletions}`, stLabel(e, t)] : [e.commentsCount > 0 && `${e.commentsCount}`, stLabel(e, t)])
        const sec = meta.filter(Boolean).join(' · ')
        const btn = h('button', { type: 'button', className: 'ghc-r', onClick: () => onOpen(e), 'aria-label': `${idOf(e)} ${e.title}` },
          h(Ico, { e, sz: 14 }),
          h('span', { className: 'ghc-m' }, h('span', { className: 'ghc-id' }, shortId(e)), h('span', { className: 'ghc-tt' }, e.title)),
          h('span', { className: 'ghc-rt' },
            adv && h('span', { className: `ghc-p ghc-p-${toneOf(e)}` }, sevLabel(e.severity, t)),
            dot && StateDot ? h(StateDot, { state: dot, size: 9 }) : null,
            sec && h('span', { className: 'ghc-mt' }, sec)))
        if (!HoverCard || isCoarse()) return btn
        return h(HoverCard, { variant: 'preview', openDelayMs: 420, anchor: btn, content: h(HoverBody, { e, t }) })
      }

      function summaryOf(items, t) {
        const out = [t('sumCnt', { n: items.length })]
        let top = '', ord = 0, cnt = 0
        for (const e of items) {
          if (e.kind !== 'advisory' || e.state === 'withdrawn') continue
          const o = SEV_RANK[e.severity] ?? 0
          if (o > ord) { ord = o; top = e.severity; cnt = 1 } else if (o === ord && o > 0) cnt += 1
        }
        if (top && ord >= 2) out.push(t('sumSev', { n: cnt, sev: sevLabel(top, t) }))
        return out.join(' · ')
      }

      function GitHubTurnTailCard({ sessionId, turn, useChat }) {
        const loc = useLoc()
        const t = React.useMemo(() => makeT(loc), [loc])
        const turnNum = typeof turn === 'number' ? turn : turn?.turn
        const closed = typeof turn === 'object' && turn?.status === 'closed'
        const listId = React.useId()
        const [exp, setExp] = React.useState(false)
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
        const refs = React.useMemo(() => extractRefsFromText(txt, MAX_TURN_REFS), [txt])
        const ver = React.useSyncExternalStore(store.sub, store.ver, store.ver)
        React.useEffect(() => { if (refs.length) store.request(sessionId, refs) }, [sessionId, refs, ver])
        const items = React.useMemo(() => { void ver; return refs.map(r => store.get(sessionId, r.key)).filter(Boolean) }, [refs, sessionId, ver])
        if (!items.length) return active ? h(EntityModal, { e: active, sessionId, onClose: () => setActive(null), t }) : null
        if (items.length === 1) {
          return h(React.Fragment, null,
            h('div', { className: 'ghc', 'data-turn-card': '', 'data-single': 'true', 'data-ghp-chat-card': '1' },
              h(HoverCardGroup || React.Fragment, null, h(Row, { e: items[0], onOpen: setActive, t }))),
            active && h(EntityModal, { e: active, sessionId, onClose: () => setActive(null), t }))
        }
        const bad = items.some(e => e.kind === 'advisory' && e.state !== 'withdrawn' && (e.severity === 'critical' || e.severity === 'high'))
        return h(React.Fragment, null,
          h('div', { className: 'ghc', 'data-turn-card': '', 'data-expanded': exp || undefined, 'data-ghp-chat-card': '1' },
            h('button', { type: 'button', className: 'ghc-h', 'aria-expanded': exp, 'aria-controls': listId, 'aria-label': t(exp ? 'collapse' : 'expand'), onClick: () => setExp(v => !v) },
              h('span', { className: 'ghc-m' },
                h('span', { className: `ghc-i ${bad ? 'ghc-t-e' : 'ghc-t-m'}`, 'aria-hidden': true },
                  bad && IconWarningTriangleOutlineRegular ? h(IconWarningTriangleOutlineRegular, { size: 14 }) : (IconLinkOutlineRegular ? h(IconLinkOutlineRegular, { size: 14 }) : '#')),
                h('span', { className: 'ghc-tt' }, summaryOf(items, t))),
              h('span', { className: 'ghc-cv', 'data-open': exp ? 'true' : 'false', 'aria-hidden': true }, IconChevronDownOutlineRegular ? h(IconChevronDownOutlineRegular, { size: 14 }) : '▾')),
            exp && h(HoverCardGroup || React.Fragment, null, h('ul', { id: listId, className: 'ghc-l' }, items.map(e => h('li', { key: e.key }, h(Row, { e, onOpen: setActive, t })))))),
          active && h(EntityModal, { e: active, sessionId, onClose: () => setActive(null), t }))
      }

      function GitHubUserTextNode({ node, raw, interactive, sessionId }) {
        const loc = useLoc()
        const t = React.useMemo(() => makeT(loc), [loc])
        const [open, setOpen] = React.useState(false)
        const rawText = node?.data?.raw || raw || ''
        const ref = React.useMemo(() => node?.data?.ref ?? (rawText ? extractRefsFromText(rawText, 1)[0] ?? null : null), [node?.data?.ref, rawText])
        const ver = React.useSyncExternalStore(store.sub, store.ver, store.ver)
        React.useEffect(() => { if (ref?.key) store.request(sessionId, [ref]) }, [sessionId, ref, ver])
        const e = React.useMemo(() => { void ver; return ref?.key ? store.get(sessionId, ref.key) : null }, [ref, sessionId, ver])
        const fb = ref?.kind === 'advisory' ? ref.ghsaId : (ref?.fullName && ref?.number ? `${ref.fullName}#${ref.number}` : (raw || ''))
        const label = e ? (e.kind === 'advisory' ? `${e.ghsaId} · ${sevLabel(e.severity, t)}` : `${shortId(e)} · ${stLabel(e, t)}`) : fb
        const title = e ? `${idOf(e)} — ${e.title}` : (raw || fb)
        const onActivate = interactive === false ? undefined : () => { if (e) setOpen(true); else if (isHttps(ref?.url)) openExternal(ref.url) }
        const chip = ReferenceChip
          ? h(ReferenceChip, { label, title, onActivate })
          : h('button', { type: 'button', className: 'ghc-ch', title, disabled: !onActivate, onClick: onActivate }, label)
        return h(React.Fragment, null, chip, open && e && h(EntityModal, { e, sessionId, onClose: () => setOpen(false), t }))
      }

      return { GitHubTurnTailCard, GitHubUserTextNode, store, dispose: () => store.dispose() }
    }

    return { createChatViews, extractRefsFromText, collectTurnText }
  },
  meta: () => ({
    stylesheets: {
      'client.chat.css': {
        text: () => `.ghc{--g1:var(--dsw-alias-label-primary);--g2:var(--dsw-alias-label-secondary);--g3:var(--dsw-alias-label-tertiary);--ge:var(--dsw-alias-state-error-primary);--gw:var(--dsw-alias-state-warn-primary);--gs:var(--dsw-alias-state-success-primary);--gb:var(--dsw-alias-state-business-primary);container-type:inline-size;display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-card-fill);color:var(--g1);font:var(--dsw-font-xs-13);overflow:hidden}.ghc-h,.ghc-r{display:flex;align-items:center;gap:8px;width:100%;min-width:0;min-height:34px;padding:6px 10px;border:0;background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background-color 120ms ease}.ghc-h{justify-content:space-between}.ghc-h:focus-visible,.ghc-r:focus-visible,.ghc-ch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--gb));outline-offset:-2px}@media (hover:hover){.ghc-h:hover,.ghc-r:hover{background:var(--dsw-alias-interactive-bg-hover)}}.ghc-m{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto}.ghc-tt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.ghc-id{flex:none;color:var(--g2);font:var(--dsw-font-xxs-12);font-family:var(--ds-font-family-code,ui-monospace,monospace)}.ghc-rt{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto}.ghc-mt{color:var(--g3);font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums;white-space:nowrap}.ghc-i{display:inline-flex;align-items:center;flex:none}.ghc-t-o{color:var(--gs)}.ghc-t-b{color:var(--gb)}.ghc-t-e{color:var(--ge)}.ghc-t-w{color:var(--gw)}.ghc-t-m{color:var(--g3)}.ghc-p{display:inline-flex;padding:1px 6px;border-radius:999px;corner-shape:round;font:var(--dsw-font-xxs-12);font-weight:500;line-height:16px;white-space:nowrap}.ghc-p-o{color:var(--gs);background:color-mix(in srgb,var(--gs) 12%,transparent)}.ghc-p-b{color:var(--gb);background:color-mix(in srgb,var(--gb) 12%,transparent)}.ghc-p-e{color:var(--ge);background:color-mix(in srgb,var(--ge) 12%,transparent)}.ghc-p-w{color:var(--gw);background:color-mix(in srgb,var(--gw) 14%,transparent)}.ghc-p-m{color:var(--g2);background:color-mix(in srgb,var(--g3) 14%,transparent)}.ghc-cv{display:inline-flex;flex:none;color:var(--g3);transform:rotate(-90deg);transition:transform 120ms ease}.ghc-cv[data-open=true]{transform:none}.ghc-l{list-style:none;margin:0;padding:0;border-top:.5px solid var(--dsw-alias-border-l1)}.ghc-l>li+li{border-top:.5px solid var(--dsw-alias-border-l1)}.ghc-hv{display:flex;flex-direction:column;gap:5px;max-width:330px;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary)}.ghc-ht,.ghc-hm{display:flex;align-items:center;flex-wrap:wrap;gap:6px}.ghc-h1{font-weight:500;line-height:18px}.ghc-hm{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}.ghc-he{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);line-height:17px;white-space:pre-wrap}.ghc-ch{display:inline-flex;align-items:center;padding:1px 7px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;corner-shape:round;background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);cursor:pointer}.ghm-w{width:min(600px,94vw)}.ghm-b{display:flex;flex-direction:column;gap:10px;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary)}.ghm-hd,.ghm-f,.ghm-fg{display:flex;align-items:center;flex-wrap:wrap;gap:6px}.ghm-f{justify-content:space-between;width:100%}.ghm-k,.ghm-in{display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-label-secondary);font-weight:500}.ghm-r{margin-left:auto}.ghm-t{font-size:15px;line-height:22px;font-weight:600;overflow-wrap:anywhere}.ghm-g{display:grid;grid-template-columns:minmax(72px,auto) 1fr;gap:5px 12px;margin:0;padding:10px 12px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-markdown-code-block)}.ghm-g dt{color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12)}.ghm-g dd{margin:0;min-width:0;overflow-wrap:anywhere;font:var(--dsw-font-xxs-12)}.ghm-mo{font-family:var(--ds-font-family-code,ui-monospace,monospace)}.ghm-a{color:var(--dsw-alias-state-success-primary)}.ghm-d{color:var(--dsw-alias-state-error-primary)}.ghm-tg{display:flex;flex-wrap:wrap;gap:5px}.ghm-tg>span{padding:2px 8px;border-radius:999px;corner-shape:round;border:.5px solid var(--dsw-alias-border-l2);font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}.ghm-s{display:flex;flex-direction:column;gap:5px}.ghm-st{font:var(--dsw-font-xxs-12);font-weight:600;color:var(--dsw-alias-label-secondary)}.ghm-pk{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}.ghm-pk>li{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:5px 8px;border-radius:var(--dsw-radius-xs,6px);background:var(--dsw-alias-markdown-code-block);font:var(--dsw-font-xxs-12)}.ghm-ec{color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12)}.ghm-ex{margin:0;white-space:pre-wrap;line-height:19px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}.ghm-ck{border-top:.5px solid var(--dsw-alias-border-l1);padding-top:10px}@container (max-width:460px){.ghc-mt{display:none}.ghc-id{max-width:110px;overflow:hidden;text-overflow:ellipsis}}@media (pointer:coarse){.ghc-h,.ghc-r{min-height:44px}}@media (prefers-reduced-motion:reduce){.ghc-h,.ghc-r,.ghc-cv{transition:none}}`,
      },
    },
  }),
})
