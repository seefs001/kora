window.__ModuleLoader__.load({
  id: 'dsh-github-panel',
  chunk: 'client.detail.js',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      Button, StateDot,
      IconBranchOutlineRegular, IconCheckCircleOutlineRegular, IconChecklistOutlineRegular,
      IconCopyOutlineRegular, IconFilesDiffOutlineRegular,
      IconLinkOutlineRegular, IconRefreshOutlineRegular, IconRightUpOutlineRegular,
      IconShieldOutlineRegular, IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')

    const DICTS = {
      en: {
        tabTitle: 'GitHub Detail',
        emptyState: 'Select a GitHub pull request, issue, commit, or advisory to view details.',
        loading: 'Loading details…',
        refreshing: 'Refreshing…',
        loadError: 'Failed to load full details',
        retry: 'Retry',
        openGh: 'Open on GitHub',
        copyLink: 'Copy link',
        refresh: 'Refresh',
        secOverview: 'Overview',
        secDiff: 'Diff & Files',
        secReviews: 'Reviews',
        secChecks: 'Checks',
        kPr: 'Pull Request',
        kIssue: 'Issue',
        kCommit: 'Commit',
        kAdv: 'Security Advisory',
        sOpen: 'Open',
        sDraft: 'Draft',
        sMerged: 'Merged',
        sClosed: 'Closed',
        sCommitted: 'Committed',
        sWithdrawn: 'Withdrawn',
        sPublished: 'Published',
        sConflict: 'Conflicts',
        sMergeable: 'Mergeable',
        sUnknown: 'Unknown',
        sevCrit: 'Critical',
        sevHigh: 'High',
        sevMod: 'Moderate',
        sevLow: 'Low',
        revApproved: 'Approved',
        revChanges: 'Changes requested',
        revRequired: 'Review required',
        revCommented: 'Commented',
        revDismissed: 'Dismissed',
        revPending: 'Pending',
        author: 'Author',
        branch: 'Branch',
        mergeable: 'Mergeability',
        review: 'Review',
        changes: 'Changes',
        assignees: 'Assignees',
        labels: 'Labels',
        updated: 'Updated',
        created: 'Created',
        committed: 'Committed',
        published: 'Published',
        cve: 'CVE',
        cvss: 'CVSS',
        epss: 'EPSS',
        packages: 'Affected packages',
        bodyEmpty: 'No description provided.',
        bodyTruncated: 'Description truncated; open on GitHub for full content.',
        commentsHead: 'Recent comments ({n})',
        filesSummary: '{n} files changed',
        filesEmpty: 'No changed files reported.',
        filesNotApplicable: 'File diff is available for pull requests.',
        reviewsEmpty: 'No reviews yet.',
        reviewsUnavailable: 'Reviews unavailable',
        threadsSummary: '{unresolved} unresolved / {total} review threads',
        threadResolved: 'Resolved',
        threadOutdated: 'Outdated',
        checksSummary: '{passed} passed · {failed} failed · {pending} pending ({total} total)',
        checksEmpty: 'No status checks reported.',
        checksUnavailable: 'Checks unavailable',
        viewLog: 'Log',
        hideLog: 'Hide log',
        details: 'Details',
        ckPass: 'Passed',
        ckFail: 'Failed',
        ckPending: 'Pending',
        ckNeutral: 'Neutral',
      },
      zh: {
        tabTitle: 'GitHub 详情',
        emptyState: '在对话中点击 GitHub PR、Issue、Commit 或安全公告以在此查看完整详情。',
        loading: '正在加载详情…',
        refreshing: '正在刷新…',
        loadError: '加载完整详情失败',
        retry: '重试',
        openGh: 'GitHub 打开',
        copyLink: '复制链接',
        refresh: '刷新',
        secOverview: '概览',
        secDiff: 'Diff 文件统计',
        secReviews: 'Reviews',
        secChecks: 'Checks',
        kPr: 'Pull Request',
        kIssue: 'Issue',
        kCommit: 'Commit',
        kAdv: '安全公告',
        sOpen: '开启',
        sDraft: '草稿',
        sMerged: '已合并',
        sClosed: '已关闭',
        sCommitted: '已提交',
        sWithdrawn: '已撤回',
        sPublished: '已发布',
        sConflict: '存在冲突',
        sMergeable: '可合并',
        sUnknown: '未知',
        sevCrit: '严重',
        sevHigh: '高危',
        sevMod: '中危',
        sevLow: '低危',
        revApproved: '已批准',
        revChanges: '需修改',
        revRequired: '待评审',
        revCommented: '已评论',
        revDismissed: '已忽略',
        revPending: '待提交',
        author: '作者',
        branch: '分支',
        mergeable: '合并状态',
        review: '评审',
        changes: '变更',
        assignees: '负责人',
        labels: '标签',
        updated: '更新于',
        created: '创建于',
        committed: '提交于',
        published: '发布于',
        cve: 'CVE',
        cvss: 'CVSS',
        epss: 'EPSS',
        packages: '受影响包',
        bodyEmpty: '暂无正文说明。',
        bodyTruncated: '正文已截断，可在 GitHub 查看完整内容。',
        commentsHead: '近期评论（{n}）',
        filesSummary: '共改动 {n} 个文件',
        filesEmpty: '暂无文件变更统计。',
        filesNotApplicable: '仅 Pull Request 提供 Diff 文件统计。',
        reviewsEmpty: '暂无评审记录。',
        reviewsUnavailable: 'Reviews 加载降级',
        threadsSummary: '{unresolved} 条未解决 / 共 {total} 条评审讨论',
        threadResolved: '已解决',
        threadOutdated: '已过时',
        checksSummary: '{passed} 通过 · {failed} 失败 · {pending} 进行中（共 {total} 项）',
        checksEmpty: '暂无检查项记录。',
        checksUnavailable: 'Checks 加载降级',
        viewLog: '日志',
        hideLog: '收起日志',
        details: '详情',
        ckPass: '通过',
        ckFail: '失败',
        ckPending: '运行中',
        ckNeutral: '中性',
      },
    }

    const fmt = (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (_, k) => (v[k] == null ? '' : String(v[k]))) : String(s))
    const isHttps = u => typeof u === 'string' && /^https:\/\//i.test(u)
    const HEX6 = /^[0-9a-f]{6}$/i

    function splitFullName(entity) {
      let owner = typeof entity?.owner === 'string' ? entity.owner.trim() : ''
      let repo = typeof entity?.repo === 'string' ? entity.repo.trim() : ''
      if ((!owner || !repo) && typeof entity?.fullName === 'string' && entity.fullName.includes('/')) {
        const parts = entity.fullName.split('/')
        if (!owner) owner = (parts[0] || '').trim()
        if (!repo) repo = (parts[1] || '').trim()
      }
      return { owner, repo }
    }

    function isConflicting(e) {
      if (!e || e.kind !== 'pr') return false
      const m = String(e.mergeable || '').toUpperCase()
      const ms = String(e.mergeStateStatus || '').toUpperCase()
      return m === 'CONFLICTING' || ms === 'DIRTY'
    }

    function entityIdentityKey(e) {
      if (!e || typeof e !== 'object') return ''
      if (typeof e.key === 'string' && e.key) return e.key
      const kind = e.kind || ''
      const host = e.host || 'github.com'
      const { owner, repo } = splitFullName(e)
      if (kind === 'advisory') return `adv:${host}/${e.ghsaId || ''}`
      if (kind === 'commit') return `commit:${host}/${owner}/${repo}@${e.sha || e.shortSha || ''}`
      if (e.number) return `${kind || 'item'}:${host}/${owner}/${repo}#${e.number}`
      return e.url || ''
    }

    function formatDetailTabTitle(e, fallback) {
      if (!e || typeof e !== 'object') return fallback || 'GitHub Detail'
      if (e.kind === 'advisory') return e.ghsaId || fallback || 'GHSA'
      const { owner, repo } = splitFullName(e)
      const full = e.fullName || (owner && repo ? `${owner}/${repo}` : '')
      if (e.kind === 'commit') {
        const sha = (e.shortSha || e.sha || '').slice(0, 7)
        return full && sha ? `${full}@${sha}` : (sha || fallback || 'Commit')
      }
      if (e.number) return full ? `${full}#${e.number}` : `#${e.number}`
      return e.title || fallback || 'GitHub Detail'
    }

    function buildItemDetailUrl(entity, sessionId, refresh = false) {
      if (!entity || typeof entity !== 'object') return null
      const kind = typeof entity.kind === 'string' ? entity.kind.toLowerCase() : ''
      const qs = new URLSearchParams()
      if (kind) qs.set('kind', kind)
      if (typeof sessionId === 'string' && sessionId.trim()) qs.set('sessionId', sessionId.trim())
      const host = typeof entity.host === 'string' && entity.host.trim() ? entity.host.trim().toLowerCase() : 'github.com'
      const { owner, repo } = splitFullName(entity)

      if (kind === 'advisory') {
        const ghsaId = typeof entity.ghsaId === 'string' ? entity.ghsaId.trim() : ''
        if (!ghsaId) return null
        qs.set('ghsaId', ghsaId)
        qs.set('host', host)
        if (owner && repo) { qs.set('owner', owner); qs.set('repo', repo) }
      } else if (kind === 'commit') {
        const sha = typeof entity.sha === 'string' && entity.sha.trim() ? entity.sha.trim() : (typeof entity.shortSha === 'string' ? entity.shortSha.trim() : '')
        if (!sha) return null
        qs.set('host', host)
        if (owner && repo) { qs.set('owner', owner); qs.set('repo', repo) }
        qs.set('sha', sha)
      } else {
        const num = Number(entity.number)
        if (!Number.isSafeInteger(num) || num <= 0) return null
        qs.set('host', host)
        if (owner && repo) { qs.set('owner', owner); qs.set('repo', repo) }
        qs.set('number', String(num))
        if (kind === 'pr') qs.set('include', 'reviews,checks')
      }
      if (refresh) qs.set('refresh', '1')
      return `github-panel/item-detail?${qs.toString()}`
    }

    function toneOf(e) {
      if (!e) return 'm'
      if (e.kind === 'advisory') return e.state === 'withdrawn' ? 'm' : (e.severity === 'critical' || e.severity === 'high' ? 'e' : e.severity === 'moderate' ? 'w' : 'i')
      if (e.kind === 'commit') return 'i'
      const st = String(e.state || '').toLowerCase()
      if (st === 'merged') return 'i'
      if (st === 'closed') return 'e'
      if (e.isDraft || st === 'draft') return 'm'
      return 's'
    }

    function stateLabel(e, t) {
      if (!e) return ''
      if (e.kind === 'advisory') return e.state === 'withdrawn' ? t('sWithdrawn') : t('sPublished')
      if (e.kind === 'commit') return t('sCommitted')
      const st = String(e.state || '').toLowerCase()
      if (st === 'merged') return t('sMerged')
      if (st === 'closed') return t('sClosed')
      if (e.isDraft || st === 'draft') return t('sDraft')
      if (st === 'open') return t('sOpen')
      return e.state || t('sUnknown')
    }

    function sevLabel(s, t) {
      const k = String(s || '').toLowerCase()
      return k === 'critical' ? t('sevCrit') : k === 'high' ? t('sevHigh') : k === 'moderate' ? t('sevMod') : k === 'low' ? t('sevLow') : t('sUnknown')
    }

    function reviewLabel(state, t) {
      const up = String(state || '').toUpperCase()
      if (up === 'APPROVED') return { text: t('revApproved'), tone: 's' }
      if (up === 'CHANGES_REQUESTED') return { text: t('revChanges'), tone: 'e' }
      if (up === 'REVIEW_REQUIRED') return { text: t('revRequired'), tone: 'w' }
      if (up === 'COMMENTED') return { text: t('revCommented'), tone: 'm' }
      if (up === 'DISMISSED') return { text: t('revDismissed'), tone: 'm' }
      return { text: up || t('revPending'), tone: 'm' }
    }

    function checkToneAndLabel(conclusion, t) {
      const c = String(conclusion || '').toLowerCase()
      if (c === 'success' || c === 'passed') return { tone: 's', dot: 'success', text: t('ckPass') }
      if (c === 'failure' || c === 'failed' || c === 'timed_out' || c === 'action_required' || c === 'cancelled' || c === 'error') {
        return { tone: 'e', dot: 'error', text: t('ckFail') }
      }
      if (!c || c === 'pending' || c === 'in_progress' || c === 'queued') return { tone: 'w', dot: 'warning', text: t('ckPending') }
      return { tone: 'm', dot: 'muted', text: t('ckNeutral') }
    }

    function changeBadge(changeType) {
      const up = String(changeType || '').toUpperCase()
      if (up === 'ADDED') return { tag: 'A', cls: 'ghd-chg-a' }
      if (up === 'DELETED' || up === 'REMOVED') return { tag: 'D', cls: 'ghd-chg-d' }
      if (up === 'RENAMED' || up === 'COPIED') return { tag: 'R', cls: 'ghd-chg-r' }
      return { tag: 'M', cls: 'ghd-chg-m' }
    }

    function KindIcon({ kind, sz = 14 }) {
      const C = kind === 'advisory'
        ? IconShieldOutlineRegular
        : (kind === 'pr' || kind === 'commit' ? IconBranchOutlineRegular : IconLinkOutlineRegular)
      return C ? h(C, { size: sz, 'aria-hidden': true }) : null
    }

    function createDetailView(deps = {}) {
      const {
        openExternal = () => {},
        copyText = () => {},
        readLocale = () => 'en',
        subscribeLocale = () => () => {},
        formatAgo = s => s || '',
        fetchImpl,
        t: baseT,
      } = deps
      const useLoc = () => React.useSyncExternalStore(subscribeLocale, readLocale, () => 'en')
      const makeT = loc => {
        const d = typeof loc === 'string' && loc.toLowerCase().startsWith('zh') ? DICTS.zh : DICTS.en
        return (k, v) => fmt(d[k] ?? DICTS.en[k] ?? baseT?.(k) ?? k, v)
      }

      function CheckRow({ check, t }) {
        const [logOpen, setLogOpen] = React.useState(false)
        const st = checkToneAndLabel(check.conclusion, t)
        const hasLog = typeof check.logTail === 'string' && check.logTail.trim().length > 0
        return h('li', { className: 'ghd-ck-row' },
          h('div', { className: 'ghd-ck-main' },
            StateDot ? h(StateDot, { tone: st.dot, size: 'sm' }) : h('span', { className: `ghd-dot ghd-dot-${st.tone}` }),
            h('span', { className: 'ghd-ck-name', title: check.name }, check.name || 'check'),
            h('span', { className: `ghd-pill ghd-pill-${st.tone}` }, st.text),
            hasLog && h('button', {
              type: 'button',
              className: 'ghd-mini-btn',
              onClick: () => setLogOpen(v => !v),
            }, t(logOpen ? 'hideLog' : 'viewLog')),
            isHttps(check.detailsUrl) && h('button', {
              type: 'button',
              className: 'ghd-mini-btn',
              onClick: () => openExternal(check.detailsUrl),
            }, t('details')),
          ),
          check.title && h('div', { className: 'ghd-ck-sub' }, check.title),
          logOpen && hasLog && h('pre', { className: 'ghd-log' }, check.logTail),
        )
      }

      function GitHubItemDetailView({ item, sessionId, tabInfo }) {
        const loc = useLoc()
        const t = React.useMemo(() => makeT(loc), [loc])
        const idKey = entityIdentityKey(item)
        const [state, setState] = React.useState({
          key: idKey,
          loading: false,
          refreshing: false,
          payload: null,
          error: null,
        })
        const ctrlRef = React.useRef(null)
        const reqSeqRef = React.useRef(0)

        const load = React.useCallback((refresh = false) => {
          const url = buildItemDetailUrl(item, sessionId, refresh)
          const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null)
          if (!url || !doFetch) return
          if (ctrlRef.current) { try { ctrlRef.current.abort() } catch {} }
          const ctrl = typeof AbortController === 'function' ? new AbortController() : null
          ctrlRef.current = ctrl
          const seq = ++reqSeqRef.current
          setState(prev => ({
            key: idKey,
            loading: !refresh && (prev.key !== idKey || !prev.payload),
            refreshing: Boolean(refresh || (prev.key === idKey && prev.payload)),
            payload: prev.key === idKey ? prev.payload : null,
            error: null,
          }))
          Promise.resolve(doFetch(url, { cache: 'no-store', signal: ctrl?.signal }))
            .then(async res => {
              const json = res ? await res.json().catch(() => null) : null
              if (reqSeqRef.current !== seq) return
              if (!res?.ok || !json?.ok || !json.value) {
                throw new Error(json?.message || `HTTP ${res?.status ?? 0}`)
              }
              setState({ key: idKey, loading: false, refreshing: false, payload: json.value, error: null })
            })
            .catch(err => {
              if (err?.name === 'AbortError' || reqSeqRef.current !== seq) return
              setState(prev => ({
                key: idKey,
                loading: false,
                refreshing: false,
                payload: prev.key === idKey ? prev.payload : null,
                error: err?.message || t('loadError'),
              }))
            })
        }, [item, sessionId, idKey, t])

        React.useEffect(() => {
          if (!idKey) {
            setState({ key: '', loading: false, refreshing: false, payload: null, error: null })
            return
          }
          load(false)
          return () => {
            if (ctrlRef.current) { try { ctrlRef.current.abort() } catch {} ctrlRef.current = null }
          }
        }, [idKey, load])

        React.useEffect(() => {
          const sig = tabInfo?.tab?.signal
          if (!sig || typeof sig.addEventListener !== 'function') return
          const onAbort = () => { if (ctrlRef.current) { try { ctrlRef.current.abort() } catch {} ctrlRef.current = null } }
          sig.addEventListener('abort', onAbort, { once: true })
          return () => sig.removeEventListener?.('abort', onAbort)
        }, [tabInfo?.tab?.signal])

        React.useEffect(() => {
          const bind = tabInfo?.tab?.actions?.bindCommands
          if (typeof bind !== 'function') return
          return bind({ refresh: () => load(true) })
        }, [tabInfo?.tab?.actions, load])

        if (!item) {
          return h('section', { className: 'ghd', 'data-ghd-empty': '1', 'aria-label': t('tabTitle') },
            h('p', { className: 'ghd-empty', role: 'status' }, t('emptyState')),
          )
        }

        const payload = state.key === idKey ? state.payload : null
        const detail = payload?.detail ? { ...item, ...payload.detail, kind: payload.kind || payload.detail.kind || item.kind } : item
        const kind = detail.kind || item.kind || 'issue'
        const isPr = kind === 'pr'
        const isCommit = kind === 'commit'
        const isAdv = kind === 'advisory'
        const conflicting = isConflicting(detail)
        const targetUrl = isHttps(detail.url) ? detail.url : (isHttps(item.url) ? item.url : '')
        const kindLabel = isPr ? t('kPr') : isCommit ? t('kCommit') : isAdv ? t('kAdv') : t('kIssue')
        const revInfo = isPr && detail.reviewDecision ? reviewLabel(detail.reviewDecision, t) : null
        const hasDiffCounts = typeof detail.additions === 'number' || typeof detail.deletions === 'number'
        const files = Array.isArray(detail.files) ? detail.files : []
        const filesTotal = detail.filesCount ?? detail.changedFiles ?? files.length
        const reviewsData = payload?.reviews ?? null
        const reviewsList = Array.isArray(reviewsData?.reviews) ? reviewsData.reviews : []
        const threadsList = Array.isArray(reviewsData?.threads) ? reviewsData.threads : []
        const unresolvedThreads = threadsList.filter(th => !th.isResolved).length
        const reviewsError = payload?.reviewsError || null
        const checksData = payload?.checks ?? null
        const checksSummary = checksData?.summary || detail.checks || null
        const checksList = Array.isArray(checksData?.checks) ? checksData.checks : []
        const checksError = payload?.checksError || null
        const comments = Array.isArray(detail.comments) ? detail.comments : []
        const labels = isAdv
          ? (detail.cwes || []).map(c => ({ key: c.id, name: `${c.id}${c.name ? ` · ${c.name}` : ''}`, color: null }))
          : (detail.labels || []).map(l => (typeof l === 'string' ? { key: l, name: l, color: null } : { key: l.name, name: l.name, color: l.color }))
        const assignees = Array.isArray(detail.assignees) ? detail.assignees : []

        const metaRows = [
          detail.author && [t('author'), `@${detail.author}`],
          isPr && (detail.headRefName || detail.baseRefName) && [t('branch'), `${detail.headRefName || '?'} → ${detail.baseRefName || '?'}`],
          isPr && (detail.mergeable || detail.mergeStateStatus) && [t('mergeable'), conflicting ? t('sConflict') : (String(detail.mergeable || '').toUpperCase() === 'MERGEABLE' ? t('sMergeable') : (detail.mergeStateStatus || detail.mergeable))],
          revInfo && [t('review'), revInfo.text],
          hasDiffCounts && [t('changes'), `+${detail.additions ?? 0} / -${detail.deletions ?? 0}${filesTotal ? ` · ${filesTotal}` : ''}`],
          assignees.length > 0 && [t('assignees'), assignees.map(a => `@${a}`).join(', ')],
          isAdv && detail.cveId && [t('cve'), detail.cveId],
          isAdv && detail.cvss?.score != null && [t('cvss'), `${detail.cvss.score.toFixed(1)}`],
          isAdv && detail.epss && [t('epss'), `${(detail.epss.percentage * 100).toFixed(2)}%`],
          detail.createdAt && [t('created'), formatAgo(detail.createdAt)],
          isCommit && detail.committedAt && [t('committed'), formatAgo(detail.committedAt)],
          !isCommit && detail.updatedAt && [t('updated'), formatAgo(detail.updatedAt)],
          isAdv && detail.publishedAt && [t('published'), formatAgo(detail.publishedAt)],
        ].filter(Boolean)

        const busy = state.loading || state.refreshing

        return h('section', { className: 'ghd', 'data-ghd-kind': kind, 'aria-label': formatDetailTabTitle(detail, t('tabTitle')) },
          h('div', { className: 'ghd-scroll' },
            h('header', { className: 'ghd-hdr' },
              h('div', { className: 'ghd-badges' },
                h('span', { className: 'ghd-kind' }, h(KindIcon, { kind, sz: 14 }), kindLabel),
                h('span', { className: `ghd-pill ghd-pill-${toneOf(detail)}` }, isAdv ? `${sevLabel(detail.severity, t)} · ${stateLabel(detail, t)}` : stateLabel(detail, t)),
                conflicting && h('span', { className: 'ghd-pill ghd-pill-e', 'data-ghd-conflict': '1' }, t('sConflict')),
                h('span', { className: 'ghd-id' }, formatDetailTabTitle(detail, '')),
              ),
              h('h2', { className: 'ghd-title' }, detail.title || formatDetailTabTitle(detail, t('tabTitle'))),
              busy && h('div', { className: 'ghd-status', role: 'status' }, t(state.loading ? 'loading' : 'refreshing')),
              state.error && h('div', { className: 'ghd-err', role: 'alert' },
                IconWarningTriangleOutlineRegular && h(IconWarningTriangleOutlineRegular, { size: 14, 'aria-hidden': true }),
                h('span', null, `${t('loadError')}: ${state.error}`),
                h('button', { type: 'button', className: 'ghd-mini-btn', onClick: () => load(true) }, t('retry')),
              ),
            ),

            h('section', { className: 'ghd-sec', 'data-ghd-section': 'overview' },
              h('h3', { className: 'ghd-sec-h' }, t('secOverview')),
              metaRows.length > 0 && h('dl', { className: 'ghd-dl' }, metaRows.map(([k, v]) =>
                h('div', { key: k, className: 'ghd-dl-row' },
                  h('dt', null, k),
                  h('dd', null, v),
                ),
              )),
              labels.length > 0 && h('div', { className: 'ghd-tags', 'aria-label': t('labels') }, labels.map(lb =>
                h('span', { key: lb.key, className: 'ghd-tag' },
                  lb.color && HEX6.test(lb.color) && h('span', { className: 'ghd-tag-dot', style: { backgroundColor: `#${lb.color}` }, 'aria-hidden': true }),
                  lb.name,
                ),
              )),
              isAdv && Array.isArray(detail.affectedPackages) && detail.affectedPackages.length > 0 && h('div', { className: 'ghd-sub' },
                h('div', { className: 'ghd-sub-h' }, t('packages')),
                h('ul', { className: 'ghd-list' }, detail.affectedPackages.map((p, idx) =>
                  h('li', { key: `${p.ecosystem || ''}:${p.name || idx}`, className: 'ghd-pkg' },
                    h('span', { className: 'ghd-mono' }, `${p.ecosystem ? `${p.ecosystem}/` : ''}${p.name || ''}`),
                    h('span', { className: 'ghd-muted' }, [p.vulnerableRange, p.patchedVersion && `→ ${p.patchedVersion}`].filter(Boolean).join(' ')),
                  ),
                )),
              ),
              detail.body
                ? h('div', { className: 'ghd-body' },
                    h('p', { className: 'ghd-body-txt' }, detail.body),
                    detail.bodyTruncated && h('p', { className: 'ghd-muted' }, t('bodyTruncated')),
                  )
                : (!state.loading && h('p', { className: 'ghd-muted' }, t('bodyEmpty'))),
              comments.length > 0 && h('div', { className: 'ghd-sub' },
                h('div', { className: 'ghd-sub-h' }, t('commentsHead', { n: detail.commentsCount ?? comments.length })),
                h('ul', { className: 'ghd-list' }, comments.slice(-5).map((cm, idx) =>
                  h('li', { key: `${cm.author || 'u'}-${idx}`, className: 'ghd-cm' },
                    h('div', { className: 'ghd-cm-h' },
                      h('span', { className: 'ghd-strong' }, `@${cm.author || 'ghost'}`),
                      cm.createdAt && h('span', { className: 'ghd-muted' }, formatAgo(cm.createdAt)),
                    ),
                    cm.body && h('p', { className: 'ghd-cm-b' }, cm.body),
                  ),
                )),
              ),
            ),

            h('section', { className: 'ghd-sec', 'data-ghd-section': 'diff' },
              h('h3', { className: 'ghd-sec-h' },
                IconFilesDiffOutlineRegular && h(IconFilesDiffOutlineRegular, { size: 14, 'aria-hidden': true }),
                h('span', null, t('secDiff')),
                (isPr || filesTotal > 0) && h('span', { className: 'ghd-sec-meta' },
                  t('filesSummary', { n: filesTotal }),
                  hasDiffCounts && h('span', { className: 'ghd-diff-tot' },
                    h('span', { className: 'ghd-add' }, `+${detail.additions ?? 0}`),
                    ' ',
                    h('span', { className: 'ghd-del' }, `-${detail.deletions ?? 0}`),
                  ),
                ),
              ),
              !isPr && files.length === 0
                ? h('p', { className: 'ghd-muted' }, t('filesNotApplicable'))
                : files.length === 0
                  ? h('p', { className: 'ghd-muted' }, t('filesEmpty'))
                  : h('ul', { className: 'ghd-files' }, files.map(f => {
                      const chg = changeBadge(f.changeType)
                      return h('li', { key: f.path, className: 'ghd-file' },
                        h('span', { className: `ghd-chg ${chg.cls}` }, chg.tag),
                        h('span', { className: 'ghd-file-p', title: f.path }, f.path),
                        h('span', { className: 'ghd-file-stat' },
                          h('span', { className: 'ghd-add' }, `+${f.additions ?? 0}`),
                          h('span', { className: 'ghd-del' }, `-${f.deletions ?? 0}`),
                        ),
                      )
                    })),
            ),

            isPr && h('section', { className: 'ghd-sec', 'data-ghd-section': 'reviews' },
              h('h3', { className: 'ghd-sec-h' },
                IconCheckCircleOutlineRegular && h(IconCheckCircleOutlineRegular, { size: 14, 'aria-hidden': true }),
                h('span', null, t('secReviews')),
                threadsList.length > 0 && h('span', { className: 'ghd-sec-meta' }, t('threadsSummary', { unresolved: unresolvedThreads, total: reviewsData?.threadsTotal ?? threadsList.length })),
              ),
              reviewsError && h('div', { className: 'ghd-warn', role: 'status' },
                IconWarningTriangleOutlineRegular && h(IconWarningTriangleOutlineRegular, { size: 13, 'aria-hidden': true }),
                h('span', null, `${t('reviewsUnavailable')}: ${reviewsError}`),
              ),
              reviewsList.length === 0 && threadsList.length === 0 && !reviewsError && !state.loading && h('p', { className: 'ghd-muted' }, t('reviewsEmpty')),
              reviewsList.length > 0 && h('ul', { className: 'ghd-list' }, reviewsList.map((rv, idx) => {
                const info = reviewLabel(rv.state, t)
                return h('li', { key: `${rv.author || 'r'}-${idx}`, className: 'ghd-rev' },
                  h('div', { className: 'ghd-cm-h' },
                    h('span', { className: 'ghd-strong' }, `@${rv.author || 'ghost'}`),
                    h('span', { className: `ghd-pill ghd-pill-${info.tone}` }, info.text),
                    rv.submittedAt && h('span', { className: 'ghd-muted' }, formatAgo(rv.submittedAt)),
                  ),
                  rv.body && h('p', { className: 'ghd-cm-b' }, rv.body),
                )
              })),
              threadsList.length > 0 && h('ul', { className: 'ghd-list ghd-threads' }, threadsList.slice(0, 12).map((th, idx) => {
                const first = Array.isArray(th.comments) ? th.comments[0] : null
                return h('li', { key: `${th.path || 't'}:${th.line ?? idx}:${idx}`, className: 'ghd-thread' },
                  h('div', { className: 'ghd-cm-h' },
                    h('span', { className: 'ghd-mono' }, `${th.path || ''}${th.line != null ? `:${th.line}` : ''}`),
                    th.isResolved && h('span', { className: 'ghd-pill ghd-pill-s' }, t('threadResolved')),
                    th.isOutdated && h('span', { className: 'ghd-pill ghd-pill-m' }, t('threadOutdated')),
                  ),
                  first && h('p', { className: 'ghd-cm-b' }, `@${first.author || 'ghost'}: ${first.body || ''}`),
                )
              })),
            ),

            isPr && h('section', { className: 'ghd-sec', 'data-ghd-section': 'checks' },
              h('h3', { className: 'ghd-sec-h' },
                IconChecklistOutlineRegular && h(IconChecklistOutlineRegular, { size: 14, 'aria-hidden': true }),
                h('span', null, t('secChecks')),
                checksSummary && h('span', { className: 'ghd-sec-meta' }, t('checksSummary', {
                  passed: checksSummary.passed ?? 0,
                  failed: checksSummary.failed ?? 0,
                  pending: checksSummary.pending ?? 0,
                  total: checksSummary.total ?? checksList.length,
                })),
              ),
              checksError && h('div', { className: 'ghd-warn', role: 'status' },
                IconWarningTriangleOutlineRegular && h(IconWarningTriangleOutlineRegular, { size: 13, 'aria-hidden': true }),
                h('span', null, `${t('checksUnavailable')}: ${checksError}`),
              ),
              checksList.length === 0 && !checksError && !state.loading && h('p', { className: 'ghd-muted' }, t('checksEmpty')),
              checksList.length > 0 && h('ul', { className: 'ghd-list' }, checksList.map((ck, idx) =>
                h(CheckRow, { key: `${ck.id ?? ck.name ?? idx}`, check: ck, t }),
              )),
            ),
          ),

          h('footer', { className: 'ghd-ftr', 'data-ghd-actions': 'footer' },
            h(Button, {
              size: 'sm',
              variant: 'outline',
              disabled: !targetUrl,
              'data-ghd-action': 'open',
              onClick: () => { if (targetUrl) openExternal(targetUrl) },
            }, IconRightUpOutlineRegular ? h(IconRightUpOutlineRegular, { size: 13 }) : null, t('openGh')),
            h(Button, {
              size: 'sm',
              variant: 'outline',
              disabled: !targetUrl,
              'data-ghd-action': 'copy',
              onClick: () => { if (targetUrl) void copyText(targetUrl, baseT) },
            }, IconCopyOutlineRegular ? h(IconCopyOutlineRegular, { size: 13 }) : null, t('copyLink')),
            h(Button, {
              size: 'sm',
              variant: 'ghost',
              disabled: busy,
              'data-ghd-action': 'refresh',
              onClick: () => load(true),
            }, IconRefreshOutlineRegular ? h(IconRefreshOutlineRegular, { size: 13 }) : null, t('refresh')),
          ),
        )
      }

      return { GitHubItemDetailView, buildItemDetailUrl, formatDetailTabTitle }
    }

    return { createDetailView, buildItemDetailUrl, formatDetailTabTitle }
  },
  meta: () => ({
    stylesheets: {
      'client.detail.css': {
        text: () => `.ghd{--g1:var(--dsw-alias-label-primary);--g2:var(--dsw-alias-label-secondary);--g3:var(--dsw-alias-label-tertiary);--ge:var(--dsw-alias-state-error-primary);--gw:var(--dsw-alias-state-warn-primary);--gs:var(--dsw-alias-state-success-primary);--gb:var(--dsw-alias-state-business-primary);display:flex;flex-direction:column;height:100%;min-height:0;color:var(--g1);font:var(--dsw-font-xs-13)}.ghd-scroll{flex:1;min-height:0;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:14px}.ghd-empty{margin:24px 16px;color:var(--g3);font:var(--dsw-font-xs-13)}.ghd-hdr{display:flex;flex-direction:column;gap:8px;padding-bottom:10px;border-bottom:.5px solid var(--dsw-alias-border-l1)}.ghd-badges{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.ghd-kind{display:inline-flex;align-items:center;gap:4px;font:var(--dsw-font-xxs-12);font-weight:600;color:var(--g2)}.ghd-id{margin-left:auto;color:var(--g3);font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums}.ghd-title{margin:0;font:var(--dsw-font-md-15);font-weight:600;line-height:1.35;color:var(--g1);overflow-wrap:anywhere}.ghd-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font:var(--dsw-font-xxs-12);font-weight:500;line-height:18px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--g2)}.ghd-pill-s{color:var(--gs);border-color:color-mix(in srgb,var(--gs) 35%,transparent);background:color-mix(in srgb,var(--gs) 10%,transparent)}.ghd-pill-e{color:var(--ge);border-color:color-mix(in srgb,var(--ge) 35%,transparent);background:color-mix(in srgb,var(--ge) 10%,transparent)}.ghd-pill-w{color:var(--gw);border-color:color-mix(in srgb,var(--gw) 35%,transparent);background:color-mix(in srgb,var(--gw) 10%,transparent)}.ghd-pill-i{color:var(--gb);border-color:color-mix(in srgb,var(--gb) 35%,transparent);background:color-mix(in srgb,var(--gb) 10%,transparent)}.ghd-status{font:var(--dsw-font-xxs-12);color:var(--g3)}.ghd-err,.ghd-warn{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 9px;border-radius:var(--dsw-radius-xs,6px);font:var(--dsw-font-xxs-12)}.ghd-err{color:var(--ge);background:color-mix(in srgb,var(--ge) 10%,transparent);border:.5px solid color-mix(in srgb,var(--ge) 30%,transparent)}.ghd-warn{color:var(--gw);background:color-mix(in srgb,var(--gw) 10%,transparent);border:.5px solid color-mix(in srgb,var(--gw) 30%,transparent)}.ghd-sec{display:flex;flex-direction:column;gap:8px}.ghd-sec-h{margin:0;display:flex;align-items:center;gap:6px;flex-wrap:wrap;font:var(--dsw-font-xxs-12);font-weight:600;color:var(--g2);text-transform:none}.ghd-sec-meta{margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-weight:400;color:var(--g3);font-variant-numeric:tabular-nums}.ghd-dl{margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px 12px;padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1)}.ghd-dl-row{display:flex;flex-direction:column;gap:1px;min-width:0}.ghd-dl-row dt{font:var(--dsw-font-xxs-12);color:var(--g3)}.ghd-dl-row dd{margin:0;font:var(--dsw-font-xxs-12);color:var(--g1);overflow-wrap:anywhere}.ghd-tags{display:flex;flex-wrap:wrap;gap:5px}.ghd-tag{display:inline-flex;align-items:center;gap:5px;padding:1px 7px;border-radius:999px;font:var(--dsw-font-xxs-12);color:var(--g2);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1)}.ghd-tag-dot{width:7px;height:7px;border-radius:50%;flex:none}.ghd-body{padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1)}.ghd-body-txt{margin:0;white-space:pre-wrap;line-height:1.5;color:var(--g2);overflow-wrap:anywhere}.ghd-muted{margin:0;color:var(--g3);font:var(--dsw-font-xxs-12)}.ghd-sub{display:flex;flex-direction:column;gap:6px}.ghd-sub-h{font:var(--dsw-font-xxs-12);font-weight:600;color:var(--g2)}.ghd-list,.ghd-files{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px}.ghd-cm,.ghd-rev,.ghd-thread,.ghd-ck-row,.ghd-pkg{display:flex;flex-direction:column;gap:4px;padding:7px 9px;border-radius:var(--dsw-radius-xs,6px);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1)}.ghd-cm-h{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font:var(--dsw-font-xxs-12)}.ghd-strong{font-weight:600;color:var(--g1)}.ghd-cm-b{margin:0;white-space:pre-wrap;color:var(--g2);font:var(--dsw-font-xxs-12);line-height:1.45;overflow-wrap:anywhere}.ghd-mono{font-family:var(--dsw-font-family-mono,ui-monospace,monospace);font-size:11.5px;color:var(--g1);overflow-wrap:anywhere}.ghd-file{display:flex;align-items:center;gap:6px;padding:5px 8px;border-radius:var(--dsw-radius-xs,6px);background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1);min-width:0}.ghd-file-p{flex:1;min-width:0;font-family:var(--dsw-font-family-mono,ui-monospace,monospace);font-size:11.5px;color:var(--g1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ghd-file-stat{display:inline-flex;gap:5px;flex:none;font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums}.ghd-chg{width:18px;height:18px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;font:var(--dsw-font-xxs-12);font-weight:600;flex:none}.ghd-chg-a{color:var(--gs);background:color-mix(in srgb,var(--gs) 14%,transparent)}.ghd-chg-d{color:var(--ge);background:color-mix(in srgb,var(--ge) 14%,transparent)}.ghd-chg-m{color:var(--gw);background:color-mix(in srgb,var(--gw) 14%,transparent)}.ghd-chg-r{color:var(--gb);background:color-mix(in srgb,var(--gb) 14%,transparent)}.ghd-add{color:var(--gs);font-weight:500}.ghd-del{color:var(--ge);font-weight:500}.ghd-diff-tot{display:inline-flex;gap:4px}.ghd-ck-main{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}.ghd-ck-name{flex:1;min-width:80px;font:var(--dsw-font-xxs-12);font-weight:500;color:var(--g1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ghd-ck-sub{font:var(--dsw-font-xxs-12);color:var(--g3);overflow-wrap:anywhere}.ghd-log{margin:4px 0 0;padding:6px 8px;border-radius:var(--dsw-radius-xs,6px);background:var(--dsw-alias-markdown-code-block);font-family:var(--dsw-font-family-mono,ui-monospace,monospace);font-size:11px;line-height:1.4;max-height:180px;overflow:auto;white-space:pre-wrap;color:var(--g2)}.ghd-mini-btn{border:.5px solid var(--dsw-alias-border-l1);background:transparent;color:var(--g2);border-radius:var(--dsw-radius-xs,6px);padding:1px 6px;font:var(--dsw-font-xxs-12);cursor:pointer}.ghd-mini-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--g1)}.ghd-ftr{flex:none;display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:10px 14px;border-top:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}.ghd-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--g3)}.ghd-dot-s{background:var(--gs)}.ghd-dot-e{background:var(--ge)}.ghd-dot-w{background:var(--gw)}@media (pointer:coarse){.ghd-mini-btn{min-height:32px;padding:4px 8px}}@media (prefers-reduced-motion:reduce){.ghd-mini-btn{transition:none}}`,
      },
    },
  }),
})
