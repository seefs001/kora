window.__ModuleLoader__.load({
  id: 'dsh-github-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      Button, CodeBlock, DisclosureRow, HoverCard, HoverCardGroup, InspectButton, Menu, ReferenceChip, StateDot, Tag, TextShimmer, Tooltip, writeClipboard,
      IconBranchOutlineRegular, IconCheckCircleOutlineRegular, IconChecklistOutlineRegular, IconChevronDownOutlineRegular,
      IconCloseOutlineRegular, IconCopyOutlineRegular, IconEllipsisOutlineRegular,
      IconEyeOffOutlineRegular, IconGoalOutlineRegular, IconLinkOutlineRegular, IconPinOutlineRegular,
      IconPlusOutlineRegular, IconRefreshOutlineRegular, IconRightUpOutlineRegular,
      IconSparkleRegular, IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    async function copyToClipboard(text) {
      if (typeof writeClipboard === 'function') {
        try { return (await writeClipboard(text)) !== false } catch {}
      }
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(text)
          return true
        } catch {}
      }
      if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false
      const active = document.activeElement
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.left = '-9999px'
      try {
        document.body.appendChild(area)
        area.select()
        return Boolean(document.execCommand('copy'))
      } catch {
        return false
      } finally {
        area.remove()
        if (typeof HTMLElement !== 'undefined' && active instanceof HTMLElement) active.focus({ preventScroll: true })
      }
    }
    const GHSA_P = 'GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}'
    const END_P = '(?![0-9A-Za-z_-])'
    const URL_P = `https?://([a-z0-9.-]+)/(?:([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/(?:(?:issues|pull)/([1-9]\\d{0,9})|commit/([0-9a-f]{7,40})|security/advisories/(${GHSA_P}))|advisories/(${GHSA_P}))`
    const BARE_P = `(${GHSA_P})${END_P}|([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/[A-Za-z0-9._-]{1,100}#[1-9]\\d{0,9})${END_P}`
    const GH_URL_RE = new RegExp(`^${URL_P}/?(?:[?#].*)?$`, 'i')
    const GH_INLINE_RE = new RegExp(BARE_P, 'gi')
    const USER_GH_RE = new RegExp(`${URL_P}${END_P}|${BARE_P}`, 'gi')
    const GHSA_PREV = /[A-Za-z0-9_./:-]/
    const XREF_PREV = /[A-Za-z0-9_./:@-]/
    const normHostsSet = list => {
      const s = new Set()
      if (Array.isArray(list)) for (const x of list) { const c = typeof x === 'string' ? x.trim().toLowerCase() : ''; if (c) s.add(c) }
      if (!s.size) s.add('github.com')
      return s
    }
    const textHasAllowedGhRef = (text, hosts) => {
      if (typeof text !== 'string' || !text) return false
      USER_GH_RE.lastIndex = 0
      for (let m = USER_GH_RE.exec(text); m; m = USER_GH_RE.exec(text)) {
        if (m[1] ? hosts.has(m[1].toLowerCase()) : hosts.has('github.com')) return true
      }
      return false
    }
    const isInsideFence = (text, pos) => {
      let fence = null, idx = 0
      while (idx < pos) {
        const nl = text.indexOf('\n', idx), end = nl < 0 ? text.length : nl
        if (end >= pos) break
        const tr = text.slice(idx, end).trimStart()
        if (!fence) { const o = /^(`{3,}|~{3,})/.exec(tr); if (o) fence = { ch: o[1][0], len: o[1].length } }
        else if (new RegExp(`^${fence.ch}{${fence.len},}\\s*$`).test(tr)) fence = null
        idx = end + 1
      }
      return Boolean(fence)
    }
    const turnHasChatGitHubRef = (snap, turnNum, hosts) => {
      const keys = snap?.locations?.getTurn?.(turnNum)
      if (!Array.isArray(keys)) return false
      const hit = s => textHasAllowedGhRef(s, hosts)
      for (const k of keys) {
        const n = snap.nodes?.get?.(k)
        if (!n?.data) continue
        if (n.kind === 'user') {
          const c = n.data.content
          if (hit(c) || (Array.isArray(c) && c.some(p => p?.type === 'text' && hit(p.text)))) return true
        } else if (n.kind === 'assistant-step' && Array.isArray(n.data.blocks) && n.data.blocks.some(b => b?.kind === 'text' && hit(b.text))) return true
      }
      return false
    }
    const NS = 'githubPanel'
    const SECTION_ID = 'github'
    const CHANNEL_NAME = 'dsh-github-panel'
    const REFRESH_THROTTLE_MS = 60_000
    const GH_CLI_URL = 'https://cli.github.com'
    const MAX_SESSIONS = 24
    const MENTION_FOLD_LIMIT = 4
    const PR_FOLD_LIMIT = 3
    const ISSUE_FOLD_LIMIT = 3
    const PROGRESS_SEP = '\u2002·\u2002'
    const DICTS = {
      en: {
        sectionTitle: 'GitHub',
        openOnGitHub: 'Open on GitHub',
        openPrs: 'Open Pull Requests on GitHub',
        openIssues: 'Open Issues on GitHub',
        openReleases: 'Open Releases on GitHub',
        openLatestRelease: 'Latest release ({tag})',
        refresh: 'Refresh GitHub',
        fetchAction: 'Fetch',
        idleTitle: 'GitHub data not loaded',
        idleHint: 'Click Fetch to load pull requests and issues on demand.',
        progressIdle: 'On demand',
        copyUrl: 'Copy URL',
        copyCommand: 'Copy',
        copied: 'Copied to clipboard',
        copyFailed: 'Could not copy to clipboard',
        cite: 'Add to composer',
        cited: 'Added reference to composer',
        citeBusy: 'Composer is busy; try again when editable',
        retry: 'Retry',
        loadFailed: 'Could not load GitHub data',
        signInTitle: 'Sign in to {host}',
        ghUnavailable: 'GitHub CLI (gh) unavailable',
        signedInRetry: 'I\'ve signed in · Retry',
        installGh: 'Install GitHub CLI (cli.github.com)',
        installGhHint: 'GitHub CLI is required to load pull requests and issues.',
        rateLimited: 'GitHub API rate limit reached',
        repoNotFound: 'GitHub repository not found',
        cooldownTitle: '1Password approval paused',
        cooldownHint: 'Background GitHub calls are cooling down after cancellation. Click Retry now to authorize manually.',
        cooldownRetry: 'Retry now',
        progressSignIn: 'Sign in',
        progressUnavailable: 'Unavailable',
        progressRateLimited: 'Rate limited',
        progressCooldown: 'Paused',
        progressError: 'Error',
        progressLinked: '{n} linked',
        progressMentions: '{n} mentioned',
        progressPrs: '{n} PR',
        progressIssues: '{n} Issue',
        private: 'Private',
        archived: 'Archived',
        currentBranch: 'Branch',
        stars: 'Stars',
        forks: 'Forks',
        linked: 'Linked',
        linkItem: 'Link Issue or PR',
        unlinkItem: 'Unlink',
        linkToSession: 'Link to this session',
        linkedToast: 'Linked to this session',
        unlinkedToast: 'Unlinked from this session',
        linkFailed: 'Could not update link',
        mentioned: 'Mentioned in chat',
        pullRequests: 'Pull Requests',
        issues: 'Issues',
        latestRelease: 'Latest release',
        draft: 'Draft',
        open: 'Open',
        closed: 'Closed',
        merged: 'Merged',
        assignees: 'Assignees',
        emptySection: 'No open PRs or issues',
        showMore: 'Show {n} more',
        showLess: 'Show less',
        foldName: '{label} in {group}',
        statusSuccess: 'Passed',
        statusFailure: 'Failed',
        statusRunning: 'Running',
        updated: 'Updated {ago}',
        published: 'Published {ago}',
        justNow: 'just now',
        minutesAgo: '{n}m ago',
        hoursAgo: '{n}h ago',
        daysAgo: '{n}d ago',
        filesChanged: '{n} files',
        moreActions: 'More actions for {name}',
        locateMention: 'Jump to mention in chat',
        locateMentionMulti: 'Jump to mention in chat ({n})',
        locatedMention: 'Jumped to mention {i}/{n}',
        mentionNotFound: 'Could not locate this mention in the loaded chat',
        mentionQuote: '{speaker}: {snippet}',
        mentionCount: '{n} mentions',
        roleUser: 'You',
        roleAssistant: 'Agent',
        hideMention: 'Hide from this session',
        mentionHidden: 'Hidden from this session',
        undo: 'Undo',
        askAgentPr: 'Ask Agent to review',
        askAgentIssue: 'Ask Agent to investigate',
        promptPr: 'Please review PR {ref} ({title}) for key changes, risks, and suggestions:\n{url}',
        promptIssue: 'Please analyze Issue {ref} ({title}) and propose a fix:\n{url}',
        showChecks: 'Show CI checks',
        hideChecks: 'Hide CI checks',
        checksLoading: 'Loading checks…',
        checksFailed: 'Could not load checks',
        cfgHistory: 'GitHub, Git & SSH activity',
        cfgLoading: 'Loading hosts…',
        cfgLoadFailed: 'Could not load saved hosts. Retry before editing.',
        boardUnavailable: 'Task or board unavailable. Check the task and retry.',
        sourceUnavailable: 'Could not return to the original GitHub item.',
        detailTabTitle: 'GitHub Detail',
        toBoardTask: 'Create board task',
        openBoardTask: 'Open {task}',
        boardTaskCreated: 'Created {task}',
        boardTaskFailed: 'Could not create board task',
      },
      zh: {
        sectionTitle: 'GitHub',
        openOnGitHub: '在 GitHub 中打开',
        openPrs: '在 GitHub 中打开 PR 列表',
        openIssues: '在 GitHub 中打开 Issues',
        openReleases: '在 GitHub 中打开 Releases',
        openLatestRelease: '最新发布（{tag}）',
        refresh: '刷新 GitHub 状态',
        fetchAction: '获取',
        idleTitle: '未获取 GitHub 状态',
        idleHint: '按需加载，点击获取后再读取 PR 与 Issue。',
        progressIdle: '按需',
        copyUrl: '复制链接',
        copyCommand: '复制',
        copied: '已复制到剪贴板',
        copyFailed: '复制失败',
        cite: '引用到输入框',
        cited: '已添加到输入框（未发送）',
        citeBusy: '输入框当前不可编辑，请稍后重试',
        retry: '重试',
        loadFailed: '读取 GitHub 数据失败',
        signInTitle: '登录 {host}',
        ghUnavailable: '宿主未安装 GitHub CLI (gh)',
        signedInRetry: '已登录，重试',
        installGh: '安装 GitHub CLI (cli.github.com)',
        installGhHint: '读取 PR 和 Issue 需要 GitHub CLI。',
        rateLimited: '已触发 GitHub API 速率限制',
        repoNotFound: '未找到对应的 GitHub 仓库',
        cooldownTitle: '1Password 授权已暂停（冷却中）',
        cooldownHint: '取消授权后后台调用已进入冷却期，点击下方按钮可立即手动重新授权并刷新。',
        cooldownRetry: '立即手动刷新',
        progressSignIn: '需登录',
        progressUnavailable: '未就绪',
        progressRateLimited: '已限流',
        progressCooldown: '冷却中',
        progressError: '异常',
        progressLinked: '{n} 关联',
        progressMentions: '{n} 提及',
        progressPrs: '{n} PR',
        progressIssues: '{n} Issue',
        private: '私有',
        archived: '已归档',
        currentBranch: '当前分支',
        stars: 'Star',
        forks: 'Fork',
        linked: '已关联',
        linkItem: '关联 Issue / PR',
        unlinkItem: '取消关联',
        linkToSession: '关联到此会话',
        linkedToast: '已关联到此会话',
        unlinkedToast: '已取消关联',
        linkFailed: '更新关联失败',
        mentioned: '对话中提及',
        pullRequests: 'Pull Requests',
        issues: 'Issues',
        latestRelease: '最新发布',
        draft: '草稿',
        open: '打开',
        closed: '已关闭',
        merged: '已合并',
        assignees: '负责人',
        emptySection: '暂无打开的 PR 或 Issue',
        showMore: '显示其余 {n} 项',
        showLess: '收起',
        foldName: '{group}：{label}',
        statusSuccess: '已通过',
        statusFailure: '失败',
        statusRunning: '运行中',
        updated: '更新于 {ago}',
        published: '发布于 {ago}',
        justNow: '刚刚',
        minutesAgo: '{n} 分钟前',
        hoursAgo: '{n} 小时前',
        daysAgo: '{n} 天前',
        filesChanged: '{n} 个文件',
        moreActions: '{name} 的更多操作',
        locateMention: '定位到对话提及处',
        locateMentionMulti: '定位到对话提及处（共 {n} 处）',
        locatedMention: '已定位到第 {i}/{n} 处提及',
        mentionNotFound: '当前已加载的对话中未找到该提及',
        mentionQuote: '{speaker}：{snippet}',
        mentionCount: '提及 {n} 次',
        roleUser: '你',
        roleAssistant: 'Agent',
        hideMention: '从此会话隐藏',
        mentionHidden: '已从此会话隐藏',
        undo: '撤销',
        askAgentPr: '让 Agent 审查',
        askAgentIssue: '让 Agent 排查',
        promptPr: '请帮我审查 PR {ref}（{title}）的关键改动、风险点与改进建议：\n{url}',
        promptIssue: '请帮我分析 Issue {ref}（{title}）的原因并给出修复方案：\n{url}',
        showChecks: '查看 CI 检查',
        hideChecks: '收起 CI 检查',
        checksLoading: '正在读取检查…',
        checksFailed: '读取检查失败',
        cfgHistory: 'GitHub、Git 与 SSH 调用记录',
        cfgLoading: '正在读取主机配置…',
        cfgLoadFailed: '无法读取已保存的主机配置，请重试后再编辑。',
        boardUnavailable: '无法打开任务，请确认任务仍存在且看板已启用。',
        sourceUnavailable: '无法定位原来的 GitHub 条目。',
        detailTabTitle: 'GitHub 详情',
        toBoardTask: '转看板任务',
        openBoardTask: '打开 {task}',
        boardTaskCreated: '已创建 {task}',
        boardTaskFailed: '创建看板任务失败',
      },
    }
    const IconGitHub = ({ size = 16, className }) => h('svg', {
      width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', className, 'aria-hidden': true,
    }, h('path', {
      vectorEffect: 'non-scaling-stroke',
      d: 'M6 14.5v-2.6c-1.3.4-2.3.1-3-1.1-.4-.7-.7-.9-1.2-1.1M10 14.5v-2.7c0-.7-.2-1.2-.6-1.6 2-.2 4.4-.9 4.4-4.1 0-1-.3-1.8-1-2.5.2-.7.2-1.5-.1-2.2-.9 0-2 .5-2.8 1A8 8 0 0 0 6 2.4c-.8-.5-1.9-1-2.8-1-.3.7-.3 1.5-.1 2.2-.7.7-1 1.5-1 2.5 0 3.2 2.4 3.9 4.4 4.1-.4.4-.5 1-.5 1.7',
    }))
    const IconPullRequest = ({ size = 14, merged = false, className }) => h('svg', {
      width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', className, 'aria-hidden': true,
    },
    h('circle', { cx: 4.5, cy: 3.5, r: 1.5 }),
    h('circle', { cx: 4.5, cy: 12.5, r: 1.5 }),
    h('circle', { cx: 11.5, cy: 12.5, r: 1.5 }),
    merged
      ? h('path', { d: 'M4.5 5v6M4.5 5.2c0 2.8 7 2.3 7 5.8' })
      : h('path', { d: 'M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H8M9.5 3 8 4.5 9.5 6' }))
    const IconIssue = ({ size = 14, closed = false, className }) => closed
      ? h(IconCheckCircleOutlineRegular, { size, className })
      : h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', className, 'aria-hidden': true,
      },
      h('circle', { cx: 8, cy: 8, r: 5.75 }),
      h('circle', { cx: 8, cy: 8, r: 1.25, fill: 'currentColor', stroke: 'none' }))
    const IconTag = ({ size = 14, className }) => h('svg', {
      width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1, strokeLinecap: 'round', strokeLinejoin: 'round', className, 'aria-hidden': true,
    },
    h('path', { d: 'M2.75 8.2V3.75a1 1 0 0 1 1-1H8.2l5.05 5.05a1 1 0 0 1 0 1.4l-4.05 4.05a1 1 0 0 1-1.4 0L2.75 8.2z' }),
    h('circle', { cx: 5.75, cy: 5.75, r: 0.9, fill: 'currentColor', stroke: 'none' }))
    function normalizeUrlForMatch(raw) {
      if (typeof raw !== 'string') return ''
      return raw.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase()
    }
    function fmt(template, vars = {}) {
      let out = String(template ?? '')
      for (const [key, value] of Object.entries(vars)) {
        out = out.replaceAll(`{${key}}`, () => String(value))
      }
      return out
    }
    function formatAgo(iso, t) {
      if (!iso) return ''
      const ms = Date.parse(iso)
      if (!Number.isFinite(ms)) return ''
      const tr = typeof t === 'function' ? t : (k => DICTS.en[k] ?? k)
      const diff = Math.max(0, Date.now() - ms)
      const mins = Math.floor(diff / 60_000)
      if (mins < 1) return tr('justNow')
      if (mins < 60) return fmt(tr('minutesAgo'), { n: mins })
      const hours = Math.floor(mins / 60)
      if (hours < 24) return fmt(tr('hoursAgo'), { n: hours })
      const days = Math.floor(hours / 24)
      return fmt(tr('daysAgo'), { n: days })
    }
    function formatCount(n) {
      if (typeof n !== 'number' || !Number.isFinite(n)) return ''
      if (n >= 10_000) return `${(n / 1000).toFixed(0)}k`
      if (n >= 1_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
      return String(n)
    }
    function splitRepoName(fullName) {
      const idx = fullName.indexOf('/')
      if (idx <= 0 || idx === fullName.length - 1) return { owner: '', name: fullName }
      return { owner: fullName.slice(0, idx), name: fullName.slice(idx + 1) }
    }
    function dotStateForCheck(state) {
      const s = String(state || '').toUpperCase()
      if (s === 'SUCCESS') return 'done'
      if (s === 'FAILURE' || s === 'ERROR') return 'error'
      if (s === 'PENDING' || s === 'EXPECTED') return 'ongoing'
      return null
    }
    function prDotState(pr) {
      if (pr.state === 'MERGED') return 'done'
      if (pr.state === 'CLOSED' || pr.isDraft) return 'idle'
      const checkDot = pr.checksState ? dotStateForCheck(pr.checksState) : null
      if (checkDot) return checkDot
      return 'done'
    }
    function prIconClassFor(pr) {
      if (pr.state === 'MERGED') return 'ghp-icon-merged'
      if (pr.state === 'CLOSED') return 'ghp-icon-closed'
      return pr.isDraft ? 'ghp-icon-draft' : 'ghp-icon-open'
    }
    function issueIconClassFor(issue) {
      return issue.state === 'CLOSED' ? 'ghp-icon-closed' : 'ghp-icon-open'
    }
    function labelForCheck(state, t) {
      const s = String(state || '').toUpperCase()
      if (s === 'SUCCESS') return t('statusSuccess')
      if (s === 'FAILURE' || s === 'ERROR') return t('statusFailure')
      if (s === 'PENDING' || s === 'EXPECTED') return t('statusRunning')
      return ''
    }
    function itemStatusInfo(item, t) {
      if (item.kind === 'pr') {
        if (item.state === 'MERGED') return { state: 'done', label: t('merged') }
        if (item.state === 'CLOSED') return { state: 'idle', label: t('closed') }
        if (item.isDraft) return { state: 'idle', label: t('draft') }
        const checkDot = item.checksState ? dotStateForCheck(item.checksState) : null
        if (checkDot) return { state: checkDot, label: labelForCheck(item.checksState, t) }
        return { state: 'done', label: t('open') }
      }
      if (item.state === 'CLOSED') return { state: 'idle', label: t('closed') }
      return { state: 'done', label: t('open') }
    }
    function openExternal(url) {
      if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return
      window.open(url, '_blank', 'noopener,noreferrer')
    }
    const EMPTY_OVERVIEW = Object.freeze({ loading: false, loaded: false, data: null, error: null, fetchedAt: 0 })
    const noopOverviewSubscribe = () => () => {}
    const getEmptyOverview = () => EMPTY_OVERVIEW
    function createStoreRegistry() {
      const stores = new Map()
      let channel = null
      try {
        if (typeof BroadcastChannel === 'function') channel = new BroadcastChannel(CHANNEL_NAME)
      } catch {}
      function ensureStore(sessionId) {
        let store = stores.get(sessionId)
        if (store) return store
        const listeners = new Set()
        let snapshot = { loading: false, loaded: false, data: null, error: null, fetchedAt: 0 }
        let inflight = null
        let lastCwdKey = null
        let gen = 0
        let linkRevision = 0
        let refreshLinksAfterLoad = false
        const emit = () => { for (const fn of listeners) fn() }
        const set = patch => {
          snapshot = { ...snapshot, ...patch }
          emit()
        }
        const broadcastRefresh = (type = 'refresh') => {
          if (channel) {
            try { BroadcastChannel.prototype.postMessage.call(channel, { type, sessionId, linkRevision }) } catch {}
          }
        }
        function refreshLinks(revision) {
          linkRevision = Math.max(linkRevision, revision)
          if (inflight) refreshLinksAfterLoad = true
          else void fetchOverview()
        }
        const postLink = async body => {
          const res = await fetch('github-panel/links', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, ...body }),
          })
          const json = await res.json().catch(() => null)
          if (!res.ok || !json?.ok) throw new Error(json?.message || `HTTP ${res.status}`)
          const value = json.value
          const revision = value.linkRevision
          if (revision >= linkRevision) {
            const prev = snapshot.data ?? { linked: false, mentions: [] }
            const known = new Map((prev.linkedItems ?? []).map(item => [item.refKey.toLowerCase(), item]))
            const linkedItems = value.linkedItems.map(item =>
              item.unresolved ? known.get(item.refKey.toLowerCase()) ?? item : item)
            linkRevision = revision
            set({ loaded: true, data: { ...prev, linkedItems, linkRevision } })
            broadcastRefresh('links')
            refreshLinks(revision)
          }
          return value
        }
        async function fetchOverview(force = false, cwdHint) {
          if (cwdHint !== undefined) lastCwdKey = cwdHint
          if (inflight && !force) return inflight
          const reqGen = ++gen
          refreshLinksAfterLoad = false
          set({ loading: true, error: null })
          const qs = new URLSearchParams({ sessionId })
          if (force) qs.set('refresh', '1')
          const promise = fetch(`github-panel/overview?${qs.toString()}`, { cache: 'no-store' })
            .then(async res => {
              const json = await res.json().catch(() => null)
              if (!res.ok || !json?.ok) throw new Error(json?.message || `HTTP ${res.status}`)
              return json.value
            })
            .then(value => {
              if (reqGen !== gen) return snapshot.data
              const { linksStale, ...data } = value
              if (linksStale || data.linkRevision < linkRevision) {
                data.linkedItems = snapshot.data?.linkedItems ?? []
                if (linksStale) refreshLinksAfterLoad = true
              }
              linkRevision = Math.max(linkRevision, data.linkRevision)
              data.linkRevision = linkRevision
              set({ loading: false, loaded: true, data, error: null, fetchedAt: Date.now() })
              if (force) broadcastRefresh()
              return data
            })
            .catch(err => {
              if (reqGen !== gen) return null
              set({ loading: false, loaded: true, error: err instanceof Error ? err.message : String(err) })
              return null
            })
            .finally(() => {
              if (inflight !== promise) return
              inflight = null
              if (refreshLinksAfterLoad) void fetchOverview()
            })
          inflight = promise
          return promise
        }
        store = {
          subscribe: fn => {
            listeners.add(fn)
            return () => listeners.delete(fn)
          },
          getSnapshot: () => snapshot,
          ensure(cwdHint) {
            const cwdChanged = cwdHint !== undefined && lastCwdKey !== null && lastCwdKey !== cwdHint
            if (!snapshot.loaded || cwdChanged) {
              void fetchOverview(cwdChanged, cwdHint)
            } else {
              lastCwdKey = cwdHint ?? lastCwdKey
            }
          },
          refresh(force = true) {
            return fetchOverview(force, lastCwdKey ?? undefined)
          },
          maybeRefreshStale() {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            if (!snapshot.loaded || snapshot.loading) return
            const authState = snapshot.data?.authState
            const recovering = Boolean(snapshot.error) || (Boolean(authState) && authState !== 'ready' && authState !== 'rate-limited')
            if (recovering || Date.now() - snapshot.fetchedAt >= REFRESH_THROTTLE_MS) {
              void fetchOverview(recovering, lastCwdKey ?? undefined)
            }
          },
          refreshLinks,
          addLink: payload => postLink({ action: 'add', ...payload }),
          removeLink: key => postLink({ action: 'remove', key }),
        }
        stores.set(sessionId, store)
        while (stores.size > MAX_SESSIONS) {
          const oldest = stores.keys().next().value
          if (oldest === undefined || oldest === sessionId) break
          stores.delete(oldest)
        }
        return store
      }
      const onChannelMessage = event => {
        const msg = event?.data
        const store = stores.get(msg?.sessionId)
        if (msg?.type === 'links' && Number.isSafeInteger(msg.linkRevision)) store?.refreshLinks(msg.linkRevision)
        if (msg?.type === 'refresh') void store?.refresh(false)
      }
      channel?.addEventListener('message', onChannelMessage)
      return {
        ensureStore,
        refreshSession(sessionId) {
          const direct = sessionId ? stores.get(sessionId) : null
          if (direct) {
            void direct.refresh(true)
            return true
          }
          for (const store of stores.values()) {
            if (store.getSnapshot().data?.authState === 'cooldown') {
              void store.refresh(true)
              return true
            }
          }
          return false
        },
        dispose() {
          try {
            channel?.removeEventListener('message', onChannelMessage)
            channel?.close()
          } catch {}
          stores.clear()
        },
      }
    }
    const DEFER_ENSURE_MS = 350
    function useOverview(registry, sessionId, cwdHint, activityKey, passive = false) {
      const store = React.useMemo(
        () => (sessionId ? registry.ensureStore(sessionId) : null),
        [registry, sessionId],
      )
      const snap = React.useSyncExternalStore(
        store ? store.subscribe : noopOverviewSubscribe,
        store ? store.getSnapshot : getEmptyOverview,
        getEmptyOverview,
      )
      React.useEffect(() => {
        if (!store || passive) return undefined
        let timer = null
        const kick = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          store.ensure(cwdHint)
        }
        if (store.getSnapshot().loaded) {
          kick()
        } else {
          timer = setTimeout(kick, DEFER_ENSURE_MS)
        }
        return () => {
          if (timer !== null) clearTimeout(timer)
        }
      }, [store, cwdHint, passive])
      void activityKey
      return { snap, store }
    }
    function useActivityKey(useConversation, useSession) {
      const useReadConversation = typeof useConversation === 'function' ? useConversation : () => 0
      const nodeCount = useReadConversation(conv => {
        const view = conv?.views?.get?.('chat')
        return Array.isArray(view?.nodes) ? view.nodes.length : 0
      })
      const useReadSession = typeof useSession === 'function' ? useSession : () => false
      const running = Boolean(useReadSession(s => s?.running))
      return `${nodeCount}:${running ? 1 : 0}`
    }
    function RowMenu({ label, entries, open, onOpenChange }) {
      const items = entries.map(entry => entry.separator ? { type: 'separator', id: entry.id } : entry.item)
      const onSelect = id => {
        onOpenChange(false)
        const found = entries.find(entry => !entry.separator && entry.item.id === id)
        found?.run?.()
      }
      return h(Menu, {
        open,
        onClose: () => onOpenChange(false),
        portal: true,
        align: 'end',
        anchor: h('button', {
          type: 'button',
          className: 'ghp-icon-btn',
          'aria-label': label,
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          onClick: event => {
            event.stopPropagation()
            onOpenChange(!open)
          },
        }, h(IconEllipsisOutlineRegular, { size: 14 })),
        items,
        onSelect,
      })
    }
    function PanelRow({
      icon, content, detail, detailClass, meta, actions, menuLabel, menuEntries,
      onClick, hoverContent, busy = false, rowVariant = '',
    }) {
      const [menuOpen, setMenuOpen] = React.useState(false)
      const [onTrailing, setOnTrailing] = React.useState(false)
      const hasInlineActions = Boolean(actions)
      const hasMenu = Array.isArray(menuEntries) && menuEntries.length > 0
      const rowEl = h('div', {
        'data-session-panel-row': '',
        'data-ghp-row': rowVariant || '',
        'data-menu-open': menuOpen ? 'true' : undefined,
        'data-busy': busy ? 'true' : undefined,
      },
      h(onClick ? 'button' : 'div', {
        ...(onClick ? { type: 'button', onClick } : {}),
        'data-row-part': 'body',
      },
      h('span', { 'data-row-part': 'icon', 'aria-hidden': true }, icon),
      detail
        ? h('span', { 'data-row-part': 'lines' },
          h('span', { 'data-row-part': 'content' }, content),
          h('span', { 'data-row-part': 'detail', className: detailClass }, detail))
        : h('span', { 'data-row-part': 'content' }, content)),
      (meta || hasInlineActions) && h('span', {
        'data-row-part': 'trailing',
        className: 'ghp-trailing',
        onPointerEnter: () => setOnTrailing(true),
        onPointerLeave: () => setOnTrailing(false),
      },
      meta && h('span', { className: 'ghp-meta' }, meta),
      hasInlineActions && h('span', { className: 'ghp-actions' }, actions)),
      hasMenu && h('span', {
        'data-row-part': 'menu',
        className: 'ghp-menu',
        onPointerEnter: () => setOnTrailing(true),
        onPointerLeave: () => setOnTrailing(false),
      }, h(RowMenu, {
        label: menuLabel,
        entries: menuEntries,
        open: menuOpen,
        onOpenChange: setMenuOpen,
      })))
      if (!hoverContent) return rowEl
      return h(HoverCard, {
        grouped: true,
        side: 'start',
        gap: 16,
        surface: 'theme',
        disabled: menuOpen || onTrailing,
        anchor: rowEl,
        content: hoverContent,
      })
    }
    const mi = (id, label, Icon, run) => ({ item: { id, label, icon: h(Icon, { size: 14 }) }, run })
    const mSep = id => ({ separator: true, id })
    function TipIconBtn({ label, icon, onClick, className = 'ghp-icon-btn', disabled, expanded, stop = true }) {
      return h(Tooltip, { label, side: 'bottom', align: 'end', delayMs: 500, portal: true },
        h('button', {
          type: 'button',
          className,
          'aria-label': label,
          'aria-expanded': expanded,
          disabled,
          onClick: event => {
            if (stop) event.stopPropagation()
            onClick(event)
          },
        }, icon))
    }
    function itemIconEl(item) {
      return item.kind === 'pr'
        ? h(IconPullRequest, { size: 14, merged: item.state === 'MERGED', className: prIconClassFor(item) })
        : h(IconIssue, { size: 14, closed: item.state === 'CLOSED', className: issueIconClassFor(item) })
    }
    function GroupHeader({ title, count, open, onToggle, externalLabel, onExternal, action }) {
      return h('div', { className: 'ghp-subhead' },
        h('button', {
          type: 'button',
          className: 'ghp-subhead-toggle',
          'aria-expanded': open,
          onClick: onToggle,
        },
        h('span', { className: 'ghp-subhead-chev', 'data-open': open ? 'true' : undefined, 'aria-hidden': true },
          h(IconChevronDownOutlineRegular, { size: 12 })),
        h('span', { className: 'ghp-subhead-label', title }, title),
        count !== undefined && count !== null && h('span', { className: 'ghp-subhead-count' }, `· ${count}`)),
        action,
        onExternal && h(TipIconBtn, {
          label: externalLabel,
          className: 'ghp-subhead-link',
          icon: h(IconRightUpOutlineRegular, { size: 12 }),
          stop: false,
          onClick: onExternal,
        }))
    }
    function itemRefKey(item, remote, fullName) {
      if (item?.refKey) return item.refKey
      const host = item?.host || remote?.host || 'github.com'
      const repo = item?.fullName || fullName || ''
      return `item:${host}/${repo}#${item?.number}`
    }
    function toRefPayload(item, kind, remote, fullName) {
      const host = item.host || remote?.host || 'github.com'
      const repoFull = item.fullName || fullName || ''
      const split = splitRepoName(repoFull)
      const owner = item.owner || remote?.owner || split.owner
      const repo = item.repo || remote?.repo || split.name
      return {
        ref: {
          host,
          owner,
          repo,
          number: item.number,
          kindHint: kind === 'pr' || kind === 'issue' ? kind : (item.kind === 'pr' || item.kind === 'issue' ? item.kind : 'auto'),
        },
      }
    }
    function mentionKeyOf(item) {
      return `${item.kind}:${item.fullName}:${item.number}`
    }
    const HIDDEN_MAP_KEY = 'dsh-github-panel:hidden-by-session.v1'
    const MAX_HIDDEN_SESSIONS = 64
    const prefStore = () => globalThis.__DSH_CLIENT_PREFS_API__ ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    function readHiddenMap() {
      try {
        const parsed = JSON.parse(prefStore()?.getItem(HIDDEN_MAP_KEY) ?? '{}')
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch {
        return {}
      }
    }
    function writeHiddenMap(map) {
      try {
        const keys = Object.keys(map)
        if (keys.length === 0) {
          prefStore()?.removeItem(HIDDEN_MAP_KEY)
          return
        }
        const trimmed = keys.length > MAX_HIDDEN_SESSIONS
          ? Object.fromEntries(keys.slice(-MAX_HIDDEN_SESSIONS).map(k => [k, map[k]]))
          : map
        prefStore()?.setItem(HIDDEN_MAP_KEY, JSON.stringify(trimmed))
      } catch {}
    }
    function readHiddenMentions(sessionId) {
      if (!sessionId) return new Set()
      const map = readHiddenMap()
      const entry = map[sessionId]
      if (Array.isArray(entry)) {
        return new Set(entry.filter(v => typeof v === 'string'))
      }
      try {
        const legacyKey = `dsh-github-panel:hidden:${sessionId}`
        const legacyRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(legacyKey) : null
        if (!legacyRaw) return new Set()
        const parsed = JSON.parse(legacyRaw)
        const list = Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string').slice(-64) : []
        if (list.length > 0) {
          map[sessionId] = list
          writeHiddenMap(map)
        }
        localStorage.removeItem(legacyKey)
        return new Set(list)
      } catch {
        return new Set()
      }
    }
    function writeHiddenMentions(sessionId, set) {
      if (!sessionId) return
      const map = readHiddenMap()
      const list = [...set].slice(-64)
      delete map[sessionId]
      if (list.length > 0) map[sessionId] = list
      writeHiddenMap(map)
    }
    function citeTextForMention(item) {
      if (item.kind === 'pr') return `PR ${item.fullName}#${item.number}: ${item.title} (${item.url})`
      return `Issue ${item.fullName}#${item.number}: ${item.title} (${item.url})`
    }
    function agentPromptFor(kind, item, defaultFullName, t) {
      if (!item?.url) return null
      const repoRef = item.fullName || defaultFullName || ''
      if (kind === 'pr') {
        return {
          label: t('askAgentPr'),
          text: fmt(t('promptPr'), { ref: `${repoRef}#${item.number}`, title: item.title, url: item.url }),
        }
      }
      return {
        label: t('askAgentIssue'),
        text: fmt(t('promptIssue'), { ref: `${repoRef}#${item.number}`, title: item.title, url: item.url }),
      }
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        for (const [lang, dict] of Object.entries(DICTS)) {
          ctx.effect(() => ctx.locale.register(NS, lang, dict), `github-panel: ${lang}`)
        }
        const translate = ctx.locale.bind(NS)
        const registry = createStoreRegistry()
        const inputActionsMap = new Map()
        const getInputActions = sid => (sid ? inputActionsMap.get(sid) ?? null : null)
        let actionsApi = null
        let actionsPromise = null
        let pickerSessionId = null
        const pickerSubs = new Set()
        const subscribePicker = fn => { pickerSubs.add(fn); return () => pickerSubs.delete(fn) }
        const setPickerSession = next => {
          if (pickerSessionId === next) return
          pickerSessionId = next
          for (const fn of pickerSubs) fn()
        }
        ctx.effect(() => () => {
          pickerSessionId = null
          pickerSubs.clear()
          registry.dispose()
          actionsApi?.clearHighlight?.()
        }, 'github-panel: store registry')
        const notify = (text, ok = true) => {
          try { ctx.get('contextMenus')?.notify?.(text, ok) } catch {}
        }
        const getTaskBoardBridge = () => {
          const host = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null)
          const b = host?.[Symbol.for('dsh-plugins.task-board-bridge.v1')]
          return b && b.version === 1 && typeof b.operate === 'function' ? b : null
        }
        const findBoardTaskForUrl = url => {
          const target = normalizeUrlForMatch(url)
          if (!target) return null
          const st = getTaskBoardBridge()?.getSnapshot?.()?.state
          if (!st || !Array.isArray(st.tasks)) return null
          const projById = new Map((st.projects ?? []).map(p => [p.id, p]))
          for (const tk of st.tasks) {
            if (!Array.isArray(tk?.links)) continue
            if (tk.links.some(l => l && l.kind === 'github' && normalizeUrlForMatch(l.ref) === target)) {
              const proj = projById.get(tk.projectId)
              return { id: tk.id, ident: `${proj?.key ?? 'TASK'}-${tk.number}`, title: tk.title }
            }
          }
          return null
        }
        const taskName = task => [task.ident, task.title].filter(Boolean).join(' · ')
        let pendingSource = null
        const sourceListeners = new Set()
        const returnToGitHub = entry => {
          const source = entry?.target
          const workspace = ctx.get('uiWorkspace')
          if (!source?.sessionId || !source.focus || !workspace?.openSession) {
            notify(translate('sourceUnavailable'), false)
            return false
          }
          pendingSource = source
          const fail = () => {
            if (pendingSource === source) pendingSource = null
            notify(translate('sourceUnavailable'), false)
          }
          try {
            const opened = workspace.openSession(source.sessionId)
            Promise.resolve(opened).then(result => {
              if (result === false) return fail()
              ctx.get('layout')?.openRightbar?.(false, false)
              for (const restore of sourceListeners) restore()
            }).catch(fail)
            return true
          } catch {
            fail()
            return false
          }
        }
        const panelNav = () => ({
          navigate(panelId, params = null) {
            const layout = ctx.get('layout')
            if (typeof layout?.navigatePanel !== 'function') return { handled: false }
            void layout.navigatePanel(panelId, params && typeof params === 'object' ? { params } : undefined)
            return { handled: true }
          },
        })
        ctx.inject?.(['layout'], scope => {
          if (typeof scope.layout?.registerPanelNavigator !== 'function') return
          scope.effect(() => scope.layout.registerPanelNavigator('github-panel', target => {
            const ok = returnToGitHub({ target: target?.params ?? null })
            return { handled: Boolean(ok) }
          }), 'github-panel: task return')
        })
        const initActions = mod => {
          if (!actionsApi && typeof mod?.createActions === 'function') {
            actionsApi = mod.createActions({
              ctx,
              fmt,
              notify,
              normalizeUrlForMatch,
              getTaskBoardBridge,
              findBoardTaskForUrl,
              taskName,
              panelNav,
            })
          }
          return actionsApi
        }
        const loadActions = () => {
          if (actionsApi) return Promise.resolve(actionsApi)
          if (typeof require.syncChunk === 'function') {
            try {
              const built = initActions(require.syncChunk('./client.actions.js'))
              if (built) return Promise.resolve(built)
            } catch {}
          }
          if (!actionsPromise && typeof require.async === 'function') {
            actionsPromise = require.async('./client.actions.js').then(mod => initActions(mod)).catch(err => {
              actionsPromise = null
              throw err
            })
          }
          return actionsPromise ?? Promise.resolve(null)
        }
        async function handleBoardTask(source, item, expectedId, cwdHint, t, dismissOverlay) {
          const api = await loadActions().catch(() => null)
          if (!api?.handleBoardTask) {
            notify(t('boardUnavailable'), false)
            return
          }
          return await api.handleBoardTask(source, item, expectedId, cwdHint, t, dismissOverlay)
        }
        async function jumpToMention(sessionId, item, occurrenceIndex, dismissOverlay, t) {
          const api = await loadActions().catch(() => null)
          if (!api?.jumpToMention) {
            notify(t('mentionNotFound'), false)
            return false
          }
          return await api.jumpToMention(sessionId, item, occurrenceIndex, dismissOverlay, t)
        }
        async function copyText(text, t) {
          const ok = await copyToClipboard(text)
          notify(t(ok ? 'copied' : 'copyFailed'), ok)
        }
        function insertReference(inputActions, text, t) {
          if (!inputActions) return
          const span = inputActions.captureInsertion()
          const lead = span.end > 0 ? ' ' : ''
          const ok = inputActions.insertText(`${lead}${text} `, { ...span, start: span.end })
          notify(t(ok ? 'cited' : 'citeBusy'), ok)
        }
        let drawerViews = null
        let drawerPromise = null
        const drawerListeners = new Set()
        const subscribeDrawer = fn => { drawerListeners.add(fn); return () => drawerListeners.delete(fn) }
        const initDrawer = mod => {
          if (!drawerViews && typeof mod?.createDrawerViews === 'function') {
            drawerViews = mod.createDrawerViews({
              fmt,
              formatAgo,
              splitRepoName,
              dotStateForCheck,
              openExternal,
              itemRefKey,
              toRefPayload,
              itemIconEl,
              TipIconBtn,
              insertReference,
              notify,
              readLocale,
            })
          }
          return drawerViews
        }
        const loadDrawer = () => {
          if (drawerViews) return Promise.resolve(drawerViews)
          if (typeof require.syncChunk === 'function') {
            try {
              const built = initDrawer(require.syncChunk('./client.drawer.js'))
              if (built) return Promise.resolve(built)
            } catch {}
          }
          if (!drawerPromise && typeof require.async === 'function') {
            drawerPromise = require.async('./client.drawer.js').then(mod => {
              const built = initDrawer(mod)
              for (const fn of drawerListeners) fn()
              return built
            }).catch(err => {
              drawerPromise = null
              throw err
            })
          }
          return drawerPromise ?? Promise.resolve(null)
        }
        function useDrawerViews(active) {
          const [failed, setFailed] = React.useState(false)
          const views = React.useSyncExternalStore(subscribeDrawer, () => drawerViews, () => null)
          React.useEffect(() => {
            if (!active || views) return undefined
            let cancelled = false
            setFailed(false)
            loadDrawer().catch(() => { if (!cancelled) setFailed(true) })
            return () => { cancelled = true }
          }, [active, views])
          return { views, failed }
        }
        function LazyChecksDrawer(props) {
          const { views, failed } = useDrawerViews(true)
          if (views) return h(views.ChecksDrawer, props)
          return h('div', { className: 'ghp-quiet', role: 'status' }, failed ? props.t('checksFailed') : props.t('checksLoading'))
        }
        let pageMod = null
        let pagePromise = null
        const pageListeners = new Set()
        const subscribePage = fn => { pageListeners.add(fn); return () => pageListeners.delete(fn) }
        const loadPage = () => {
          if (pageMod) return Promise.resolve(pageMod)
          if (!pagePromise) {
            pagePromise = require.async('./client.page.js').then(mod => {
              pageMod = mod
              pageListeners.forEach(fn => fn())
              return mod
            }).catch(err => {
              pagePromise = null
              throw err
            })
          }
          return pagePromise
        }
        function usePageMod() {
          const [failed, setFailed] = React.useState(false)
          const [attempt, setAttempt] = React.useState(0)
          const mod = React.useSyncExternalStore(subscribePage, () => pageMod)
          React.useEffect(() => {
            if (mod) return undefined
            let cancelled = false
            setFailed(false)
            loadPage().catch(() => { if (!cancelled) setFailed(true) })
            return () => { cancelled = true }
          }, [attempt, mod])
          return { mod, failed, retry: () => setAttempt(n => n + 1) }
        }
        function GitHubSection({ sessionId, useProjection, useConversation, useSession, inputActions, dismissOverlay, renderFactorySlot, t }) {
          const useReadProjection = typeof useProjection === 'function' ? useProjection : () => undefined
          const cwd = useReadProjection('workingDirectory')
          const activityKey = useActivityKey(useConversation, useSession)
          const { snap, store } = useOverview(registry, sessionId, cwd, activityKey)
          React.useEffect(() => {
            if (!sessionId || !inputActions) return undefined
            inputActionsMap.set(sessionId, inputActions)
            return () => { if (inputActionsMap.get(sessionId) === inputActions) inputActionsMap.delete(sessionId) }
          }, [sessionId, inputActions])
          const [linkedOpen, setLinkedOpen] = React.useState(true)
          const [mentionsOpen, setMentionsOpen] = React.useState(true)
          const [prsOpen, setPrsOpen] = React.useState(true)
          const [issuesOpenChoice, setIssuesOpenChoice] = React.useState(null)
          const [mentionsExpanded, setMentionsExpanded] = React.useState(false)
          const [hiddenKeys, setHiddenKeys] = React.useState(() => readHiddenMentions(sessionId))
          const [prsExpanded, setPrsExpanded] = React.useState(false)
          const [issuesExpanded, setIssuesExpanded] = React.useState(false)
          const mentionCursorRef = React.useRef(new Map())
          const [checksKey, setChecksKey] = React.useState(null)
          const [, setBoardTick] = React.useState(0)
          React.useEffect(() => {
            let unsub = null
            let cancelled = false
            const attach = () => {
              if (cancelled) return
              const b = getTaskBoardBridge()
              if (!b) return
              if (!b.getSnapshot?.()?.loaded && !(typeof document !== 'undefined' && document.hidden)) {
                void b.refresh?.().catch(() => {})
              }
              unsub = b.subscribe?.(() => setBoardTick(n => n + 1)) ?? null
              setBoardTick(n => n + 1)
            }
            attach()
            if (!unsub && typeof queueMicrotask === 'function') queueMicrotask(() => { if (!unsub) attach() })
            return () => { cancelled = true; unsub?.() }
          }, [])
          const openPicker = () => {
            dismissOverlay?.()
            setPickerSession(sessionId)
          }
          React.useEffect(() => {
            setHiddenKeys(readHiddenMentions(sessionId))
            setIssuesOpenChoice(null)
            setChecksKey(null)
            if (pickerSessionId && pickerSessionId !== sessionId) setPickerSession(null)
            mentionCursorRef.current.clear()
          }, [sessionId])
          const sectionRef = React.useRef(null)
          const [returnLocation, setReturnLocation] = React.useState(null)
          React.useEffect(() => {
            const restore = () => {
              if (pendingSource?.sessionId !== sessionId) return
              const { filters = {} } = pendingSource
              setLinkedOpen(filters.linkedOpen ?? true)
              setMentionsOpen(filters.mentionsOpen ?? true)
              setPrsOpen(filters.prsOpen ?? true)
              setIssuesOpenChoice(filters.issuesOpenChoice ?? null)
              setMentionsExpanded(Boolean(filters.mentionsExpanded))
              setPrsExpanded(Boolean(filters.prsExpanded))
              setIssuesExpanded(Boolean(filters.issuesExpanded))
              setChecksKey(pendingSource.checksKey ?? null)
              setReturnLocation(pendingSource)
              pendingSource = null
            }
            restore()
            sourceListeners.add(restore)
            return () => sourceListeners.delete(restore)
          }, [sessionId])
          React.useEffect(() => {
            if (!returnLocation || returnLocation.sessionId !== sessionId || !snap.loaded || snap.loading) return
            const rows = sectionRef.current?.querySelectorAll('[data-ghp-row]') ?? []
            const row = Array.from(rows).find(el => el.dataset.ghpRow === returnLocation.focus)
            if (row) {
              row.scrollIntoView({ block: 'nearest' })
              row.focus({ preventScroll: true })
            } else {
              notify(t('sourceUnavailable'), false)
            }
            setReturnLocation(null)
          }, [returnLocation, sessionId, snap.loaded, snap.loading, t])
          const toggleChecks = key => setChecksKey(current => current === key ? null : key)
          const checksButton = key => {
            const open = checksKey === key
            return h(TipIconBtn, { label: t(open ? 'hideChecks' : 'showChecks'), expanded: open, icon: h(IconChecklistOutlineRegular, { size: 14 }), onClick: () => toggleChecks(key) })
          }
          const checksMenuEntry = key => mi('checks', t(checksKey === key ? 'hideChecks' : 'showChecks'), IconChecklistOutlineRegular, () => toggleChecks(key))
          const locateMention = (key, item) => {
            const occurrences = Array.isArray(item?.occurrences) ? item.occurrences : []
            if (occurrences.length === 0) {
              notify(t('mentionNotFound'), false)
              return
            }
            const current = mentionCursorRef.current.get(key) ?? 0
            mentionCursorRef.current.set(key, (current + 1) % occurrences.length)
            void jumpToMention(sessionId, item, current, dismissOverlay, t)
          }
          const hideMention = item => {
            const k = mentionKeyOf(item)
            const next = new Set(hiddenKeys)
            next.add(k)
            writeHiddenMentions(sessionId, next)
            setHiddenKeys(next)
            try {
              ctx.get('contextMenus')?.notify?.(t('mentionHidden'), true, {
                label: t('undo'),
                run: () => {
                  const restored = readHiddenMentions(sessionId)
                  restored.delete(k)
                  writeHiddenMentions(sessionId, restored)
                  setHiddenKeys(new Set(restored))
                },
              })
            } catch {}
          }
          const linkFromItem = async (item, kind, remote, fullName) => {
            if (!store) return
            try {
              await store.addLink(toRefPayload(item, kind, remote, fullName))
              notify(t('linkedToast'), true)
            } catch (err) {
              notify(err instanceof Error ? err.message : t('linkFailed'), false)
            }
          }
          const unlinkByKey = async refKey => {
            if (!store || !refKey) return
            try {
              await store.removeLink(refKey)
              notify(t('unlinkedToast'), true)
            } catch (err) {
              notify(err instanceof Error ? err.message : t('linkFailed'), false)
            }
          }
          const data = snap.data
          const linkedItems = data?.linkedItems ?? []
          const rawMentions = (data?.mentions ?? []).filter(item => !hiddenKeys.has(mentionKeyOf(item)))
          if (!snap.loaded) return null
          if (!data?.linked && rawMentions.length === 0 && linkedItems.length === 0) {
            if (!snap.error) return null
            return h('div', { className: 'ghp-section', 'data-github-panel': '' },
              h('div', { role: 'status', className: 'ghp-notice ghp-notice-err' },
                h('div', { className: 'ghp-notice-top' },
                  h(IconWarningTriangleOutlineRegular, { size: 14, className: 'ghp-icon-err' }),
                  h('span', { className: 'ghp-notice-title', title: t('loadFailed') }, t('loadFailed')),
                  h(Button, { size: 'sm', variant: 'outline', icon: h(IconRefreshOutlineRegular, { size: 13 }), disabled: snap.loading, onClick: () => void store?.refresh(true) }, t('retry'))),
                h('div', { className: 'ghp-notice-desc' }, snap.error)))
          }
          const linked = Boolean(data?.linked)
          const ready = linked && data.authState === 'ready'
          const remote = data.remote
          const repo = data.repo
          const fullName = repo?.fullName || remote?.fullName || ''
          const repoUrl = repo?.url || remote?.url || ''
          const latestRelease = data.latestRelease
          const linkedKeySet = new Set(linkedItems.map(item => itemRefKey(item, remote, fullName).toLowerCase()))
          const mentions = rawMentions.filter(item => !linkedKeySet.has(itemRefKey(item, remote, fullName).toLowerCase()))
          const prs = (data.pullRequests ?? []).filter(pr => !linkedKeySet.has(itemRefKey({ ...pr, kind: 'pr' }, remote, fullName).toLowerCase()))
          const issues = (data.issues ?? []).filter(issue => !linkedKeySet.has(itemRefKey({ ...issue, kind: 'issue' }, remote, fullName).toLowerCase()))
          const renderDetails = details => renderFactorySlot('conversation.session.panel.details', details)
          const { owner: repoOwner, name: repoName } = splitRepoName(fullName)
          const branchLabel = remote?.branch || repo?.defaultBranch || ''
          const repoDetailParts = []
          if (branchLabel) repoDetailParts.push(branchLabel)
          if (typeof repo?.stars === 'number') repoDetailParts.push(`★ ${formatCount(repo.stars)}`)
          if (latestRelease?.tagName) repoDetailParts.push(latestRelease.tagName)
          if (repo?.isPrivate) repoDetailParts.push(t('private'))
          if (repo?.isArchived) repoDetailParts.push(t('archived'))
          const repoHoverLines = []
          if (repo?.description) repoHoverLines.push(repo.description)
          if (repo) {
            repoHoverLines.push(`${t('stars')}: ${repo.stars} · ${t('forks')}: ${repo.forks}${repo.primaryLanguage ? ` · ${repo.primaryLanguage.name}` : ''}`)
          }
          if (branchLabel) repoHoverLines.push(`${t('currentBranch')}: ${branchLabel}`)
          if (latestRelease?.tagName) {
            const relAgo = latestRelease.publishedAt ? ` · ${fmt(t('published'), { ago: formatAgo(latestRelease.publishedAt, t) })}` : ''
            repoHoverLines.push(`${t('latestRelease')}: ${latestRelease.tagName}${relAgo}`)
          }
          const repoMenuEntries = [
            mi('link', t('linkItem'), IconLinkOutlineRegular, openPicker),
            mSep('sep-nav'),
            mi('open', t('openOnGitHub'), IconRightUpOutlineRegular, () => openExternal(repoUrl)),
            mi('prs', t('openPrs'), IconRightUpOutlineRegular, () => openExternal(`${repoUrl}/pulls`)),
            mi('issues', t('openIssues'), IconRightUpOutlineRegular, () => openExternal(`${repoUrl}/issues`)),
            ...(latestRelease?.url ? [mi('latest-release', fmt(t('openLatestRelease'), { tag: latestRelease.tagName }), IconTag, () => openExternal(latestRelease.url))] : []),
            mi('releases', t('openReleases'), IconRightUpOutlineRegular, () => openExternal(`${repoUrl}/releases`)),
            mSep('sep-util'),
            mi('refresh', t('refresh'), IconRefreshOutlineRegular, () => void store?.refresh(true)),
            mi('copy', t('copyUrl'), IconCopyOutlineRegular, () => void copyText(repoUrl, t)),
          ]
          const repoRow = linked
            ? h(PanelRow, {
              icon: h(IconGitHub, { size: 15, className: 'ghp-icon-muted' }),
              content: repoOwner
                ? h('span', { className: 'ghp-repo-title', title: fullName },
                  h('span', { className: 'ghp-repo-owner' }, repoOwner),
                  h('span', { className: 'ghp-repo-sep', 'aria-hidden': true }, '/'),
                  h('span', { className: 'ghp-repo-name' }, repoName))
                : h('span', { className: 'ghp-repo-name', title: fullName }, fullName),
              detail: repoDetailParts.join(' · '),
              onClick: () => openExternal(repoUrl),
              busy: snap.loading,
              actions: h(TipIconBtn, {
                label: t('refresh'),
                disabled: snap.loading,
                icon: snap.loading ? h(StateDot, { state: 'ongoing' }) : h(IconRefreshOutlineRegular, { size: 14 }),
                onClick: () => void store?.refresh(true),
              }),
              menuLabel: fmt(t('moreActions'), { name: fullName }),
              menuEntries: repoMenuEntries,
              hoverContent: repoHoverLines.length > 0
                ? renderDetails({
                  title: fullName,
                  lines: repoHoverLines,
                  facts: repo?.pushedAt ? [{ kind: 'duration', label: formatAgo(repo.pushedAt, t) }] : [],
                })
                : null,
            })
            : null
          const authIsIdle = data.authState === 'idle'
          const authIsCooldown = data.authState === 'cooldown'
          const authIsError = data.authState === 'error' || data.authState === 'not-found'
          const authTitle = authIsIdle ? t('idleTitle')
            : authIsCooldown ? t('cooldownTitle')
              : data.authState === 'unauthenticated' ? fmt(t('signInTitle'), { host: remote.host })
                : data.authState === 'unavailable' ? t('ghUnavailable')
                  : data.authState === 'rate-limited' ? t('rateLimited')
                    : data.authState === 'not-found' ? t('repoNotFound')
                      : t('loadFailed')
          const authNode = linked && !ready
            ? h('div', {
              role: 'status',
              className: authIsIdle
                ? 'ghp-notice ghp-notice-idle'
                : (authIsError ? 'ghp-notice ghp-notice-err' : 'ghp-notice'),
            },
              h('div', { className: 'ghp-notice-top' },
                !authIsIdle && h(IconWarningTriangleOutlineRegular, { size: 14, className: authIsError ? 'ghp-icon-err' : 'ghp-icon-warn' }),
                h('span', { className: 'ghp-notice-title', title: authTitle }, authTitle),
                authIsIdle
                  ? h(Button, { size: 'sm', variant: 'outline', icon: h(IconRefreshOutlineRegular, { size: 13 }), disabled: snap.loading, onClick: () => void store?.refresh(true) }, t('fetchAction'))
                  : (data.loginCommand
                    ? h('span', { className: 'ghp-notice-actions' },
                      h(Button, { size: 'sm', variant: 'outline', icon: h(IconCopyOutlineRegular, { size: 13 }), onClick: () => void copyText(data.loginCommand, t) }, t('copyCommand')),
                      h(Button, { size: 'sm', variant: 'outline', icon: h(IconRefreshOutlineRegular, { size: 13 }), disabled: snap.loading, onClick: () => void store?.refresh(true) }, t('signedInRetry')))
                    : h(Button, { size: 'sm', variant: 'outline', icon: h(IconRefreshOutlineRegular, { size: 13 }), disabled: snap.loading, onClick: () => void store?.refresh(true) }, authIsCooldown ? t('cooldownRetry') : t('retry')))),
              authIsIdle
                ? h('div', { className: 'ghp-notice-desc' }, t('idleHint'))
                : (data.loginCommand
                  ? h(CodeBlock, { code: data.loginCommand, lang: 'bash', showHeader: false, className: 'ghp-notice-cmd' })
                  : ((authIsCooldown ? (data.error || t('cooldownHint')) : data.error)
                    ? h('div', { className: 'ghp-notice-desc' }, authIsCooldown ? (data.error || t('cooldownHint')) : data.error)
                    : null)),
              data.authState === 'unavailable'
                ? h('div', { className: 'ghp-notice-desc' }, t('installGhHint'), ' ',
                  h('a', {
                    href: GH_CLI_URL, target: '_blank', rel: 'noopener noreferrer',
                    onClick: event => { event.preventDefault(); openExternal(GH_CLI_URL) },
                  }, t('installGh')))
                : null)
            : null
          const renderWorkItem = (rawItem, mode) => {
            const isRepoPr = mode === 'pr'
            const isRepoIssue = mode === 'issue'
            const isLinked = mode === 'linked'
            const isMention = mode === 'mention'
            const kind = isRepoPr ? 'pr' : isRepoIssue ? 'issue' : (rawItem.kind === 'pr' ? 'pr' : 'issue')
            const itemFullName = rawItem.fullName || fullName
            const itemHost = rawItem.host || remote?.host || 'github.com'
            const split = splitRepoName(itemFullName)
            const itemOwner = rawItem.owner || remote?.owner || split.owner
            const itemRepo = rawItem.repo || remote?.repo || split.name
            const refKey = itemRefKey({ ...rawItem, host: itemHost, fullName: itemFullName }, remote, fullName)
            const item = { ...rawItem, kind, host: itemHost, owner: itemOwner, repo: itemRepo, fullName: itemFullName, refKey }
            const rowKey = `${mode}-${kind}-${refKey}`
            const crossRepo = !linked || itemFullName.toLowerCase() !== fullName.toLowerCase()
            const statusInfo = item.unresolved ? null : itemStatusInfo(item, t)
            const checkDot = kind === 'pr' && item.state === 'OPEN' && item.checksState ? dotStateForCheck(item.checksState) : null
            const ciKey = checkDot && !item.unresolved ? `ci-${itemHost}/${itemFullName}#${item.number}` : null
            const occurrences = Array.isArray(item.occurrences) ? item.occurrences : []
            const locateLabel = occurrences.length > 1 ? fmt(t('locateMentionMulti'), { n: occurrences.length }) : t('locateMention')
            const prompt = agentPromptFor(kind, item, fullName, t)
            const ago = formatAgo(item.updatedAt, t)
            const iconEl = isRepoPr ? h(StateDot, { state: prDotState(item) }) : itemIconEl(item)
            const detailParts = []
            if (isRepoPr || isRepoIssue) {
              detailParts.push(`#${item.number}`)
              if (isRepoPr && item.isDraft) detailParts.push(t('draft'))
              else if (isRepoPr && (checkDot === 'error' || checkDot === 'ongoing')) detailParts.push(labelForCheck(item.checksState, t))
              if (item.author) detailParts.push(`@${item.author}`)
              if (isRepoIssue && item.labels?.[0]?.name) detailParts.push(item.labels[0].name)
            } else {
              detailParts.push(crossRepo ? `${itemFullName}#${item.number}` : `${kind === 'pr' ? 'PR' : 'Issue'} #${item.number}`)
              if (statusInfo && statusInfo.label !== t('open')) detailParts.push(statusInfo.label)
              else if (item.author) detailParts.push(`@${item.author}`)
              if (occurrences.length > 1) detailParts.push(fmt(t('mentionCount'), { n: occurrences.length }))
            }
            const detailClass = !item.isDraft && checkDot === 'error' ? 'ghp-detail-err' : undefined
            const hoverLines = []
            const idLinePrefix = isRepoPr || isRepoIssue ? `#${item.number}` : `${itemFullName}#${item.number}`
            if (kind === 'pr') {
              hoverLines.push(`${idLinePrefix}${item.author ? ` · @${item.author}` : ''}${item.headRefName ? ` · ${item.headRefName} → ${item.baseRefName}` : ''}`)
              if (Number.isFinite(item.additions) || Number.isFinite(item.deletions)) {
                const diffBase = `+${item.additions ?? 0} −${item.deletions ?? 0}`
                hoverLines.push(isRepoPr && Number.isFinite(item.changedFiles) ? `${diffBase} · ${fmt(t('filesChanged'), { n: item.changedFiles })}` : diffBase)
              }
            } else {
              hoverLines.push(`${idLinePrefix}${item.author ? ` · @${item.author}` : ''}`)
            }
            if (item.labels?.length) hoverLines.push(item.labels.map(l => l.name).join(', '))
            if (kind === 'issue' && item.assignees?.length) hoverLines.push(`${t('assignees')}: ${item.assignees.map(a => `@${a}`).join(', ')}`)
            if (occurrences.length > 0) {
              const latest = occurrences[0]
              const speaker = latest.role === 'user' ? t('roleUser') : t('roleAssistant')
              const countSuffix = occurrences.length > 1 ? ` · ${fmt(t('mentionCount'), { n: occurrences.length })}` : ''
              hoverLines.push(`${fmt(t('mentionQuote'), { speaker, snippet: latest.snippet })}${countSuffix}`)
            }
            const showCheckDotInMeta = (isLinked || isMention) && (checkDot === 'ongoing' || checkDot === 'error')
            const metaEl = (showCheckDotInMeta || ago)
              ? h(React.Fragment, null,
                showCheckDotInMeta && h(StateDot, { state: checkDot, size: checkDot === 'ongoing' ? undefined : 8 }),
                ago && h('span', null, ago))
              : null
            const locateBtn = occurrences.length > 0 && h(TipIconBtn, { label: locateLabel, icon: h(IconGoalOutlineRegular, { size: 14 }), onClick: () => locateMention(rowKey, item) })
            const unlinkBtn = isLinked && h(TipIconBtn, { label: t('unlinkItem'), icon: h(IconCloseOutlineRegular, { size: 14 }), onClick: () => void unlinkByKey(refKey) })
            const askBtn = (isRepoPr || isRepoIssue) && prompt && inputActions && h(TipIconBtn, { label: prompt.label, icon: h(IconSparkleRegular, { size: 14 }), onClick: () => insertReference(inputActions, prompt.text, t) })
            const boardBridge = getTaskBoardBridge()
            const canBoardTask = Boolean(boardBridge && item.url && (kind === 'pr' || kind === 'issue'))
            const existingTask = canBoardTask ? findBoardTaskForUrl(item.url) : null
            const boardLabel = existingTask ? fmt(t('openBoardTask'), { task: taskName(existingTask) }) : t('toBoardTask')
            const boardAction = () => void handleBoardTask({
              sessionId, kind, repo: itemFullName, number: item.number, url: item.url,
              focus: rowKey, checksKey,
              filters: { linkedOpen, mentionsOpen, prsOpen, issuesOpenChoice, mentionsExpanded, prsExpanded, issuesExpanded },
            }, item, existingTask?.id, cwd, t, dismissOverlay)
            const boardBtn = canBoardTask && h(TipIconBtn, {
              label: boardLabel,
              icon: h(IconChecklistOutlineRegular, { size: 14 }),
              onClick: boardAction,
            })
            const actionsEl = (ciKey || locateBtn || boardBtn || unlinkBtn || askBtn)
              ? h(React.Fragment, null, ciKey && checksButton(ciKey), locateBtn, askBtn, boardBtn, unlinkBtn)
              : null
            const citeText = isRepoPr ? `PR #${item.number}: ${item.title} (${item.url})`
              : isRepoIssue ? `Issue #${item.number}: ${item.title} (${item.url})`
                : citeTextForMention(item)
            const commonEntries = [
              ...(ciKey ? [checksMenuEntry(ciKey)] : []),
              ...(canBoardTask ? [mi('board-task', boardLabel, IconChecklistOutlineRegular, boardAction)] : []),
              ...(prompt && inputActions ? [mi('ask', prompt.label, IconSparkleRegular, () => insertReference(inputActions, prompt.text, t))] : []),
              ...(inputActions ? [mi('cite', t('cite'), IconLinkOutlineRegular, () => insertReference(inputActions, citeText, t))] : []),
              ...(item.url ? [mi('copy', t('copyUrl'), IconCopyOutlineRegular, () => void copyText(item.url, t))] : []),
            ]
            const menuEntries = isLinked
              ? [
                ...(item.url ? [mi('open', t('openOnGitHub'), IconRightUpOutlineRegular, () => openExternal(item.url))] : []),
                ...(occurrences.length > 0 ? [mi('locate', locateLabel, IconGoalOutlineRegular, () => locateMention(rowKey, item))] : []),
                ...commonEntries,
                mSep(`sep-unlink-${rowKey}`),
                mi('unlink', t('unlinkItem'), IconCloseOutlineRegular, () => void unlinkByKey(refKey)),
              ]
              : [
                mi('link', t('linkToSession'), IconPinOutlineRegular, () => void linkFromItem(item, kind, remote, fullName)),
                ...(occurrences.length > 0 ? [mi('locate', locateLabel, IconGoalOutlineRegular, () => locateMention(rowKey, item))] : []),
                ...(item.url ? [mi('open', t('openOnGitHub'), IconRightUpOutlineRegular, () => openExternal(item.url))] : []),
                ...commonEntries,
                ...(isMention ? [mSep(`sep-hide-${rowKey}`), mi('hide', t('hideMention'), IconEyeOffOutlineRegular, () => hideMention(item))] : []),
              ]
            return h('li', { key: rowKey, 'data-ghp-row': rowKey, tabIndex: -1 },
              h(PanelRow, {
                rowVariant: 'item',
                icon: iconEl,
                content: item.title,
                detail: detailParts.join(' · '),
                detailClass,
                meta: metaEl,
                onClick: () => openExternal(item.url),
                actions: actionsEl,
                menuLabel: fmt(t('moreActions'), { name: isRepoPr || isRepoIssue ? `#${item.number}` : item.title }),
                menuEntries,
                hoverContent: renderDetails({
                  title: item.title,
                  lines: hoverLines,
                  status: statusInfo ?? undefined,
                  facts: ago ? [{ kind: 'duration', label: ago }] : [],
                }),
              }),
              ciKey && checksKey === ciKey && h(LazyChecksDrawer, { sessionId, pr: item, inputActions, t }))
          }
          const renderFold = (key, group, expanded, extra, onToggle) => {
            const label = expanded ? t('showLess') : fmt(t('showMore'), { n: extra })
            return h('li', { key }, renderFactorySlot('conversation.session.panel.fold', {
              expanded,
              label,
              name: fmt(t('foldName'), { group, label }),
              onToggle,
            }))
          }
          const issuesOpen = issuesOpenChoice ?? (linkedItems.length === 0 && mentions.length === 0 && prs.length === 0)
          const mentionFoldable = mentions.length > MENTION_FOLD_LIMIT + 1
          const shownMentions = mentionFoldable && !mentionsExpanded ? mentions.slice(0, MENTION_FOLD_LIMIT) : mentions
          const prFoldable = prs.length > PR_FOLD_LIMIT + 1
          const shownPrs = prFoldable && !prsExpanded ? prs.slice(0, PR_FOLD_LIMIT) : prs
          const issueFoldable = issues.length > ISSUE_FOLD_LIMIT + 1
          const shownIssues = issueFoldable && !issuesExpanded ? issues.slice(0, ISSUE_FOLD_LIMIT) : issues
          const hasListContent = linkedItems.length > 0 || mentions.length > 0 || prs.length > 0 || issues.length > 0
          if (ready && !hasListContent && !latestRelease) return null
          if (linked && data.authState === 'idle' && !hasListContent && !snap.error) return null
          return h('div', { className: 'ghp-section', 'data-github-panel': '', ref: sectionRef },
            h(HoverCardGroup, null,
              repoRow,
              authNode,
              linkedItems.length > 0
                ? h(React.Fragment, null,
                  h(GroupHeader, {
                    title: t('linked'),
                    count: linkedItems.length,
                    open: linkedOpen,
                    onToggle: () => setLinkedOpen(v => !v),
                    action: h(TipIconBtn, {
                      label: t('linkItem'),
                      className: 'ghp-subhead-action',
                      icon: h(IconPlusOutlineRegular, { size: 12 }),
                      stop: false,
                      onClick: openPicker,
                    }),
                  }),
                  linkedOpen && h('ul', { className: 'ghp-list' },
                    ...linkedItems.map(item => renderWorkItem(item, 'linked'))))
                : h(PanelRow, {
                  icon: h(IconLinkOutlineRegular, { size: 14, className: 'ghp-icon-muted' }),
                  content: h('span', { className: 'ghp-link-trigger' }, t('linkItem')),
                  onClick: openPicker,
                }),
              mentions.length > 0 && h(React.Fragment, null,
                h(GroupHeader, {
                  title: t('mentioned'),
                  count: mentions.length,
                  open: mentionsOpen,
                  onToggle: () => setMentionsOpen(v => !v),
                }),
                mentionsOpen && h('ul', { className: 'ghp-list' },
                  ...shownMentions.map(item => renderWorkItem(item, 'mention')),
                  mentionFoldable && renderFold('mentions-fold', t('mentioned'), mentionsExpanded, mentions.length - MENTION_FOLD_LIMIT, () => setMentionsExpanded(v => !v)))),
              ready && prs.length > 0 && h(React.Fragment, null,
                h(GroupHeader, {
                  title: t('pullRequests'),
                  count: data.pullRequestsTotal ?? prs.length,
                  open: prsOpen,
                  onToggle: () => setPrsOpen(v => !v),
                  externalLabel: t('openPrs'),
                  onExternal: () => openExternal(`${repoUrl}/pulls`),
                }),
                prsOpen && h('ul', { className: 'ghp-list' },
                  ...shownPrs.map(pr => renderWorkItem(pr, 'pr')),
                  prFoldable && renderFold('prs-fold', t('pullRequests'), prsExpanded, prs.length - PR_FOLD_LIMIT, () => setPrsExpanded(v => !v)))),
              ready && issues.length > 0 && h(React.Fragment, null,
                h(GroupHeader, {
                  title: t('issues'),
                  count: data.issuesTotal ?? issues.length,
                  open: issuesOpen,
                  onToggle: () => setIssuesOpenChoice(!issuesOpen),
                  externalLabel: t('openIssues'),
                  onExternal: () => openExternal(`${repoUrl}/issues`),
                }),
                issuesOpen && h('ul', { className: 'ghp-list' },
                  ...shownIssues.map(issue => renderWorkItem(issue, 'issue')),
                  issueFoldable && renderFold('issues-fold', t('issues'), issuesExpanded, issues.length - ISSUE_FOLD_LIMIT, () => setIssuesExpanded(v => !v)))),
              ready && !hasListContent && latestRelease && h(PanelRow, {
                icon: h(IconTag, { size: 14, className: 'ghp-icon-muted' }),
                content: latestRelease.name && latestRelease.name !== latestRelease.tagName
                  ? `${latestRelease.tagName} · ${latestRelease.name}` : latestRelease.tagName,
                detail: t('latestRelease'),
                meta: formatAgo(latestRelease.publishedAt, t) || null,
                onClick: () => openExternal(latestRelease.url),
                menuLabel: fmt(t('moreActions'), { name: latestRelease.tagName }),
                menuEntries: [
                  mi('open', t('openOnGitHub'), IconRightUpOutlineRegular, () => openExternal(latestRelease.url)),
                  mi('copy', t('copyUrl'), IconCopyOutlineRegular, () => void copyText(latestRelease.url, t)),
                ],
                hoverContent: renderDetails({
                  title: latestRelease.name || latestRelease.tagName,
                  lines: [latestRelease.tagName],
                  facts: latestRelease.publishedAt ? [{ kind: 'duration', label: formatAgo(latestRelease.publishedAt, t) }] : [],
                }),
              }),
              ready && !hasListContent && !latestRelease && h('div', { className: 'ghp-quiet' }, t('emptySection'))))
        }
        function LinkPickerHost({ t }) {
          const sid = React.useSyncExternalStore(subscribePicker, () => pickerSessionId, () => null)
          const { snap, store } = useOverview(registry, sid, undefined, undefined, true)
          const active = Boolean(sid && snap.data)
          const { views, failed } = useDrawerViews(active)
          React.useEffect(() => {
            if (active && failed) {
              notify(t('loadFailed'), false)
              setPickerSession(null)
            }
          }, [active, failed, t])
          if (!active || !views) return null
          return h(views.LinkPickerModal, { data: snap.data, store, onClose: () => setPickerSession(null), t })
        }
        function GitHubSectionActions({ sessionId, t }) {
          const { snap } = useOverview(registry, sessionId, undefined, undefined, true)
          const data = snap.data
          if (!snap.loaded || !data) return null
          const linkedCount = data.linkedItems?.length ?? 0
          const mentionCount = data.mentions?.length ?? 0
          if (!data.linked) {
            const parts = []
            if (linkedCount > 0) parts.push(fmt(t('progressLinked'), { n: linkedCount }))
            if (mentionCount > 0) parts.push(fmt(t('progressMentions'), { n: mentionCount }))
            const text = parts.join(PROGRESS_SEP)
            return parts.length > 0 ? h('span', { className: 'ghp-progress', title: text }, text) : null
          }
          if (data.authState !== 'ready') {
            if (data.authState === 'idle') {
              if (linkedCount === 0 && mentionCount === 0) return null
              const label = t('progressIdle')
              return h('span', { className: 'ghp-progress', title: label }, label)
            }
            const isErr = data.authState === 'error' || data.authState === 'not-found'
            const label = data.authState === 'cooldown' ? t('progressCooldown')
              : data.authState === 'unauthenticated' ? t('progressSignIn')
                : data.authState === 'unavailable' ? t('progressUnavailable')
                  : data.authState === 'rate-limited' ? t('progressRateLimited')
                    : t('progressError')
            return h('span', { className: `ghp-progress ${isErr ? 'ghp-progress-err' : 'ghp-progress-warn'}`, title: label }, label)
          }
          const parts = []
          if (linkedCount > 0) parts.push(fmt(t('progressLinked'), { n: linkedCount }))
          if (mentionCount > 0) parts.push(fmt(t('progressMentions'), { n: mentionCount }))
          if (data.pullRequestsTotal > 0) parts.push(fmt(t('progressPrs'), { n: data.pullRequestsTotal }))
          if (data.issuesTotal > 0) parts.push(fmt(t('progressIssues'), { n: data.issuesTotal }))
          if (parts.length === 0 && data.latestRelease && typeof data.repo?.stars === 'number' && data.repo.stars > 0) {
            parts.push(`★ ${formatCount(data.repo.stars)}`)
          }
          if (parts.length === 0) return null
          const text = parts.join(PROGRESS_SEP)
          return h('span', { className: 'ghp-progress', title: text }, text)
        }
        function ConfigPanelLoader(props) {
          const { mod, failed, retry } = usePageMod()
          const locale = React.useSyncExternalStore(subscribeLocale, readLocale, () => 'en')
          if (mod) return h(mod.ConfigPanel, { ...props, locale })
          return h('div', { className: 'ghp-quiet', role: 'status' },
            props.t(failed ? 'cfgLoadFailed' : 'cfgLoading'),
            failed && h(Button, { size: 'sm', variant: 'outline', onClick: retry }, props.t('retry')))
        }
        function LazyConfigPanel(props) {
          const locale = React.useSyncExternalStore(subscribeLocale, readLocale, () => 'en')
          if (!pageMod && typeof require.syncChunk === 'function') {
            try { pageMod = require.syncChunk('./client.page.js') } catch {}
          }
          if (pageMod) return h(pageMod.ConfigPanel, { ...props, locale })
          return h(ConfigPanelLoader, props)
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'github-panel',
          order: 140,
          label: () => translate('sectionTitle'),
          locale: NS,
        }, props => h(React.Fragment, null,
          h(LazyConfigPanel, props),
          h(Button, {
            size: 'sm', variant: 'outline', 'aria-haspopup': 'dialog',
            onClick: () => {
              void loadAuthMod().catch(() => null).then(mod => {
                if (mod?.GhAuthOverlay && authSnapListeners.size) setAuthDetails(true)
                else notify(props.t('cfgLoadFailed'), false)
              })
            },
          }, props.t('cfgHistory')))))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'github-panel',
        }, ({ size = 16 }) => h(IconGitHub, { size })))
        let authMod = null
        let authPromise = null
        const authModListeners = new Set()
        const subscribeAuthMod = fn => { authModListeners.add(fn); return () => authModListeners.delete(fn) }
        let authDetails = false
        const setAuthDetails = open => {
          authDetails = open
          for (const fn of authModListeners) fn()
          if (open && !authFetching) void fetchAuthStatus()
        }
        const loadAuthMod = () => {
          if (authMod) return Promise.resolve(authMod)
          if (typeof require.syncChunk === 'function') {
            try {
              const sync = require.syncChunk('./client.auth.js')
              if (sync) {
                authMod = sync
                for (const fn of authModListeners) fn()
                return Promise.resolve(sync)
              }
            } catch {}
          }
          if (!authPromise && typeof require.async === 'function') {
            authPromise = require.async('./client.auth.js').then(mod => {
              authMod = mod
              for (const fn of authModListeners) fn()
              return mod
            }).catch(err => {
              authPromise = null
              throw err
            })
          }
          return authPromise ?? Promise.resolve(null)
        }
        function getDshFsEventsBus() {
          const host = typeof window !== 'undefined' ? window : null
          if (!host) return null
          const key = Symbol.for('dsh-plugins.dsh-fs.client-events.v1')
          const cur = host[key]
          if (cur && cur.version === 1 && typeof cur.subscribe === 'function') return cur
          const subs = new Map()
          let fp = null
          let ac = null
          let tm = null
          let wait = 1000
          let bound = false
          const any = () => { for (const s of subs.values()) if (s.size) return true; return false }
          const vis = () => typeof document === 'undefined' || document.visibilityState === 'visible'
          const stop = () => {
            if (tm) { clearTimeout(tm); tm = null }
            if (ac) { try { ac.abort() } catch {} ac = null }
          }
          const emit = ev => {
            if (!ev || typeof ev.mount !== 'string') return
            for (const k of [ev.mount, '*']) {
              const s = subs.get(k)
              if (s) for (const fn of s) { try { fn(ev) } catch {} }
            }
          }
          const start = () => {
            if (ac || !any() || !vis()) return
            const fn = (typeof fp === 'function' ? fp() : null) ?? (typeof fetch === 'function' ? fetch : null)
            if (typeof fn !== 'function' || typeof AbortController !== 'function' || typeof TextDecoder !== 'function') return
            const c = new AbortController()
            ac = c
            void (async () => {
              try {
                const res = await fn('dsh-fs/events', { headers: { accept: 'text/event-stream' }, cache: 'no-store', signal: c.signal })
                if (!res?.ok || !res.body?.getReader) throw new Error('stream')
                wait = 1000
                const r = res.body.getReader()
                const dec = new TextDecoder()
                let buf = ''
                try {
                  for (;;) {
                    const { done, value } = await r.read()
                    if (done || c.signal.aborted) break
                    buf += dec.decode(value, { stream: true }).replaceAll('\r\n', '\n')
                    if (buf.length > 65536) buf = buf.slice(-32768)
                    for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
                      const blk = buf.slice(0, i)
                      buf = buf.slice(i + 2)
                      const data = blk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n')
                      if (data) { try { emit(JSON.parse(data)) } catch {} }
                    }
                  }
                } finally { try { r.releaseLock() } catch {} }
              } catch {} finally {
                if (ac === c) {
                  ac = null
                  if (!c.signal.aborted && any() && vis() && !tm) {
                    const d = wait
                    wait = Math.min(wait * 2, 15000)
                    tm = setTimeout(() => { tm = null; start() }, d)
                  }
                }
              }
            })()
          }
          const onVis = () => { if (vis()) { wait = 1000; start() } else stop() }
          const sync = () => {
            if (any()) {
              if (!bound && typeof document !== 'undefined') { document.addEventListener?.('visibilitychange', onVis); bound = true }
              if (vis()) start()
              else stop()
            } else {
              stop()
              if (bound && typeof document !== 'undefined') { document.removeEventListener?.('visibilitychange', onVis); bound = false }
            }
          }
          const hub = {
            version: 1,
            setFetch(fn) { if (!fp && typeof fn === 'function') fp = fn },
            subscribe(mounts, fn) {
              if (typeof fn !== 'function') return () => {}
              const list = typeof mounts === 'string' ? (mounts ? [mounts] : []) : (Array.isArray(mounts) ? mounts.filter(m => typeof m === 'string' && m) : [])
              if (!list.length) return () => {}
              for (const m of list) {
                let s = subs.get(m)
                if (!s) { s = new Set(); subs.set(m, s) }
                s.add(fn)
              }
              sync()
              return () => {
                for (const m of list) {
                  const s = subs.get(m)
                  if (s) { s.delete(fn); if (!s.size) subs.delete(m) }
                }
                sync()
              }
            },
          }
          host[key] = hub
          return hub
        }
        let authSnap = null
        let authUnsubBus = null
        let authDisposed = false
        let authFetching = null
        let authFetchPending = false
        const authSnapListeners = new Set()
        const emitAuthSnap = next => {
          authSnap = next
          for (const fn of authSnapListeners) fn()
        }
        const isDocHidden = () => typeof document !== 'undefined' && Boolean(document.hidden)
        const fetchAuthStatus = async () => {
          if (authDisposed || !authSnapListeners.size || typeof fetch !== 'function' || isDocHidden()) return
          if (authFetching) {
            authFetchPending = true
            return
          }
          const controller = new AbortController()
          authFetching = controller
          let next = false
          try {
            const res = await fetch('github-panel/gh-auth/status', { cache: 'no-store', signal: controller.signal })
            const json = res.ok && await res.json()
            if (json?.ok && json.value) next = json.value
          } catch {}
          if (authFetching !== controller) return
          authFetching = null
          if (!isDocHidden() && (next || !authFetchPending)) emitAuthSnap(next)
          if (authFetchPending) {
            authFetchPending = false
            void fetchAuthStatus()
          }
        }
        const pauseAuth = () => {
          authFetching?.abort()
          authFetching = null
          authFetchPending = false
          emitAuthSnap(null)
        }
        const onAuthVis = () => {
          if (isDocHidden()) pauseAuth()
          else if (!authFetching) void fetchAuthStatus()
        }
        const closeAuthStream = () => {
          authUnsubBus?.()
          authUnsubBus = null
          if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onAuthVis)
          if (typeof window !== 'undefined') window.removeEventListener?.('focus', onAuthVis)
          pauseAuth()
        }
        const openAuthStream = () => {
          if (authDisposed || authUnsubBus) return
          authUnsubBus = getDshFsEventsBus()?.subscribe('gh-auth', fetchAuthStatus)
          if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onAuthVis)
          if (typeof window !== 'undefined') window.addEventListener?.('focus', onAuthVis)
          onAuthVis()
        }
        const subscribeAuthSnap = fn => {
          authSnapListeners.add(fn)
          if (authSnapListeners.size === 1) openAuthStream()
          return () => {
            authSnapListeners.delete(fn)
            if (authSnapListeners.size === 0) closeAuthStream()
          }
        }
        const getAuthSnap = () => authSnap
        ctx.effect(() => () => {
          authDisposed = true
          authSnapListeners.clear()
          authModListeners.clear()
          closeAuthStream()
        }, 'github-panel: dispose gh auth stream')
        const subscribeLocale = fn => (typeof ctx.locale?.subscribe === 'function' ? ctx.locale.subscribe(fn) : noopOverviewSubscribe())
        const readLocale = () => ctx.locale?.getSnapshot?.().active || 'en'
        const formatAgoBound = iso => formatAgo(iso, translate)
        const mountDetailSidebar = () => {
          const K = 'github-item', TabIcon = IconBranchOutlineRegular || IconLinkOutlineRegular
          let views = null, prom = null, dead = false, reg = false
          const subs = new Set(), sub = fn => (subs.add(fn), () => subs.delete(fn))
          const init = m => (!views && m?.createDetailView && (views = m.createDetailView({ openExternal, copyText, readLocale, subscribeLocale, formatAgo: formatAgoBound, t: translate })), views)
          const load = () => {
            if (views) return Promise.resolve(views)
            if (require.syncChunk) { try { if (init(require.syncChunk('./client.detail.js'))) return Promise.resolve(views) } catch {} }
            if (!prom && require.async) prom = require.async('./client.detail.js').then(m => (init(m), subs.forEach(fn => fn()), views)).catch(e => { prom = null; throw e })
            return prom ?? Promise.resolve(null)
          }
          const getParams = p => p.useTabInfo?.()?.tab?.navigation?.params
          function Body(p) {
            const v = React.useSyncExternalStore(sub, () => views, () => null)
            React.useEffect(() => { if (!v) void load().catch(() => {}) }, [v])
            const tabInfo = p.useTabInfo?.() ?? null, q = tabInfo?.tab?.navigation?.params
            const item = q?.entity ?? (q?.kind ? q : null)
            return v?.GitHubItemDetailView
              ? h(v.GitHubItemDetailView, { item, sessionId: q?.sessionId ?? p.sessionId ?? '', tabInfo })
              : h('div', { className: 'ghp-empty', role: 'status' }, translate('loading'))
          }
          function Title(p) {
            const q = getParams(p), e = q?.entity ?? q
            const txt = e?.kind === 'advisory' ? e.ghsaId : (e?.kind === 'commit' ? `${e.fullName || ''}@${(e.shortSha || e.sha || '').slice(0, 7)}` : (e?.number ? `${e.fullName || ''}#${e.number}` : translate('detailTabTitle')))
            return h(React.Fragment, null, TabIcon ? h(TabIcon, { size: 14, 'aria-hidden': true }) : null, h('span', null, txt || translate('detailTabTitle')))
          }
          const bind = (sc, tabs) => {
            if (!tabs?.register) return
            reg = true
            sc.effect(() => { const off = tabs.register({ id: K, kind: K, priority: 'extension', icon: TabIcon, title: () => translate('detailTabTitle') }); return () => { reg = false; off?.() } }, 'github-panel: detail tab')
            for (const [sn, C] of [['sidebar.right.pane.tab', Body], ['sidebar.right.pane.tab.title', Title]]) {
              sc.effect(() => ctx.slots.inject(sn, () => ctx.slots.register({ name: sn, key: K, locale: NS }, C)), sn)
            }
          }
          const dt = ctx.get?.('sidebarRightTabs') ?? ctx.sidebarRightTabs
          if (dt?.register) bind(ctx, dt)
          else ctx.inject?.(['sidebarRightTabs'], sc => bind(sc, sc.sidebarRightTabs))
          ctx.effect(() => () => { dead = true; subs.clear() }, 'github-panel: detail')
          return (entity, sessionId) => {
            if (dead || !entity) return false
            if (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 768) return false
            const sb = ctx.get?.('sidebarRight') ?? ctx.sidebarRight
            if (!sb?.openContent) return false
            const tb = ctx.get?.('sidebarRightTabs') ?? ctx.sidebarRightTabs
            if (tb?.get && !tb.get(K) && !reg) return false
            if (sb.mounted?.getSnapshot && sb.mounted.getSnapshot() === undefined) return false
            try { sb.openContent(K, { entity, sessionId }, { key: K }); return true } catch { return false }
          }
        }
        const mountChatSlots = openItemDetail => {
          let hosts = new Set(['github.com']), hSig = 'github.com', chatMode = null, dead = false
          let chatViews = null, chatPromise = null
          const hSubs = new Set(), cSubs = new Set()
          const mkSub = s => fn => (s.add(fn), () => s.delete(fn))
          const subHosts = mkSub(hSubs), subChat = mkSub(cSubs)
          const hostOk = h => (h ? hosts.has(h.toLowerCase()) : hosts.has('github.com'))
          const syncCfg = (list, m) => {
            if (Array.isArray(list)) {
              const next = normHostsSet(list), sig = [...next].sort().join(',')
              if (sig !== hSig) { hosts = next; hSig = sig; chatViews?.store?.setAllowedHosts?.(next); hSubs.forEach(fn => fn()) }
            }
            if (typeof m === 'string') { chatMode = m; chatViews?.store?.setMode?.(m) }
          }
          const onCfg = e => syncCfg(e?.detail?.hosts, e?.detail?.chatPreviewMode)
          if (typeof window !== 'undefined') window.addEventListener?.('dsh-github-panel:config-changed', onCfg)
          if (typeof fetch === 'function') {
            Promise.resolve(fetch('github-panel/config', { cache: 'no-store' }))
              .then(r => (r?.ok ? r.json().catch(() => null) : null))
              .then(j => { if (!dead && j?.ok && j.value) syncCfg(j.value.hosts, j.value.chatPreviewMode) })
              .catch(() => {})
          }
          const initChat = mod => {
            if (!chatViews && typeof mod?.createChatViews === 'function') {
              chatViews = mod.createChatViews({ openExternal, copyText, insertReference, getInputActions, readLocale, subscribeLocale, formatAgo: formatAgoBound, LazyChecksDrawer, openItemDetail, allowedHosts: hosts, chatPreviewMode: chatMode, t: translate })
            }
            return chatViews
          }
          const loadChat = () => {
            if (chatViews) return Promise.resolve(chatViews)
            if (typeof require.syncChunk === 'function') { try { const b = initChat(require.syncChunk('./client.chat.js')); if (b) return Promise.resolve(b) } catch {} }
            if (!chatPromise && typeof require.async === 'function') {
              chatPromise = require.async('./client.chat.js').then(mod => { const b = initChat(mod); cSubs.forEach(fn => fn()); return b }).catch(err => { chatPromise = null; throw err })
            }
            return chatPromise ?? Promise.resolve(null)
          }
          const useChatViews = active => {
            const views = React.useSyncExternalStore(subChat, () => chatViews, () => null)
            React.useEffect(() => { if (active && !views) void loadChat().catch(() => {}) }, [active, views])
            return views
          }
          ctx.effect(() => () => {
            dead = true
            if (typeof window !== 'undefined') window.removeEventListener?.('dsh-github-panel:config-changed', onCfg)
            hSubs.clear(); cSubs.clear(); chatViews?.dispose?.(); inputActionsMap.clear()
          }, 'github-panel: chat')
          const userRule = {
            id: 'github-chat-ref', order: 45,
            match(text, from) {
              USER_GH_RE.lastIndex = from
              for (let m = USER_GH_RE.exec(text); m; m = USER_GH_RE.exec(text)) {
                if (isInsideFence(text, m.index) || !hostOk(m[1])) continue
                if ((m[7] && m.index > 0 && GHSA_PREV.test(text[m.index - 1])) || (m[8] && m.index > 0 && XREF_PREV.test(text[m.index - 1]))) continue
                const label = m[3] ? `${m[2]}#${m[3]}` : m[4] ? `${m[2]}@${m[4].slice(0, 7)}` : m[5] || m[6] || m[7] ? `GHSA-${(m[5] || m[6] || m[7]).slice(5).toLowerCase()}` : m[8]
                return { id: 'github-chat-ref', start: m.index, end: m.index + m[0].length, data: { label, raw: m[0] } }
              }
            },
          }
          const linkRule = {
            id: 'github-link', order: 45,
            match(link) {
              if (!link || link.imageOnly || typeof link.href !== 'string') return
              const m = GH_URL_RE.exec(link.href.trim())
              if (m && hostOk(m[1])) return { kind: 'github-link' }
            },
          }
          const inlineRule = {
            id: 'github-ref', order: 45, sources: ['text'],
            match(text) {
              if (typeof text !== 'string' || !text || !hostOk()) return []
              const out = []
              GH_INLINE_RE.lastIndex = 0
              for (let m = GH_INLINE_RE.exec(text); m; m = GH_INLINE_RE.exec(text)) {
                if ((m[1] && m.index > 0 && GHSA_PREV.test(text[m.index - 1])) || (m[2] && m.index > 0 && XREF_PREV.test(text[m.index - 1]))) continue
                out.push({ start: m.index, end: m.index + m[0].length, kind: 'github-ref' })
              }
              return out
            },
          }
          function TurnTail(props) {
            const turnNum = typeof props.turn === 'number' ? props.turn : props.turn?.turn
            const closed = typeof props.turn === 'object' && props.turn?.status === 'closed'
            const sig = React.useSyncExternalStore(subHosts, () => hSig, () => 'github.com')
            const fr = React.useRef({ k: '', v: undefined }), fk = `${props.sessionId ?? ''}:${turnNum ?? ''}:${sig}`
            if (fr.current.k !== fk) fr.current = { k: fk, v: undefined }
            const hasRef = (typeof props.useChat === 'function' ? props.useChat : () => false)(s => { if (closed && fr.current.v !== undefined) return fr.current.v; const r = turnHasChatGitHubRef(s, turnNum, hosts); if (closed) fr.current.v = r; return r })
            const views = useChatViews(hasRef)
            return hasRef && views?.GitHubTurnTailCard ? h(views.GitHubTurnTailCard, props) : null
          }
          function InlineSlot(props) {
            const views = useChatViews(true)
            return views?.GitHubInlineLink ? h(views.GitHubInlineLink, props) : (props.defaultAnchor ?? props.fallback ?? props.text ?? null)
          }
          function UserSlot(props) {
            const views = useChatViews(true)
            if (views?.GitHubUserTextNode) return h(views.GitHubUserTextNode, props)
            const label = props.node?.data?.label || props.raw || '', raw = props.node?.data?.raw || props.raw || ''
            const onActivate = props.interactive === false || !/^https:\/\//i.test(raw) ? undefined : () => openExternal(raw)
            return ReferenceChip ? h(ReferenceChip, { label, title: raw || label, onActivate }) : h('span', null, label)
          }
          const injectSid = sessionId => ({ sessionId })
          const regSlot = (name, opts, comp) => ctx.slots.inject(name, () => ctx.slots.register({ name, locale: NS, inject: injectSid, ...opts }, comp))
          regSlot('conversation.chat.turnTail', { id: 'github-chat-cards', order: 25 }, TurnTail)
          ctx.inject?.(['uiConversation'], scope => {
            const ui = scope.uiConversation
            const reg = () => [ui?.userText?.register?.(userRule), ui?.markdownLink?.register?.(linkRule), ui?.markdownInline?.register?.(inlineRule)]
            let offs = reg()
            const unsub = subHosts(() => { offs.forEach(fn => fn?.()); offs = reg() })
            scope.effect(() => () => { unsub(); offs.forEach(fn => fn?.()) })
          })
          regSlot('conversation.chat.markdown.link', { key: 'github-link', priority: 100 }, InlineSlot)
          regSlot('conversation.chat.markdown.inline', { key: 'github-ref', priority: 100 }, InlineSlot)
          regSlot('conversation.user.text.node', { key: 'github-chat-ref', priority: 100 }, UserSlot)
        }
        const clearGhCooldown = async () => {
          try {
            const res = await fetch('github-panel/gh-auth/retry', { method: 'POST', cache: 'no-store' })
            const json = await res.json().catch(() => null)
            if (json?.value) void fetchAuthStatus()
            if (res.ok && json?.ok && typeof window !== 'undefined' && typeof CustomEvent === 'function') {
              window.dispatchEvent(new CustomEvent('dsh-github-panel:auth-retried'))
            }
            return Boolean(res.ok && json?.ok)
          } catch {
            return false
          }
        }
        const retryGhOverview = async sessionId => {
          const cleared = await clearGhCooldown()
          const triggered = registry.refreshSession(sessionId)
          return cleared || triggered
        }
        const resolveGhSessionTitle = sessionId => {
          if (!sessionId) return ''
          const item = ctx.get('sessions')?.list?.getSnapshot?.()?.byId?.[sessionId]
          return item?.displayTitle || item?.title || ''
        }

        function GhAuthOverlayHost() {
          const snapshot = React.useSyncExternalStore(subscribeAuthSnap, getAuthSnap, getAuthSnap)
          const mod = React.useSyncExternalStore(subscribeAuthMod, () => authMod, () => null)
          const modalOpen = React.useSyncExternalStore(subscribeAuthMod, () => authDetails, () => false)
          const locale = React.useSyncExternalStore(subscribeLocale, readLocale, () => 'en')
          const shouldLoad = Boolean(
            modalOpen
            || snapshot?.running?.length
            || snapshot?.cooldown?.active
            || snapshot?.lastOutcome,
          )
          React.useEffect(() => {
            if (!mod && shouldLoad) void loadAuthMod().catch(() => {})
          }, [mod, shouldLoad])
          if (!mod?.GhAuthOverlay) return null
          return h(mod.GhAuthOverlay, {
            snapshot,
            modalOpen,
            setModalOpen: setAuthDetails,
            locale,
            resolveSessionTitle: resolveGhSessionTitle,
            onRetryOverview: retryGhOverview,
            onClearCooldown: clearGhCooldown,
          })
        }

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'github-panel.link-picker',
          order: 1025,
          locale: NS,
        }, LinkPickerHost))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'github-panel.gh-auth-notice',
          order: 1040,
          locale: NS,
        }, GhAuthOverlayHost))

        mountChatSlots(mountDetailSidebar())

        ctx.slots.inject('conversation.session.panel.section', function* () {
          yield ctx.slots.register({
            name: 'conversation.session.panel.section',
            id: SECTION_ID,
            order: 150,
            label: () => translate('sectionTitle'),
            locale: NS,
          }, GitHubSection)
          yield ctx.slots.register({
            name: 'conversation.session.panel.section.actions',
            key: SECTION_ID,
            locale: NS,
          }, GitHubSectionActions)
        })

        const resolveGithubDshFs = (norm, locale) => {
          const match = /(?:^|\/)\.dsh\/ro\/github\/(.+?)\/*$/.exec(norm) ?? /^dshfs:\/\/ro\/github\/(.+?)\/*$/.exec(norm)
          const captured = match?.[1]
          if (!captured) return null
          const segs = captured.split('/')
          if (segs.length < 3 || segs.some(seg => seg === '' || seg === '.' || seg === '..') || segs.at(-1) === '_SCHEMA.md') {
            return null
          }
          const [host, owner, repo, ...rest] = segs
          if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?$/i.test(host) || host.includes('..') || !/^[a-z0-9][a-z0-9._-]*$/i.test(owner) || owner.includes('..')) {
            return null
          }
          const zh = locale === 'zh'
          const enc = encodeURIComponent
          const len = rest.length
          const [sec, a, b, c] = rest
          let suffix = ''
          let targetLabel = ''
          if (len === 0 && repo === '_repos.json') {
            targetLabel = owner
          } else {
            if (!/^[a-z0-9._-]+$/i.test(repo) || repo.startsWith('_') || repo.includes('..') || /\.(?:error\.json|conflict\.md)$/.test(repo)) {
              return null
            }
            const pre = `/${enc(repo)}`
            const isPos = val => typeof val === 'string' && /^[1-9]\d*$/.test(val)
            if (len === 0 || (len === 1 && (sec === 'overview.json' || sec === 'index.json'))) {
              suffix = pre
              targetLabel = `${owner}/${repo}`
            } else if (sec === 'prs') {
              if (len === 1 || (len === 2 && a === '_open.json')) {
                suffix = `${pre}/pulls`
                targetLabel = 'PRs'
              } else if (isPos(a)) {
                const prBase = `PR #${a}`
                if (len === 2 || (len === 3 && b === 'detail.md')) { suffix = `${pre}/pull/${a}`; targetLabel = prBase }
                else if (len === 3 && b === 'diff.patch') { suffix = `${pre}/pull/${a}/files`; targetLabel = `${prBase} Diff` }
                else if (len === 3 && b === 'reviews.md') { suffix = `${pre}/pull/${a}`; targetLabel = `${prBase} ${zh ? '评审' : 'Reviews'}` }
                else if (len === 3 && b === 'checks.json') { suffix = `${pre}/pull/${a}/checks`; targetLabel = `${prBase} ${zh ? '检查' : 'Checks'}` }
                else if (len === 4 && b === 'logs' && c && /^[A-Za-z0-9][A-Za-z0-9_-]*\.log$/.test(c)) {
                  suffix = `${pre}/actions/jobs/${enc(c.slice(0, -4))}`
                  targetLabel = `${prBase} ${zh ? '日志' : 'Log'}`
                }
              }
            } else if (sec === 'issues') {
              if (len === 1 || (len === 2 && a === '_open.json')) { suffix = `${pre}/issues`; targetLabel = 'Issues' }
              else if (isPos(a) && (len === 2 || (len === 3 && b === 'detail.md'))) { suffix = `${pre}/issues/${a}`; targetLabel = `Issue #${a}` }
            } else if (sec === 'releases') {
              if (len === 1 || (len === 2 && a === '_index.json')) { suffix = `${pre}/releases`; targetLabel = 'Releases' }
              else if (len === 2 && a && a.endsWith('.md')) {
                let tag = a.slice(0, -3)
                try { tag = decodeURIComponent(tag) } catch {}
                if (tag && tag !== '.' && tag !== '..' && !/(?:^|\/)\.\.(?:\/|$)/.test(tag)) {
                  suffix = `${pre}/releases/tag/${enc(tag)}`
                  targetLabel = tag
                }
              }
            } else if (sec === 'tree' && len >= 2 && a) {
              let ref = ''
              try { ref = decodeURIComponent(a) } catch {}
              const parts = ref.split('/')
              if (ref && !parts.some(part => part === '' || part === '.' || part === '..')) {
                const refPath = parts.map(enc).join('/')
                suffix = len === 2 ? `${pre}/tree/${refPath}` : `${pre}/blob/${refPath}/${rest.slice(2).map(enc).join('/')}`
                targetLabel = `${repo}@${ref}`
              }
            }
            if (!suffix) return null
          }
          const webUrl = `https://${host}/${enc(owner)}${suffix}`
          try {
            const parsed = new URL(webUrl)
            if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== host.replace(/:\d+$/, '').toLowerCase()) return null
          } catch { return null }
          const fallbackLabel = zh ? '在 GitHub 打开' : 'Open on GitHub'
          return {
            webUrl,
            label: targetLabel || fallbackLabel,
            title: `${targetLabel || fallbackLabel} · ${webUrl}`,
          }
        }

        function GithubFetchToolView({ phase, block, cwd, inspect, openFile, openLocalPath, useDisclosure }) {
          const localeSnap = React.useSyncExternalStore(
            fn => (typeof ctx.locale?.subscribe === 'function' ? ctx.locale.subscribe(fn) : () => {}),
            () => ctx.locale?.getSnapshot?.()?.active ?? 'en',
          )
          const zh = localeSnap === 'zh'
          const disclosure = typeof useDisclosure === 'function' ? useDisclosure() : null
          const [localOpen, setLocalOpen] = React.useState(false)
          const expanded = disclosure ? disclosure.expanded : localOpen
          const toggle = disclosure ? disclosure.toggle : () => setLocalOpen(v => !v)
          const preparing = phase === 'preparing'
          const settled = phase === 'result' && block && 'kind' in block
          const call = settled ? block.call : block
          const state = preparing ? 'running'
            : !settled ? 'running'
              : block.error?.code === 'interrupted' ? 'stopped'
                : block.isError ? 'error' : 'ok'
          let args = {}
          const raw = call?.argsRaw ?? ''
          if (typeof raw === 'string' && raw.trim()) {
            try { const o = JSON.parse(raw); if (o && typeof o === 'object' && !Array.isArray(o)) args = o } catch {}
          }
          const output = settled && Array.isArray(block.content)
            ? block.content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n')
            : ''
          let payload = null
          if (output.trim().startsWith('{')) { try { payload = JSON.parse(output) } catch {} }
          const filePath = !preparing && state !== 'error' && typeof payload?.path === 'string' ? payload.path.trim() : ''
          const ghTarget = !preparing && state !== 'error' && filePath ? resolveGithubDshFs(filePath.replace(/\\/g, '/'), localeSnap) : null
          const webUrl = !preparing && state !== 'error'
            ? (typeof payload?.url === 'string' && /^https?:\/\//i.test(payload.url) ? payload.url : (ghTarget?.webUrl ?? ''))
            : ''
          const kind = String(payload?.kind ?? args.kind ?? '').trim()
          const num = payload?.number ?? args.number
          const repoName = typeof payload?.repo === 'string' ? payload.repo : (typeof args.repo === 'string' ? args.repo : '')
          const summaryParts = []
          if (kind === 'issue') summaryParts.push(num ? `Issue #${num}` : 'Issue')
          else if (kind === 'pr' || kind === 'diff' || kind === 'reviews' || kind === 'checks' || kind === 'log') {
            const sub = kind === 'diff' ? 'Diff' : kind === 'reviews' ? (zh ? '评审' : 'Reviews') : kind === 'checks' ? (zh ? '检查' : 'Checks') : kind === 'log' ? (zh ? '日志' : 'Log') : ''
            summaryParts.push([num ? `PR #${num}` : 'PR', sub].filter(Boolean).join(' '))
          } else if (kind === 'release') summaryParts.push(payload?.tag || args.ref || 'Release')
          else if (kind) summaryParts.push(kind)
          if (repoName) summaryParts.push(repoName)
          const errorLine = state === 'error' ? (output.split('\n').find(l => l.trim()) || '') : ''
          const displaySummary = state === 'stopped' ? (zh ? '已中止' : 'Stopped') : (summaryParts.join(' · ') || errorLine)
          const openReturned = ev => {
            ev?.stopPropagation?.()
            if (!filePath) return
            if (typeof openFile === 'function') openFile(filePath)
            else openLocalPath?.(filePath, cwd)
          }
          const IconGh = IconBranchOutlineRegular || IconLinkOutlineRegular
          if (!DisclosureRow) return null
          return h('div', { className: 'ghp-tv', 'data-inspect-scope': '', 'data-tool': 'github_fetch', 'data-state': state },
            h(DisclosureRow, {
              icon: IconGh ? h(IconGh, { size: 14 }) : null,
              title: 'GitHub',
              running: state === 'running',
              open: expanded && !preparing && Boolean(raw || output),
              expandable: !preparing && Boolean(raw || output),
              expandOnRowClick: true,
              keepContentWhenOpen: true,
              onToggle: toggle,
              collapsedContent: displaySummary
                ? h(TextShimmer || 'span', null, displaySummary)
                : undefined,
            },
            expanded && !preparing ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 0 2px' } },
              (webUrl || filePath) ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                webUrl ? h(Button, {
                  size: 'sm', variant: 'outline',
                  icon: IconRightUpOutlineRegular ? h(IconRightUpOutlineRegular, { size: 12 }) : null,
                  onClick: ev => { ev?.stopPropagation?.(); window.open(webUrl, '_blank', 'noopener,noreferrer') },
                }, ghTarget?.label || (zh ? '在 GitHub 打开' : 'Open on GitHub')) : null,
                filePath ? h(Button, {
                  size: 'sm', variant: 'outline',
                  onClick: openReturned,
                }, zh ? '打开文件' : 'Open file') : null) : null,
              output ? h('pre', { style: { margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, maxHeight: 160, overflow: 'auto' } }, output) : null,
              inspect && InspectButton ? h(InspectButton, { label: zh ? '查看' : 'Inspect', onClick: inspect }) : null) : null))
        }

        ctx.inject?.(['toolLens'], scope => {
          const lens = scope.toolLens
          if (typeof lens?.registerPathResolver === 'function') {
            scope.effect(() => lens.registerPathResolver({
              id: 'github-panel',
              kind: 'github',
              order: 50,
              icon: IconBranchOutlineRegular || IconLinkOutlineRegular,
              matchPath({ normalizedPath, locale }) {
                return resolveGithubDshFs(normalizedPath, locale)
              },
            }), 'github-panel: tool-lens path resolver')
          }
          if (typeof lens?.registerToolView === 'function') {
            scope.effect(() => lens.registerToolView({
              toolName: 'github_fetch',
              priority: -10,
              component: GithubFetchToolView,
            }), 'github-panel: tool-lens github_fetch view')
          }
        })

        ctx.inject?.(['chatToolHighlights'], scope => {
          const reg = scope.chatToolHighlights
          if (typeof reg?.register !== 'function') return
          const ALLOWED = new Set(['pr', 'issue', 'diff', 'reviews', 'checks', 'release'])
          scope.effect(() => reg.register('github_fetch', ({ block, locale }) => {
            if (!block || !('kind' in block) || block.isError) return null
            let args = {}
            const raw = block.call?.argsRaw ?? block.argsRaw
            if (typeof raw === 'string' && raw.trim()) {
              try { const o = JSON.parse(raw); if (o && typeof o === 'object' && !Array.isArray(o)) args = o } catch {}
            }
            const kind = String((typeof block.args?.text === 'function' ? block.args.text('kind') : args.kind) ?? '').trim()
            if (!ALLOWED.has(kind)) return null
            const text = Array.isArray(block.content)
              ? block.content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n')
              : ''
            let payload = null
            if (text.trim().startsWith('{')) { try { payload = JSON.parse(text) } catch {} }
            const num = payload?.number ?? (typeof block.args?.value === 'function' ? block.args.value('number') : args.number)
            const ref = String(payload?.tag ?? (typeof block.args?.text === 'function' ? block.args.text('ref') : args.ref) ?? '').trim()
            const zh = locale === 'zh'
            let label = ''
            if (kind === 'issue') label = num ? `Issue #${num}` : 'Issue'
            else if (kind === 'release') label = ref ? `Release ${ref}` : 'Release'
            else {
              const tag = kind === 'checks' ? (zh ? '检查' : 'Checks') : kind === 'reviews' ? 'Review' : kind === 'diff' ? 'Diff' : ''
              label = [num ? `PR #${num}` : 'PR', tag].filter(Boolean).join(' ')
            }
            const filePath = typeof payload?.path === 'string' ? payload.path.trim() : ''
            const detail = [typeof payload?.repo === 'string' ? payload.repo : '', typeof payload?.title === 'string' ? payload.title : ''].filter(Boolean).join(' · ') || filePath || undefined
            return {
              id: `ghp:${block.callId}`,
              dedupeKey: `github:${label}`,
              priority: 3,
              tone: 'neutral',
              icon: 'github',
              label,
              detail,
              callId: block.callId,
              filePath: filePath || undefined,
            }
          }), 'github-panel: highlight github_fetch')
        })
      },
    }
  },
  meta: () => ({
    stylesheets: {
      'client.css': { text: () => `.ghp-section,.ghp-progress{--g1:var(--dsw-alias-label-primary);--g2:var(--dsw-alias-label-secondary);--g3:var(--dsw-alias-label-tertiary);--ge:var(--dsw-alias-state-error-primary);--gw:var(--dsw-alias-state-warn-primary);--gb:var(--dsw-alias-state-business-primary);--gh:var(--dsw-alias-interactive-bg-hover);--gr:var(--dsw-radius-sm);--gf:var(--dsw-font-xxs-12)}.ghp-section,.ghp-list{display:flex;flex-direction:column;min-width:0}.ghp-list{margin:0;padding:0;list-style:none}.ghp-progress,.ghp-repo-owner,.ghp-repo-name,.ghp-subhead-label,.ghp-notice-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ghp-progress{color:var(--g3);font:var(--gf);font-variant-numeric:tabular-nums}.ghp-progress-warn,.ghp-icon-warn{color:var(--gw)}.ghp-progress-err{color:var(--ge)}.ghp-repo-title{display:flex;align-items:baseline;min-width:0;overflow:hidden;white-space:nowrap}.ghp-repo-owner,.ghp-repo-name{flex:0 1 auto}.ghp-repo-owner,.ghp-repo-sep,.ghp-subhead-count,.ghp-icon-draft,.ghp-icon-closed,.ghp-quiet{color:var(--g3)}.ghp-repo-sep{flex:none;padding:0 1px}.ghp-repo-name{color:var(--g1);font-weight:500}.ghp-subhead{display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:24px;margin-top:4px;padding:2px 6px 0;border-top:.5px solid var(--dsw-alias-border-l1)}.ghp-subhead:first-child{margin-top:0;padding-top:0;border-top:0}.ghp-subhead-toggle{display:inline-flex;align-items:center;gap:4px;min-width:0;overflow:hidden;padding:0;border:0;background:0 0;color:var(--g3);font:var(--gf);font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;transition:color 120ms ease}.ghp-subhead-toggle:focus-visible,.ghp-subhead-link:focus-visible,.ghp-subhead-action:focus-visible,.ghp-icon-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--gb));outline-offset:1px;border-radius:var(--dsw-radius-xs)}.ghp-subhead-toggle:focus-visible{color:var(--g2)}.ghp-subhead-link:focus-visible,.ghp-subhead-action:focus-visible{color:var(--g1);outline-offset:-1px}.ghp-icon-btn:focus-visible{color:var(--g1);outline-offset:-2px}.ghp-subhead-chev{display:inline-flex;flex:none;align-items:center;justify-content:center;width:14px;height:14px;transform:rotate(-90deg);transition:transform 120ms ease}.ghp-subhead-chev[data-open=true]{transform:none}.ghp-subhead-count{flex:none;opacity:.85}.ghp-subhead-link,.ghp-subhead-action{display:inline-flex;flex:none;align-items:center;justify-content:center;width:20px;height:20px;margin:-2px -3px -2px 0;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:0 0;color:var(--g3);cursor:pointer;transition:color 120ms ease,background-color 120ms ease,opacity 120ms ease}[data-ghp-row][data-menu-open=true]{background:var(--gh)}[data-ghp-row] [data-row-part=detail]{font-variant-numeric:tabular-nums}[data-ghp-row=item]{align-items:flex-start}[data-ghp-row=item] [data-row-part=content]{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;line-height:18px}[data-ghp-row=item] [data-row-part=lines]{gap:2px}[data-ghp-row=item] [data-row-part=icon]{height:18px}[data-ghp-row=item] .ghp-trailing,[data-ghp-row=item] .ghp-menu{padding-top:4px;min-height:18px}.ghp-link-trigger,.ghp-icon-muted{color:var(--g2)}.ghp-quiet{font:var(--gf);padding:6px}.ghp-trailing,.ghp-actions,.ghp-menu{display:inline-flex;flex:none;align-items:center;gap:4px}.ghp-actions{gap:2px}.ghp-meta{display:inline-flex;flex:none;align-items:center;gap:5px;color:var(--g3);font:var(--gf);line-height:20px;font-variant-numeric:tabular-nums;white-space:nowrap}.ghp-icon-btn{display:inline-flex;flex:none;align-items:center;justify-content:center;width:24px;height:24px;margin:-2px 0;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:0 0;color:var(--g3);cursor:pointer;transition:color 120ms ease,background-color 120ms ease}.ghp-icon-btn:last-child{margin-right:-4px}.ghp-icon-btn:disabled{opacity:.45;cursor:default}.ghp-icon-btn[aria-expanded=true]{color:var(--g1)}@media (hover:none),(pointer:coarse){.ghp-actions{display:none}}.ghp-subhead:focus-within .ghp-subhead-link{opacity:1}@media (hover:hover){.ghp-subhead-toggle:hover{color:var(--g2)}.ghp-subhead-link{opacity:0}.ghp-subhead:hover .ghp-subhead-link,.ghp-subhead:focus-within .ghp-subhead-link{opacity:1}.ghp-subhead-link:hover,.ghp-subhead-action:hover,.ghp-icon-btn:hover:not(:disabled){color:var(--g1);background:var(--gh)}.ghp-actions,.ghp-menu{display:none}[data-ghp-row]:hover .ghp-actions,[data-ghp-row]:focus-within .ghp-actions,[data-ghp-row][data-menu-open=true] .ghp-actions,[data-ghp-row][data-busy=true] .ghp-actions,[data-ghp-row]:hover .ghp-menu,[data-ghp-row]:focus-within .ghp-menu,[data-ghp-row][data-menu-open=true] .ghp-menu,[data-ghp-row][data-busy=true] .ghp-menu{display:inline-flex}[data-ghp-row]:hover .ghp-meta,[data-ghp-row]:focus-within .ghp-meta,[data-ghp-row][data-menu-open=true] .ghp-meta,[data-ghp-row][data-busy=true] .ghp-meta{display:none}}.ghp-detail-err{color:var(--ge)!important}.ghp-detail-warn{color:var(--gw)!important}.ghp-icon-open{color:var(--dsw-alias-state-success-primary)}.ghp-icon-merged{color:var(--gb)}.ghp-icon-err{color:var(--ge)}.ghp-notice{display:flex;flex-direction:column;gap:6px;margin:2px 0 4px;padding:8px 10px;border-radius:var(--gr);background:color-mix(in srgb,var(--gw) 8%,transparent)}.ghp-notice-idle{background:color-mix(in srgb,var(--g3) 8%,transparent)}.ghp-notice-err{background:color-mix(in srgb,var(--ge) 8%,transparent)}.ghp-notice-top{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}.ghp-notice-title{flex:1 1 auto;color:var(--g1);font:var(--gf);font-weight:500}.ghp-notice-cmd.ghp-notice-cmd,.ghp-notice-cmd.ghp-notice-cmd:not(:last-child){margin:0;font-size:11.5px}.ghp-notice-cmd pre{margin:0;white-space:nowrap}.ghp-notice-desc{color:var(--g2);font:var(--gf);line-height:16px;overflow-wrap:anywhere}.ghp-notice-desc a{color:var(--gb);text-decoration:underline;text-underline-offset:2px}.ghp-notice-actions{display:inline-flex;align-items:center;gap:6px;flex:none}@media (pointer:coarse){.ghp-icon-btn{width:30px;height:30px}.ghp-subhead-link,.ghp-subhead-action{width:36px;height:36px;margin:-6px -4px -6px 0}.ghp-subhead-link{opacity:1}}::highlight(dsh-github-mention){background-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 30%,transparent)}[data-ghp-flash]{border-radius:var(--gr);background-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,transparent);transition:background-color 150ms ease,box-shadow 150ms ease}@media (prefers-reduced-motion:reduce){.ghp-subhead-chev,.ghp-subhead-toggle,.ghp-subhead-link,.ghp-subhead-action,.ghp-icon-btn,[data-ghp-flash]{animation:none;transition:none}}` },
    },
  }),
})
