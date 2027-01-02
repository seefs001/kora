window.__ModuleLoader__.load({
  id: 'dsh-chief-of-staff',
  factory(require) {
    const React = require('react')
    const {
      Button,
      Menu, StateDot, Toast, Tooltip, writeClipboard,
      IconCheckOutlineRegular, IconChevronRightOutlineRegular,
      IconChevronUpOutlineRegular, IconClockOutlineRegular, IconCloseOutlineRegular,
      IconCopyOutlineRegular, IconFolderOpenOutlineRegular,
      IconPauseOutlineRegular, IconPinFillRegular, IconPinOutlineRegular,
      IconPlayOutlineRegular, IconPlusOutlineRegular, IconRightUpOutlineRegular,
      IconSettingsOutlineRegular, IconSparkleRegular, IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement
    const NS = 'chief-of-staff'
    const PANEL_ID = 'chief-of-staff'
    const PINNED_DESKS_KEY = 'dsh-cos:sidebar-pinned-desks'
    const SIDEBAR_DESK_LIMIT = 3
    const EMPTY_SB_SESS = Object.freeze({ currentDeskId: '', runningKey: '' })
    const MAX_JUMP_ORIGINS = 100
    const TOAST_FADE_MS = 1000
    const TOAST_TTL_BUFFER_MS = 150
    const prefStore = () => globalThis.__DSH_CLIENT_PREFS_API__ ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    const readPinnedDesks = () => {
      try {
        const parsed = JSON.parse(prefStore()?.getItem?.(PINNED_DESKS_KEY) || '[]')
        if (!Array.isArray(parsed)) return []
        const seen = new Set()
        const out = []
        for (const id of parsed) {
          if (typeof id === 'string' && id && !seen.has(id)) { seen.add(id); out.push(id) }
        }
        return out
      } catch { return [] }
    }
    const writePinnedDesks = ids => { try { prefStore()?.setItem?.(PINNED_DESKS_KEY, JSON.stringify(ids)) } catch {} }
    const deskInitial = name => {
      const ch = Array.from(typeof name === 'string' ? name.trim() : '')[0] || ''
      return /^[a-z]$/i.test(ch) ? ch.toUpperCase() : ch
    }

    const COPY = {
      en: {
        panel: 'Chief of Staff', radar: 'Current Progress', attn: 'Needs Attention', run: 'Running', idle: 'Not Started',
        ready: 'To confirm', retQ: 'Retro Queue', due: 'Due Routines', settled: 'Recently Closed', wiki: 'Desk Wiki',
        adoptLbl: 'Adopt', adoptTitle: 'Adopt this conversation into a desk', adoptOk: 'Adopted into "{name}".',
        shift: 'New Shift', board: 'Task Board', desk: 'Desk Overview & Settings', newD: 'New Desk', delOk: 'Confirm Delete',
        pause: 'Pause Duty', resume: 'Resume Duty', paused: 'Paused', more: 'More actions',
        take: 'Use this chat as "{name}"', takeD: 'Attach desk radar, Wiki, and task dispatch to this chat',
        shCmd: 'Start fresh shift for "{name}"', shCmdD: 'Rotate to a clean chat and hand over active workers',
        opCmd: 'Jump to "{name}" chat', opCmdD: 'Switch to this desk active chat',
        syCmd: 'Send updates to "{name}"', syCmdD: 'Send unread updates to this desk chat',
        createdOnly: 'Task created, but could not start', alreadyAt: 'Already in {stage}',
        dkSy: 'Send to Desk', dkDmI: 'Dismiss update', rRun: 'Run Retro', rTag: 'Retro',
        idleD: 'No session started', cadD: 'Every {n}d', stRd: 'Result check', stFn: 'Needs check',
        sg_todo: 'Todo', sg_prog: 'In Progress', sg_wait: 'Needs Me', sg_rev: 'Review', sg_done: 'Done', sg_canc: 'Cancelled',
        rr_error: 'After error', rr_interrupted: 'After interrupt', rr_stale_spec_block: 'Stale spec', rr_high_turns: 'Long session',
        rr_sample_1_in_5: 'Sampled retro', rr_owner_handoff: 'Handed to desk', rr_manual: 'Manual retro',
        rs_approval: 'Waiting approval', rs_question: 'Waiting reply', rs_plan_review: 'Plan review',
        rs_error: 'Run error', rs_interrupted: 'Interrupted', rs_blocked: 'Blocked', rs_max_tokens: 'Token limit',
        kd_needs_attention: 'Needs attention', kd_turn_ready: 'Turn finished', kd_retro_candidate: 'Retro ready',
        kd_routine_due: 'Routine due', kd_desk_mail: 'Desk Mail',
        tmNow: 'just now', tmM: '{n}m ago', tmH: '{n}h ago', tmD: '{n}d ago',
        sub: 'Isolated context, Wiki, and task dispatch per domain.',
        wt_default: 'Primary', wt_fast: 'Fast', wt_custom: 'Custom',
        opWrk: 'Open session', opBd: 'Open in Task Board', openArtifact: 'Open Artifact', artifactUnavailable: 'Enable Artifacts to open this item.',
        cancel: 'Cancel', loading: 'Loading…', retryLoad: 'Retry',
        okTak: 'Bound chat to "{name}".', okSh: 'Started fresh shift for "{name}".', okSy: 'Sent updates to "{name}".',
        okDm: 'Marked updates as read.', okRt: 'Queued retro audit.', okRDm: 'Dismissed retro item.', okPs: 'Desk paused.', okRs: 'Desk resumed.',
        err: 'Failed: {msg}', alTip: '{n} item(s) need attention', unTip: '{n} unread update(s)',
        rowTag: 'CoS', rowHdAct: 'Chief of Staff · {name} (Active Shift)', rowHdHis: 'Chief of Staff · {name} (Past Shift)',
        hvRun: '{n} running', hvBlk: '{n} blocked', hvIdle: 'Idle',
        dkNyOne: 'Needs decision · {title}', dkNyMany: '{n} need decision · {title}', dkNyLbl: 'Needs decision',
        sbSec: 'Chief of Staff', sbGo: 'Open desk chat: {name}', sbPin: 'Pin desk', sbUnpin: 'Unpin desk',
        sbExp: 'Show more', sbCol: 'Show less', sbManage: 'Manage desks',
        rfGen: 'Generating receipt…', rfLd: 'Worker receipt', dcLd: 'Dispatch context',
        chSec: 'Multi-step Tasks', chStop: 'Pause', chResume: 'Continue',
        chStopOk: 'Task sequence paused.', chResumeOk: 'Task sequence resumed.', chClearOk: 'Ended records cleared.',
        chEndedSec: 'Recently ended ({n})', chClear: 'Clear', chArchive: 'Dismiss',
        chCurStep: 'Now', chNextStep: 'Next', chStepsShow: 'All {n} steps', chStepsHide: 'Hide steps',
        chShowMore: 'Show {n} more', chWhy: 'Details', chWhyHide: 'Hide', chFolded: '+{n} earlier',
        chFallbackTitle: 'Multi-step task ({n} steps)',
        chRs_owner_stopped: 'Paused manually', chRs_manual_stage_override: 'Stage changed manually',
        chRs_chain_expired: 'Time limit reached', chRs_all_tasks_settled: 'All tasks already completed',
        chRs_worker_failed: 'Step interrupted', chRs_verification_failed: 'Checks did not pass',
        chRs_budget_exceeded: 'Step budget reached', chRs_vetoed: 'Paused by guardrail', chRs_default: 'Stopped early',
        chSt_queued: 'Queued', chSt_running: 'Running', chSt_verifying: 'Verifying',
        chSt_waiting_owner: 'To confirm', chSt_done: 'Done', chSt_failed: 'Interrupted', chSt_cancelled: 'Paused',
      },
      zh: {
        panel: '总控工作台', radar: '当前进展', attn: '等你处理', run: '执行中', idle: '未开始',
        ready: '待确认', retQ: '待总结', due: '定时任务到期', settled: '已完成', wiki: '席位 Wiki',
        adoptLbl: '归入总控', adoptTitle: '将当前会话纳管到总控席位', adoptOk: '已归入「{name}」。',
        shift: '换班', board: '任务看板', desk: '总控面板与设置', newD: '新建席位', delOk: '确认删除',
        pause: '暂停值班', resume: '恢复值班', paused: '已暂停', more: '更多操作',
        take: '将当前对话设为「{name}」总控', takeD: '接入当前进展、独立 Wiki 与任务派发',
        shCmd: '为「{name}」一键换班', shCmdD: '开启干净会话并交接全部在途任务',
        opCmd: '跳转到「{name}」总控对话', opCmdD: '直达该席位正在值班的总控会话',
        syCmd: '将「{name}」未读动态发给总控', syCmdD: '把待读动态发给总控汇总并清空提醒',
        createdOnly: '任务已创建，启动失败', alreadyAt: '已在「{stage}」',
        dkSy: '发给总控', dkDmI: '忽略此动态', rRun: '发起总结', rTag: '待总结',
        idleD: '未开始', cadD: '每 {n} 天', stRd: '结果确认', stFn: '疑问核对',
        sg_todo: '待办', sg_prog: '进行中', sg_wait: '等你处理', sg_rev: '待确认', sg_done: '已完成', sg_canc: '已取消',
        rr_error: '出错复盘', rr_interrupted: '中断复盘', rr_stale_spec_block: '规格阻塞', rr_high_turns: '长对话复盘',
        rr_sample_1_in_5: '抽样复盘', rr_owner_handoff: '交由总控处理', rr_manual: '手动复盘',
        rs_approval: '等待审批', rs_question: '等待回复', rs_plan_review: '等待确认方案',
        rs_error: '执行出错', rs_interrupted: '已中断', rs_blocked: '已阻塞', rs_max_tokens: '达到上下文上限',
        kd_needs_attention: '等你处理', kd_turn_ready: '已完成本轮', kd_retro_candidate: '待总结',
        kd_routine_due: '定时任务到期', kd_desk_mail: '跨席位消息',
        tmNow: '刚刚', tmM: '{n} 分钟前', tmH: '{n} 小时前', tmD: '{n} 天前',
        sub: '按项目或领域隔离上下文、知识库与任务派发。',
        wt_default: '主力', wt_fast: '轻量', wt_custom: '自定义',
        opWrk: '打开会话', opBd: '在看板中打开', openArtifact: '打开作品', artifactUnavailable: '请先启用作品插件。',
        cancel: '取消', loading: '加载中…', retryLoad: '重试',
        okTak: '已绑定为「{name}」总控。', okSh: '「{name}」已开启新班次。', okSy: '已发给「{name}」处理。',
        okDm: '已标为已读。', okRt: '已发起复盘。', okRDm: '已忽略复盘。', okPs: '已暂停值班。', okRs: '已恢复值班。',
        err: '操作失败：{msg}', alTip: '总控席位有 {n} 项等你处理', unTip: '总控席位有 {n} 条未读动态',
        rowTag: '总控', rowHdAct: '总控席位 · {name}（活跃班次）', rowHdHis: '总控席位 · {name}（历史班次）',
        hvRun: '运行 {n}', hvBlk: '阻塞 {n}', hvIdle: '当前空闲',
        dkNyOne: '待你拍板 · {title}', dkNyMany: '{n} 项待拍板 · {title}', dkNyLbl: '待你拍板',
        sbSec: '总控席位', sbGo: '打开总控对话：{name}', sbPin: '置顶席位', sbUnpin: '取消置顶',
        sbExp: '展开', sbCol: '收起', sbManage: '管理席位',
        rfGen: '正在生成回执…', rfLd: '工作回执', dcLd: '派发上下文',
        chSec: '连续任务', chStop: '暂停', chResume: '继续执行',
        chStopOk: '已暂停连续任务。', chResumeOk: '已继续执行连续任务。', chClearOk: '已清除结束记录。',
        chEndedSec: '最近已结束（{n}）', chClear: '清除', chArchive: '移出',
        chCurStep: '当前', chNextStep: '下一步', chStepsShow: '查看全部 {n} 步', chStepsHide: '收起步骤',
        chShowMore: '展开余下 {n} 项', chWhy: '查看原因', chWhyHide: '收起', chFolded: '另折叠 {n} 条旧记录',
        chFallbackTitle: '连续任务（{n} 步）',
        chRs_owner_stopped: '已手动暂停', chRs_manual_stage_override: '任务状态已手动调整，自动推进已停止',
        chRs_chain_expired: '已超过自动执行时限', chRs_all_tasks_settled: '全部步骤已在看板完成',
        chRs_worker_failed: '步骤执行中断，请查看详情', chRs_verification_failed: '步骤检查未通过',
        chRs_budget_exceeded: '已达到最大步数限制', chRs_vetoed: '已触发安全保护暂停', chRs_default: '执行已中断',
        chSt_queued: '排队中', chSt_running: '进行中', chSt_verifying: '核验中',
        chSt_waiting_owner: '待确认', chSt_done: '已完成', chSt_failed: '已中断', chSt_cancelled: '已暂停',
      },
    }

    const svgProps = s => ({
      width: s, height: s, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    })

    function IconCompass({ size = 16 }) {
      return h('svg', svgProps(size),
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('polygon', { points: '15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2' }),
        h('circle', { cx: 12, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }))
    }

    function IconShift({ size = 14 }) {
      return h('svg', svgProps(size),
        h('path', { d: 'M3 12a9 9 0 0 1 15.4-6.36L21 8' }),
        h('path', { d: 'M21 3v5h-5' }),
        h('path', { d: 'M21 12a9 9 0 0 1-15.4 6.36L3 16' }),
        h('path', { d: 'M8 16H3v5' }))
    }

    function IconBoardMini({ size = 14 }) {
      return h('svg', svgProps(size),
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
        h('line', { x1: 9, y1: 4, x2: 9, y2: 20 }),
        h('line', { x1: 15, y1: 4, x2: 15, y2: 20 }))
    }

    function IconPinMini({ size = 14, filled = false }) {
      return h('svg', { ...svgProps(size), fill: filled ? 'currentColor' : 'none' },
        h('path', { d: 'M12 17v5' }),
        h('path', { d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z' }))
    }

    const colorDot = (color, cls = 'cos-dt') => h('span', { className: cls, style: { background: color || '#6366f1' }, 'aria-hidden': true })

    const tf = (tFn, key, vars) => {
      let s = tFn(key)
      if (!vars) return s
      for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v))
      return s
    }

    const wrapTip = (label, node, side = 'top') => (Tooltip && label ? h(Tooltip, { label, side, delayMs: 420, portal: true }, node) : node)

    const trLookup = (tr, prefix, raw) => {
      if (!raw) return ''
      const key = `${prefix}${String(raw).toLowerCase().replaceAll('-', '_')}`
      const out = tr(key)
      return out === key ? (prefix === 'rs_' ? String(raw) : '') : out
    }

    const relTime = (tr, ts) => {
      const n = Number(ts)
      if (!Number.isFinite(n) || n <= 0) return ''
      const sec = Math.max(0, Math.floor((Date.now() - n) / 1000))
      if (sec < 60) return tr('tmNow')
      if (sec < 3600) return tf(tr, 'tmM', { n: Math.floor(sec / 60) })
      if (sec < 86400) return tf(tr, 'tmH', { n: Math.floor(sec / 3600) })
      return tf(tr, 'tmD', { n: Math.floor(sec / 86400) })
    }

    const STAGE_KEY = { Todo: 'sg_todo', 'In Progress': 'sg_prog', 'Needs Me': 'sg_wait', Review: 'sg_rev', Done: 'sg_done', Cancelled: 'sg_canc' }
    const stageLabel = (tr, name) => (name && STAGE_KEY[name] ? tr(STAGE_KEY[name]) : (name || ''))
    const stagesForProject = (stages, projectId) => {
      const list = Array.isArray(stages) ? stages : []
      const own = projectId ? list.filter(s => s.projectId === projectId) : []
      const scoped = own.length > 0 ? own : list.filter(s => !s.projectId)
      const order = { unstarted: 0, started: 1, completed: 2, cancelled: 3 }
      return scoped.toSorted((a, b) => ((order[a.category] ?? 9) - (order[b.category] ?? 9)) || ((a.position ?? 0) - (b.position ?? 0)))
    }

    const copyIdText = async text => {
      if (!text) return false
      if (isFn(writeClipboard)) {
        try { return (await writeClipboard(text)) !== false } catch {}
      }
      return false
    }

    const clippedText = (className, text, style) => h('span', { className, style, title: text }, text)
    const inboxTitle = (tr, it) => [it.title || it.subject, it.identifier].filter(Boolean).join(' · ') || trLookup(tr, 'kd_', it.kind) || tr('kd_needs_attention')

    const inboxDetail = (tr, it) => {
      const reason = it.kind === 'retro_candidate'
        ? (trLookup(tr, 'rr_', it.attentionReason) || tr('rTag'))
        : (it.attentionReason ? trLookup(tr, 'rs_', it.attentionReason) : trLookup(tr, 'kd_', it.kind))
      const parts = [reason, relTime(tr, it.ts)].filter(Boolean)
      return parts.join(' · ') || ''
    }

    const reviewDetail = (tr, r) => [
      r.identifier, tr((r.reviewStatus ?? r.state) === 'ready' ? 'stRd' : 'stFn'),
      stageLabel(tr, r.stage), relTime(tr, r.settledAt || r.updatedAt),
    ].filter(Boolean).join(' · ')

    const retroDetail = (tr, q) => [q.identifier, trLookup(tr, 'rr_', q.attentionReason) || tr('rTag'), relTime(tr, q.ts)].filter(Boolean).join(' · ')

    const COS_NOTICE_KINDS = new Set(['chief-of-staff', 'chief-of-staff-auto-relay', 'chief-of-staff-reply-only'])
    const COS_RECEIPT_TOOLS = new Set(['cos_dispatch', 'cos_steer', 'cos_artifact', 'cos_shift', 'board_write'])
    const isCosNoticeData = data => Boolean(data && typeof data === 'object' && COS_NOTICE_KINDS.has(data.source?.kind))
    const matchCosReceiptTool = (raw, includeBoard) => {
      if (typeof raw !== 'string' || !raw) return false
      const name = COS_RECEIPT_TOOLS.has(raw) ? raw : (raw.split(/[.:/]|__/).pop() || '')
      return COS_RECEIPT_TOOLS.has(name) && (includeBoard || name !== 'board_write')
    }
    const turnHasCosToolCache = new WeakMap()
    const turnHasCosTool = (snapshot, turnNum, includeBoard, isClosed = false) => {
      if (!snapshot || typeof turnNum !== 'number') return false
      const keys = snapshot.locations?.getTurn?.(turnNum)
      if (!Array.isArray(keys) || keys.length === 0) return false
      const flagKey = includeBoard ? 'withBoard' : 'withoutBoard'
      const cached = turnHasCosToolCache.get(keys)
      if (cached) {
        if (cached[flagKey] === true) return true
        if ((isClosed || cached.nodes === snapshot.nodes) && cached[flagKey] !== undefined) {
          return cached[flagKey]
        }
      }
      const seen = new Set()
      const scan = (block, depth) => {
        if (!block || typeof block !== 'object' || depth > 16) return false
        if (block.callId) {
          if (seen.has(block.callId)) return false
          seen.add(block.callId)
        }
        if (matchCosReceiptTool(block.name || block.call?.name || '', includeBoard)) return true
        if (Array.isArray(block.subCalls)) {
          for (const child of block.subCalls) {
            if (scan(child, depth + 1)) return true
          }
        }
        return false
      }
      let found = false
      for (const k of keys) {
        const node = snapshot.nodes?.get?.(k)
        if (node?.kind === 'tool-call' && node.data?.root && scan(node.data.root, 0)) {
          found = true
          break
        }
      }
      const nextCache = cached ?? {}
      nextCache.nodes = snapshot.nodes
      nextCache[flagKey] = found
      turnHasCosToolCache.set(keys, nextCache)
      return found
    }

    const extractToolText = block => {
      const list = Array.isArray(block?.content) ? block.content : (Array.isArray(block?.result?.content) ? block.result.content : null)
      if (list) return list.filter(c => c?.type === 'text' && isStr(c.text)).map(c => c.text).join('\n')
      return isStr(block?.result?.text) ? block.result.text : ''
    }

    const isFn = v => typeof v === 'function'
    const isComp = v => isFn(v) || (Boolean(v) && typeof v === 'object' && '$$typeof' in v)
    const isStr = v => typeof v === 'string'
    const btn = (p, ...c) => h(Button, { size: 'sm', ...p }, ...c)
    const part = (p, o, ...c) => h('span', { 'data-row-part': p, ...o }, ...c)

    const sortInboxItems = items => (Array.isArray(items) ? items.toSorted((a, b) => {
      const au = a?.kind === 'needs_attention' ? 1 : 0
      const bu = b?.kind === 'needs_attention' ? 1 : 0
      if (au !== bu) return bu - au
      return (Number(b?.ts) || 0) - (Number(a?.ts) || 0)
    }) : [])

    const inboxIcon = (it, dotSize = 10) => {
      if (it?.kind === 'needs_attention') return h(StateDot, { state: it.attentionReason === 'error' ? 'error' : 'warning', size: dotSize })
      if (it?.kind === 'retro_candidate' && IconSparkleRegular) return h(IconSparkleRegular, { size: dotSize + 4 })
      if (it?.kind === 'routine_due' && IconClockOutlineRegular) return h(IconClockOutlineRegular, { size: dotSize + 4 })
      return h(StateDot, { state: 'done', size: dotSize })
    }

    const deskAlertStats = view => {
      if (!view) return { blocked: 0, unread: 0, urgentInbox: 0, hasWarning: false }
      const keys = new Set()
      for (const r of (view.buckets?.needsAttention ?? [])) keys.add(r.taskId || r.sessionId || r.identifier || '')
      let urgentInbox = 0
      const unreadList = view.unconsumedInbox ?? []
      for (const e of unreadList) {
        if (e?.kind === 'needs_attention') {
          urgentInbox += 1
          keys.add(e.taskId || e.sessionId || e.id || '')
        }
      }
      for (const ny of (Array.isArray(view.needsYou?.active) ? view.needsYou.active : [])) {
        if (!ny || ny.snoozed) continue
        const isMirror = ny.persisted === false && ny.refs?.taskId && ny.sourceKey === `task:${ny.refs.taskId}`
        if (isMirror && keys.has(ny.refs.taskId)) continue
        if (ny.kind === 'decision' || ny.kind === 'grant_request' || ny.kind === 'pr_action') {
          keys.add(ny.sourceKey || ny.id || '')
        }
      }
      keys.delete('')
      const blocked = Math.max(keys.size, (view.buckets?.needsAttention?.length ?? 0), urgentInbox)
      return { blocked, unread: unreadList.length, urgentInbox, hasWarning: blocked > 0 }
    }

    const shallowEq = (a, b) => {
      if (Object.is(a, b)) return true
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
      if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
        for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false
        return true
      }
      const ak = Object.keys(a)
      const bk = Object.keys(b)
      if (ak.length !== bk.length) return false
      for (let i = 0; i < ak.length; i += 1) {
        const k = ak[i]
        if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) return false
      }
      return true
    }

    const panelRow = ({ cls, icon, title, detail, tip, onClick, onContextMenu, trail, menu }) => {
      const body = [
        icon ? part('icon', { 'aria-hidden': true }, icon) : null,
        detail ? part('lines', null, part('content', null, title), part('detail', null, detail)) : part('content', null, title),
      ]
      return h('div', {
        'data-session-panel-row': '',
        ...(cls ? { className: cls } : {}),
        ...(onContextMenu ? { onContextMenu } : {}),
        ...(tip ? { title: tip } : {}),
      },
      onClick ? h('button', { type: 'button', 'data-row-part': 'body', onClick }, ...body) : h('div', { 'data-row-part': 'body' }, ...body),
      trail ? part('trailing', null, trail) : null,
      menu ? part('menu', null, menu) : null)
    }

    return {
      name: NS,
      inject: ['locale', 'slots', 'remote', 'remote:models', 'sessions', 'uiWorkspace'],
      apply(ctx) {
        const offLocale = ctx.locale.register(NS, COPY)
        const t = ctx.locale.bind(NS)
        const getFetch = () => (isFn(globalThis.fetch) ? globalThis.fetch.bind(globalThis) : (ctx.get('remote')?.fetch?.bind(ctx.get('remote')) ?? null))
        const loadModelCatalog = async () => {
          const models = ctx.remote?.models ?? ctx.get('remote')?.models
          if (!isFn(models?.catalog)) return null
          const res = await models.catalog()
          if (!res?.ok) throw new Error(res?.error?.message || 'Model catalog unavailable')
          return res.value
        }

        let mutationSeq = 0
        let toastSeq = 0
        let toastTimer = null

        const fetchJson = async (path, opts = {}) => {
          const fn = getFetch()
          if (!fn) throw new Error('Network unavailable')
          const reqPath = path.startsWith('/') ? path : `/${path}`
          const method = opts.method || 'GET'
          const res = await fn(reqPath, {
            method,
            cache: 'no-store',
            headers: opts.body ? { 'content-type': 'application/json' } : undefined,
            body: opts.body ? JSON.stringify(opts.body) : undefined,
          })
          const data = await res.json().catch(() => ({}))
          if (!res.ok || data?.ok === false) throw Object.assign(new Error(data?.message || data?.error || `HTTP ${res.status}`), { status: res.status })
          if (method.toUpperCase() !== 'GET' && !opts.readOnly) {
            mutationSeq += 1
            lastStateEtag = null
          }
          return data
        }

        let snap = {
          loaded: false, busy: false, boardConnected: false, defaultDeskId: 'default',
          desks: [], fleet: [], templates: [], executionTargets: [],
          availableEngines: { dshAvailable: true, acpAvailable: false, acpProviders: [] },
          githubBridge: { available: false, read: false, write: false, allowedHosts: [], expectedAccountByHost: {}, authState: 'unavailable' },
          webhookConfig: { enabled: false, updatedAt: null },
          sessionMap: new Map(), sidebarDesks: [], pinnedDeskIds: readPinnedDesks(),
          totalOwnerAlertCount: 0, allBoardProjects: [], allBoardStages: [],
          projectClaimMap: {}, dispatchedSessions: {}, jumpRev: 0,
          routerMode: 'normal', revision: 0,
          selectedDeskId: 'default', pendingOpenModal: null, pendingOpenTab: null, pendingWikiPage: null, toast: null,
        }
        const listeners = new Set()
        const deskListeners = new Map()
        let activePanelCount = 0, lastStateEtag = null, inflight = null, inflightSeq = 0, refreshQueued = false, disposed = false
        let sseSource = null, sseConnected = false

        const totalSubscriberCount = () => {
          let total = listeners.size
          for (const set of deskListeners.values()) total += set.size
          return total
        }

        const notify = (changedDeskIds = null) => {
          for (const fn of listeners) { try { fn() } catch {} }
          if (changedDeskIds instanceof Set && changedDeskIds.size > 0) {
            for (const deskId of changedDeskIds) {
              const set = deskListeners.get(deskId)
              if (!set) continue
              for (const fn of set) { try { fn() } catch {} }
            }
          } else {
            for (const set of deskListeners.values()) {
              for (const fn of set) { try { fn() } catch {} }
            }
          }
        }

        const sameSessionFact = (a, b) => Boolean(a && b) && a.deskId === b.deskId && a.deskName === b.deskName && a.color === b.color && a.paused === b.paused && a.role === b.role && a.runningCount === b.runningCount && a.blockedCount === b.blockedCount && a.alertCount === b.alertCount
        const sameSidebarDesk = (a, b) => Boolean(a && b) && a.id === b.id && a.name === b.name && a.color === b.color && a.paused === b.paused && a.isDefault === b.isDefault && a.activeSessionId === b.activeSessionId && a.runningCount === b.runningCount && a.alertCount === b.alertCount

        const buildDeskIndexes = (desks, prevMap, prevSidebar, defaultDeskId = 'default') => {
          const list = Array.isArray(desks) ? desks : []
          const nextMap = new Map()
          const nextSidebar = []
          for (const view of list) {
            const d = view?.desk
            if (!d) continue
            const runningCount = Array.isArray(view.buckets?.running) ? view.buckets.running.length : 0
            const blockedCount = Array.isArray(view.buckets?.needsAttention) ? view.buckets.needsAttention.length : 0
            const alertCount = d.paused ? 0 : (Number(view.ownerAlertCount) || 0)
            const color = d.color || '#6366f1'
            const deskName = d.name || d.id
            const paused = Boolean(d.paused)
            const hist = Array.isArray(d.historySessionIds) ? d.historySessionIds : []
            for (const hid of hist) {
              if (!hid || nextMap.has(hid)) continue
              const cand = { deskId: d.id, deskName, color, paused, role: 'history', runningCount, blockedCount, alertCount }
              const prev = prevMap?.get(hid)
              nextMap.set(hid, sameSessionFact(prev, cand) ? prev : cand)
            }
            if (d.activeSessionId) {
              const cand = { deskId: d.id, deskName, color, paused, role: 'active', runningCount, blockedCount, alertCount }
              const prev = prevMap?.get(d.activeSessionId)
              nextMap.set(d.activeSessionId, sameSessionFact(prev, cand) ? prev : cand)
            }
            nextSidebar.push({ id: d.id, name: deskName, color, paused, isDefault: d.id === defaultDeskId, activeSessionId: d.activeSessionId || '', runningCount, alertCount })
          }
          const reuseSidebar = Array.isArray(prevSidebar) && prevSidebar.length === nextSidebar.length && prevSidebar.every((it, i) => sameSidebarDesk(it, nextSidebar[i]))
          return { sessionMap: nextMap, sidebarDesks: reuseSidebar ? prevSidebar : nextSidebar }
        }

        const deskViewSigCache = new WeakMap()
        const deskViewSigOf = view => {
          if (!view || typeof view !== 'object') return ''
          let sig = deskViewSigCache.get(view)
          if (sig === undefined) {
            try { sig = JSON.stringify(view) } catch { sig = '' }
            deskViewSigCache.set(view, sig)
          }
          return sig
        }

        const reconcileDeskViews = (prevDesks, nextDesks) => {
          const prevList = Array.isArray(prevDesks) ? prevDesks : []
          const nextList = Array.isArray(nextDesks) ? nextDesks : []
          const prevById = new Map()
          for (const v of prevList) {
            if (v?.desk?.id) prevById.set(v.desk.id, v)
          }
          let anyChanged = prevList.length !== nextList.length
          const changedIds = new Set()
          const merged = nextList.map((v, i) => {
            const id = v?.desk?.id
            const prev = id ? prevById.get(id) : null
            if (prev && deskViewSigOf(prev) === deskViewSigOf(v)) {
              if (prevList[i] !== prev) anyChanged = true
              return prev
            }
            anyChanged = true
            if (id) changedIds.add(id)
            return v
          })
          return { desks: anyChanged ? merged : prevList, changedIds }
        }

        const setSnap = (patch, changedDeskIds = null) => {
          const next = { ...snap, ...patch }
          if (patch && (Object.prototype.hasOwnProperty.call(patch, 'desks') || Object.prototype.hasOwnProperty.call(patch, 'defaultDeskId'))) {
            const idx = buildDeskIndexes(next.desks, snap.sessionMap, snap.sidebarDesks, next.defaultDeskId)
            next.sessionMap = idx.sessionMap
            next.sidebarDesks = idx.sidebarDesks
          }
          snap = next
          notify(changedDeskIds)
        }

        const togglePinDesk = deskId => {
          if (!deskId) return
          const cur = Array.isArray(snap.pinnedDeskIds) ? snap.pinnedDeskIds : []
          const next = cur.includes(deskId) ? cur.filter(id => id !== deskId) : [deskId, ...cur]
          writePinnedDesks(next)
          setSnap({ pinnedDeskIds: next })
        }

        const clearToastTimer = () => {
          if (toastTimer !== null) {
            clearTimeout(toastTimer)
            toastTimer = null
          }
        }

        const clearToast = id => {
          if (id !== undefined && snap.toast?.id !== id) return
          clearToastTimer()
          if (snap.toast !== null) setSnap({ toast: null })
        }

        const pushToast = (text, tone = 'info') => {
          if (!text) return
          if (isComp(Toast)) {
            clearToastTimer()
            toastSeq += 1
            const id = toastSeq
            const holdMs = tone === 'error' ? 4500 : 3000
            const durationMs = holdMs + TOAST_FADE_MS
            const expiresAt = Date.now() + durationMs
            setSnap({ toast: { id, text, tone, holdMs, expiresAt } })
            if (typeof setTimeout === 'function') {
              toastTimer = setTimeout(() => {
                toastTimer = null
                clearToast(id)
              }, durationMs + TOAST_TTL_BUFFER_MS)
            }
          } else if (tone === 'success') {
            Toast?.success?.(text)
          } else if (tone === 'error') {
            Toast?.error?.(text)
          }
        }

        const toastOk = msg => pushToast(msg, 'success')
        const toastErr = err => pushToast(tf(t, 'err', { msg: err?.message ?? String(err) }), 'error')

        const findViewBySession = (s, sid, includeHistory = false) => {
          const entry = s.sessionMap.get(sid)
          return entry && (includeHistory || entry.role === 'active') ? s.desks.find(v => v.desk.id === entry.deskId) ?? null : null
        }
        const findViewById = (s, id) => (id ? s.desks.find(v => v?.desk?.id === id) : null) ?? s.desks.find(v => v?.desk?.id === s.defaultDeskId) ?? s.desks[0] ?? null
        const resolveDeskIdForProject = (s, pid) => (pid && s.projectClaimMap?.[pid]?.deskId) || s.defaultDeskId || 'default'

        const applyDeskInboxLocal = (deskId, nextInbox) => {
          if (!Array.isArray(nextInbox)) return
          const desks = snap.desks.map(v => {
            if (v?.desk?.id !== deskId) return v
            const unconsumedInbox = nextInbox.filter(e => !e.consumedAt && !e.dismissedAt)
            const retroQueue = nextInbox.filter(e => e.kind === 'retro_candidate' && !e.dismissedAt)
            const keys = new Set((v.buckets?.needsAttention ?? []).map(r => r.taskId || r.sessionId).filter(Boolean))
            for (const e of unconsumedInbox) if (e.audience === 'owner') keys.add(e.taskId || e.sessionId || e.id)
            for (const ny of (Array.isArray(v.needsYou?.active) ? v.needsYou.active : [])) {
              if (!ny || ny.snoozed) continue
              const isMirror = ny.persisted === false && ny.refs?.taskId && ny.sourceKey === `task:${ny.refs.taskId}`
              if (isMirror && keys.has(ny.refs.taskId)) continue
              const nyKey = ny.sourceKey || ny.id
              if (nyKey) keys.add(nyKey)
            }
            return { ...v, inbox: nextInbox, unconsumedInbox, retroQueue, ownerAlertCount: keys.size }
          })
          const totalOwnerAlertCount = desks.reduce((acc, v) => acc + (v.desk?.paused ? 0 : (v.ownerAlertCount || 0)), 0)
          setSnap({ desks, totalOwnerAlertCount })
        }

        const applyFullStatePayload = data => {
          if (!data || typeof data !== 'object' || disposed) return snap
          const incomingDesks = Array.isArray(data.desks) ? data.desks : []
          const { desks } = reconcileDeskViews(snap.desks, incomingDesks)
          const defId = data.defaultDeskId || desks[0]?.desk?.id || 'default'
          const curSelected = desks.some(v => v.desk?.id === snap.selectedDeskId) ? snap.selectedDeskId : defId
          const nextRouterMode = data.routerMode === 'quiet' || data.routerMode === 'freeze' ? data.routerMode : 'normal'
          setSnap({
            loaded: true,
            boardConnected: Boolean(data.boardConnected),
            defaultDeskId: defId,
            desks,
            fleet: Array.isArray(data.fleet) ? data.fleet : [],
            templates: Array.isArray(data.templates) ? data.templates : [],
            executionTargets: Array.isArray(data.executionTargets) ? data.executionTargets : [],
            availableEngines: data.availableEngines && typeof data.availableEngines === 'object'
              ? {
                  dshAvailable: data.availableEngines.dshAvailable !== false,
                  acpAvailable: data.availableEngines.acpAvailable === true,
                  acpProviders: Array.isArray(data.availableEngines.acpProviders) ? data.availableEngines.acpProviders : [],
                }
              : { dshAvailable: true, acpAvailable: false, acpProviders: [] },
            githubBridge: data.githubBridge && typeof data.githubBridge === 'object'
              ? {
                  available: data.githubBridge.available === true,
                  read: data.githubBridge.read === true,
                  write: data.githubBridge.write === true,
                  allowedHosts: Array.isArray(data.githubBridge.allowedHosts) ? data.githubBridge.allowedHosts : [],
                  expectedAccountByHost: data.githubBridge.expectedAccountByHost && typeof data.githubBridge.expectedAccountByHost === 'object'
                    ? data.githubBridge.expectedAccountByHost
                    : {},
                  authState: typeof data.githubBridge.authState === 'string' ? data.githubBridge.authState : 'unavailable',
                }
              : { available: false, read: false, write: false, allowedHosts: [], expectedAccountByHost: {}, authState: 'unavailable' },
            webhookConfig: data.webhookConfig && typeof data.webhookConfig === 'object'
              ? { enabled: data.webhookConfig.enabled === true, updatedAt: data.webhookConfig.updatedAt ?? null }
              : { enabled: false, updatedAt: null },
            totalOwnerAlertCount: Number(data.totalOwnerAlertCount) || 0,
            allBoardProjects: Array.isArray(data.allBoardProjects) ? data.allBoardProjects : [],
            allBoardStages: Array.isArray(data.allBoardStages) ? data.allBoardStages : [],
            projectClaimMap: data.projectClaimMap && typeof data.projectClaimMap === 'object' ? data.projectClaimMap : {},
            dispatchedSessions: data.dispatchedSessions && typeof data.dispatchedSessions === 'object' && !Array.isArray(data.dispatchedSessions)
              ? data.dispatchedSessions
              : {},
            routerMode: nextRouterMode,
            revision: Number(data.revision) || snap.revision,
            selectedDeskId: curSelected,
          })
          return snap
        }

        const applyDeskPatchLocal = (deskId, nextView, summary = null) => {
          if (disposed || !deskId || !nextView?.desk?.id) return
          const prevList = Array.isArray(snap.desks) ? snap.desks : []
          let found = false
          let deskChanged = false
          const nextDesks = prevList.map(v => {
            if (v?.desk?.id !== deskId) return v
            found = true
            if (deskViewSigOf(v) === deskViewSigOf(nextView)) return v
            deskChanged = true
            return nextView
          })
          if (!found) {
            nextDesks.push(nextView)
            deskChanged = true
          }
          const patch = {}
          if (deskChanged) patch.desks = nextDesks
          if (summary && typeof summary === 'object') {
            if (typeof summary.totalOwnerAlertCount === 'number') patch.totalOwnerAlertCount = summary.totalOwnerAlertCount
            if (Array.isArray(summary.fleet)) patch.fleet = summary.fleet
            if (summary.dispatchedSessions && typeof summary.dispatchedSessions === 'object') patch.dispatchedSessions = summary.dispatchedSessions
            if (summary.routerMode === 'quiet' || summary.routerMode === 'freeze' || summary.routerMode === 'normal') {
              patch.routerMode = summary.routerMode
            }
            if (typeof summary.revision === 'number') patch.revision = summary.revision
          } else if (deskChanged) {
            patch.totalOwnerAlertCount = nextDesks.reduce((acc, v) => acc + (v.desk?.paused ? 0 : (Number(v.ownerAlertCount) || 0)), 0)
          }
          if (Object.keys(patch).length > 0) {
            setSnap(patch, new Set([deskId]))
          }
        }

        const applyMultiDeskPatch = payload => {
          if (disposed || !payload || typeof payload !== 'object') return
          const summary = payload.summary && typeof payload.summary === 'object' ? payload.summary : null
          const nextRouterMode = payload.routerMode ?? summary?.routerMode
          if (payload.deskId && payload.desk) {
            applyDeskPatchLocal(payload.deskId, payload.desk, {
              ...(summary ?? {}),
              ...(nextRouterMode ? { routerMode: nextRouterMode } : {}),
              ...(typeof payload.revision === 'number' ? { revision: payload.revision } : {}),
            })
            return
          }
          const incomingMap = payload.desks && typeof payload.desks === 'object' ? payload.desks : null
          if (!incomingMap) return
          const changedIds = new Set()
          const prevList = Array.isArray(snap.desks) ? snap.desks : []
          const seen = new Set()
          const nextDesks = prevList.map(v => {
            const id = v?.desk?.id
            if (!id || !Object.prototype.hasOwnProperty.call(incomingMap, id)) return v
            seen.add(id)
            const cand = incomingMap[id]
            if (!cand || deskViewSigOf(v) === deskViewSigOf(cand)) return v
            changedIds.add(id)
            return cand
          })
          for (const [id, cand] of Object.entries(incomingMap)) {
            if (!seen.has(id) && cand?.desk?.id) {
              nextDesks.push(cand)
              changedIds.add(id)
            }
          }
          const patch = {}
          if (changedIds.size > 0) patch.desks = nextDesks
          if (summary) {
            if (typeof summary.totalOwnerAlertCount === 'number') patch.totalOwnerAlertCount = summary.totalOwnerAlertCount
            if (Array.isArray(summary.fleet)) patch.fleet = summary.fleet
            if (summary.dispatchedSessions && typeof summary.dispatchedSessions === 'object') patch.dispatchedSessions = summary.dispatchedSessions
          }
          if (nextRouterMode === 'quiet' || nextRouterMode === 'freeze' || nextRouterMode === 'normal') {
            patch.routerMode = nextRouterMode
          }
          if (typeof payload.revision === 'number') patch.revision = payload.revision
          if (Object.keys(patch).length > 0) {
            setSnap(patch, changedIds.size > 0 ? changedIds : null)
          }
        }

        const refresh = async () => {
          const fn = getFetch()
          if (disposed || !fn) return snap
          if (inflight) {
            if (mutationSeq !== inflightSeq) refreshQueued = true
            return inflight
          }
          const reqSeq = mutationSeq
          inflightSeq = reqSeq
          const headers = lastStateEtag ? { 'if-none-match': lastStateEtag } : undefined
          inflight = fn('/chief-of-staff/state', { method: 'GET', cache: 'no-store', headers }).then(async res => {
            if (disposed) return snap
            if (res.status === 304) {
              const etag = res.headers?.get?.('etag')
              if (etag) lastStateEtag = etag
              return snap
            }
            const data = await res.json().catch(() => ({}))
            if (!res.ok || data?.ok === false || disposed) return snap
            const etag = res.headers?.get?.('etag')
            if (etag) lastStateEtag = etag
            return applyFullStatePayload(data)
          }).catch(() => snap).finally(() => {
            inflight = null
            if (!disposed && (refreshQueued || mutationSeq !== reqSeq)) {
              refreshQueued = false
              void refresh()
            }
          })
          return inflight
        }

        const refreshDesk = async deskId => {
          if (disposed || !deskId) return refresh()
          const fn = getFetch()
          if (!fn) return snap
          try {
            const res = await fn(`/chief-of-staff/desk?deskId=${encodeURIComponent(deskId)}`, { method: 'GET', cache: 'no-store' })
            const data = await res.json().catch(() => ({}))
            if (!res.ok || data?.ok === false || disposed || !data.desk) return snap
            applyDeskPatchLocal(deskId, data.desk, {
              ...(data.routerMode ? { routerMode: data.routerMode } : {}),
              ...(typeof data.revision === 'number' ? { revision: data.revision } : {}),
            })
          } catch {}
          return snap
        }

        const syncAfterMutation = async (deskId = null) => {
          if (disposed || sseConnected) return snap
          return deskId ? refreshDesk(deskId) : refresh()
        }

        const disconnectSse = () => {
          if (sseSource) {
            try { sseSource.close() } catch {}
            sseSource = null
          }
          sseConnected = false
        }

        const connectSse = () => {
          if (disposed || totalSubscriberCount() === 0 || (typeof document !== 'undefined' && document.hidden)) {
            disconnectSse()
            return
          }
          if (typeof EventSource !== 'function') {
            if (!snap.loaded) void refresh()
            return
          }
          if (sseSource) return
          const es = new EventSource('/chief-of-staff/events')
          sseSource = es
          es.onopen = () => {
            if (sseSource === es) sseConnected = true
          }
          es.onerror = () => {
            if (sseSource === es) sseConnected = false
          }
          es.addEventListener('snapshot', ev => {
            if (disposed || sseSource !== es) return
            sseConnected = true
            try { applyFullStatePayload(JSON.parse(ev.data)) } catch {}
          })
          es.addEventListener('patch', ev => {
            if (disposed || sseSource !== es) return
            sseConnected = true
            try { applyMultiDeskPatch(JSON.parse(ev.data)) } catch {}
          })
          es.addEventListener('router_mode', ev => {
            if (disposed || sseSource !== es) return
            sseConnected = true
            try {
              const data = JSON.parse(ev.data)
              const nextMode = data?.routerMode === 'quiet' || data?.routerMode === 'freeze' ? data.routerMode : 'normal'
              if (snap.routerMode !== nextMode) {
                setSnap({ routerMode: nextMode, revision: Number(data?.revision) || snap.revision })
              }
            } catch {}
          })
        }

        const enterActivePanel = () => {
          activePanelCount += 1
          connectSse()
          return () => { activePanelCount = Math.max(0, activePanelCount - 1); connectSse() }
        }

        const onWakeVisibility = () => {
          if (disposed) return
          if (typeof document !== 'undefined' && document.hidden) { disconnectSse(); return }
          connectSse()
        }

        if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onWakeVisibility)
        if (typeof window !== 'undefined') window.addEventListener?.('focus', onWakeVisibility)

        const subscribe = fn => {
          listeners.add(fn)
          connectSse()
          return () => { listeners.delete(fn); connectSse() }
        }

        const subscribeDesk = (deskId, fn) => {
          if (!deskId || typeof fn !== 'function') return subscribe(fn)
          let set = deskListeners.get(deskId)
          if (!set) {
            set = new Set()
            deskListeners.set(deskId, set)
          }
          set.add(fn)
          connectSse()
          return () => {
            set.delete(fn)
            if (set.size === 0) deskListeners.delete(deskId)
            connectSse()
          }
        }

        const useLocaleRev = () => React.useSyncExternalStore(
          fn => ctx.locale.subscribe(fn),
          () => ctx.locale.getSnapshot().revision,
          () => 0,
        )

        const EMPTY_LIST = Object.freeze([])

        const useSlice = selector => {
          useLocaleRev()
          const cacheRef = React.useRef({ has: false, val: undefined })
          const getSelection = () => {
            const next = selector(snap)
            const c = cacheRef.current
            if (c.has && shallowEq(c.val, next)) return c.val
            c.has = true
            c.val = next
            return next
          }
          return React.useSyncExternalStore(subscribe, getSelection, getSelection)
        }

        const useDeskSlice = (deskId, selector) => {
          useLocaleRev()
          const cacheRef = React.useRef({ has: false, val: undefined })
          const sub = React.useCallback(cb => (deskId ? subscribeDesk(deskId, cb) : subscribe(cb)), [deskId])
          const getSelection = () => {
            const view = deskId ? (snap.desks.find(v => v?.desk?.id === deskId) ?? null) : null
            const next = selector(view, snap)
            const c = cacheRef.current
            if (c.has && shallowEq(c.val, next)) return c.val
            c.has = true
            c.val = next
            return next
          }
          return React.useSyncExternalStore(sub, getSelection, getSelection)
        }

        const jumpedFromDesk = new Map()
        let jumpRev = 0

        const recordJumpOrigin = (targetSid, fromDeskId) => {
          if (!isStr(targetSid) || !targetSid || !isStr(fromDeskId) || !fromDeskId) return
          const prev = jumpedFromDesk.get(targetSid)
          if (prev !== undefined) jumpedFromDesk.delete(targetSid)
          jumpedFromDesk.set(targetSid, fromDeskId)
          while (jumpedFromDesk.size > MAX_JUMP_ORIGINS) {
            const oldest = jumpedFromDesk.keys().next().value
            if (oldest === undefined) break
            jumpedFromDesk.delete(oldest)
          }
          if (prev !== fromDeskId) {
            jumpRev += 1
            setSnap({ jumpRev })
          }
        }

        const resolveReturnDeskId = (s, sid) => {
          if (!sid || findViewBySession(s, sid)) return ''
          const deskId = s.dispatchedSessions?.[sid] || jumpedFromDesk.get(sid) || ''
          if (!deskId) return ''
          return s.desks.some(v => v?.desk?.id === deskId) ? deskId : ''
        }

        const openSession = (sid, fromDeskId = null) => {
          if (!sid) return
          if (isStr(fromDeskId) && fromDeskId) recordJumpOrigin(sid, fromDeskId)
          ctx.get('uiWorkspace')?.openSession?.(sid)
          ctx.get('layout')?.selectPanel?.(null)
          void Promise.resolve(ctx.get('sessions')?.refresh?.()).catch(() => {})
        }

        const openArtifact = (artifactId, sessionId) => {
          if (typeof artifactId !== 'string' || !/^[\w-]{1,160}$/.test(artifactId)) return
          const layout = ctx.get('layout')
          if (typeof layout?.navigatePanel !== 'function') {
            toastErr(t('artifactUnavailable'))
            return
          }
          void Promise.resolve(layout.navigatePanel('artifacts', { params: { artifactId, sessionId } })).then(res => {
            if (!res?.handled) toastErr(t('artifactUnavailable'))
          }).catch(() => toastErr(t('artifactUnavailable')))
        }

        const navigatePanel = (panelId, target = null) => {
          const layout = ctx.get('layout')
          if (typeof layout?.navigatePanel === 'function') {
            void Promise.resolve(layout.navigatePanel(panelId, target && typeof target === 'object' ? { params: target } : undefined))
              .then(res => { if (!res?.handled) layout.selectPanel?.(panelId) })
              .catch(() => layout.selectPanel?.(panelId))
            return true
          }
          layout?.selectPanel?.(panelId)
          return false
        }

        const openBoard = (target = null) => navigatePanel('task-board', target && typeof target === 'object' ? target : (target ? { taskId: target } : null))

        const deskBoardTarget = desk => (desk?.id
          ? {
              deskId: desk.id,
              ...(desk.scope === 'standalone' && desk.defaultProjectId
                ? { projectId: desk.defaultProjectId }
                : (desk.scope === 'projects' && desk.projectIds?.length === 1 ? { projectId: desk.projectIds[0] } : null)),
            }
          : null)

        const openBoardTask = (r, sid = '', source) => openBoard({
          source,
          ...(r?.taskId || r?.identifier ? { taskId: r.taskId || r.identifier } : {}),
          ...(r?.projectId ? { projectId: r.projectId } : {}),
          ...(sid ? { sessionId: sid } : {}),
        })

        const openBoardRoutine = (r, sid = '', source) => openBoard({
          source,
          layout: 'routines',
          ...(r?.routineId || r?.identifier ? { routineId: r.routineId || r.identifier } : {}),
          ...(r?.projectId ? { projectId: r.projectId } : {}),
          ...(sid ? { sessionId: sid } : {}),
        })

        const openDeskPanel = (deskId = null, modalMode = null, tab = null, wikiPage = null, switchPanel = true) => {
          const patch = { ...(deskId ? { selectedDeskId: deskId } : {}), ...(modalMode ? { pendingOpenModal: modalMode } : {}), ...(tab ? { pendingOpenTab: tab } : {}), ...(wikiPage ? { pendingWikiPage: wikiPage } : {}) }
          if (Object.keys(patch).length > 0) setSnap(patch)
          if (switchPanel) ctx.get('layout')?.selectPanel?.(PANEL_ID)
        }

        const openItemTarget = (it, deskId, sid = '', source) => {
          const fromId = deskId || findViewBySession(snap, sid)?.desk?.id || null
          if (it?.sessionId) openSession(it.sessionId, fromId)
          else if (it?.kind === 'routine_due' && (it.routineId || it.identifier)) openBoardRoutine(it, sid, source)
          else if (it?.taskId || it?.identifier) openBoardTask(it, sid, source)
          else openDeskPanel(deskId)
        }

        const applyNav = (params, switchPanel) => {
          const tg = params ?? {}
          const str = v => (isStr(v) && v ? v : null)
          const deskId = str(tg.deskId) || (str(tg.projectId) ? resolveDeskIdForProject(snap, tg.projectId) : null)
          const wikiPage = str(tg.wikiPage)
          if (tg.filters || snap.pendingReturn) setSnap({ pendingReturn: tg.filters ? tg : null })
          openDeskPanel(deskId, str(tg.modal), str(tg.tab) || (wikiPage ? 'wiki' : null), wikiPage, switchPanel)
          return { handled: true }
        }
        let offNav = null
        ctx.inject?.(['layout'], scope => {
          if (typeof scope.layout?.registerPanelNavigator !== 'function') return
          offNav?.()
          offNav = scope.layout.registerPanelNavigator(PANEL_ID, target => applyNav(target?.params ?? null, true))
        })
        ctx.inject?.(['toolLens'], scope => {
          if (typeof scope.toolLens?.registerPathResolver !== 'function') return
          const cleanSeg = seg => (!seg || seg.startsWith('_') || seg.endsWith('.conflict') || seg.endsWith('.conflict.md') || seg.endsWith('.error.json') ? '' : seg)
          scope.effect(() => scope.toolLens.registerPathResolver({
            id: PANEL_ID,
            kind: 'cos',
            order: 10,
            panelId: PANEL_ID,
            icon: IconCompass,
            highlightIcon: 'edit',
            matchPath({ dshFsRel, locale }) {
              if (!/^fs\/board\/chief-of-staff(?:\/|$)/.test(dshFsRel)) return null
              const cm = /^fs\/board\/chief-of-staff\/desks\/([^/]+)(?:\/wiki\/(.+\.md))?/.exec(dshFsRel)
              const deskId = cleanSeg(cm?.[1] ?? '')
              const wikiPage = cm?.[2] ?? ''
              const zh = locale === 'zh'
              return {
                label: zh ? '在参谋长打开' : 'Open in Chief of Staff',
                title: zh ? '在参谋长面板中打开' : 'Open in Chief of Staff panel',
                highlightLabel: zh ? '参谋长笔记' : 'Chief of Staff',
                ...(deskId ? { entityId: deskId } : {}),
                params: {
                  ...(deskId ? { deskId } : {}),
                  ...(wikiPage ? { tab: 'wiki', wikiPage } : {}),
                },
              }
            },
          }), 'chief-of-staff: tool-lens path resolver')
        })

        const runBusy = async fn => {
          setSnap({ busy: true })
          try { return await fn() } catch (err) { toastErr(err); return null } finally { setSnap({ busy: false }) }
        }

        const activateSession = (opts = {}) => runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/activate', { method: 'POST', body: opts })
          await syncAfterMutation(res?.deskId || opts.deskId || null)
          if (res.sessionId && opts.open !== false) openSession(res.sessionId)
          return res
        })

        const triggerShift = (deskId, opts = '') => runBusy(async () => {
          const view = findViewById(snap, deskId)
          const extra = isStr(opts) ? { handoffNote: opts } : (opts || {})
          const handoffNote = isStr(extra.handoffNote) ? extra.handoffNote : ''
          const rawSel = extra.modelSelection
          const modelSelection = rawSel && isStr(rawSel.provider) && rawSel.provider.trim() && isStr(rawSel.model) && rawSel.model.trim()
            ? {
                provider: rawSel.provider.trim(),
                model: rawSel.model.trim(),
                ...(isStr(rawSel.reasoningEffort) && rawSel.reasoningEffort.trim()
                  ? { reasoningEffort: rawSel.reasoningEffort.trim() }
                  : {}),
              }
            : undefined
          const targetDeskId = view?.desk?.id ?? deskId
          const res = await fetchJson('/chief-of-staff/shift', {
            method: 'POST',
            body: {
              deskId: targetDeskId,
              handoffNote,
              sendKickoff: extra.sendKickoff !== false,
              ...(modelSelection ? { modelSelection } : {}),
            },
          })
          await syncAfterMutation(targetDeskId)
          if (res.sessionId) openSession(res.sessionId)
          toastOk(tf(t, 'okSh', { name: res.desk?.name || view?.desk?.name || '' }))
          return res
        })

        const syncInbox = (deskId, { dismiss = false, ids = null } = {}) => runBusy(async () => {
          const view = findViewById(snap, deskId)
          const body = { deskId, dismiss, sendToDesk: !dismiss, ...(Array.isArray(ids) && ids.length > 0 ? { ids } : { all: true }) }
          const res = await fetchJson('/chief-of-staff/consume-inbox', { method: 'POST', body })
          if (Array.isArray(res.inbox)) applyDeskInboxLocal(deskId, res.inbox)
          await syncAfterMutation(deskId)
          if (dismiss) toastOk(t('okDm'))
          else if (res.sent !== false) {
            const targetView = findViewById(snap, res.deskId || deskId) || view
            if (res.sessionId && view?.desk?.activeSessionId !== res.sessionId) openSession(res.sessionId)
            toastOk(tf(t, 'okSy', { name: targetView?.desk?.name || '' }))
          }
          return res
        })

        const triggerRetro = (deskId, item) => runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/retro', {
            method: 'POST',
            body: { deskId, action: 'trigger', id: item.id, taskId: item.taskId, identifier: item.identifier, sessionId: item.sessionId },
          })
          await syncAfterMutation(deskId)
          if (res.sessionId) openSession(res.sessionId)
          toastOk(t('okRt'))
          return res
        })

        const dismissRetro = (deskId, id) => (id ? runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/retro', { method: 'POST', body: { deskId, action: 'dismiss', id } })
          if (Array.isArray(res.inbox)) applyDeskInboxLocal(deskId, res.inbox)
          await syncAfterMutation(deskId)
          toastOk(t('okRDm'))
          return res
        }) : null)

        const togglePauseDesk = desk => runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/desks', { method: 'POST', body: { action: 'pause', deskId: desk.id, paused: !desk.paused } })
          await syncAfterMutation(desk.id)
          toastOk(res.desk?.paused ? t('okPs') : t('okRs'))
          return res
        })

        const runTaskAction = (body, okMsg) => runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/task-action', { method: 'POST', body })
          await syncAfterMutation(body?.deskId || null)
          if (okMsg) {
            const status = res.alreadyAtTarget ? tf(t, 'alreadyAt', { stage: stageLabel(t, res.stage) }) : okMsg
            pushToast([res.taskTitle || res.title, res.identifier, res.autoStartError ? t('createdOnly') : status].filter(Boolean).join(' · '), res.autoStartError ? 'error' : 'success')
          }
          return res
        })

        const stopChain = (deskId, chainId, reason = 'owner_stopped') => runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/chain', {
            method: 'POST',
            body: { deskId, action: 'stop_chain', chainId, reason },
          })
          if (res?.desk) applyDeskPatchLocal(deskId, res.desk)
          else await syncAfterMutation(deskId)
          toastOk(t('chStopOk'))
          return res
        })

        const resumeChain = (deskId, chainId, fromTaskId = null) => runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/chain', {
            method: 'POST',
            body: { deskId, action: 'resume_chain', chainId, ...(fromTaskId ? { fromTaskId } : {}) },
          })
          if (res?.desk) applyDeskPatchLocal(deskId, res.desk)
          else await syncAfterMutation(deskId)
          toastOk(t('chResumeOk'))
          return res
        })

        const clearEndedChains = (deskId, chainIds = null) => runBusy(async () => {
          const res = await fetchJson('/chief-of-staff/chain', {
            method: 'POST',
            body: {
              deskId,
              action: 'clear_ended',
              ...(Array.isArray(chainIds) && chainIds.length > 0 ? { chainIds } : {}),
            },
          })
          if (res?.desk) applyDeskPatchLocal(deskId, res.desk)
          else await syncAfterMutation(deskId)
          toastOk(t('chClearOk'))
          return res
        })

        const openDeskChat = async (opts = {}) => {
          const norm = isStr(opts) ? { deskId: opts } : (opts || {})
          if (!snap.loaded) await refresh()
          const targetId = norm.deskId || (norm.projectId ? resolveDeskIdForProject(snap, norm.projectId) : snap.defaultDeskId)
          const view = findViewById(snap, targetId)
          if (view?.desk?.activeSessionId) {
            setSnap({ selectedDeskId: view.desk.id })
            openSession(view.desk.activeSessionId)
            return
          }
          await activateSession({ deskId: view?.desk?.id ?? targetId, createNew: true, sendInitialBrief: true, open: true })
        }

        const handTaskToCoS = async ({ identifier, taskId, title, projectId } = {}) => {
          if (!snap.loaded) await refresh()
          const targetId = resolveDeskIdForProject(snap, projectId)
          const res = await activateSession({ deskId: targetId, projectId, open: true })
          const sid = res?.sessionId ?? findViewById(snap, targetId)?.desk?.activeSessionId
          if (!sid) return
          const ref = identifier || taskId || ''
          await fetchJson('/chief-of-staff/retro', {
            method: 'POST',
            body: {
              deskId: res?.deskId ?? targetId,
              action: 'enqueue',
              taskId: taskId ?? null,
              identifier: ref || null,
              title: title ?? null,
              projectId: projectId ?? null,
              summary: `Owner handed ${ref}${title ? ` (${title})` : ''} from Task Board to Chief of Staff`,
              reason: 'owner_handoff',
            },
          }).catch(() => {})
          await syncAfterMutation(res?.deskId ?? targetId)
          openSession(sid)
        }

        let cachedBusSnapRef = null
        let cachedBusSnapshot = null
        const getBusSnapshot = () => {
          if (cachedBusSnapRef === snap && cachedBusSnapshot) return cachedBusSnapshot
          cachedBusSnapRef = snap
          cachedBusSnapshot = {
            loaded: snap.loaded,
            defaultDeskId: snap.defaultDeskId,
            desks: snap.desks.map(v => ({
              id: v.desk.id,
              name: v.desk.name,
              color: v.desk.color,
              scope: v.desk.scope,
              paused: v.desk.paused === true,
              projectIds: v.desk.projectIds ?? [],
              defaultProjectId: v.desk.defaultProjectId ?? null,
              runningCount: v.buckets?.running?.length ?? 0,
              alertCount: deskAlertStats(v).blocked,
            })),
            projectClaimMap: snap.projectClaimMap,
            dispatchedSessions: snap.dispatchedSessions,
          }
          return cachedBusSnapshot
        }

        const isNoticeHandledByActiveSeat = (sid, notice) => {
          if (!sid || !notice || typeof notice !== 'object') return false
          const view = findViewBySession(snap, sid)
          if (!view) return false
          const ref = notice.entityRef && typeof notice.entityRef === 'object' ? notice.entityRef : {}
          const deskId = view.desk?.id || ''
          if (deskId && ref.deskId && ref.deskId !== deskId) return false
          if (deskId && ref.kind === 'desk' && ref.id && ref.id !== deskId) return false
          const noticeType = typeof notice.type === 'string' ? notice.type : ''
          const noticeIds = new Set(
            [
              notice.id, notice.key, notice.noticeKey, notice.dedupeKey, notice.eventId,
              ref.id, ref.taskId, ref.sessionId, ref.artifactId, ref.identifier, ref.chainId, ref.proposalId,
            ].filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()),
          )
          const compositeKeys = [notice.dedupeKey, notice.noticeKey]
            .filter(v => typeof v === 'string' && v.trim())
            .map(v => v.trim())
          const matchesToken = token => {
            if (typeof token !== 'string') return false
            const trimmed = token.trim()
            if (!trimmed) return false
            if (noticeIds.has(trimmed)) return true
            for (const key of compositeKeys) {
              if (key === trimmed) return true
              const idx = key.indexOf(trimmed)
              if (idx < 0) continue
              const before = idx === 0 ? '' : key[idx - 1]
              const after = idx + trimmed.length >= key.length ? '' : key[idx + trimmed.length]
              const leftOk = !before || before === ':' || before === '/' || before === ' '
              const rightOk = !after || after === ':' || after === '/' || after === ' '
              if (leftOk && rightOk) return true
            }
            return false
          }
          const matchesAny = (...vals) => vals.some(matchesToken)
          let surfacedInSeat = false
          const activeNy = Array.isArray(view.needsYou?.active) ? view.needsYou.active : EMPTY_LIST
          for (const it of activeNy) {
            if (!it) continue
            if (matchesAny(it.id, it.refs?.taskId, it.refs?.sessionId, it.refs?.artifactId, it.refs?.identifier, it.refs?.chainId, it.refs?.proposalId)) {
              surfacedInSeat = true
              break
            }
          }
          if (!surfacedInSeat) {
            const surfacedBuckets = [
              ...(Array.isArray(view.buckets?.needsAttention) ? view.buckets.needsAttention : EMPTY_LIST),
              ...(Array.isArray(view.buckets?.ready) ? view.buckets.ready : EMPTY_LIST),
              ...(Array.isArray(view.buckets?.awaitingReview) ? view.buckets.awaitingReview : EMPTY_LIST),
            ]
            for (const r of surfacedBuckets) {
              if (r && matchesAny(r.taskId, r.sessionId, r.identifier, r.artifactId)) {
                surfacedInSeat = true
                break
              }
            }
          }
          if (!surfacedInSeat) {
            const chains = Array.isArray(view.chains) ? view.chains : EMPTY_LIST
            for (const ch of chains) {
              if (!ch) continue
              if (matchesAny(ch.chainId, ch.activeStepTaskId)) {
                surfacedInSeat = true
                break
              }
              if (ch.status === 'active' && Array.isArray(ch.steps)) {
                for (const step of ch.steps) {
                  if (step && matchesAny(step.taskId, step.identifier, step.sessionId)) {
                    surfacedInSeat = true
                    break
                  }
                }
                if (surfacedInSeat) break
              }
            }
          }
          if (!surfacedInSeat) {
            const unconsumed = Array.isArray(view.unconsumedInbox) ? view.unconsumedInbox : EMPTY_LIST
            for (const ev of unconsumed) {
              if (ev && matchesAny(ev.id, ev.taskId, ev.sessionId, ev.identifier)) {
                surfacedInSeat = true
                break
              }
            }
          }
          // Cross-session critical alerts (e.g. approval/router errors from other sessions) must never be silenced
          // unless they explicitly refer to this active CoS seat session itself.
          const isCrossSessionCritical = notice.severity === 'critical' && (
            (Boolean(ref.sessionId) && ref.sessionId !== sid)
            || noticeType === 'grok.act.approval_required'
            || noticeType.startsWith('router.')
          )
          if (isCrossSessionCritical && ref.sessionId !== sid) return false
          if (surfacedInSeat) return true
          if (ref.sessionId && ref.sessionId === sid) return true
          if (deskId && ref.kind === 'desk' && ref.id === deskId) return true
          if (notice.source === 'chief-of-staff' && (!ref.deskId || ref.deskId === deskId)) return true
          return false
        }

        const bus = {
          version: 6,
          subscribe,
          subscribeDesk,
          isActiveSession: sid => Boolean(findViewBySession(snap, sid)),
          getActiveDeskId: sid => findViewBySession(snap, sid)?.desk?.id ?? null,
          isNoticeHandledByActiveSeat,
          getActiveSessionId: deskId => findViewById(snap, deskId)?.desk?.activeSessionId ?? null,
          getSnapshot: getBusSnapshot,
          refresh: () => refresh(),
          refreshDesk: deskId => refreshDesk(deskId),
          openDesk: opts => void openDeskChat(opts),
          openDeskPanel: (deskId, modalMode, tab, wikiPage) => openDeskPanel(deskId, modalMode, tab, wikiPage),
          handTaskToCoS: info => void handTaskToCoS(info),
        }
        if (typeof window !== 'undefined') {
          window.__DSH_COS__ = bus
          const hooks = globalThis.__DSH_COS_READY_HOOKS__
          if (hooks instanceof Set) {
            for (const fn of Array.from(hooks)) {
              try { fn(bus) } catch {}
            }
          }
          notify()
        }

        function CosToastHost() {
          const toast = useSlice(s => s.toast)
          if (!isComp(Toast) || !toast || toast.expiresAt <= Date.now()) return null
          return h(Toast, {
            key: toast.id,
            text: toast.text,
            tone: toast.tone === 'success' ? 'success' : undefined,
            icon: toast.tone === 'error' ? h(IconWarningTriangleOutlineRegular, { size: 15 }) : undefined,
            holdMs: toast.holdMs,
            onDone: () => clearToast(toast.id),
          })
        }

        function SidebarBadge({ wide, t: stT }) {
          const tr = stT ?? t
          const { total: n, blocked, unread } = useSlice(s => {
            const seenBlocked = new Set()
            const seenUnread = new Set()
            const seenAll = new Set()
            let fallbackBlocked = 0
            let fallbackUnread = 0
            for (const v of s.desks) {
              if (v?.desk?.paused) continue
              const attn = Array.isArray(v.buckets?.needsAttention) ? v.buckets.needsAttention : []
              const unconsumed = Array.isArray(v.unconsumedInbox) ? v.unconsumedInbox : []
              const nyActive = Array.isArray(v.needsYou?.active) ? v.needsYou.active.filter(it => it && !it.snoozed) : []
              if (attn.length === 0 && unconsumed.length === 0 && nyActive.length === 0) {
                const st = deskAlertStats(v)
                fallbackBlocked += st.blocked
                fallbackUnread += st.unread
                continue
              }
              for (const r of attn) {
                const k = r?.taskId || r?.sessionId || r?.identifier
                if (k) { seenBlocked.add(k); seenAll.add(k) }
              }
              for (const e of unconsumed) {
                if (e?.audience !== 'owner') continue
                const k = e.taskId || e.sessionId || e.id
                if (!k) continue
                seenAll.add(k)
                if (e.kind === 'needs_attention' || e.mailKind === 'escalation' || e.eventType === 'paseo.run.failed' || e.eventType === 'paseo.run.attention') {
                  seenBlocked.add(k)
                } else {
                  seenUnread.add(k)
                }
              }
              for (const ny of nyActive) {
                const isMirror = ny.persisted === false && ny.refs?.taskId && ny.sourceKey === `task:${ny.refs.taskId}`
                if (isMirror && seenAll.has(ny.refs.taskId)) continue
                const k = ny.sourceKey || ny.id
                if (!k) continue
                seenAll.add(k)
                if (ny.kind === 'decision' || ny.kind === 'grant_request' || ny.kind === 'pr_action') {
                  seenBlocked.add(k)
                } else {
                  seenUnread.add(k)
                }
              }
            }
            const b = seenBlocked.size + fallbackBlocked
            const u = seenUnread.size + fallbackUnread
            const total = seenAll.size > 0 ? (seenAll.size + fallbackBlocked + fallbackUnread) : s.totalOwnerAlertCount
            return { total, blocked: b, unread: u }
          })
          if (n <= 0) return null
          const isWarn = blocked > 0
          const tip = isWarn ? tf(tr, 'alTip', { n: blocked }) : tf(tr, 'unTip', { n: unread || n })
          const el = h('span', { className: `cos-bd${isWarn ? ' is-w' : ''}`, 'data-wide': wide ? '' : undefined, 'aria-label': tip }, n > 99 ? '99+' : String(n))
          return wrapTip(tip, el, 'right')
        }

        function SessionRowTrailing({ sessionId, t: stT }) {
          const tr = stT ?? t
          const fact = useSlice(s => {
            const f = s.sessionMap.get(sessionId)
            return f && f.role === 'active' ? f : null
          })
          if (!fact) return null
          return h('span', {
            className: fact.paused ? 'cos-rt is-ps' : 'cos-rt',
            style: { '--cos-c': fact.color },
          }, tr('rowTag'))
        }

        function SessionRowHover({ sessionId, t: stT }) {
          const tr = stT ?? t
          const fact = useSlice(s => s.sessionMap.get(sessionId) ?? null)
          if (!fact) return null
          const parts = []
          if (fact.runningCount > 0) parts.push(tf(tr, 'hvRun', { n: fact.runningCount }))
          if (fact.blockedCount > 0) parts.push(tf(tr, 'hvBlk', { n: fact.blockedCount }))
          if (fact.paused) parts.push(tr('paused'))
          if (parts.length === 0) parts.push(tr('hvIdle'))
          return h('div', { className: 'cos-rh' },
            h('span', { className: 'cos-rh-ic', style: { '--cos-c': fact.color }, 'aria-hidden': true }, h(IconCompass, { size: 14 })),
            h('div', { className: 'cos-rh-bd' },
              h('div', { className: 'cos-rh-t' }, tf(tr, fact.role === 'active' ? 'rowHdAct' : 'rowHdHis', { name: fact.deskName })),
              h('div', { className: 'cos-rh-m' }, parts.join(' · '))))
        }

        function useSidebarSessionState(items) {
          const itemsRef = React.useRef(items)
          itemsRef.current = items
          const cacheRef = React.useRef(EMPTY_SB_SESS)
          const subSess = React.useCallback(fn => {
            const offs = []
            const sl = ctx.sessions?.list
            const pi = ctx.get('layout')?.panelInfo
            if (isFn(sl?.subscribe)) offs.push(sl.subscribe(fn))
            if (isFn(pi?.subscribe)) offs.push(pi.subscribe(fn))
            return () => { for (const off of offs) { try { off?.() } catch {} } }
          }, [])
          const getSnapshot = React.useCallback(() => {
            const list = itemsRef.current
            if (!Array.isArray(list) || list.length === 0) return EMPTY_SB_SESS
            const byId = ctx.sessions?.list?.getSnapshot?.()?.byId
            if (!byId || typeof byId !== 'object') return EMPTY_SB_SESS
            const panelActive = ctx.get('layout')?.panelInfo?.getSnapshot?.()?.activePanelId != null
            let currentDeskId = ''
            let runningKey = ''
            for (let i = 0; i < list.length; i += 1) {
              const it = list[i]
              const s = it.activeSessionId ? byId[it.activeSessionId] : null
              if (!s) continue
              if (!panelActive && !currentDeskId && (s.retainedBy?.mainView ?? 0) > 0) currentDeskId = it.id
              if (s.running) runningKey = runningKey ? `${runningKey}\0${it.id}` : it.id
            }
            const prev = cacheRef.current
            if (prev.currentDeskId === currentDeskId && prev.runningKey === runningKey) return prev
            const next = { currentDeskId, runningKey }
            cacheRef.current = next
            return next
          }, [])
          return React.useSyncExternalStore(subSess, getSnapshot, () => EMPTY_SB_SESS)
        }

        function SidebarDeskRow({ item, pinned, active, running, tr }) {
          const statusParts = []
          if (item.alertCount > 0) statusParts.push(tf(tr, 'alTip', { n: item.alertCount }))
          else if (item.runningCount > 0) statusParts.push(tf(tr, 'hvRun', { n: item.runningCount }))
          else if (item.paused) statusParts.push(tr('paused'))
          const aria = statusParts.length > 0 ? `${tf(tr, 'sbGo', { name: item.name })} · ${statusParts.join(' · ')}` : tf(tr, 'sbGo', { name: item.name })
          const badgeCls = item.alertCount > 0 ? 'cos-sb-dot is-al' : (running ? 'cos-sb-dot is-rn' : '')
          const init = item.id === 'default' ? '' : deskInitial(item.name)
          const PinGlyph = pinned ? IconPinFillRegular : IconPinOutlineRegular
          const pinLabel = tr(pinned ? 'sbUnpin' : 'sbPin')
          return h('div', { className: `cos-sb-row${active ? ' is-act' : ''}${item.paused ? ' is-ps' : ''}` },
            h('button', {
              type: 'button',
              className: 'cos-sb-main',
              'aria-label': aria,
              'aria-current': active ? 'page' : undefined,
              title: statusParts.length > 0 ? `${item.name} · ${statusParts.join(' · ')}` : item.name,
              onClick: () => { void openDeskChat(item.id) },
            },
            h('span', { className: 'cos-sb-av', style: { '--cos-c': item.color }, 'aria-hidden': true },
              init ? h('span', { className: 'cos-sb-ch' }, init) : h(IconCompass, { size: 13 }),
              badgeCls ? h('span', { className: badgeCls }) : null),
            h('span', { className: 'cos-sb-name' }, item.name)),
            h('button', {
              type: 'button',
              className: `cos-sb-pin${pinned ? ' is-pin' : ''}`,
              'aria-pressed': pinned,
              'aria-label': pinLabel,
              title: pinLabel,
              onClick: e => { e.stopPropagation(); togglePinDesk(item.id) },
            }, isComp(PinGlyph) ? h(PinGlyph, { size: 14 }) : h(IconPinMini, { size: 14, filled: pinned })))
        }

        function SidebarDesksSection({ wide, t: stT }) {
          const tr = stT ?? t
          const items = useSlice(s => s.sidebarDesks)
          const pinnedIds = useSlice(s => s.pinnedDeskIds)
          const live = useSidebarSessionState(items)
          const [expanded, setExpanded] = React.useState(false)
          const runningSet = React.useMemo(() => new Set(live.runningKey ? live.runningKey.split('\0') : []), [live.runningKey])
          const ordered = React.useMemo(() => {
            if (!Array.isArray(items) || items.length === 0) return EMPTY_LIST
            const pinRank = new Map()
            if (Array.isArray(pinnedIds)) {
              for (let i = 0; i < pinnedIds.length; i += 1) pinRank.set(pinnedIds[i], i)
            }
            const tierOf = it => (pinRank.has(it.id) ? 0 : (it.paused ? 3 : ((it.activeSessionId || it.alertCount > 0 || it.runningCount > 0) ? 1 : 2)))
            return items.map((it, idx) => ({ it, idx, pinned: pinRank.has(it.id), pinIdx: pinRank.get(it.id) ?? 999, tier: tierOf(it) }))
              .toSorted((a, b) => (a.tier - b.tier) || (a.pinIdx - b.pinIdx) || (a.idx - b.idx))
          }, [items, pinnedIds])
          if (!wide || ordered.length === 0) return null
          const pinnedCount = ordered.reduce((acc, e) => acc + (e.pinned ? 1 : 0), 0)
          const foldLimit = Math.max(SIDEBAR_DESK_LIMIT, pinnedCount)
          const hasOverflow = ordered.length > foldLimit
          const visible = (!hasOverflow || expanded) ? ordered : ordered.slice(0, foldLimit)
          return h('section', { className: 'cos-sb', 'aria-label': tr('sbSec') },
            h('div', { className: 'cos-sb-hd' },
              h('span', { className: 'cos-sb-ht' }, tr('sbSec')),
              h('div', { className: 'cos-sb-acts' },
                wrapTip(tr('newD'), h('button', {
                  type: 'button',
                  className: 'cos-sb-act',
                  'aria-label': tr('newD'),
                  onClick: () => openDeskPanel(null, 'create'),
                }, isComp(IconPlusOutlineRegular) ? h(IconPlusOutlineRegular, { size: 13 }) : '+'), 'top'),
                wrapTip(tr('sbManage'), h('button', {
                  type: 'button',
                  className: 'cos-sb-act',
                  'aria-label': tr('sbManage'),
                  onClick: () => openDeskPanel(null),
                }, isComp(IconSettingsOutlineRegular) ? h(IconSettingsOutlineRegular, { size: 13 }) : h(IconCompass, { size: 13 })), 'top'))),
            h('div', { className: 'cos-sb-list' },
              visible.map(({ it, pinned }) => h(SidebarDeskRow, {
                key: it.id,
                item: it,
                pinned,
                active: live.currentDeskId === it.id,
                running: it.runningCount > 0 || runningSet.has(it.id),
                tr,
              })),
              hasOverflow
                ? h('button', {
                    type: 'button',
                    className: 'cos-sb-more',
                    'aria-expanded': expanded,
                    onClick: () => setExpanded(v => !v),
                  }, tr(expanded ? 'sbCol' : 'sbExp'))
                : null))
        }

        const isActiveChainRun = ch => Boolean(
          ch
          && ch.lifecycle !== 'ended'
          && ch.lifecycle !== 'archived'
          && ch.status !== 'completed'
          && ch.status !== 'superseded_done'
          && ch.status !== 'archived'
          && (ch.lifecycle === 'active' || ch.runProgress === 'queued' || ch.runProgress === 'running' || ch.runProgress === 'verifying'),
        )
        const safeDockChainTitle = (ch, tr) => {
          if (!ch || typeof ch !== 'object') return ''
          if (typeof ch.title === 'string' && ch.title.trim() && !/^chn_|^tsk_/i.test(ch.title.trim())) return ch.title.trim()
          const reason = typeof ch.grantReason === 'string' ? ch.grantReason.trim() : ''
          if (reason && reason.length <= 48 && !/^(?:Owner|User)\s+/i.test(reason) && !/\b(?:tsk|chn)_[A-Za-z0-9_-]+\b/i.test(reason)) return reason
          return tf(tr, 'chFallbackTitle', { n: Number(ch.totalSteps) || ch.steps?.length || 0 })
        }

        function ComposerDock({ sessionId, t: stT }) {
          const tr = stT ?? t
          const slice = useSlice(s => {
            const view = findViewBySession(s, sessionId)
            if (!view) return null
            const needsYouActive = Array.isArray(view.needsYou?.active)
              ? view.needsYou.active.filter(it => it && it.status === 'open' && !it.snoozed)
              : EMPTY_LIST
            const running = Array.isArray(view.buckets?.running) ? view.buckets.running : EMPTY_LIST
            const activeChains = Array.isArray(view.chains) ? view.chains.filter(isActiveChainRun) : EMPTY_LIST
            if (needsYouActive.length === 0 && running.length === 0 && activeChains.length === 0) return null
            return {
              deskId: view.desk.id,
              needsYouActive,
              running,
              activeChains,
              busy: s.busy,
            }
          })
          const hasActiveRun = Boolean(slice)
          const views = useChatViews(hasActiveRun)
          if (!hasActiveRun) return null
          if (views?.ComposerDockBody) {
            return h(views.ComposerDockBody, {
              sessionId,
              deskId: slice.deskId,
              needsYouActive: slice.needsYouActive,
              running: slice.running,
              activeChains: slice.activeChains,
              busy: slice.busy,
              t: tr,
            })
          }
          if (slice.needsYouActive.length > 0) {
            const firstNy = slice.needsYouActive[0]
            const nyTitle = firstNy?.title || tr('dkNyLbl')
            const nyLabel = slice.needsYouActive.length === 1
              ? tf(tr, 'dkNyOne', { title: nyTitle })
              : tf(tr, 'dkNyMany', { n: slice.needsYouActive.length, title: nyTitle })
            return h('div', {
              className: 'cos-dk-bar cos-dk-ny-fb',
              role: 'status',
              'data-cos-dock': slice.deskId,
              'data-cos-dock-mode': 'needs-you',
              'data-input-dock-id': 'chief-of-staff',
              'data-input-dock-priority': '80',
              'data-input-dock-label': nyLabel,
              'data-input-dock-count': String(slice.needsYouActive.length),
              'data-input-dock-tone': 'warn',
            },
            h('button', {
              type: 'button',
              className: 'cos-dk-bar-main',
              onClick: () => openDeskPanel(slice.deskId, null, 'overview'),
            },
            h(StateDot, { state: 'warning', size: 8 }),
            clippedText('cos-dk-bar-ttl', nyLabel)))
          }
          const primaryChain = slice.activeChains[0] ?? null
          const primaryRun = slice.running[0] ?? null
          const label = primaryChain
            ? safeDockChainTitle(primaryChain, tr)
            : (primaryRun?.title || primaryRun?.identifier || tf(tr, 'hvRun', { n: slice.running.length }))
          const metaText = primaryChain
            ? `${primaryChain.completedSteps ?? 0}/${primaryChain.totalSteps ?? (primaryChain.steps?.length || 0)}`
            : (primaryRun?.identifier || String(slice.running.length))
          return h('div', {
            className: 'cos-dk-bar',
            role: 'status',
            'data-cos-dock': slice.deskId,
            'data-cos-dock-mode': primaryChain ? 'chain' : 'run',
            'data-input-dock-id': 'chief-of-staff',
            'data-input-dock-priority': '60',
            'data-input-dock-label': label,
            'data-input-dock-count': metaText,
            'data-input-dock-tone': 'accent',
          },
          h('button', {
            type: 'button',
            className: 'cos-dk-bar-main',
            onClick: () => (primaryRun?.sessionId ? openSession(primaryRun.sessionId, slice.deskId) : openDeskPanel(slice.deskId)),
          },
          h(StateDot, { state: 'ongoing', size: 8 }),
          clippedText('cos-dk-bar-ttl', label)))
        }

        function RadarPanelActions(props) {
          const isCos = useSlice(s => Boolean(findViewBySession(s, props.sessionId)))
          const views = useChatViews(isCos)
          if (!isCos || !views?.RadarPanelActions) return null
          return h(views.RadarPanelActions, props)
        }

        function RadarPanelSection(props) {
          const isCos = useSlice(s => Boolean(findViewBySession(s, props.sessionId)))
          const views = useChatViews(isCos)
          if (!isCos || !views?.RadarPanelSection) return null
          return h(views.RadarPanelSection, props)
        }

        function CosToolRow(props) {
          const views = useChatViews(true)
          if (!views?.CosToolRow) return null
          return h(views.CosToolRow, props)
        }

        let chatViews = null
        let chatPromise = null
        let evViews = null
        let evPromise = null
        let offEvLocale = null
        let evReq = null
        const evListeners = new Set()
        const evReqListeners = new Set()
        const setEvReq = next => {
          evReq = next
          for (const fn of evReqListeners) fn()
        }
        const evApi = {
          t, relTime, fetchJson, isComp, toastOk,
          useLocaleRev, useSlice, refresh, syncAfterMutation,
          openArtifact, openBoardTask, openSession,
          registerEvidenceLocale(ns, copy) {
            offEvLocale?.()
            return (offEvLocale = ctx.locale.register(ns, copy))
          },
          bindEvidenceLocale: ns => ctx.locale.bind(ns),
        }
        const initEvidence = mod => (evViews || (typeof mod?.createEvidenceViews === 'function' ? (evViews = mod.createEvidenceViews(evApi)) : null))
        const loadEvidence = () => {
          if (evViews) return Promise.resolve(evViews)
          if (typeof require.syncChunk === 'function') {
            try {
              const built = initEvidence(require.syncChunk('./client.evidence.js'))
              if (built) return Promise.resolve(built)
            } catch {}
          }
          if (!evPromise && typeof require.async === 'function') {
            evPromise = require.async('./client.evidence.js').then(mod => {
              const built = initEvidence(mod)
              for (const fn of evListeners) fn()
              return built
            }, err => { evPromise = null; throw err })
          }
          return evPromise ?? Promise.resolve(null)
        }
        const openEv = (kind, p) => {
          setEvReq({ kind, ...p })
          void loadEvidence().catch(e => toastErr(e?.message || String(e)))
        }
        const openEvidenceGallery = p => { if (p?.taskId) openEv('gallery', p) }
        const openEvidenceLightbox = p => openEv('lightbox', p)
        const openPrActionConfirm = p => { if (p?.pr) openEv('pr_confirm', p) }
        function CosEvidenceHost() {
          const req = React.useSyncExternalStore(
            cb => { evReqListeners.add(cb); return () => { evReqListeners.delete(cb) } },
            () => evReq,
          )
          const [views, setViews] = React.useState(() => evViews)
          React.useEffect(() => {
            if (!req || views) return undefined
            if (evViews) { setViews(evViews); return undefined }
            let alive = true
            const onReady = () => { if (alive && evViews) setViews(evViews) }
            evListeners.add(onReady)
            void loadEvidence().then(v => { if (alive && v) setViews(v) }, () => {})
            return () => { alive = false; evListeners.delete(onReady) }
          }, [req, views])
          const ready = evViews || views
          if (!req || !ready?.EvidenceOverlayHost) return null
          return h(ready.EvidenceOverlayHost, {
            request: req,
            onClose: () => setEvReq(null),
            onUpdate: setEvReq,
          })
        }

        let offChatLocale = null
        const chatListeners = new Set()

        const chatApi = {
          openEvidenceGallery, openEvidenceLightbox, openPrActionConfirm,
          t, tf, trLookup, stageLabel, stagesForProject, fetchJson, reviewDetail, retroDetail, relTime, deskAlertStats, deskBoardTarget,
          extractToolText, wrapTip, colorDot, isFn, isComp, isStr, clippedText, btn, panelRow, copyIdText,
          sortInboxItems, inboxTitle, inboxDetail, inboxIcon, syncInbox, openItemTarget, toastOk, toastErr,
          IconCompass, IconShift, IconBoardMini,
          IconChevronUpOutlineRegular, IconCloseOutlineRegular,
          useLocaleRev, useSlice, useDeskSlice, getSnap: () => snap,
          findViewBySession, findViewById,
          refresh, refreshDesk, syncAfterMutation, stopChain, resumeChain, clearEndedChains, loadModelCatalog, openSession, openArtifact, openBoard, openBoardTask, openBoardRoutine, openDeskPanel,
          openDeskChat, triggerShift, triggerRetro, dismissRetro, togglePauseDesk, runTaskAction,
          registerChatLocale(ns, copy) {
            offChatLocale?.()
            offChatLocale = ctx.locale.register(ns, copy)
            return offChatLocale
          },
          bindChatLocale(ns) {
            return ctx.locale.bind(ns)
          },
        }

        let chainsModCache = null
        let decisionCardModCache = null
        const initChat = (mod, copyMod = null, blocksMod = null, chainsMod = null, decisionCardMod = null) => {
          if (chainsMod) chainsModCache = chainsMod
          if (decisionCardMod) decisionCardModCache = decisionCardMod
          if (!chatViews && typeof mod?.createChatViews === 'function') {
            chatViews = mod.createChatViews({
              ...chatApi,
              ...(copyMod?.CHAT_COPY ? { chatCopy: copyMod.CHAT_COPY } : {}),
              ...(blocksMod ? { chatBlocks: blocksMod } : {}),
              ...(chainsModCache ? { chainsMod: chainsModCache } : {}),
              ...(decisionCardModCache ? { decisionCardMod: decisionCardModCache } : {}),
            })
          }
          return chatViews
        }

        const loadChatSync = () => {
          if (chatViews) return chatViews
          if (typeof require.syncChunk !== 'function') return null
          try {
            const copyMod = require.syncChunk('./client.chat-copy.js')
            const blocksMod = require.syncChunk('./client.chat-blocks.js')
            let chainsMod = null
            try { chainsMod = require.syncChunk('./client.chains.js') } catch {}
            let decisionCardMod = null
            try { decisionCardMod = require.syncChunk('./client.decision-card.js') } catch {}
            const mod = require.syncChunk('./client.chat.js')
            return initChat(mod, copyMod, blocksMod, chainsMod, decisionCardMod)
          } catch {
            return null
          }
        }

        const loadChat = () => {
          if (chatViews) return Promise.resolve(chatViews)
          const synced = loadChatSync()
          if (synced) return Promise.resolve(synced)
          if (!chatPromise && typeof require.async === 'function') {
            chatPromise = Promise.all([
              require.async('./client.chat-copy.js').catch(() => null),
              require.async('./client.chat-blocks.js').catch(() => null),
              require.async('./client.chains.js').catch(() => null),
              require.async('./client.decision-card.js').catch(() => null),
              require.async('./client.chat.js'),
            ]).then(([copyMod, blocksMod, chainsMod, decisionCardMod, mod]) => {
              const built = initChat(mod, copyMod, blocksMod, chainsMod, decisionCardMod)
              for (const fn of chatListeners) fn()
              return built
            }, err => {
              chatPromise = null
              throw err
            })
          }
          return chatPromise ?? Promise.resolve(null)
        }

        const useChatViews = needed => {
          const [views, setViews] = React.useState(() => {
            if (chatViews) return chatViews
            if (needed) loadChatSync()
            return chatViews
          })
          React.useEffect(() => {
            if (!needed || views) return undefined
            if (chatViews) { setViews(chatViews); return undefined }
            let alive = true
            const onReady = () => { if (alive && chatViews) setViews(chatViews) }
            chatListeners.add(onReady)
            void loadChat().then(v => { if (alive && v) setViews(v) }, () => {})
            return () => { alive = false; chatListeners.delete(onReady) }
          }, [needed, views])
          return chatViews || views
        }

        const selectCosNotice = owner => (isCosNoticeData(owner?.node) ? owner.node.source : null)

        function CosEventNoticeSlot(props) {
          const views = useChatViews(true)
          if (views?.ContextNoticeRow) return h(views.ContextNoticeRow, props)
          if (isFn(props.renderFactorySlot) && props.defaultModel && props.node) {
            return props.renderFactorySlot('conversation.chat.event-notice.shell', {
              role: props.role,
              node: props.node,
              model: props.defaultModel,
              disclosure: props.disclosure,
              inBatch: props.inBatch,
            })
          }
          return null
        }

        function LightweightAdoptButton({ sessionId, desks, busy, tr }) {
          const [open, setOpen] = React.useState(false)
          const [adopting, setAdopting] = React.useState(false)
          const adoptableDesks = Array.isArray(desks) ? desks.filter(v => !v.desk.paused) : EMPTY_LIST
          if (!sessionId || adoptableDesks.length === 0) return null
          const adoptItems = [
            { type: 'label', id: 'lbl-adopt', text: tr('adoptTitle') },
            ...adoptableDesks.map(v => ({
              id: `adopt:${v.desk.id}`,
              label: v.desk.name,
              icon: colorDot(v.desk.color),
            })),
          ]
          return h('div', { className: 'cos-ha-lt', 'data-cos-adopt': sessionId },
            h(Menu, {
              open, onClose: () => setOpen(false), portal: true, dense: true, align: 'end',
              anchor: h(Button, {
                size: 'sm', variant: 'ghost', className: 'cos-ht-lt', disabled: busy || adopting,
                'aria-haspopup': 'menu', 'aria-expanded': open,
                onClick: () => setOpen(v => !v),
              },
              h(IconCompass, { size: 13 }),
              h('span', { className: 'cos-hn-lt' }, tr('adoptLbl'))),
              items: adoptItems,
              onSelect: async id => {
                setOpen(false)
                if (!id.startsWith('adopt:')) return
                const targetId = id.slice(6)
                const target = adoptableDesks.find(v => v.desk.id === targetId)
                setAdopting(true)
                try {
                  await fetchJson('/chief-of-staff/adopt', { method: 'POST', body: { deskId: targetId, sessionId } })
                  toastOk?.(tf(tr, 'adoptOk', { name: target?.desk?.name || targetId }))
                  await syncAfterMutation(targetId)
                } catch (err) {
                  toastErr?.(err)
                } finally {
                  setAdopting(false)
                }
              },
            }))
        }

        const TRAIL_SLOT = 'conversation.session.header.views.trailing'
        const hasTrailSlot = () => typeof ctx.slots.has === 'function' && ctx.slots.has(TRAIL_SLOT)
        const subTrailSlot = fn => (typeof ctx.slots.subscribe === 'function' ? ctx.slots.subscribe(TRAIL_SLOT, fn) : () => {})

        function HeaderActionsSlot(props) {
          const tr = props.t ?? t
          const hasTrailingSlot = React.useSyncExternalStore(subTrailSlot, hasTrailSlot, () => false)
          const slice = useSlice(s => {
            const isCos = Boolean(findViewBySession(s, props.sessionId))
            const canAdopt = !isCos
              && s.loaded
              && Boolean(props.sessionId)
              && !Object.prototype.hasOwnProperty.call(s.dispatchedSessions, props.sessionId)
              && s.desks.some(v => !v.desk.paused)
            return {
              isCos,
              canAdopt,
              desks: canAdopt ? s.desks : EMPTY_LIST,
              busy: canAdopt ? s.busy : false,
            }
          })
          const views = useChatViews(slice.isCos)
          if (slice.isCos) return views?.HeaderActions ? h(views.HeaderActions, { ...props, hasTrailingSlot }) : null
          if (!slice.canAdopt) return null
          return h(LightweightAdoptButton, { sessionId: props.sessionId, desks: slice.desks, busy: slice.busy, tr })
        }

        function BackToDeskSlot(props) {
          const hasTrailingSlot = React.useSyncExternalStore(subTrailSlot, hasTrailSlot, () => false)
          const deskId = useSlice(s => resolveReturnDeskId(s, props.sessionId))
          const views = useChatViews(Boolean(deskId))
          return deskId && views?.BackToDeskButton ? h(views.BackToDeskButton, { ...props, deskId, hasTrailingSlot }) : null
        }

        function MobileViewsTrailingSlot(props) {
          const isCos = useSlice(s => Boolean(findViewBySession(s, props.sessionId)))
          const deskId = useSlice(s => (isCos ? null : resolveReturnDeskId(s, props.sessionId)))
          const views = useChatViews(isCos || Boolean(deskId))
          const child = isCos
            ? (views?.HeaderActions ? h(views.HeaderActions, { ...props, mobileTray: true }) : null)
            : (deskId && views?.BackToDeskButton ? h(views.BackToDeskButton, { ...props, deskId, mobileTray: true }) : null)
          return child ? h('div', { className: 'cos-mv-trail' }, child) : null
        }

        function TurnReceiptSlot(props) {
          const isCos = useSlice(s => s.sessionMap.has(props.sessionId))
          const turnNum = typeof props.turn === 'number' ? props.turn : props.turn?.turn
          const turnClosed = typeof props.turn === 'object' && props.turn?.status === 'closed'
          const frozenRef = React.useRef({ key: '', value: undefined })
          const freezeKey = `${props.sessionId ?? ''}:${turnNum ?? ''}:${isCos ? 1 : 0}`
          if (frozenRef.current.key !== freezeKey) {
            frozenRef.current = { key: freezeKey, value: undefined }
          }
          const hasReceipt = isFn(props.useChat)
            ? props.useChat(snapshot => {
                if (turnClosed && frozenRef.current.value !== undefined) return frozenRef.current.value
                const result = turnHasCosTool(snapshot, turnNum, isCos, turnClosed)
                if (turnClosed) frozenRef.current.value = result
                return result
              })
            : false
          const views = useChatViews(hasReceipt)
          if (!hasReceipt || !views?.TurnReceiptCard) return null
          return h(views.TurnReceiptCard, props)
        }

        const mkLazyCard = key => function LazyCosCard(props) {
          const views = useChatViews(true)
          if (views?.[key]) return h(views[key], props)
          return h('div', { 'aria-busy': true, style: { padding: '14px 20px 18px', color: 'var(--dsw-alias-label-primary)' } },
            props.summary ?? null,
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 10 } }, h(StateDot, { state: 'ongoing', size: 13 })))
        }
        const LazyCosActionCardBody = mkLazyCard('CosActionCardBody')
        const LazyCosActionCardStreamingBody = mkLazyCard('CosActionCardStreamingBody')

        function CosReceiptFenceSlot(props) {
          const views = useChatViews(true)
          if (views?.CosReceiptFence) return h(views.CosReceiptFence, props)
          const tr = props.t ?? t
          return h('div', {
            className: 'cos-rf-ld',
            'data-cos-receipt-fence': props.streaming ? 'streaming' : 'loading',
            'data-text-interaction-exclude': '',
            'aria-busy': true,
          },
          isComp(StateDot) ? h(StateDot, { state: 'ongoing', size: 11 }) : null,
          h('span', null, tr(props.streaming ? 'rfGen' : 'rfLd')))
        }

        const COS_DC_NODE_ID = 'cos-dispatch-context'
        const COS_DC_SHARED_HDR = '[Desk shared context]'
        const COS_DC_BINDING_HDR = '[Task binding]'
        const COS_DC_BINDING_GUIDES = [
          'Verify the live session binding',
          'This assignment is read-only',
          'Respect the declared paths',
          'If authorized to post a card receipt',
          'End your final reply with one compact fenced',
        ]

        const readLineAt = (text, pos) => {
          const nl = text.indexOf('\n', pos)
          const end = nl === -1 ? text.length : nl
          const raw = text.slice(pos, end)
          return {
            start: pos,
            end,
            next: nl === -1 ? text.length : nl + 1,
            line: raw.endsWith('\r') ? raw.slice(0, -1) : raw,
          }
        }

        const isLineHead = (text, idx) => idx === 0 || text.charCodeAt(idx - 1) === 10

        const skipBlankLines = (text, pos) => {
          let cur = pos
          while (cur < text.length) {
            const row = readLineAt(text, cur)
            if (row.line.trim() !== '') return cur
            if (row.next <= cur) return cur
            cur = row.next
          }
          return cur
        }

        const parseDeskHeader = raw => {
          const s = raw.trim()
          const m = s.match(/^(.+?)\s+\(([^()]+)\)$/)
          return m ? { deskName: m[1].trim(), deskId: m[2].trim() } : { deskName: s, deskId: '' }
        }

        const parseSharedSpan = (text, hdrPos) => {
          if (!isLineHead(text, hdrPos)) return null
          const head = readLineAt(text, hdrPos)
          if (head.line !== COS_DC_SHARED_HDR) return null
          let pos = head.next
          let lastEnd = head.end
          let hasDesk = false
          let hasWiki = false
          let inNotes = false
          let expectNoteHint = false
          let deskName = ''
          let deskId = ''
          let wikiCount = 0
          let noteCount = 0
          while (pos < text.length) {
            const row = readLineAt(text, pos)
            const ln = row.line
            if (!ln) break
            if (ln.startsWith('Desk: ')) {
              hasDesk = true
              inNotes = false
              expectNoteHint = false
              const parsedDesk = parseDeskHeader(ln.slice(6))
              deskName = parsedDesk.deskName
              deskId = parsedDesk.deskId
            } else if (ln.startsWith('Shared Wiki (read-only reference): ') || ln.startsWith('Shared Wiki: ')) {
              hasWiki = true
              inNotes = false
              expectNoteHint = false
            } else if (ln.startsWith('Wiki pages: ')) {
              inNotes = false
              expectNoteHint = false
              wikiCount = ln.slice(12).split(',').map(v => v.trim()).filter(Boolean).length
            } else if (ln.startsWith('Recent sibling worker notes')) {
              inNotes = true
              expectNoteHint = false
            } else if (inNotes && ln.startsWith('- ')) {
              noteCount += 1
            } else if (ln.startsWith('Writable worker note path: ')) {
              inNotes = false
              expectNoteHint = true
            } else if (expectNoteHint && ln.startsWith('If you uncover reusable ')) {
              expectNoteHint = false
            } else if (ln.startsWith('Worker notes directory: ') || ln.startsWith('Execution target note: ')) {
              inNotes = false
              expectNoteHint = false
            } else {
              break
            }
            lastEnd = row.end
            pos = row.next
          }
          if (!hasDesk && !hasWiki) return null
          return { start: hdrPos, end: lastEnd, deskName, deskId, hasWiki, wikiCount, noteCount }
        }

        const parseBindingSpan = (text, hdrPos) => {
          if (!isLineHead(text, hdrPos)) return null
          const head = readLineAt(text, hdrPos)
          if (head.line !== COS_DC_BINDING_HDR || head.next >= text.length) return null
          const jsonRow = readLineAt(text, head.next)
          const rawJson = jsonRow.line.trim()
          if (!rawJson.startsWith('{') || !rawJson.endsWith('}')) return null
          let obj = null
          try { obj = JSON.parse(rawJson) } catch { return null }
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
          if (!obj.boundTask && !obj.dispatchId && !obj.writeScope && !obj.grantTier) return null
          let lastEnd = jsonRow.end
          let pos = jsonRow.next
          let guideCount = 0
          while (pos < text.length && guideCount < 5) {
            const row = readLineAt(text, pos)
            if (!row.line || !COS_DC_BINDING_GUIDES.some(p => row.line.startsWith(p))) break
            lastEnd = row.end
            pos = row.next
            guideCount += 1
          }
          const taskId = typeof obj.boundTask?.id === 'string' ? obj.boundTask.id.trim() : ''
          const grantTier = typeof obj.grantTier === 'string' ? obj.grantTier.trim() : ''
          const writeCount = Array.isArray(obj.writePaths) ? obj.writePaths.length : -1
          return { start: hdrPos, end: lastEnd, taskId, grantTier, writeCount }
        }

        const findNextSpan = (text, from, marker, parser) => {
          let idx = text.indexOf(marker, from)
          while (idx !== -1) {
            const found = parser(text, idx)
            if (found) return found
            idx = text.indexOf(marker, idx + marker.length)
          }
          return null
        }

        const resolveBlockStart = (text, hdrPos, from) => {
          let rawStart = hdrPos
          while (rawStart > 0) {
            const prev = text.charCodeAt(rawStart - 1)
            if (prev === 10 || prev === 13) rawStart -= 1
            else break
          }
          return rawStart >= from ? rawStart : hdrPos
        }

        const matchCosDispatchContext = (text, from) => {
          if (typeof text !== 'string' || from >= text.length) return null
          const hasSharedMarker = text.indexOf(COS_DC_SHARED_HDR, from) !== -1
          const hasBindingMarker = text.indexOf(COS_DC_BINDING_HDR, from) !== -1
          if (!hasSharedMarker && !hasBindingMarker) return null
          const shared = hasSharedMarker ? findNextSpan(text, from, COS_DC_SHARED_HDR, parseSharedSpan) : null
          const binding = hasBindingMarker ? findNextSpan(text, from, COS_DC_BINDING_HDR, parseBindingSpan) : null
          if (!shared && !binding) return null
          const first = shared && (!binding || shared.start <= binding.start) ? shared : binding
          let mergedShared = first === shared ? shared : null
          let mergedBinding = first === binding ? binding : null
          let end = first.end
          const nextPos = skipBlankLines(text, end)
          if (mergedShared && !mergedBinding && nextPos < text.length) {
            const follow = parseBindingSpan(text, nextPos)
            if (follow) {
              mergedBinding = follow
              end = follow.end
            }
          } else if (mergedBinding && !mergedShared && nextPos < text.length) {
            const follow = parseSharedSpan(text, nextPos)
            if (follow) {
              mergedShared = follow
              end = follow.end
            }
          }
          const start = resolveBlockStart(text, first.start, from)
          if (start < from || end <= start || end > text.length) return null
          return {
            start,
            end,
            data: {
              hasShared: Boolean(mergedShared),
              hasBinding: Boolean(mergedBinding),
              leading: start === 0,
              deskName: mergedShared?.deskName ?? '',
              deskId: mergedShared?.deskId ?? '',
              taskId: mergedBinding?.taskId ?? '',
              grantTier: mergedBinding?.grantTier ?? '',
              writeCount: mergedBinding ? mergedBinding.writeCount : -1,
              hasWiki: Boolean(mergedShared?.hasWiki),
              wikiCount: mergedShared?.wikiCount ?? 0,
              noteCount: mergedShared?.noteCount ?? 0,
            },
          }
        }

        const COS_DISPATCH_CONTEXT_RULE = {
          id: COS_DC_NODE_ID,
          order: 40,
          match(text, from) {
            const matched = matchCosDispatchContext(text, from)
            if (!matched) return undefined
            return {
              id: COS_DC_NODE_ID,
              start: matched.start,
              end: matched.end,
              data: matched.data,
            }
          },
        }

        function CosDispatchContextSlot(props) {
          const raw = typeof props?.raw === 'string' ? props.raw : ''
          const data = props?.node?.data ?? null
          const hasPayload = Boolean(raw || data)
          const interactive = props?.interactive !== false
          const views = useChatViews(hasPayload && interactive)
          if (!hasPayload) return null
          if (views?.CosDispatchContextBar) return h(views.CosDispatchContextBar, props)
          const tr = props.t ?? t
          const labelParts = [tr('dcLd')]
          if (data?.taskId) labelParts.push(data.taskId)
          else if (data?.deskName || data?.deskId) labelParts.push(data.deskName || data.deskId)
          if (!interactive) {
            if (data?.taskId && (data?.deskName || data?.deskId)) labelParts.push(data.deskName || data.deskId)
            return h('span', {
              className: 'cos-dc-inl',
              'data-cos-dispatch-context': 'inline',
            }, labelParts.join(' · '))
          }
          return h('span', {
            className: 'cos-dc-ld',
            'data-cos-dispatch-context': 'loading',
            'data-leading': data?.leading ? '' : undefined,
            'data-text-interaction-exclude': '',
            'aria-busy': true,
          },
          isComp(IconCompass) ? h(IconCompass, { size: 12 }) : null,
          h('span', null, labelParts.join(' · ')))
        }

        let pageComp = null
        let pagePromise = null
        let offPageLocale = null
        const pageListeners = new Set()

        const useLazyRowContextMenu = opts => {
          const views = useChatViews(true)
          const noopMenu = React.useMemo(() => ({
            openAt: () => {},
            menuBtn: () => null,
            doneBtn: () => null,
            overlay: null,
          }), [])
          return views?.useRowContextMenu ? views.useRowContextMenu(opts) : noopMenu
        }

        const pageApi = {
          openEvidenceGallery, openEvidenceLightbox, openPrActionConfirm,
          t, tf, trLookup, stageLabel, inboxTitle, inboxDetail, reviewDetail, retroDetail, relTime,
          sortInboxItems, inboxIcon, deskAlertStats, copyIdText,
          wrapTip, colorDot, isFn, isComp, isStr, IconCompass, IconShift, IconBoardMini,
          IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconChevronUpOutlineRegular,
          IconCopyOutlineRegular, IconFolderOpenOutlineRegular, IconPauseOutlineRegular,
          IconPlayOutlineRegular, IconRightUpOutlineRegular,
          useLocaleRev, useSlice, useDeskSlice, useRowContextMenu: useLazyRowContextMenu, findViewById, deskBoardTarget,
          setSnap, refresh, refreshDesk, syncAfterMutation, stopChain, resumeChain, clearEndedChains, fetchJson, loadModelCatalog, enterActivePanel, toastOk, toastErr,
          openSession, openArtifact, navigatePanel, openBoard, openBoardTask, openBoardRoutine, openItemTarget,
          openDeskChat, triggerShift, syncInbox, triggerRetro, togglePauseDesk,
          registerPageLocale(ns, copy) {
            offPageLocale?.()
            offPageLocale = ctx.locale.register(ns, copy)
            return offPageLocale
          },
          bindPageLocale(ns) {
            return ctx.locale.bind(ns)
          },
        }

        const initPage = (mod, chainsMod = null) => {
          if (chainsMod) chainsModCache = chainsMod
          if (!pageComp && typeof mod?.createDeskMainPage === 'function') {
            pageComp = mod.createDeskMainPage({
              ...pageApi,
              ...(chainsModCache ? { chainsMod: chainsModCache } : {}),
            })
          }
          return pageComp
        }

        const loadPage = () => {
          if (pageComp) return Promise.resolve(pageComp)
          if (!pagePromise && typeof require.async === 'function') {
            pagePromise = Promise.all([
              loadChat().catch(() => null),
              require.async('./client.chains.js').catch(() => null),
              require.async('./client.page.js'),
            ]).then(([, chainsMod, mod]) => {
              const built = initPage(mod, chainsMod)
              for (const fn of pageListeners) fn()
              return built
            }, err => {
              pagePromise = null
              throw err
            })
          }
          return pagePromise ?? Promise.resolve(null)
        }

        const LazyDeskMainPage = typeof require.syncChunk === 'function'
          ? function SyncDeskMainPage(props) {
            loadChatSync()
            let chainsMod = chainsModCache
            if (!chainsMod) {
              try { chainsMod = require.syncChunk('./client.chains.js') } catch {}
            }
            const Comp = initPage(require.syncChunk('./client.page.js'), chainsMod)
            return Comp ? Comp(props) : null
          }
          : function AsyncDeskMainPage(props) {
            const [, bump] = React.useState(0)
            const [err, setErr] = React.useState('')
            const retry = () => {
              setErr('')
              void loadPage().then(() => bump(n => n + 1), e => setErr(e?.message || String(e)))
            }
            React.useEffect(() => {
              if (pageComp) return undefined
              const onReady = () => bump(n => n + 1)
              pageListeners.add(onReady)
              void loadPage().catch(e => setErr(e?.message || String(e)))
              return () => { pageListeners.delete(onReady) }
            }, [])
            if (pageComp) return h(pageComp, props)
            return h('main', { className: 'cos-pg-ld', 'data-cos-desk': '' },
              h('span', { role: err ? 'alert' : 'status' }, err || t('loading')),
              err ? btn({ variant: 'outline', onClick: retry }, t('retryLoad')) : null)
          }

        const regSlot = (slotName, opts, comp) => ctx.slots.inject(slotName, () => ctx.slots.register({ name: slotName, ...opts }, comp))
        regSlot('sidebar.panellist', { id: PANEL_ID, order: 34, tier: 'primary', locale: NS, label: () => t('panel') }, ({ size }) => h(IconCompass, { size: size ?? 16 }))
        regSlot('sidebar.panellist.trailing', { id: PANEL_ID, locale: NS }, SidebarBadge)
        regSlot('sidebar.sections', { id: 'chief-of-staff-desks', order: 5, locale: NS }, SidebarDesksSection)
        regSlot('sidebar.session.row.trailing', { id: 'chief-of-staff-row-trailing', order: 20, locale: NS }, SessionRowTrailing)
        regSlot('sidebar.session.row.hover', { id: 'chief-of-staff-row-hover', order: 20, locale: NS }, SessionRowHover)
        regSlot('main', { key: PANEL_ID, locale: NS }, LazyDeskMainPage)
        regSlot('shell.overlay', { id: 'chief-of-staff-toast', order: 1035, locale: NS }, CosToastHost)
        regSlot('shell.overlay', { id: 'chief-of-staff-evidence', order: 1036, locale: NS }, CosEvidenceHost)
        ctx.slots.inject('conversation.session.panel.section', function* () {
          yield ctx.slots.register({ name: 'conversation.session.panel.section', id: PANEL_ID, order: 138, locale: NS, label: () => t('radar') }, RadarPanelSection)
          yield ctx.slots.register({ name: 'conversation.session.panel.section.actions', key: PANEL_ID, locale: NS }, RadarPanelActions)
        })
        regSlot('conversation.session.header.actions', { id: PANEL_ID, order: 15, locale: NS }, HeaderActionsSlot)
        regSlot('conversation.session.header.utilities', { id: `${PANEL_ID}-back-to-desk`, order: 5, locale: NS }, BackToDeskSlot)
        regSlot(TRAIL_SLOT, { id: `${PANEL_ID}-mobile-context`, order: 10, locale: NS }, MobileViewsTrailingSlot)
        regSlot('conversation.input.dock', { id: PANEL_ID, order: 10, locale: NS }, ComposerDock)
        for (const toolKey of ['cos_dispatch', 'cos_overview', 'cos_steer', 'cos_shift', 'cos_wiki', 'cos_artifact', 'cos_worker_inspect', 'cos_desk_send', 'cos_chain', 'cos_propose', 'cos_manage', 'cos_subscribe', 'cos_adopt_session', 'cos_propose_desk', 'cos_pr_watch']) {
          regSlot('tool.call.toolview', { key: toolKey, locale: NS, priority: -10 }, CosToolRow)
        }
        regSlot('conversation.chat.event-notice', {
          priority: -15,
          locale: NS,
          select: selectCosNotice,
        }, CosEventNoticeSlot)
        regSlot('conversation.chat.turnTail', {
          id: 'chief-of-staff-receipt',
          order: 20,
          locale: NS,
          inject: sessionId => ({ sessionId }),
        }, TurnReceiptSlot)
        regSlot('conversation.chat.markdown.fence', {
          key: 'cos-receipt',
          id: 'chief-of-staff-cos-receipt',
          order: -20,
          locale: NS,
        }, CosReceiptFenceSlot)
        regSlot('conversation.user.text.node', {
          key: COS_DC_NODE_ID,
          priority: 100,
          locale: NS,
          inject: sessionId => ({ sessionId }),
        }, CosDispatchContextSlot)
        ctx.inject(['uiConversation'], scope => {
          if (typeof scope.uiConversation?.userText?.register !== 'function') return
          const off = scope.uiConversation.userText.register(COS_DISPATCH_CONTEXT_RULE)
          scope.effect(() => () => { off?.() })
        })

        ctx.inject(['actionCards'], scope => {
          const off = scope.actionCards?.register?.({
            action: 'cos_action',
            locale: NS,
            Body: LazyCosActionCardBody,
            StreamingBody: LazyCosActionCardStreamingBody,
          })
          scope.effect(() => () => { off?.() })
        })

        ctx.inject(['commandUi'], scope => {
          const spec = {
            icon: IconCompass,
            description: () => t('takeD'),
            available: () => true,
            ui: {
              kind: 'popupSelect',
              async options(session) {
                const sid = session?.sessionId ?? ''
                if (!snap.loaded) await refresh()
                const active = findViewBySession(snap, sid)
                const opts = []
                if (active) {
                  opts.push({ id: `shift:${active.desk.id}`, label: tf(t, 'shCmd', { name: active.desk.name }), detail: t('shCmdD') })
                  if (active.unconsumedInbox.length > 0) opts.push({ id: `sync:${active.desk.id}`, label: tf(t, 'syCmd', { name: active.desk.name }), detail: t('syCmdD') })
                }
                for (const v of snap.desks) {
                  if (active && v.desk.id === active.desk.id) continue
                  if (v.desk.activeSessionId) opts.push({ id: `open:${v.desk.id}`, label: tf(t, 'opCmd', { name: v.desk.name }), detail: t('opCmdD') })
                  if (sid) opts.push({ id: `takeover:${v.desk.id}`, label: tf(t, 'take', { name: v.desk.name }), detail: t('takeD') })
                }
                opts.push({ id: 'desk', label: t('desk'), detail: t('sub') })
                return opts
              },
              async onSelect(opt, session) {
                const sid = session?.sessionId ?? ''
                const id = String(opt?.id ?? '')
                if (id.startsWith('takeover:') && sid) {
                  const deskId = id.slice(9)
                  const res = await activateSession({ deskId, sessionId: sid, open: false })
                  if (res?.ok) toastOk(tf(t, 'okTak', { name: res.desk?.name || deskId }))
                } else if (id.startsWith('open:')) await openDeskChat(id.slice(5))
                else if (id.startsWith('shift:')) await triggerShift(id.slice(6))
                else if (id.startsWith('sync:')) await syncInbox(id.slice(5), { dismiss: false })
                else if (id === 'desk') openDeskPanel()
              },
            },
          }
          const off1 = scope.commandUi.register({ name: 'chief-of-staff', ...spec })
          const off2 = scope.commandUi.register({ name: 'cos', ...spec })
          scope.effect(() => () => { off1?.(); off2?.() })
        })

        ctx.inject?.(['chatToolHighlights'], scope => {
          const reg = scope.chatToolHighlights
          if (typeof reg?.register !== 'function') return
          let off = null
          let alive = true
          const attach = v => { if (alive && !off && isFn(v?.registerHighlights)) off = v.registerHighlights(reg) }
          if (chatViews) attach(chatViews)
          else void loadChat().then(attach, () => {})
          scope.effect(() => () => { alive = false; off?.(); off = null })
        })

        ctx.effect(() => () => {
          disposed = true
          disconnectSse()
          clearToastTimer()
          snap = { ...snap, toast: null }
          if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onWakeVisibility)
          if (typeof window !== 'undefined') window.removeEventListener?.('focus', onWakeVisibility)
          evReq = null
          listeners.clear()
          deskListeners.clear()
          pageListeners.clear()
          chatListeners.clear()
          evListeners.clear()
          evReqListeners.clear()
          jumpedFromDesk.clear()
          if (typeof window !== 'undefined' && window.__DSH_COS__ === bus) delete window.__DSH_COS__
          offNav?.()
          offEvLocale?.()
          offChatLocale?.()
          offPageLocale?.()
          offLocale?.()
        })
      },
    }
  },
  meta: () => ({
    stylesheets: {
      'client.css': {
        text: () => `.cos-bd,.cos-dk,.cos-dk-ny,.cos-ha-lt,.cos-pg-ld,.cos-rf-ld,.cos-dc-ld,.cos-dc-inl,.cos-dc-card{--c1:var(--dsw-alias-label-primary);--c2:var(--dsw-alias-label-secondary);--c3:var(--dsw-alias-label-tertiary);--b1:var(--dsw-alias-border-l1);--b2:var(--dsw-alias-border-l2);--b3:var(--dsw-alias-border-l3);--bg0:var(--dsw-alias-bg-base);--bg1:var(--dsw-alias-bg-layer-1);--bg2:var(--dsw-alias-bg-layer-2);--hv:var(--dsw-alias-interactive-bg-hover);--pr:var(--dsw-alias-state-business-primary);--wn:var(--dsw-alias-state-warn-primary);--er:var(--dsw-alias-state-error-primary);--rs:var(--dsw-radius-sm,8px);--rl:var(--dsw-radius-lg,12px);--rx:var(--dsw-radius-xs,6px);--rg:var(--dsw-focus-ring-color,var(--pr))}.cos-bd{display:inline-flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums;min-width:16px;height:16px;padding:0 5px;border-radius:999px;corner-shape:round;background:var(--hv);color:var(--c2);font-size:11px;font-weight:600;line-height:1}.cos-bd.is-w{background:var(--wn);color:var(--dsw-alias-label-on-color)}.cos-bd:not([data-wide]){min-width:14px;height:14px;padding:0 3px;font-size:9.5px}.cos-ha-lt{display:inline-flex;align-items:center;gap:2px;flex:none}.cos-ht-lt{gap:6px;padding-inline:8px;color:var(--c2);font-weight:500}.cos-hn-lt{min-width:0;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cos-dt{display:inline-block;border-radius:999px;corner-shape:round;flex:none;width:8px;height:8px}.cos-dk{container-type:inline-size;box-sizing:border-box;flex:none;margin:0 auto;width:calc(100% - 2 * var(--dsh-composer-side-clearance,16px) - 4 * var(--dsh-composer-dock-inset,8px));max-width:calc(var(--dsh-composer-card-max-width,760px) - 4 * var(--dsh-composer-dock-inset,8px))}.cos-dk-c{position:relative;isolation:isolate;overflow:hidden;border:0;border-radius:var(--rl);background:var(--bg2);--dsw-elevation-stroke-color:var(--b1);box-shadow:var(--dsw-elevation-panel);color:var(--c1)}.cos-dk[data-urgent] .cos-dk-c{--dsw-elevation-stroke-color:color-mix(in srgb,var(--wn) 42%,var(--b1))}.cos-dk-h{display:flex;align-items:center;gap:6px;min-height:36px;padding:4px 6px 4px 12px;box-sizing:border-box}.cos-dk-l{display:flex;align-items:center;flex:1 1 auto;min-width:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;gap:8px;padding:0}.cos-dk-l:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}.cos-dk-t{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:13px;line-height:20px;font-weight:500;color:var(--c1);white-space:nowrap}.cos-pg-ld{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:var(--bg0);color:var(--c3);font-size:13px}.cos-rt{flex:none;display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:999px;corner-shape:round;font-size:10px;font-weight:600;line-height:14px;white-space:nowrap;color:color-mix(in srgb,var(--cos-c,#6366f1) 82%,var(--dsw-alias-label-primary));background:color-mix(in srgb,var(--cos-c,#6366f1) 14%,transparent);border:1px solid color-mix(in srgb,var(--cos-c,#6366f1) 30%,transparent)}.cos-rt.is-ps{opacity:.6}.cos-rh{display:flex;align-items:flex-start;gap:8px;min-width:0}.cos-rh-ic{flex:none;display:inline-flex;align-items:center;height:16px;color:color-mix(in srgb,var(--cos-c,#6366f1) 76%,var(--dsw-alias-hovercard-label-primary))}.cos-rh-bd{display:flex;flex-direction:column;gap:2px;min-width:0}.cos-rh-t{font-size:12px;line-height:16px;color:var(--dsw-alias-hovercard-label-primary);overflow-wrap:break-word}.cos-rh-m{font-size:12px;line-height:16px;color:var(--dsw-alias-hovercard-label-secondary);font-variant-numeric:tabular-nums}.cos-sb{display:flex;flex-direction:column;gap:2px;margin:4px 0 8px}.cos-sb-hd{display:flex;align-items:center;justify-content:space-between;gap:4px;height:28px;padding:0 calc(var(--dsh-sidebar-row-padding,12px) - 4px) 0 var(--dsh-sidebar-row-padding,12px);box-sizing:border-box;color:var(--dsw-alias-label-tertiary)}.cos-sb-ht{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:20px;font-weight:500}.cos-sb-acts{display:inline-flex;align-items:center;gap:2px;flex:none;transition:opacity 120ms ease}.cos-sb-act,.cos-sb-pin{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;flex:none;transition:opacity 120ms ease,color 120ms ease,background-color 120ms ease}.cos-sb-list{display:flex;flex-direction:column;gap:1px;min-width:0}.cos-sb-row{display:flex;align-items:center;gap:4px;height:34px;padding:0 4px 0 calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background-clip:padding-box;border-radius:var(--dsw-radius-md,8px);box-sizing:border-box;min-width:0;transition:background-color 120ms ease}.cos-sb-row.is-act{background:var(--dsw-alias-interactive-bg-hover)}.cos-sb-row.is-ps .cos-sb-main{opacity:.64}.cos-sb-main{display:flex;align-items:center;gap:10px;flex:1 1 auto;min-width:0;height:100%;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:20px;font-weight:400;text-align:left;cursor:pointer}.cos-sb-av{position:relative;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:var(--dsw-radius-xs,6px);flex:none;background:color-mix(in srgb,var(--cos-c,#6366f1) 16%,transparent);color:var(--cos-c,#6366f1);box-shadow:inset 0 0 0 .5px color-mix(in srgb,var(--cos-c,#6366f1) 28%,transparent)}.cos-sb-ch{font-size:11px;font-weight:600;line-height:1}.cos-sb-dot{position:absolute;right:-2px;bottom:-2px;width:7px;height:7px;border-radius:999px;corner-shape:round;box-shadow:0 0 0 1.5px var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base))}.cos-sb-dot.is-al{background:var(--dsw-alias-state-warn-primary)}.cos-sb-dot.is-rn{background:var(--dsw-alias-state-business-primary)}.cos-sb-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cos-sb-pin.is-pin{opacity:1;color:var(--dsw-alias-label-tertiary)}.cos-sb-more{display:flex;align-items:center;width:100%;height:32px;padding:0 var(--dsh-sidebar-row-padding,12px) 0 calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px) + 30px);border:0;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;background:transparent;background-clip:padding-box;border-radius:var(--dsw-radius-md,8px);box-sizing:border-box;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13.5px;line-height:20px;font-weight:400;text-align:left;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}.cos-sb-main:focus-visible,.cos-sb-pin:focus-visible,.cos-sb-act:focus-visible,.cos-sb-more:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}.cos-sb-hd:focus-within .cos-sb-acts,.cos-sb-row:focus-within .cos-sb-pin{opacity:1}@media (hover:hover){.cos-sb-acts,.cos-sb-pin:not(.is-pin){opacity:0}.cos-sb-hd:hover .cos-sb-acts,.cos-sb-row:hover .cos-sb-pin,.cos-sb-pin:hover{opacity:1}.cos-sb-row:hover,.cos-sb-more:hover{background:var(--dsw-alias-interactive-bg-hover)}.cos-sb-act:hover,.cos-sb-pin:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.cos-sb-more:hover{color:var(--dsw-alias-label-secondary)}}@media (hover:none),(pointer:coarse){.cos-sb-acts,.cos-sb-pin{opacity:1}.cos-sb-row,.cos-sb-more{min-height:36px}}.cos-qr-f{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.cos-rf-ld{display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:4px 10px;margin:6px 0 2px;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--bg1);color:var(--c3);font-size:12px;line-height:18px}.cos-dc-ld{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;min-height:32px;padding:5px 10px;margin:8px 0 0;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--bg1);color:var(--c3);font-size:12px;line-height:18px;white-space:normal;word-break:normal}.cos-dc-ld[data-leading]{margin-top:0}.cos-dc-inl{display:inline-flex;align-items:center;gap:4px;margin-left:6px;padding:0 6px;border-radius:var(--rx);border:.5px solid var(--b1);background:var(--bg1);color:var(--c2);font-size:11.5px;line-height:18px;vertical-align:baseline;white-space:nowrap}.cos-dc-card{display:flex;flex-direction:column;gap:10px;width:100%;box-sizing:border-box;margin:6px 0;padding:12px 14px;border:.5px solid var(--b2);border-radius:var(--dsw-radius-md,10px);background:var(--bg1);color:var(--c1);font-size:13px;line-height:19px}.cos-dc-card.is-done{background:var(--bg0);border-color:var(--b1)}.cos-dc-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.cos-dc-hl{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto}.cos-dc-hr{display:flex;align-items:center;gap:8px;flex:none}.cos-dc-title{font-size:13.5px;line-height:20px;font-weight:500;color:var(--c1);min-width:0;word-break:break-word}.cos-dc-sum{color:var(--c2);font-size:13px;line-height:19px;font-weight:400;white-space:pre-wrap;word-break:break-word}.cos-dc-pts{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;color:var(--c2);font-size:12.5px;line-height:18px;font-weight:400}.cos-dc-opts{display:flex;flex-direction:column;gap:8px}.cos-dc-opt{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--bg0);transition:border-color 120ms ease,background-color 120ms ease}.cos-dc-opt.is-rec{border-color:color-mix(in srgb,var(--pr) 42%,var(--b2));background:color-mix(in srgb,var(--pr) 4%,var(--bg0))}.cos-dc-opt-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.cos-dc-opt-t{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1 1 auto}.cos-dc-opt-lbl{font-size:13px;line-height:19px;font-weight:500;color:var(--c1)}.cos-dc-opt-actc{font-size:11.5px;line-height:16px;color:var(--c3);font-weight:400}.cos-dc-opt-sm{font-size:12.5px;line-height:18px;color:var(--c2);font-weight:400}.cos-dc-opt-cs{font-size:12px;line-height:17px;color:var(--c3);font-weight:400}.cos-dc-ft{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding-top:4px;border-top:.5px solid var(--b1)}.cos-dc-fa{display:inline-flex;align-items:center;gap:4px;padding:2px 4px;border:0;border-radius:var(--rx);background:transparent;color:var(--c3);font:inherit;font-size:12px;line-height:18px;font-weight:400;cursor:pointer}.cos-dc-fa:hover:not(:disabled){color:var(--c1);background:var(--hv)}.cos-dc-fa:disabled{opacity:.5;cursor:default}.cos-dc-cust{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.cos-dc-inp{flex:1 1 200px;min-width:0;height:30px;padding:0 10px;border:.5px solid var(--b2);border-radius:var(--rx);background:var(--bg0);color:var(--c1);font:inherit;font-size:12.5px;box-sizing:border-box}.cos-dc-inp:focus{outline:1.5px solid var(--pr);outline-offset:-1px}.cos-dc-err{padding:6px 10px;border-radius:var(--rx);background:color-mix(in srgb,var(--er) 10%,transparent);color:var(--er);font-size:12px;line-height:17px;font-weight:400}.cos-dc-settled{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:var(--rs);background:var(--bg1);border:.5px solid var(--b1)}.cos-dc-srow{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;font-size:12.5px;line-height:18px}.cos-dc-sk{color:var(--c3);font-weight:400}.cos-dc-sv{color:var(--c1);font-weight:500}.cos-dc-resls{display:flex;flex-direction:column;gap:4px;padding-top:2px}.cos-dc-res{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;line-height:17px;color:var(--c2)}.cos-dc-res.is-err{color:var(--er)}.cos-dc-res-t{font-weight:400}.cos-dc-res-e{color:var(--er);font-size:11.5px}.cos-dc-sh{font-size:12px;line-height:17px;color:var(--c3);font-weight:400}.cos-dc-lnk{display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border:.5px solid var(--b2);border-radius:var(--rx);background:var(--bg0);color:var(--c2);font:inherit;font-size:11.5px;line-height:17px;font-weight:400;text-decoration:none;cursor:pointer}.cos-dc-lnk:hover{color:var(--c1);background:var(--hv)}.cos-dc-btn{padding:4px 10px;border:.5px solid var(--b2);border-radius:var(--rx);background:var(--bg0);color:var(--c1);font:inherit;font-size:12px;line-height:18px;font-weight:500;cursor:pointer}.cos-dc-btn.is-pr{background:var(--pr);border-color:var(--pr);color:#fff}.cos-dc-card{container-type:inline-size}.cos-dc-card.is-compact{margin:0;padding:10px 12px;gap:8px;border-radius:var(--rs)}.cos-dc-card.is-modal{margin:0;padding:0;border:0;background:transparent;box-shadow:none}.cos-dc-card.cos-dc-flash{outline:2px solid var(--pr);outline-offset:2px;transition:outline-color 300ms ease}.cos-dc-rep{margin:-2px 0}.cos-dc-rep-bd{display:flex;flex-direction:column;gap:6px;padding:6px 0 2px}.cos-dc-rep-lnks{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.cos-dc-rep-note{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;line-height:17px}.cos-dc-path{padding:1px 6px;border-radius:var(--rx);background:var(--bg1);border:.5px solid var(--b1);color:var(--c2);font-size:11.5px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cos-dc-opt.is-ed{border-color:color-mix(in srgb,var(--pr) 46%,var(--b2))}.cos-dc-opt-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:none}.cos-dc-grant-acts{justify-content:flex-end;padding-top:2px}.cos-dc-ed{display:flex;flex-direction:column;gap:8px;margin-top:4px;padding-top:8px;border-top:.5px solid var(--b1)}.cos-dc-ed-sec{display:flex;flex-direction:column;gap:6px}.cos-dc-ed-list{display:flex;flex-direction:column;gap:6px}.cos-dc-ed-act{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:.5px solid var(--b1);border-radius:var(--rx);background:var(--bg1)}.cos-dc-ed-act.is-off{opacity:.6}.cos-dc-ed-chk{display:flex;align-items:center;gap:6px;font-size:12.5px;line-height:18px;font-weight:500;color:var(--c1)}.cos-dc-ed-flds{display:flex;flex-direction:column;gap:6px;padding-left:20px}.cos-dc-fld{display:flex;flex-direction:column;gap:4px;min-width:0}.cos-dc-fld.is-row{flex-direction:row;align-items:center;gap:8px;flex-wrap:wrap}.cos-dc-fld-l{font-size:11.5px;line-height:16px;font-weight:500;color:var(--c3)}.cos-dc-ta{width:100%;min-height:52px;padding:6px 10px;border:.5px solid var(--b2);border-radius:var(--rx);background:var(--bg0);color:var(--c1);font:inherit;font-size:12.5px;line-height:18px;resize:vertical;box-sizing:border-box}.cos-dc-ta:focus{outline:1.5px solid var(--pr);outline-offset:-1px}.cos-dc-sel-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:.5px solid var(--b2);border-radius:var(--rx);background:var(--bg0);color:var(--c1);font:inherit;font-size:12px;font-weight:400;cursor:pointer}.cos-dc-sel-btn:hover:not(:disabled){background:var(--hv)}.cos-dc-sel-btn:focus-visible,.cos-dk-ny-pick:focus-visible,.cos-dk-ny-navb:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:1px}.cos-dc-sel{height:28px;padding:0 8px;border:.5px solid var(--b2);border-radius:var(--rx);background:var(--bg0);color:var(--c1);font:inherit;font-size:12px}.cos-dc-ed-hint{font-size:11.5px;line-height:16px;color:var(--wn);font-weight:400}.cos-dc-ed-ft{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;padding-top:2px}.cos-dc-res.is-skip{color:var(--c3)}.cos-dc-res-skip{padding:1px 6px;border:.5px solid var(--b2);border-radius:var(--rx);font-size:11px;color:var(--c3)}.cos-dc-res-lnks{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}.cos-dk-ny{container-type:inline-size;display:flex;flex-direction:column;gap:6px;width:100%;min-width:0;box-sizing:border-box}.cos-dk-ny-panel{max-height:min(46vh,380px);overflow-y:auto;border-radius:var(--rs)}.cos-dk-ny-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:34px;padding:4px 10px;border:.5px solid color-mix(in srgb,var(--wn) 42%,var(--b2));border-radius:var(--rm,10px);background:var(--bg1);color:var(--c1);font-size:12.5px;line-height:18px;box-sizing:border-box;min-width:0}.cos-dk-ny-main{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0}.cos-dk-ny-pick{display:inline-flex;align-items:center;gap:5px;flex:1 1 auto;min-width:0;padding:0;border:0;background:transparent;color:var(--c1);font:inherit;font-weight:500;text-align:left;cursor:pointer}.cos-dk-ny-full{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.cos-dk-ny-short{display:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.cos-dk-ny-acts{display:flex;align-items:center;gap:6px;flex:none}.cos-dk-ny-nav{display:inline-flex;align-items:center;gap:2px}.cos-dk-ny-navb{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:.5px solid var(--b2);border-radius:var(--rx);background:var(--bg0);color:var(--c2);font:inherit;font-size:13px;line-height:1;cursor:pointer}.cos-dk-ny-navb:hover{background:var(--hv);color:var(--c1)}.cos-dk-ny-desk-acts{display:inline-flex;align-items:center;gap:6px}.cos-dk-ny-mob-acts{display:none}@container (max-width:460px){.cos-dc-card{padding:10px 12px}.cos-dc-opt-hd{flex-direction:column;align-items:stretch}.cos-dc-opt-acts{width:100%;flex-direction:column;align-items:stretch}.cos-dc-opt-acts>*{width:100%;justify-content:center}.cos-dc-ed-flds{padding-left:0}.cos-dc-ed-ft{flex-direction:column-reverse;align-items:stretch}.cos-dc-ed-ft>*{width:100%;justify-content:center}.cos-dk-ny-full,.cos-dk-ny-desk-acts,.cos-dk-ny-nav{display:none}.cos-dk-ny.is-exp .cos-dk-ny-nav{display:inline-flex}.cos-dk-ny-short{display:inline}.cos-dk-ny-mob-acts{display:inline-flex}}@media (max-width:480px){.cos-dc-card{padding:10px 12px}.cos-dc-opt-hd{flex-direction:column;align-items:stretch}}`,
      },
    },
  }),
})
