window.__ModuleLoader__.load({
  id: 'dsh-chief-of-staff',
  chunk: 'client.chat.js',
  factory(require) {
    const React = require('react')
    const {
      Button, Checkbox, DisclosureRow, InspectButton, MarkdownText, Menu, Modal, StateDot, Tag, TextShimmer,
      IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
      IconClockOutlineRegular, IconCodeOutlineRegular, IconCopyOutlineRegular, IconEllipsisOutlineRegular,
      IconNewChatOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular,
      IconRightUpOutlineRegular, IconSparkleRegular, IconTrashOutlineRegular,
      IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement
    const CHAT_NS = 'chief-of-staff-chat'
    const IconArrowLeft = ({ size = 14 }) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('line', { x1: 19, y1: 12, x2: 5, y2: 12 }), h('polyline', { points: '12 19 5 12 12 5' }))
    const EMPTY_ARR = Object.freeze([])
    const EMPTY_OBJ = Object.freeze({})
    const DEFAULT_PROJECT_ID = 'prj_general'
    const COS_ACTION_OPS = new Set([
      'dispatch', 'mark_done', 'set_stage', 'steer', 'shift', 'run_routine', 'open_artifact',
      'upsert_schedule', 'toggle_schedule', 'upsert_loop', 'toggle_loop', 'delete_loop',
      'pr_comment', 'pr_approve', 'pr_merge', 'pr_fix_ci',
      'start_chain', 'stop_chain', 'resume_chain',
    ])
    const HIGH_RISK_PR_OPS = new Set(['pr_approve', 'pr_merge'])
    const PR_ACTION_OPS = new Set(['pr_comment', 'pr_approve', 'pr_merge', 'pr_fix_ci'])
    const CHAIN_ACTION_OPS = new Set(['start_chain', 'stop_chain', 'resume_chain'])
    const CHAIN_ID_RE = /^chn_[A-Za-z0-9_-]{4,64}$/
    const CHAIN_WORKSPACE_STRATEGIES = new Set(['shared_worktree', 'per_wave_worktree', 'local_direct'])
    const CHAIN_MAX_TASKS = 12
    const PR_SHA_40_RE = /^[0-9a-f]{40}$/i
    const PR_MERGE_METHODS = new Set(['squash', 'merge', 'rebase'])
    const MAX_ACTION_ITEMS = 8
    const normEnum = (raw, allowed, fallback = '') => {
      const v = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
      return allowed.includes(v) ? v : fallback
    }
    const normalizeSteerBehavior = raw => normEnum(raw, ['interrupt', 'steer', 'followup'], 'followup')
    const normalizeWorkerTier = raw => normEnum(raw, ['fast', 'default'])
    const normalizeResolvedTier = raw => normEnum(raw, ['fast', 'default', 'custom'])
    const normalizeModelSel = raw => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
      const model = typeof raw.model === 'string' ? raw.model.trim() : ''
      if (!provider || !model) return null
      const reasoningEffort = typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim()
        ? raw.reasoningEffort.trim()
        : undefined
      return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
    }
    const parseModelCatalog = value => {
      const fallback = normalizeModelSel(value?.default)
      const groups = Array.isArray(value?.groups) ? value.groups : []
      const modelMap = new Map()
      for (const group of groups) {
        if (!group?.id || !Array.isArray(group.models) || group.models.length === 0) continue
        const groupName = group.name || group.id
        for (const model of group.models) {
          if (!model?.id) continue
          const key = JSON.stringify({ provider: group.id, model: model.id })
          modelMap.set(key, { ...model, name: model.name || model.id, providerName: groupName })
        }
      }
      return { fallback, modelMap }
    }
    const formatModelSel = (sel, catalog = null) => {
      const norm = normalizeModelSel(sel)
      if (!norm) return ''
      const key = JSON.stringify({ provider: norm.provider, model: norm.model })
      const info = catalog?.modelMap?.get(key) ?? null
      const name = info?.name || norm.model
      const effortName = norm.reasoningEffort
        ? (info?.reasoning?.efforts?.find(e => e.id === norm.reasoningEffort)?.name ?? norm.reasoningEffort)
        : ''
      return effortName ? `${name} (${effortName})` : name
    }
    const formatModelFull = (sel, catalog = null) => {
      const norm = normalizeModelSel(sel)
      if (!norm) return ''
      const key = JSON.stringify({ provider: norm.provider, model: norm.model })
      const info = catalog?.modelMap?.get(key) ?? null
      const name = info?.name || norm.model
      const providerName = info?.providerName || norm.provider
      const effortName = norm.reasoningEffort
        ? (info?.reasoning?.efforts?.find(e => e.id === norm.reasoningEffort)?.name ?? norm.reasoningEffort)
        : ''
      const base = providerName && providerName !== name ? `${name} · ${providerName}` : name
      return effortName ? `${base} (${effortName})` : base
    }
    const formatModelRaw = sel => {
      const norm = normalizeModelSel(sel)
      if (!norm) return ''
      return `${norm.provider}/${norm.model}${norm.reasoningEffort ? ` (${norm.reasoningEffort})` : ''}`
    }
    const buildActionGroupInfo = actions => {
      const counts = new Map()
      for (const item of actions) {
        if (item?.group) counts.set(item.group, (counts.get(item.group) ?? 0) + 1)
      }
      const groupOf = new Map()
      const groups = []
      const seenGroups = new Set()
      for (const item of actions) {
        if (item?.id && item?.group && (counts.get(item.group) ?? 0) >= 2) {
          groupOf.set(item.id, item.group)
          if (!seenGroups.has(item.group)) {
            seenGroups.add(item.group)
            groups.push(item.group)
          }
        }
      }
      return { groupOf, groups, multiGroup: groups.length > 1 }
    }
    const computeSupersededSet = (actions, groupOf, rawResults, serverSupersededIds) => {
      const completedGroups = new Set()
      for (const item of actions) {
        if (rawResults[item.id]?.ok === true && groupOf.has(item.id)) {
          completedGroups.add(groupOf.get(item.id))
        }
      }
      const out = new Set()
      if (Array.isArray(serverSupersededIds)) {
        for (const id of serverSupersededIds) {
          if (typeof id === 'string' && rawResults[id]?.ok !== true) out.add(id)
        }
      }
      for (const item of actions) {
        if (rawResults[item.id]?.ok !== true && groupOf.has(item.id) && completedGroups.has(groupOf.get(item.id))) {
          out.add(item.id)
        }
      }
      return out
    }
    const isUnknownActionResult = res => res?.unknown === true || res?.code === 'dispatch_outcome_unknown'
      || res?.stopStatus === 'unknown' || res?.sendStatus === 'unknown'
    const computeDefaultSelectedSet = (actions, groupOf, rawResults, supersededSet) => {
      const hasExplicitRec = actions.some(a => typeof a.recommended === 'boolean')
      const out = new Set()
      const pickedGroups = new Set()
      for (const item of actions) {
        const res = rawResults[item.id]
        if (res?.ok === true || supersededSet.has(item.id) || isUnknownActionResult(res)) continue
        if (HIGH_RISK_PR_OPS.has(item.op) || isDecisionItemIrreversible(item)) continue
        const isRetryableFailed = res?.ok === false
        const g = groupOf.get(item.id)
        if (g) {
          if ((isRetryableFailed || item.recommended === true) && !pickedGroups.has(g)) {
            out.add(item.id)
            pickedGroups.add(g)
          }
        } else if (isRetryableFailed || !hasExplicitRec || item.recommended === true) {
          out.add(item.id)
        }
      }
      return out
    }
    const sameIdList = (a, b) => a.length === b.length && a.every((v, idx) => v === b[idx])
    const resolveClientDispatchTier = (item, desk, result = null, tierOverride = '') => {
      const resTier = normalizeResolvedTier(result?.workerTier)
      const resModel = normalizeModelSel(result?.modelSelection)
      const itemModel = normalizeModelSel(item?.modelSelection)
      const deskDef = normalizeModelSel(desk?.defaultWorkerModelSelection)
      const deskFast = normalizeModelSel(desk?.fastWorkerModelSelection)
      if (result?.ok === true && (resTier || resModel)) {
        const tier = resTier || (resModel ? 'custom' : 'default')
        const fallback = result.workerTierFallback === true
        const modelSelection = resModel ?? (tier === 'fast' ? deskFast : (tier === 'default' ? deskDef : null))
        return { tier, modelSelection, fallback }
      }
      if (itemModel) {
        return { tier: 'custom', modelSelection: itemModel, fallback: false }
      }
      const req = normalizeWorkerTier(tierOverride) || normalizeWorkerTier(item?.workerTier)
        || normalizeWorkerTier(item?.recommendedWorkerTier) || 'default'
      if (req === 'fast') {
        if (deskFast) return { tier: 'fast', modelSelection: deskFast, fallback: false }
        return { tier: 'default', modelSelection: deskDef, fallback: true }
      }
      return { tier: 'default', modelSelection: deskDef, fallback: false }
    }

    const cleanStr = (v, max = 240) => {
      if (typeof v !== 'string') return ''
      const s = v.replace(/\s+/g, ' ').trim()
      return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s
    }
    const cleanRawStr = (v, max = 240) => {
      if (typeof v !== 'string') return ''
      const s = v.trim()
      return s.length > max ? s.slice(0, max) : s
    }
    const shortSid = sid => (typeof sid === 'string' && sid.length > 16 ? `${sid.slice(0, 8)}…${sid.slice(-4)}` : String(sid || ''))
    const looksLikeIdent = s => typeof s === 'string' && /^[A-Z][A-Z0-9_]{1,11}-\d+$/i.test(s.trim())
    const isRawUid = s => typeof s === 'string' && /\b(?:tsk|stg|chn|prj)_[a-z0-9_-]+\b/i.test(s)
    const IRREVERSIBLE_LEASE_SCOPES = new Set(['git_commit', 'git_push', 'external_write', 'service_restart'])
    const ACTION_GRANT_TIERS = ['read_only', 'edit_verify', 'edit_commit', 'edit_commit_push']
    const IRREVERSIBLE_GRANT_TIERS = new Set(['edit_commit', 'edit_commit_push'])
    const IRREVERSIBLE_ACTION_OPS = new Set(['pr_approve', 'pr_merge', 'pr_comment', 'delete_loop'])
    function isDecisionItemIrreversible(item) {
      if (!item || typeof item !== 'object') return false
      if (item.irreversible === true) return true
      if (item.irreversible === false) return false
      if (typeof item.op === 'string' && IRREVERSIBLE_ACTION_OPS.has(item.op)) return true
      if (typeof item.grantTier === 'string' && IRREVERSIBLE_GRANT_TIERS.has(item.grantTier.trim().toLowerCase())) return true
      if (typeof item.leaseScope === 'string' && IRREVERSIBLE_LEASE_SCOPES.has(item.leaseScope.trim().toLowerCase())) return true
      if (Array.isArray(item.leaseScopes) && item.leaseScopes.some(s => IRREVERSIBLE_LEASE_SCOPES.has(String(s).trim().toLowerCase()))) return true
      if (item.kind === 'irreversible_action' || item.kind === 'pr_action') return true
      if (item.kind === 'grant_request' && item.grant) {
        const gt = String(item.grant.grantTier || item.grant.maxGrantTier || '').trim().toLowerCase()
        if (IRREVERSIBLE_GRANT_TIERS.has(gt) || item.grant.irreversible === true) return true
      }
      return false
    }
    function normalizeDecisionItem(raw, source = 'action_card') {
      if (!raw || typeof raw !== 'object') return null
      const irreversible = isDecisionItemIrreversible(raw)
      return {
        id: cleanStr(raw.id || raw.taskId || raw.sessionId || '', 96),
        source,
        kind: cleanStr(raw.decisionKind || raw.kind || (irreversible ? 'irreversible_action' : (source === 'needs_you' ? 'owner_input' : 'action')), 48),
        title: cleanStr(raw.title || raw.label || raw.summary || raw.id || '', 180),
        summary: cleanStr(raw.summary || raw.reason || raw.detail || '', 260),
        irreversible,
        boundaryNote: cleanStr(raw.boundaryNote || '', 200),
        defaultChecked: !irreversible && raw.recommended !== false,
        raw,
      }
    }
    const liveIndexes = new WeakMap()
    function getLiveIndex(desks) {
      const source = desks ?? EMPTY_ARR
      const cached = liveIndexes.get(source)
      if (cached) return cached
      const views = new Map()
      const rows = new Map()
      const put = (map, key, value) => {
        if (key) map.set(key, map.has(key) ? null : value)
      }
      for (const view of source) {
        const deskId = view?.desk?.id
        if (!deskId) continue
        views.set(deskId, view)
        const byId = new Map()
        const byIdent = new Map()
        const bySession = new Map()
        rows.set(deskId, { byId, byIdent, bySession })
        for (const bucket of ['needsAttention', 'running', 'ready', 'awaitingReview', 'idleTasks', 'unblockedTodo', 'settledDispatched']) {
          for (const row of view.buckets?.[bucket] ?? []) {
            if (!row?.taskId || (row.deskId && row.deskId !== deskId)) continue
            const live = { ...row, deskId, bucket }
            put(byId, row.taskId, live)
            put(byIdent, row.identifier?.toLowerCase(), live)
            put(bySession, row.sessionId, live)
          }
        }
      }
      const index = {
        view: deskId => views.get(deskId) ?? null,
        task({ deskId, taskId, identifier, projectId, sessionId }) {
          const scoped = rows.get(deskId)
          if (!scoped) return null
          const uid = looksLikeIdent(taskId) ? '' : taskId
          const ident = (identifier || (!uid && taskId) || '').toLowerCase()
          const row = uid ? scoped.byId.get(uid) : ident ? scoped.byIdent.get(ident) : scoped.bySession.get(sessionId)
          if (!row || (sessionId && scoped.bySession.get(sessionId) !== row)) return null
          if (ident && scoped.byIdent.has(ident) && scoped.byIdent.get(ident) !== row) return null
          if (projectId && row.projectId !== projectId) return null
          if (!uid && ident && row.projectKey && !ident.startsWith(row.projectKey.toLowerCase() + '-')) return null
          return row
        },
      }
      liveIndexes.set(source, index)
      return index
    }
    const pathList = value => Array.isArray(value) ? value.filter(p => typeof p === 'string' && p.trim()) : []
    const isInterrupt = it => it.op === 'steer' && it.behavior === 'interrupt'
    const unknownResult = res => isUnknownActionResult(res)
    const retryBlocked = res => unknownResult(res)
    const resendOnly = res => res?.sendStatus === 'failed' && !unknownResult(res)
    const loadCopyMod = apiCopy => {
      if (apiCopy && typeof apiCopy === 'object') return apiCopy
      if (typeof require.syncChunk === 'function') {
        try { return require.syncChunk('./client.chat-copy.js')?.CHAT_COPY ?? null } catch {}
      }
      return null
    }
    const loadBlocksMod = apiBlocks => {
      if (apiBlocks && typeof apiBlocks === 'object') return apiBlocks
      if (typeof require.syncChunk === 'function') {
        try { return require.syncChunk('./client.chat-blocks.js') ?? null } catch {}
      }
      return null
    }
    const loadChainsMod = apiChains => {
      if (apiChains && typeof apiChains === 'object') return apiChains
      if (typeof require.syncChunk === 'function') {
        try { return require.syncChunk('./client.chains.js') ?? null } catch {}
      }
      return null
    }


    function createChatViews(api) {
      const {
        t, tf, trLookup, stageLabel, stagesForProject, reviewDetail, retroDetail, relTime, deskAlertStats, deskBoardTarget, fetchJson,
        extractToolText, wrapTip, colorDot, isFn, isComp, isStr, clippedText, btn: mkBtn, panelRow, copyIdText,
        sortInboxItems, inboxTitle, inboxDetail, inboxIcon, syncInbox, openItemTarget, toastOk, toastErr,
        IconCompass, IconShift, IconBoardMini, IconChevronUpOutlineRegular, IconCloseOutlineRegular,
        useLocaleRev, useSlice, useDeskSlice, getSnap,
        findViewBySession,
        refresh, loadModelCatalog, openSession, openArtifact, openBoard, openBoardTask, openBoardRoutine, openDeskPanel,
        openDeskChat, triggerShift, triggerRetro, dismissRetro, togglePauseDesk, runTaskAction, registerChatLocale, bindChatLocale,
        openEvidenceGallery, openEvidenceLightbox,
      } = api
      const syncAfterMutation = api.syncAfterMutation ?? (() => refresh())
      const stopChain = api.stopChain ?? (() => Promise.resolve(null))
      const resumeChain = api.resumeChain ?? (() => Promise.resolve(null))
      const clearEndedChains = api.clearEndedChains ?? (() => Promise.resolve(null))
      const chainsMod = loadChainsMod(api.chainsMod)
      const chainViews = typeof chainsMod?.createChainViews === 'function'
        ? chainsMod.createChainViews({ t, tf, trLookup, stopChain, resumeChain, clearEndedChains })
        : null
      const ChainList = chainViews?.ChainList ?? (() => null)
      const resolveChainTitle = chainViews?.resolveChainTitle ?? ((ch, tr) => (ch?.title || tf(tr, 'chFallbackTitle', { n: ch?.totalSteps || 0 })))
      const classifyChain = chainViews?.classifyChain ?? (ch => (ch?.lifecycle || (ch?.status === 'active' ? 'active' : 'ended')))
      const partitionChains = chainViews?.partitionChains ?? ((list = []) => ({ active: [], halted: [], paused: [], ended: list, main: [], collapsedEnded: list }))

      const FOLD_LIMIT = 5
      const mkIcon = (Comp, size = 13) => (Comp ? h(Comp, { size }) : undefined)

      const chatCopy = loadCopyMod(api.chatCopy) ?? { en: {}, zh: {} }
      registerChatLocale(CHAT_NS, chatCopy)
      const ct = bindChatLocale(CHAT_NS)
      let cachedChatCatalog = null

      function useChatModelCatalog(enabled = true) {
        const [catalog, setCatalog] = React.useState(cachedChatCatalog)
        React.useEffect(() => {
          if (!enabled || cachedChatCatalog || typeof loadModelCatalog !== 'function') return undefined
          let alive = true
          void loadModelCatalog().then(val => {
            if (!alive || !val) return
            const parsed = parseModelCatalog(val)
            cachedChatCatalog = parsed
            setCatalog(parsed)
          }).catch(() => {})
          return () => { alive = false }
        }, [enabled])
        return cachedChatCatalog ?? catalog
      }

      const tierLabelOf = tier => (tier === 'fast' ? ct('wtFast') : (tier === 'custom' ? ct('wtCustom') : ct('wtDefault')))

      function DeleteTaskModal({ target, busy, tr, onClose, onConfirm }) {
        if (!target || !isComp(Modal)) return null
        return h(Modal, {
          open: true, onClose: () => { if (!busy) onClose() },
          title: tf(ct, 'dlT', { id: target.identifier || target.title || '' }),
          closeLabel: tr('cancel'), className: 'cos-md-dlg cos-del-dlg', contentClassName: 'cos-md-ct',
          footer: h('div', { className: 'cos-mf' },
            h('span', null),
            h('div', { className: 'cos-mfr' },
              mkBtn({ variant: 'outline', disabled: busy, onClick: onClose }, tr('cancel')),
              mkBtn({ variant: 'outline', className: 'cos-db', 'data-cos-danger': 'delete', disabled: busy, onClick: onConfirm }, tr('delOk')))),
        },
        h('div', { className: 'cos-fm' },
          target.title ? h('p', { className: 'cos-fb' }, target.title) : null,
          h('p', { className: 'cos-srh' }, ct('dlH'))))
      }

      function useRowContextMenu({ tr, desk, busy = false, defaultDeskId = 'default', allBoardStages = [], sessionId = '', dismissOverlay, btnCls = 'cos-rb' }) {
        const [ctxMenu, setCtxMenu] = React.useState(null)
        const [confirmDel, setConfirmDel] = React.useState(null)
        const seqRef = React.useRef(0)
        const deskId = desk?.id ?? defaultDeskId
        const currentTask = item => {
          const curSnap = getSnap()
          if (sessionId && curSnap.sessionMap.get(sessionId)?.role === 'history') return false
          const buckets = curSnap.desks.find(v => v.desk.id === (item.deskId || deskId))?.buckets
          return item.taskId && item.statusId && buckets && Object.values(buckets).some(rows =>
            Array.isArray(rows) && rows.some(r => r.taskId === item.taskId &&
              ['projectId', 'statusId', 'title', 'version', 'sessionId', 'state'].every(k => r[k] === item[k])))
        }
        const perform = (item, action, msg, extra) => {
          if (!currentTask(item)) return toastErr(ct('staleTask'))
          void runTaskAction({ action, deskId: item.deskId || deskId, taskId: item.taskId, ...extra }, msg)
        }
        const canFinish = (item, stages) => item.category !== 'completed' && stages.some(s => s.category === 'completed')
        const markDone = item => perform(item, 'mark_done', ct('okDn'))

        const openAt = (e, kind, item) => {
          e.preventDefault()
          e.stopPropagation()
          setCtxMenu({ id: ++seqRef.current, kind, item, x: e.clientX, y: e.clientY, triggerEl: e.currentTarget ?? null })
        }

        const openFromBtn = (e, kind, item) => {
          e.stopPropagation()
          const rect = e.currentTarget?.getBoundingClientRect?.()
          setCtxMenu({
            id: ++seqRef.current, kind, item,
            x: rect ? rect.right : e.clientX,
            y: rect ? rect.bottom + 4 : e.clientY,
            triggerEl: e.currentTarget ?? null,
          })
        }

        const buildModel = ({ kind, item }) => {
          const items = []
          const handlers = new Map()
          let sepIdx = 0
          const chatIcon = mkIcon(IconNewChatOutlineRegular || IconRightUpOutlineRegular)
          const add = (spec, fn) => { items.push(spec); if (fn) handlers.set(spec.id, fn) }
          const group = fn => {
            const before = items.length
            const grp = []
            fn((spec, cb) => { grp.push(spec); if (cb) handlers.set(spec.id, cb) })
            if (!grp.length) return
            if (before > 0) items.push({ type: 'separator', id: `sep-${++sepIdx}` })
            items.push(...grp)
          }
          const goSession = (sid, fromId = deskId) => { dismissOverlay?.(); openSession(sid, fromId) }
          const goBoard = it => { dismissOverlay?.(); openBoardTask(it, sessionId) }

          if (kind === 'task') {
            group(g => {
              if (item.sessionId) g({ id: 'sess', label: tr('opWrk'), icon: chatIcon }, () => goSession(item.sessionId, item.deskId || deskId))
              g({ id: 'board', label: tr('opBd'), icon: h(IconBoardMini, { size: 13 }) }, () => goBoard(item))
            })
            if (!currentTask(item)) return { items, handlers }
            const stages = stagesForProject(allBoardStages, item.projectId)
            const isClosed = item.category === 'completed' || item.category === 'cancelled'
            const canAck = item.sessionId && (item.state === 'ready' || (item.state === 'needs_attention' && (item.reason === 'blocked' || item.reason === 'max_tokens')))
            group(g => {
              if (canFinish(item, stages)) {
                g({ id: 'done', label: ct('mDone'), icon: mkIcon(IconCheckOutlineRegular) }, () => markDone(item))
              }
              if (stages.length > 0) {
                g({
                  id: 'stage', label: ct('mStg'), icon: colorDot(item.stageColor || '#6b7280'),
                  submenu: stages.map(st => {
                    const id = `stg:${st.id}`
                    const cur = st.id === item.statusId
                    const lbl = stageLabel(tr, st.name)
                    handlers.set(id, () => perform(item, 'set_stage', tf(ct, 'okMv', { stage: lbl }), { statusId: st.id }))
                    return { id, label: cur ? `${lbl} ✓` : lbl, icon: colorDot(st.color || '#6b7280'), disabled: cur }
                  }),
                })
              }
              if (canAck) {
                g({ id: 'ack', label: ct('mAck'), icon: mkIcon(IconCloseOutlineRegular) }, () => perform(item, 'acknowledge', tr('okDm'), { sessionId: item.sessionId }))
              }
              if (!isClosed && stages.some(s => s.category === 'cancelled')) {
                g({ id: 'canc', label: ct('mCanc'), icon: mkIcon(IconCloseOutlineRegular) }, () => perform(item, 'cancel_task', ct('okCn')))
              }
            })
            group(g => {
              if (item.sessionId && item.state !== 'running') g({ id: 'retro', label: tr('rRun'), icon: mkIcon(IconSparkleRegular) }, () => void triggerRetro(item.deskId || deskId, item))
              if (item.identifier) g({ id: 'copy', label: tf(ct, 'mCp', { id: item.identifier }), icon: mkIcon(IconCopyOutlineRegular) }, () => void copyIdText(item.identifier).then(ok => { if (ok) toastOk(tf(ct, 'okCp', { id: item.identifier })) }))
            })
            group(g => {
              g({ id: 'del', label: ct('mDel'), icon: mkIcon(IconTrashOutlineRegular), danger: true }, () => setConfirmDel({ ...item, deskId: item.deskId || deskId }))
            })
          } else if (kind === 'retro') {
            group(g => {
              g({ id: 'retro', label: tr('rRun'), icon: mkIcon(IconSparkleRegular) }, () => void triggerRetro(deskId, item))
              if (item.sessionId) g({ id: 'sess', label: tr('opWrk'), icon: chatIcon }, () => goSession(item.sessionId))
              if (item.taskId || item.identifier) g({ id: 'board', label: tr('opBd'), icon: h(IconBoardMini, { size: 13 }) }, () => goBoard(item))
            })
            group(g => {
              g({ id: 'rdm', label: ct('rDm'), icon: mkIcon(IconCloseOutlineRegular) }, () => void dismissRetro(deskId, item.id))
            })
          } else if (kind === 'routine') {
            add({ id: 'run', label: ct('mRun'), icon: mkIcon(IconPlayOutlineRegular) }, () => void runTaskAction({ action: 'run_routine', deskId, routineId: item.routineId }, ct('okRn')))
            add({ id: 'board', label: tr('opBd'), icon: h(IconBoardMini, { size: 13 }) }, () => { dismissOverlay?.(); openBoardRoutine(item, sessionId) })
          }
          return { items, handlers }
        }

        const menuBtn = (kind, item) => wrapTip(tr('more'), h('button', {
          type: 'button', className: btnCls, disabled: busy,
          'aria-label': tr('more'), 'aria-haspopup': 'menu',
          onClick: e => openFromBtn(e, kind, item),
        }, IconEllipsisOutlineRegular ? h(IconEllipsisOutlineRegular, { size: 14 }) : h('span', null, '···')), 'left')

        const doneBtn = item => item.taskId && item.statusId && canFinish(item, stagesForProject(allBoardStages, item.projectId)) && wrapTip(ct('mDone'), h('button', {
          type: 'button', className: btnCls, disabled: busy,
          'aria-label': ct('mDone'),
          onClick: e => {
            e.stopPropagation()
            markDone(item)
          },
        }, IconCheckOutlineRegular ? h(IconCheckOutlineRegular, { size: 13 }) : h('span', null, '✓')), 'left')

        const model = ctxMenu ? buildModel(ctxMenu) : null
        const overlay = h(React.Fragment, null,
          ctxMenu && model && model.items.length > 0 ? h(Menu, {
            key: `ctx-${ctxMenu.id}`, open: true, anchor: null, portal: true, dense: true, autoFocus: true, contextual: true,
            anchorPoint: { x: ctxMenu.x, y: ctxMenu.y }, submenuBackLabel: ct('mBk'),
            returnFocus: () => ctxMenu.triggerEl, items: model.items,
            onClose: () => setCtxMenu(null),
            onSelect: id => { setCtxMenu(null); model.handlers.get(id)?.() },
          }) : null,
          h(DeleteTaskModal, {
            target: confirmDel,
            busy,
            tr,
            onClose: () => setConfirmDel(null),
            onConfirm: () => {
              const target = confirmDel
              setConfirmDel(null)
              if (target) perform(target, 'delete_task', ct('okDlT'))
            },
          }))

        return { openAt, menuBtn, doneBtn, overlay }
      }
      const modelLabelOf = (sel, catalog) => formatModelSel(sel, catalog) || formatModelSel(catalog?.fallback, catalog) || ct('wtWsDef')
      const modelTitleOf = (sel, fallback) => {
        const raw = formatModelRaw(sel)
        if (fallback) return raw ? `${raw} · ${ct('wtFallback')}` : ct('wtFallback')
        return raw || ct('wtWsDef')
      }

      const dispatchEngineBadgeOf = (item, desk, result, availableEngines) => {
        const providers = Array.isArray(availableEngines?.acpProviders) ? availableEngines.acpProviders : []
        const labelFor = rawId => {
          const clean = String(rawId || '').trim()
          if (!clean || clean.toLowerCase() === 'dsh') return ''
          const bare = clean.replace(/^acp[:-]/i, '')
          const found = providers.find(p =>
            p.id.toLowerCase() === bare.toLowerCase()
            || p.route?.toLowerCase() === clean.toLowerCase()
            || p.label?.toLowerCase() === clean.toLowerCase(),
          )
          return found?.label || bare
        }
        const ok = result?.ok === true
        const rawEng = ok
          ? (result.acpProviderId || (result.engine && result.engine !== 'dsh' ? result.engine : ''))
          : (item?.engine || (item?.modelSelection?.provider?.startsWith('acp-') ? item.modelSelection.provider : '') || (!item?.modelSelection && desk?.dispatchDefaults?.defaultEngine && desk.dispatchDefaults.defaultEngine !== 'dsh' ? desk.dispatchDefaults.defaultEngine : ''))
        if (!rawEng || String(rawEng).trim().toLowerCase() === 'dsh') return null
        const label = labelFor(rawEng)
        if (!label) return null
        const modeId = ok
          ? (result.acpModeId || '')
          : (item?.acpModeId || (!item?.engine && !item?.modelSelection ? desk?.dispatchDefaults?.defaultAcpModeId || '' : ''))
        return { label, modeId }
      }

      const dispatchModelInfo = (item, desk, result, pending, catalog) => {
        const { tier, modelSelection, fallback } = pending ? resolveClientDispatchTier(item, desk) : {
          tier: normalizeResolvedTier(result?.workerTier),
          modelSelection: normalizeModelSel(result?.modelSelection),
          fallback: result?.workerTierFallback === true,
        }
        if (!tier && !modelSelection && !fallback) return null
        const tierLabel = fallback ? ct('wtFbTag') : tier && tierLabelOf(tier)
        const model = pending ? modelLabelOf(modelSelection, catalog) : formatModelSel(modelSelection)
        const label = [tierLabel, model].filter(Boolean).join(' · ')
        const title = pending || modelSelection || fallback ? modelTitleOf(modelSelection, fallback) : undefined
        return { tier, modelSelection, fallback, label, title }
      }

      const mkLinkBtn = (label, onClick) => h('button', {
        type: 'button',
        className: 'cos-ch-lk',
        onClick: e => { e.stopPropagation(); onClick() },
      }, label, isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null)

      const renderShimmer = (text, className) => (isComp(TextShimmer)
        ? h(TextShimmer, { active: true, className }, text)
        : h('span', { className }, text))

      const displayQueue = new Map()
      const enqueueDisplay = (sessionId, cardId, deliver) => {
        let batch = displayQueue.get(sessionId)
        if (!batch) {
          batch = new Map()
          displayQueue.set(sessionId, batch)
          void Promise.resolve().then(async () => {
            displayQueue.delete(sessionId)
            const ids = [...batch.keys()]
            for (let i = 0; i < ids.length; i += 32) {
              const cardIds = ids.slice(i, i + 32).filter(id => batch.get(id)?.size)
              if (!cardIds.length) continue
              let cards
              try {
                const data = await api.fetchJson('/chief-of-staff/action-displays', {
                  method: 'POST', readOnly: true, body: { sessionId, cardIds },
                })
                cards = data?.cards
              } catch (err) {
                if (err?.status === 403) cards = Object.fromEntries(cardIds.map(id => [id, { code: 'forbidden' }]))
              }
              for (const id of cardIds) {
                for (const notify of batch.get(id)) notify(cards?.[id] ?? null)
              }
            }
          })
        }
        if (!batch.has(cardId)) batch.set(cardId, new Set())
        batch.get(cardId).add(deliver)
        return () => { batch.get(cardId).delete(deliver) }
      }

      function useActionDisplays(sessionId, cardId, deskCtx, needsLookup, phase) {
        const [revision, setRevision] = React.useState(0)
        const [result, setResult] = React.useState(null)
        const request = React.useMemo(() => (
          needsLookup && sessionId && cardId
            ? { sessionId, cardId, deskId: deskCtx.fromId }
            : null
        ), [sessionId, cardId, deskCtx.fromId, deskCtx.live, needsLookup, phase, revision])
        React.useEffect(() => {
          if (!request) return
          return enqueueDisplay(request.sessionId, request.cardId, card => {
            setResult({ request, card: request.deskId && card?.deskId && card.deskId !== request.deskId ? null : card })
          })
        }, [request])
        return {
          card: request && result?.request === request ? result.card : null,
          loading: Boolean(request && result?.request !== request),
          reload: () => setRevision(n => n + 1),
        }
      }

      function useActionDesk(deskId, sessionId) {
        return useSlice(s => {
          const live = getLiveIndex(s.desks)
          const owner = sessionId && findViewBySession(s, sessionId, true)?.desk?.id
          const id = deskId || (sessionId ? owner || s.defaultDeskId : '')
          const forbidden = Boolean(owner && deskId && deskId !== owner)
          const desk = !forbidden && id ? live.view(id)?.desk : null
          return {
            live, name: desk?.name || '', fromId: id || '', desk, forbidden, loaded: s.loaded,
            missing: Boolean(!forbidden && s.loaded && deskId && !desk),
            skillsHint: Array.isArray(desk?.skillsHint) ? desk.skillsHint : EMPTY_ARR,
            allBoardProjects: s.allBoardProjects ?? EMPTY_ARR,
            allBoardStages: s.allBoardStages ?? EMPTY_ARR,
            projectClaimMap: s.projectClaimMap ?? EMPTY_OBJ,
            defaultWorkerModelSelection: desk?.defaultWorkerModelSelection ?? null,
            fastWorkerModelSelection: desk?.fastWorkerModelSelection ?? null,
          }
        })
      }

      const actionKind = it => {
        if (PR_ACTION_OPS.has(it.op)) return 'Pr'
        if (CHAIN_ACTION_OPS.has(it.op)) return 'Desk'
        if (it.op === 'steer') return 'Worker'
        if (it.op === 'run_routine') return 'Routine'
        if (it.op === 'open_artifact') return 'Artifact'
        if (it.op === 'shift') return 'Desk'
        if (it.op.endsWith('_schedule')) return 'Schedule'
        if (it.op.endsWith('_loop')) return 'Loop'
        return 'Task'
      }

      const ACTION_PATH = /(?:^|[\s"'(\x60=：:])(?:[a-z]:[\\/]|~?\/[^\s/]|\\\\)|:\/\/|(?:^|\s)at .+:\d+:\d+/i
      const ACTION_SECRET = /-----BEGIN |(?:api[_-]?key|token|secret|password|authorization|密码|密钥)\s*[:=：]|\bbearer\s+|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\./i
      const ACTION_INSTRUCTION = /\{\{|\$\{|<\||<\/?(?:system|assistant|user|prompt|instructions?)>|(?:system|user|assistant|developer|prompt)\s*:|ignore (?:all |the )?(?:previous|prior)|(?:忽略|无视).{0,8}(?:指令|提示)|(?:你是|你必须|请执行)|\x60{3}/i
      const actionText = value => {
        if (typeof value !== 'string' || /[\r\n]/.test(value)) return ''
        const text = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
        return ACTION_PATH.test(text) || ACTION_SECRET.test(text) || ACTION_INSTRUCTION.test(text) ? '' : cleanStr(text, 160)
      }
      const formatActionErrorText = value => {
        if (typeof value !== 'string') return ''
        const text = value.replace(/[\r\n\t]+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim()
        if (!text || ACTION_SECRET.test(text) || ACTION_INSTRUCTION.test(text)) return ''
        const redacted = text.replace(/(?:\/Users\/|\/home\/)[^/\s"':]+/gi, '~')
        return cleanStr(redacted, 180)
      }
      const resolveDispatchGrantTier = (it, res = null) => {
        if (!it || it.op !== 'dispatch') return ''
        const raw = typeof (res?.grantTier ?? it.grantTier) === 'string'
          ? (res?.grantTier ?? it.grantTier).trim().toLowerCase()
          : ''
        if (raw && ACTION_GRANT_TIERS.includes(raw)) return raw
        const wp = res?.writePaths ?? it.writePaths
        if (Array.isArray(wp) && wp.length === 0) return 'read_only'
        return ''
      }
      const resolveDispatchAllowedBranch = (it, res = null) => {
        if (!it || it.op !== 'dispatch') return ''
        const raw = typeof res?.allowedBranch === 'string' && res.allowedBranch.trim()
          ? res.allowedBranch.trim()
          : (typeof it.allowedBranch === 'string' ? it.allowedBranch.trim() : '')
        if (!raw || /[\r\n]/.test(raw)) return ''
        const clean = raw.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
        if (!clean || ACTION_SECRET.test(clean) || ACTION_INSTRUCTION.test(clean)) return ''
        return cleanStr(clean, 64)
      }
      const formatActionOpLabel = (it, res = null) => {
        if (it.op === 'steer') {
          const bh = normalizeSteerBehavior(it.behavior)
          return ct(`acOp_steer_${bh}`)
        }
        if (it.op === 'dispatch') {
          const tier = resolveDispatchGrantTier(it, res)
          if (tier === 'edit_commit_push') {
            const branch = resolveDispatchAllowedBranch(it, res)
            return branch
              ? tf(ct, 'acOp_dispatch_edit_commit_push_branch', { branch })
              : ct('acOp_dispatch_edit_commit_push')
          }
          if (tier === 'edit_commit') return ct('acOp_dispatch_edit_commit')
          if (tier === 'read_only') return ct('acOp_dispatch_read_only')
        }
        return COS_ACTION_OPS.has(it.op) ? ct(`acOp_${it.op}`) : (it.op || '…')
      }
      const actionOpTone = (it, res = null) => {
        if (it.op === 'dispatch') {
          const tier = resolveDispatchGrantTier(it, res)
          if (tier === 'edit_commit_push') return 'warning'
          if (tier === 'edit_commit') return 'info'
          if (tier === 'read_only') return 'neutral'
        }
        if (it.op === 'start_chain') {
          return it.maxGrantTier === 'edit_commit_push' || it.allowTerminalPushOrRestart ? 'warning' : 'info'
        }
        if (it.op === 'stop_chain') return 'warning'
        if (it.op === 'resume_chain') return 'info'
        return 'outline'
      }
      const renderLinkedTaskRow = linkedTask => (linkedTask ? h('div', { className: 'cos-ac-sub' },
        h('span', { className: 'cos-ac-sub-k' }, ct('acLinkedTask')),
        linkedTask.identifier ? h('span', { className: 'cos-ac-sub-id' }, linkedTask.identifier) : null,
        h('span', { className: 'cos-ac-sub-t', title: linkedTask.title }, linkedTask.title)) : null)
      const parts = (...values) => [...new Set(values.filter(Boolean))].join(' · ')
      const change = (from, to) => from && to && from !== to ? from + ' → ' + to : to || from || ''
      const actionValue = (key, value) => tf(ct, 'ad' + key, { value })
      const actionGroup = (info, group) => !group ? '' : !info.multiGroup ? ct('acGroupSingle')
        : tf(ct, 'acGroupNamed', { group: tf(ct, 'adGroup', { n: info.groups.indexOf(group) + 1 }) })
      const actionError = code => ({
        missing: ct('adMissing'), unavailable: ct('adUnavailable'), forbidden: ct('adForbidden'),
        desk_missing: ct('adDeskMissing'), conflict: ct('adConflict'), changed: ct('adChanged'),
        github_write_unavailable: ct('adPrWriteUnavailable'),
        account_mismatch: ct('adPrAccountMismatch'),
        stale: ct('adPrStale'),
        pr_draft: ct('adPrDraft'),
        pr_conflict: ct('adPrConflict'),
        ci_failing: ct('adPrCiFailing'),
        unknown: ct('adPrUnknown'),
      })[code] || ct('adO_failed')
      const launchWarning = result => {
        const errDetail = formatActionErrorText(result?.error)
        if (result?.bookkeepingPending) return ct('acPendingRecord')
        if (result?.code === 'dispatch_precondition_failed') {
          return parts(
            errDetail || ct('acPrecondition'),
            result.taskId && tf(ct, 'acReuseTask', { id: result.identifier || result.taskId }),
          )
        }
        if (result?.unknown || result?.code === 'dispatch_outcome_unknown') {
          return parts(ct('acDispatchUnknown'), errDetail)
        }
        return errDetail || result?.executionWarning?.message || ''
      }
      const suggestedTier = info => {
        const tier = normalizeWorkerTier(info?.recommendedWorkerTier)
        return tier ? parts(tierLabelOf(tier), trLookup(ct, 'acTier_', info.workerTierReason)) : ''
      }
      const actionState = enabled => typeof enabled === 'boolean' ? ct(enabled ? 'adOn' : 'adOff') : ''
      const actionMode = mode => mode === 'autonomy_l2' ? ct('acLoopL2') : mode === 'report_only' ? ct('acLoopReport') : ''
      const watchLabel = watch => ct(watch === 'notify' ? 'tvNotify' : watch === 'inbox' ? 'tvInboxOnly' : 'adWatchDefault')
      const steerOutcome = result => {
        if (result.behavior !== 'interrupt') return ct(result.behavior === 'steer' ? 'rc_steer_steer' : 'rc_steer')
        const stopped = result.stopStatus === 'unknown' ? ct('acStopUnknown')
          : result.alreadyIdle || result.stopStatus === 'idle' ? ct('rcSteerAlreadyIdle')
            : result.cancelled || result.stopStatus === 'stopped' ? ct('rc_steer_interrupt') : ct('rcStopUnconfirmed')
        return parts(stopped, result.clearedCount > 0 && tf(ct, 'acCleared', { n: result.clearedCount }),
          result.sendStatus === 'unknown' ? ct('acSendUnknown') : resendOnly(result) ? ct('acSendFailed')
            : (result.prompted || result.sendStatus === 'queued') && ct('rcQueued'))
      }
      const actionFlags = (it, watch) => parts(
        it.force && ct('adForce'), it.allowDuplicate && ct('adDuplicate'),
        !it.taskId && !it.identifier && trLookup(ct, 'adP_', it.priority),
        watchLabel(it.watch || watch),
      )
      const actionTime = (raw, kind, zone) => {
        if (!raw) return ''
        let value = actionText(raw)
        if (!value) return ''
        if (kind === 'daily') value = actionValue('Daily', value)
        else if (kind === 'weekly') value = actionValue('Weekly', value)
        else if (kind === 'every' || kind === 'after') value = actionValue(kind === 'every' ? 'Every' : 'After', value)
        else if (kind === 'cron') {
          const daily = /^(\d\d?) (\d\d?) \* \* \*$/.exec(value)
          const mins = /^\*\/(\d+) \* \* \* \*$/.exec(value)
          const hours = /^0 \*\/(\d+) \* \* \*$/.exec(value)
          if (daily) value = actionValue('Daily', daily[2].padStart(2, '0') + ':' + daily[1].padStart(2, '0'))
          else if (mins) value = actionValue('Minutes', mins[1])
          else if (hours) value = actionValue('Hours', hours[1])
          else if (value === '* * * * *') value = ct('adMinute')
          else if (value === '0 * * * *') value = ct('adHourly')
        }
        return [value, zone].filter(Boolean).join(' ')
      }
      const nextActionTime = d => {
        if (!(d.nextRunAt > 0)) return ''
        try {
          return actionValue('Next', new Date(d.nextRunAt).toLocaleString(undefined, {
            month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: d.timezone || undefined, timeZoneName: 'short',
          }))
        } catch { return '' }
      }

      const resolveClientProject = (projects, ref) => {
        if (!Array.isArray(projects) || !ref) return null
        const exact = projects.find(p => p?.id === ref)
        if (exact) return exact
        const lower = String(ref).trim().toLowerCase()
        if (!lower) return null
        return projects.find(p => {
          if (!p) return false
          if (p.id?.toLowerCase() === lower || p.key?.toLowerCase() === lower || p.name?.toLowerCase() === lower) return true
          if (typeof p.cwd === 'string' && p.cwd.trim()) {
            const base = p.cwd.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
            if (base.toLowerCase() === lower) return true
          }
          return false
        }) ?? null
      }

      const clientProjectInScope = (desk, projectClaimMap, projectId) => {
        if (!desk || !projectId) return false
        if (desk.scope === 'projects') return Array.isArray(desk.projectIds) && desk.projectIds.includes(projectId)
        if (desk.scope === 'standalone') return Boolean(desk.defaultProjectId && desk.defaultProjectId === projectId)
        if (projectId === DEFAULT_PROJECT_ID) return true
        const claim = projectClaimMap?.[projectId]
        return !claim || claim.deskId === desk.id
      }

      const liveAction = (it, ctx, known) => {
        if (!ctx.desk || it.partial) return null
        const deskId = ctx.fromId
        const view = ctx.live.view(deskId)
        const kind = actionKind(it)
        if (kind === 'Desk') return { title: ctx.name, id: deskId }
        if (kind === 'Artifact') return null
        if (kind === 'Loop') {
          const row = view?.loops?.find(r => r.id === (known?.id || it.loopId))
          return row && { id: row.id, title: row.name, enabled: row.enabled, mode: row.mode, scheduleId: row.scheduleId }
        }
        if (kind === 'Schedule') {
          const id = known?.id || it.scheduleId
          const row = view?.schedules?.find(r => (id ? r.id === id : it.key && r.key === it.key))
          if (row && (!it.key || it.key === row.key)) return { id: row.id, title: row.title, enabled: row.active, loopId: row.loopId }
          return null
        }
        if (kind === 'Routine') {
          const row = view?.buckets?.dueRoutines?.find(r => r.id === it.routineId)
          return row && { id: row.id, title: row.title }
        }
        if (it.op === 'dispatch') {
          const row = (known?.id || it.taskId || known?.identifier || it.identifier)
            ? ctx.live.task({
                deskId, taskId: known?.id || it.taskId,
                identifier: known?.identifier || it.identifier, projectId: known?.projectId,
              })
            : null
          const projects = ctx.allBoardProjects ?? EMPTY_ARR
          const projectRef = row?.projectId || known?.projectId || it.projectId || (!row && !it.taskId && !it.identifier ? ctx.desk.defaultProjectId : '')
          let project = projectRef ? resolveClientProject(projects, projectRef) : null
          if (!project && !row && !it.taskId && !it.identifier && !projectRef) {
            project = projects.find(p => p.id === DEFAULT_PROJECT_ID && clientProjectInScope(ctx.desk, ctx.projectClaimMap, p.id))
              ?? projects.find(p => clientProjectInScope(ctx.desk, ctx.projectClaimMap, p.id))
              ?? projects[0]
              ?? null
          }
          if (project && !row && !clientProjectInScope(ctx.desk, ctx.projectClaimMap, project.id)) return null
          const defaults = ctx.desk.dispatchDefaults
          const useWorktree = typeof it.useWorktree === 'boolean' ? it.useWorktree : defaults?.useWorktree === true
          const rawCwd = it.cwd || project?.cwd || row?.cwd || ctx.desk.cwd || ''
          const normCwd = typeof rawCwd === 'string' ? rawCwd.trim().replace(/[\\/]+$/, '') : ''
          const workspaceName = normCwd ? normCwd.split(/[\\/]/).filter(Boolean).pop() : undefined
          const baseFields = {
            isNew: !row && !it.taskId && !it.identifier,
            useWorktree,
            ...(workspaceName ? { workspaceName } : {}),
            ...(useWorktree && it.branchName ? { branchName: it.branchName } : {}),
            ...(useWorktree && (it.baseRef || defaults?.baseRef) ? { baseRef: it.baseRef || defaults.baseRef } : {}),
            ...(it.roleId || ctx.desk.defaultRoleId ? { roleId: it.roleId || ctx.desk.defaultRoleId } : {}),
          }
          if (row) {
            return {
              ...baseFields,
              id: row.taskId, title: row.title, identifier: row.identifier,
              projectId: row.projectId || project?.id, projectName: row.projectName || project?.name,
              stageName: row.stage, state: row.state, statusId: row.statusId,
            }
          }
          return {
            ...baseFields,
            ...(project ? { projectId: project.id, projectName: project.name } : {}),
          }
        }
        const worker = kind === 'Worker'
        const row = ctx.live.task({
          deskId, taskId: (worker ? known?.taskId : known?.id) || it.taskId,
          identifier: known?.identifier || it.identifier, projectId: known?.projectId,
          sessionId: worker ? known?.id || it.sessionId : '',
        })
        if (!row) return null
        const stages = api.stagesForProject(ctx.allBoardStages, row.projectId)
        const target = it.op === 'mark_done' ? stages.find(s => s.category === 'completed')
          : stages.find(s => s.id === it.statusId) || stages.find(s => it.stage &&
            [s.name, s.category].some(v => v?.toLowerCase() === it.stage.toLowerCase()))
        return {
          id: worker ? row.sessionId : row.taskId, title: row.title, identifier: row.identifier,
          projectName: row.projectName, stageName: row.stage, state: row.state,
          statusId: row.statusId, targetStageName: target?.name, targetStatusId: target?.id,
        }
      }

      const formatChainStrategy = raw => (raw ? (ct(`acChainStrat_${raw}`) || '') : '')
      const formatChainTaskList = (ids, live, deskId) => (Array.isArray(ids) ? ids.map(rawId => {
        const s = String(rawId || '').trim()
        if (!s || !isRawUid(s)) return s
        const row = live?.task?.({ taskId: s, deskId })
        return (row?.identifier && !isRawUid(row.identifier) ? row.identifier : '') || row?.title || ''
      }).filter(Boolean).join(' → ') : '')
      const actionSummary = (it, d, tr, intent) => {
        if (CHAIN_ACTION_OPS.has(it.op)) {
          if (it.op === 'start_chain') {
            const count = Array.isArray(it.taskIds) ? it.taskIds.length : 0
            const safeSteps = Array.isArray(it.taskIds) ? it.taskIds.filter(id => !isRawUid(id)).slice(0, 3) : []
            return parts(
              count > 0 && (safeSteps.length > 0 ? `${count} (${safeSteps.join(' → ')}${count > 3 ? '…' : ''})` : tf(tr, 'chFallbackTitle', { n: count })),
              it.maxGrantTier && (ct(`acGrant_${it.maxGrantTier}`) || it.maxGrantTier),
              formatChainStrategy(it.workspaceStrategy),
              it.ttlMinutes && `${it.ttlMinutes}m`,
            )
          }
          const safeFrom = it.fromTaskId && !isRawUid(it.fromTaskId) ? it.fromTaskId : ''
          return parts(safeFrom && `${ct('acChainFrom')}: ${safeFrom}`, it.ttlMinutes && `${it.ttlMinutes}m`)
        }
        if (PR_ACTION_OPS.has(it.op)) {
          const repoRef = d.repo || it.repo ? `${d.repo || it.repo}#${d.prNumber || it.number || ''}` : ''
          const branchFlow = d.headRefName && d.baseRefName ? `${d.headRefName} → ${d.baseRefName}` : ''
          const shaShort = (d.headSha || it.expectedHeadSha || '').slice(0, 7)
          const account = d.viewerLogin || d.expectedAccount || it.expectedAccount
          const method = it.op === 'pr_merge' ? (d.mergeMethod || it.mergeMethod || '') : ''
          return parts(
            repoRef,
            branchFlow,
            shaShort,
            method && method.toUpperCase(),
            account && `@${account}`,
            intent && it.op === 'pr_fix_ci' && (it.engine || ''),
          )
        }
        const project = d.projectName
        if (it.op === 'set_stage' || it.op === 'mark_done') {
          const from = stageLabel(tr, d.stageName)
          const to = stageLabel(tr, d.targetStageName)
          if (!intent) return parts(project, from)
          return parts(project, d.statusId && d.statusId === d.targetStatusId && from
            ? actionValue('Already', from) : change(from, to || ct('adWaitStage')))
        }
        if (it.op === 'dispatch') {
          const isolated = d.useWorktree ?? (intent ? it.useWorktree : undefined)
          return parts(intent && d.isNew && ct('adNewTask'), project || (intent && ct('adWaitProject')),
            isolated === true ? ct('acExpWtIso') : isolated === false ? ct('acExpWtMain') : intent && ct('adWaitWorkspace'),
            actionText(d.workspaceName), isolated && actionText(d.branchName),
            actionText(d.roleId || (intent && it.roleId)),
            isolated && actionText(d.baseRef) && tf(ct, 'acExpBaseRef', { ref: actionText(d.baseRef) }),
            intent && d.workspaceConflict && ct('adConflictDir'), intent && actionFlags(it, d.watch))
        }
        if (it.op === 'steer') {
          return parts(project, d.id && actionValue('SessionCode', shortSid(d.id)),
            intent && (trLookup(ct, 'adS_', d.state) || ct('adUnknown')),
            intent && it.behavior === 'interrupt' && ct(it.message ? 'adAndSend' : 'acSteerPureAbort'))
        }
        if (it.op === 'shift') return intent ? parts(change(d.deskName || d.title, ct('adNewSession')), ct(it.handoffNote ? 'adWithNote' : 'adWithoutNote')) : ''
        if (it.op === 'run_routine') {
          const autoStart = it.autoStart ?? d.autoStart
          if (!intent || (it.partial && autoStart == null)) return project
          return parts(project, ct(autoStart ? 'adAuto' : 'adNoAuto'), autoStart && watchLabel(it.watch || d.watch))
        }
        if (it.op === 'open_artifact') return trLookup(ct, 'adS_', d.state) || actionText(d.state)
        const save = it.op.startsWith('upsert_')
        const remove = it.op === 'delete_loop'
        const timing = actionTime(d.timing, d.timingKind, d.timezone)
        const target = intent && save && actionTime(d.targetTiming || it.cron, d.targetTimingKind || 'cron', d.targetTimezone || it.timeZone || d.timezone)
        const state = actionState(d.enabled)
        const next = intent && !remove && actionState(d.targetEnabled ?? it.active ?? it.enabled)
        const sync = d.loopId && it.op.endsWith('_schedule') ? ct('adSyncLoop')
          : d.scheduleId && it.op.endsWith('_loop') ? ct('adSyncSchedule') : ''
        return parts(intent && save && typeof d.isNew === 'boolean' && ct(d.isNew ? 'adCreate' : 'adUpdate'),
          intent && save && d.targetTitle !== d.title && actionText(d.targetTitle),
          change(state, next), intent && (remove ? parts(d.scheduleId && ct('adRemoveSchedule'), ct('adKeep')) : sync),
          change(timing, target), !remove && nextActionTime(d),
          change(actionMode(d.mode), intent && actionMode(d.targetMode || it.mode)),
          change(d.projectNames?.join(', '), intent && d.targetProjectNames?.join(', ')))
      }


      const blocksMod = loadBlocksMod(api.chatBlocks)
      const parseCosActionDetails = raw => (blocksMod?.parseCosActionDetails ? blocksMod.parseCosActionDetails(raw, COS_ACTION_OPS) : null)
      const parseStreamingCosActions = code => (blocksMod?.parseStreamingCosActions ? blocksMod.parseStreamingCosActions(code) : null)
      const restoreFlattenedMarkdown = blocksMod?.restoreFlattenedMarkdown ?? (s => (typeof s === 'string' ? s : ''))
      const buildNeedsYouExcerpt = blocksMod?.buildNeedsYouExcerpt ?? (it => String(it?.summary || ''))
      const splitOptionCopy = blocksMod?.splitOptionCopy ?? (opt => ({ label: String(opt?.label || opt?.id || ''), description: '' }))
      const defaultOptionIdFor = blocksMod?.defaultOptionIdFor ?? (it => (Array.isArray(it?.options) && it.options[0]?.id) || '')

      const actionReference = it => (PR_ACTION_OPS.has(it.op) && it.repo && it.number ? `${it.repo}#${it.number}` : '')
        || it.identifier || it.taskId || it.sessionId || it.routineId || it.artifactId || it.loopId || it.scheduleId || it.key || ''
      const actionOutcome = (it, snapshot, res) => {
        if (res?.ok !== true) return ''
        if (isInterrupt(it)) return steerOutcome({ ...res, behavior: it.behavior })
        if (it.op === 'delete_loop') {
          return parts(ct('adO_deleted'), res.deletedScheduleId ? ct('adRemovedSchedule') : snapshot?.before?.scheduleId && ct('adKeptSchedule'),
            res.playbookPreserved && ct('adKept'))
        }
        if (it.op === 'open_artifact') return snapshot?.outcome === 'available' ? ct('adO_available') : ct('adSuccess')
        if (it.op === 'run_routine' && res.autoStartError) return ct('adO_start_failed')
        if (it.op === 'dispatch' && launchWarning(res)) return launchWarning(res)
        if (!snapshot?.outcome && it.op === 'dispatch') return ct(res.reconciled ? 'adO_already_dispatched' : 'adO_dispatched')
        if (res.alreadyAtTarget) return ct('adO_already_at_target')
        return trLookup(ct, 'adO_', snapshot?.outcome) || ct('adSuccess')
      }

      const actionPresentation = (it, ctx, tr, { record, snapshot, res, skipped, loading, streaming } = {}) => {
        const kind = actionKind(it)
        const ok = res?.ok === true
        const failed = res?.ok === false && !skipped
        const code = ctx.forbidden ? 'forbidden' : ctx.missing ? 'desk_missing' : record?.code
        const denied = code === 'forbidden' || code === 'desk_missing'
        const historic = snapshot?.after || snapshot?.before
        const first = !denied && record?.first
        const trusted = !denied && record?.current
        const live = !code && !trusted && liveAction(it, ctx, ok ? historic || first : first)
        const current = trusted || live
        const settled = ok || failed || skipped
        const source = (settled ? historic || first : current || first) || {}
        const related = settled ? snapshot?.related : !denied && record?.related
        const title = actionText(source.title) || (ok && kind !== 'Routine' && actionText(res.title)) || actionText(current?.title) || first?.title
        const hint = actionText(it.hint || it.name || it.title)
        const ref = actionReference(it)
        const ident = source.identifier || (ok && kind !== 'Routine' && res.identifier)
          || current?.identifier || first?.identifier || it.identifier || (looksLikeIdent(it.taskId) ? it.taskId : '')
        const alias = actionText(it.label)
        const normEq = (a, b) => Boolean(a && b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase())
        const isRawIdAlias = Boolean(
          alias && (
            looksLikeIdent(alias)
            || normEq(alias, ident)
            || normEq(alias, it.taskId)
            || normEq(alias, it.identifier)
          ),
        )
        const promoteAlias = Boolean(
          it.op === 'dispatch'
          && (it.taskId || it.identifier)
          && !denied
          && alias
          && !isRawIdAlias,
        )
        const linkedTitle = promoteAlias && title && !normEq(alias, title) ? title : ''
        const linkedTask = linkedTitle ? { title: linkedTitle, identifier: actionText(ident) } : null
        const label = promoteAlias ? alias : (title || (!denied && hint) || ct('ad' + kind))
        const number = linkedTask ? '' : (actionText(ident) || (!title && actionText(ref) && shortSid(ref)))
        const subject = parts(label, number || linkedTask?.identifier)
        const emptyBlocked = !settled && (denied || (Boolean(code) && !source.id && !source.projectId && !source.title))
        const detail = ok && it.op === 'dispatch' ? actionSummary(it, { ...res, projectName: source.projectName }, tr, false)
          : settled && (!historic || (ok && it.op === 'delete_loop')) ? ''
          : ok && snapshot?.before && snapshot?.after && (it.op === 'set_stage' || it.op === 'mark_done')
            ? parts(source.projectName, change(stageLabel(tr, snapshot.before.stageName), stageLabel(tr, source.stageName)))
            : emptyBlocked ? '' : actionSummary(it, source, tr, !settled)
        const intent = emptyBlocked && !snapshot?.before && !first ? '' : actionSummary(it, snapshot?.before || first || source, tr, true)
        const relatedName = related && (related.kind === 'worker'
          ? actionValue('SessionCode', shortSid(related.id))
          : parts(
            !normEq(related.title, label) && !normEq(related.title, linkedTitle) && related.title,
            !normEq(related.identifier, ident) && related.identifier,
          ))
        const then = !settled && first && parts(first.title, first.identifier, actionSummary(it, first, tr, true))
        const now = current && parts(actionText(current.title), current.identifier, actionSummary(it, current, tr, !ok && !skipped))
        const changed = !code && current && first && (
          ['id', 'taskId', 'deskId', 'projectId', 'title', 'statusId', 'targetStatusId', 'enabled', 'targetEnabled', 'isNew',
            'useWorktree', 'workspaceName', 'workspaceConflict', 'branchName', 'baseRef', 'scheduleId', 'loopId', 'mode', 'timing', 'timezone',
            'headSha', 'viewerLogin', 'expectedAccount', 'state', 'isDraft', 'mergeMethod']
            .some(key => first[key] !== current[key]))
        const showCurrent = now && (failed || (ok && (!historic ||
          ['title', 'identifier', 'stageName', 'enabled', 'projectName', 'mode', 'timing'].some(key =>
            current[key] != null && current[key] !== historic[key]))))
        const intentDiff = then && now && then !== now && parts(actionValue('First', then), actionValue('Now', now))
        const verified = Boolean(!code && trusted && record.token)
        const missingStage = code === 'missing' && trusted?.id && (it.op === 'mark_done' || it.op === 'set_stage')
        const error = missingStage ? ct('adStageMissing')
          : code && !(ok && it.op === 'delete_loop' && code === 'missing') ? actionError(code)
            : !ok && !skipped && !verified && !streaming && !loading && !historic ? ct('adUnavailable') : ''
        const note = !settled && actionText(it.reason)
        const shownTexts = [label, linkedTitle, ident].filter(Boolean).map(s => String(s).trim().toLowerCase())
        const detailLow = detail ? detail.toLowerCase() : ''
        const extra = (promoteAlias ? [note] : [alias, note]).filter(s => {
          if (!s) return false
          const low = s.trim().toLowerCase()
          if (shownTexts.includes(low)) return false
          if (detailLow && detailLow.includes(low)) return false
          return true
        })
        const meta = parts(
          skipped ? ct('adO_skipped') : actionOutcome(it, snapshot, res),
          error || (loading && !ok && !skipped && ct('adVerify')),
          !denied && (!title && hint || !verified && !ok && !historic && !error && !loading) && ct('adHint'),
          intentDiff || detail, relatedName, showCurrent && actionValue('Now', now), ...(!settled ? extra : []))
        const task = kind === 'Task' ? source : related?.kind === 'task' ? related : null
        const hasReceipt = ok || (it.op === 'dispatch' && Boolean(res?.taskId || res?.sessionId || launchWarning(res)))
        const canJump = !denied && !code && (hasReceipt || verified)
        const target = ok ? historic || trusted : trusted
        const taskId = canJump && ((hasReceipt && res.taskId) || (kind === 'Worker' && target?.taskId)
          || (kind === 'Task' ? target?.id : task?.id))
        const sid = canJump && ((hasReceipt && res.sessionId) || (kind === 'Worker' && target?.id))
        const artifactId = ok && canJump && kind === 'Artifact' && (res.artifactId || target?.id)
        const errDetail = failed ? formatActionErrorText(res?.error) : ''
        return {
          label, number, linkedTask, subject, meta, intent, relatedName, source, task, taskId, sid, artifactId, verified,
          canInspect: !denied && Boolean(record || historic),
          failedReason: failed && (
            (it.op === 'dispatch' && launchWarning(res))
            || (unknownResult(res) && parts(ct('acUnchecked'), errDetail))
            || errDetail
            || (snapshot?.code && snapshot.code !== 'failed' ? actionError(snapshot.code) : ct('adO_failed'))
          ),
          needsReview: !ok && !skipped && verified && (changed || snapshot?.code === 'changed'),
          token: verified ? record.token : '',
        }
      }

      const decisionCardViews = typeof api.decisionCardMod?.createDecisionCardViews === 'function'
        ? api.decisionCardMod.createDecisionCardViews(api, { ct })
        : {}

      const blockViews = blocksMod?.createChatBlockViews
        ? blocksMod.createChatBlockViews(api, {
            ct,
            useChatModelCatalog,
            useRowContextMenu,
            dispatchEngineBadgeOf,
            dispatchModelInfo,
            formatActionErrorText,
            launchWarning,
            suggestedTier,
            watchLabel,
            steerOutcome,
            actionPresentation,
            parts,
            change,
            actionText,
            formatModelFull,
            getLiveIndex,
            CosDecisionCard: decisionCardViews.CosDecisionCard,
          })
        : {}

      function CosActionCardBody(props) {
        const raw = props.proposal?.details
        const details = React.useMemo(() => parseCosActionDetails(raw), [raw])
        const deskCtx = useActionDesk(details?.deskId, props.sessionId)
        return h(ActionCardContent, {
          ...props, details, deskCtx, key: JSON.stringify([props.sessionId, props.proposal?.cardId, deskCtx.fromId, deskCtx.forbidden]),
        })
      }

      const executionStatus = (decision, executionId, id) => {
        const result = decision?.data?.results?.[id]
        if (result?.executionId !== executionId || unknownResult(result)) return 'acUnchecked'
        if (result.ok === true) return 'acRan'
        return result.ok === false && ['failed', 'partial'].includes(decision.phase) ? 'acNotRun' : 'acUnchecked'
      }

      function ActionCardContent({ proposal, decision: projected, sessionId, summary, fallback, act, details, deskCtx, t: stT }) {
        useLocaleRev()
        const tr = stT ?? t
        const [pending, setPending] = React.useState(null)
        const [pendingBatchIds, setPendingBatchIds] = React.useState(EMPTY_ARR)
        const [error, setError] = React.useState('')
        const [tierState, setTierState] = React.useState(null)
        const [selectedState, setSelectedState] = React.useState(null)
        const [expandedState, setExpandedState] = React.useState(null)

        const cardIdKey = typeof proposal?.cardId === 'string' ? proposal.cardId : ''
        const tierOverrides = tierState && tierState.cardId === cardIdKey ? tierState.map : {}
        const actions = details?.actions ?? EMPTY_ARR
        const [check, setCheck] = React.useState(null)
        const [checking, setChecking] = React.useState(false)
        const operation = React.useRef(null)
        React.useEffect(() => () => { operation.current = null }, [])
        const checkedDecision = check?.deskId === deskCtx.fromId && !deskCtx.forbidden && !deskCtx.missing && check?.decision
        const projectedId = projected?.data?.executionId
        const decision = checkedDecision && projected?.phase !== 'dismissed' && projected?.phase !== 'done'
          && (projectedId === check.priorId || (projectedId === check.executionId && projected?.phase === 'running'))
          ? checkedDecision : projected
        const unconfirmed = Boolean(check && !check.resolved)

        const rawResults = React.useMemo(() => (
          decision?.data?.results && typeof decision.data.results === 'object' && !Array.isArray(decision.data.results)
            ? decision.data.results
            : {}
        ), [decision?.data?.results])
        const serverSupersededIds = Array.isArray(decision?.data?.supersededIds) ? decision.data.supersededIds : EMPTY_ARR
        const groupInfo = React.useMemo(() => buildActionGroupInfo(actions), [actions])
        const supersededSet = React.useMemo(
          () => computeSupersededSet(actions, groupInfo.groupOf, rawResults, serverSupersededIds),
          [actions, groupInfo.groupOf, rawResults, serverSupersededIds],
        )
        const runnableActions = React.useMemo(
          () => actions.filter(a => rawResults[a.id]?.ok !== true && !supersededSet.has(a.id)),
          [actions, rawResults, supersededSet],
        )
        const defaultSelectedSet = React.useMemo(
          () => computeDefaultSelectedSet(actions, groupInfo.groupOf, rawResults, supersededSet),
          [actions, groupInfo.groupOf, rawResults, supersededSet],
        )
        const effectiveSelectedIds = React.useMemo(() => {
          const baseSet = selectedState && selectedState.cardId === cardIdKey ? selectedState.ids : defaultSelectedSet
          const out = []
          const seenGroups = new Set()
          for (const a of runnableActions) {
            if (HIGH_RISK_PR_OPS.has(a.op) || retryBlocked(rawResults[a.id])) continue
            if (!baseSet.has(a.id)) continue
            const g = groupInfo.groupOf.get(a.id)
            if (g) {
              if (seenGroups.has(g)) continue
              seenGroups.add(g)
            }
            out.push(a.id)
          }
          return out
        }, [selectedState, cardIdKey, defaultSelectedSet, runnableActions, rawResults, groupInfo.groupOf])
        const effectiveSelectedSet = React.useMemo(() => new Set(effectiveSelectedIds), [effectiveSelectedIds])
        const recommendedTargetIds = React.useMemo(() => {
          const out = []
          const seenGroups = new Set()
          for (const a of runnableActions) {
            if (HIGH_RISK_PR_OPS.has(a.op) || retryBlocked(rawResults[a.id])) continue
            if (a.recommended !== true) continue
            const g = groupInfo.groupOf.get(a.id)
            if (g) {
              if (seenGroups.has(g)) continue
              seenGroups.add(g)
            }
            out.push(a.id)
          }
          return out
        }, [runnableActions, rawResults, groupInfo.groupOf])
        const selectAllTargetIds = React.useMemo(() => {
          const currentGroupChoice = new Map()
          for (const a of runnableActions) {
            if (HIGH_RISK_PR_OPS.has(a.op) || retryBlocked(rawResults[a.id])) continue
            const g = groupInfo.groupOf.get(a.id)
            if (g && effectiveSelectedSet.has(a.id) && !currentGroupChoice.has(g)) {
              currentGroupChoice.set(g, a.id)
            }
          }
          const groupPick = new Map(currentGroupChoice)
          for (const a of runnableActions) {
            if (HIGH_RISK_PR_OPS.has(a.op) || retryBlocked(rawResults[a.id])) continue
            const g = groupInfo.groupOf.get(a.id)
            if (!g || currentGroupChoice.has(g)) continue
            if (!groupPick.has(g)) {
              groupPick.set(g, a.id)
            } else if (a.recommended === true) {
              const curId = groupPick.get(g)
              const curItem = runnableActions.find(x => x.id === curId)
              if (curItem?.recommended !== true) groupPick.set(g, a.id)
            }
          }
          const out = []
          for (const a of runnableActions) {
            if (HIGH_RISK_PR_OPS.has(a.op) || retryBlocked(rawResults[a.id])) continue
            const g = groupInfo.groupOf.get(a.id)
            if (!g || groupPick.get(g) === a.id) out.push(a.id)
          }
          return out
        }, [runnableActions, rawResults, groupInfo.groupOf, effectiveSelectedSet])

        const hasDispatch = runnableActions.some(a => a.op === 'dispatch')
        const modelCatalog = useChatModelCatalog(hasDispatch && Boolean(deskCtx.desk) && decision?.phase !== 'dismissed')
        const snapshots = decision?.data?.displays
        const needsLookup = actions.some(it => {
          const display = snapshots?.[it.id]
          return !(display?.after || display?.before) || (
            rawResults[it.id]?.ok !== true && !supersededSet.has(it.id)
            && decision?.phase !== 'dismissed' && decision?.phase !== 'done' && decision?.phase !== 'running'
          )
        })
        const lookup = useActionDisplays(sessionId, cardIdKey, deskCtx, needsLookup && deskCtx.loaded, decision?.phase)
        const [approved, setApproved] = React.useState(null)
        const [clearQueues, setClearQueues] = React.useState({})

        if (!details) return fallback ?? null

        const presentation = new Map(actions.map(it => [it.id, actionPresentation(it, deskCtx, tr, {
          record: lookup.card?.items?.[it.id] || lookup.card, snapshot: snapshots?.[it.id],
          res: rawResults[it.id], skipped: supersededSet.has(it.id), loading: lookup.loading || !deskCtx.loaded,
        })]))
        const approvalKey = id => JSON.stringify([sessionId, cardIdKey, id, presentation.get(id).token])
        const needsReview = id => presentation.get(id).needsReview && !approved?.has(approvalKey(id))
        const stops = new Map(actions.filter(a => isInterrupt(a) && !resendOnly(rawResults[a.id])).map(a => {
          const preview = lookup.card?.items?.[a.id]
          const allowed = preview?.canStop === true && Boolean(preview.turnId)
          const token = allowed && preview.queueCount > 0 && preview.queueToken
          const checked = Boolean(token && clearQueues[a.id] === token)
          return [a.id, { ...preview, allowed, token, checked }]
        }))
        const canExecute = id => presentation.get(id).verified && !needsReview(id) && !retryBlocked(rawResults[id])
          && (!stops.has(id) || stops.get(id).allowed)
        const deskName = deskCtx.forbidden ? ct('adForbidden') : deskCtx.missing ? ct('adDeskMissing') : deskCtx.name
        const fromDeskId = deskCtx.fromId
        const hasFastTier = Boolean(deskCtx.fastWorkerModelSelection)
        const expandedSet = expandedState && expandedState.cardId === cardIdKey ? expandedState.ids : null
        const phase = decision?.phase
        const isDismissed = phase === 'dismissed'
        const isServerRunning = phase === 'running'
        const runningItemId = isServerRunning && typeof decision?.data?.runningItemId === 'string'
          ? decision.data.runningItemId
          : ''
        const serverRunningItemIds = isServerRunning && Array.isArray(decision?.data?.runningItemIds)
          ? decision.data.runningItemIds.filter(id => typeof id === 'string')
          : null
        const runningVerb = isServerRunning && typeof decision?.data?.runningVerb === 'string'
          ? decision.data.runningVerb
          : ''
        const completedCount = actions.filter(a => rawResults[a.id]?.ok === true).length
        const failedCount = runnableActions.filter(a => rawResults[a.id]?.ok === false).length
        const totalCount = actions.length
        const runnableCount = runnableActions.length
        const busy = pending !== null
        const isRunning = busy || isServerRunning || unconfirmed
        const isRunningAction = (busy && pending !== 'dismiss') || isServerRunning
        const isBatchRunning = isRunningAction && (pending === 'execute' || runningVerb === 'execute')
        const activeBatchIds = serverRunningItemIds !== null
          ? serverRunningItemIds
          : (pending === 'execute' ? pendingBatchIds : EMPTY_ARR)
        const activeBatchSet = new Set(activeBatchIds)
        const batchTotal = isServerRunning && Number.isInteger(decision?.data?.runningCount) && decision.data.runningCount > 0
          ? decision.data.runningCount
          : (activeBatchIds.length > 0 ? activeBatchIds.length : (runningVerb === 'execute_item' || (busy && pending !== 'execute') ? 1 : totalCount))
        const batchDone = isServerRunning && Number.isInteger(decision?.data?.runningBatchDone) && decision.data.runningBatchDone >= 0
          ? decision.data.runningBatchDone
          : (serverRunningItemIds !== null ? Math.max(0, batchTotal - serverRunningItemIds.length) : 0)
        const canInteract = !isDismissed && runnableCount > 0 && (phase === undefined || phase === 'partial' || phase === 'failed')
        const hasIrreversibleAction = runnableActions.some(a => isDecisionItemIrreversible(a) && !HIGH_RISK_PR_OPS.has(a.op))
        const showSelectionUi = ((totalCount > 1 && (runnableCount > 1 || failedCount > 0 || Boolean(check))) || hasIrreversibleAction) && canInteract && runnableActions.some(a => !HIGH_RISK_PR_OPS.has(a.op))
        const showFooter = !unconfirmed && (canInteract || isRunning)
        const batchRunnable = runnableActions.filter(a => !HIGH_RISK_PR_OPS.has(a.op))
        const activeTargetIds = showSelectionUi
          ? effectiveSelectedIds
          : (batchRunnable.length > 0 ? batchRunnable.map(a => a.id) : EMPTY_ARR)
        const firstQueuedId = activeBatchIds[0] || ''
        const executable = activeTargetIds.length > 0 && activeTargetIds.every(canExecute)
        const skippedCount = totalCount - completedCount - runnableCount
        const totals = tf(ct, 'adTotals', { done: completedCount, skipped: skippedCount })
        const canRefresh = canInteract && !lookup.loading && runnableActions.some(a =>
          !presentation.get(a.id).verified || snapshots?.[a.id]?.code === 'changed' || stops.has(a.id))

        const updateSelection = nextIds => {
          setSelectedState({ cardId: cardIdKey, ids: new Set(nextIds) })
          setError('')
        }
        const toggleMultiItem = (itemId, nextChecked) => {
          const next = new Set(effectiveSelectedIds)
          if (nextChecked) next.add(itemId)
          else next.delete(itemId)
          updateSelection(next)
        }
        const toggleGroupItem = (itemId, groupName) => {
          const next = new Set(effectiveSelectedIds)
          const wasOn = next.has(itemId)
          for (const a of actions) {
            if (groupInfo.groupOf.get(a.id) === groupName) next.delete(a.id)
          }
          if (!wasOn) next.add(itemId)
          updateSelection(next)
        }
        const toggleExpanded = itemId => {
          setExpandedState(prev => {
            const base = prev && prev.cardId === cardIdKey ? new Set(prev.ids) : new Set()
            if (base.has(itemId)) base.delete(itemId)
            else base.add(itemId)
            return { cardId: cardIdKey, ids: base }
          })
        }

        const mapRefusal = reason => {
          if (reason === 'read-only') return ct('acErrReadOnly')
          if (reason === 'access-denied') return ct('acErrAccess')
          if (reason === 'not-live-root') return ct('acErrNotRoot')
          if (reason === 'invalid_selection') return ct('acErrInvalidSel')
          return ct('acErrUnavailable')
        }

        const afterExecution = (ids, result) => {
          void syncAfterMutation(deskCtx?.fromId || null)
          const only = ids.length === 1 ? actions.find(a => a.id === ids[0]) : null
          const item = only && result?.data?.results?.[only.id]
          if (only?.op === 'open_artifact' && item?.ok === true && item.artifactId) {
            openArtifact(item.artifactId, sessionId)
          }
          if (ids.some(id => result?.data?.displays?.[id]?.code === 'changed')) {
            setApproved(null)
            lookup.reload()
          }
        }

        const queryExecution = async () => {
          if (!unconfirmed || operation.current || check.deskId !== fromDeskId || deskCtx.forbidden || deskCtx.missing) return
          operation.current = check
          setChecking(true)
          setError('')
          try {
            const response = await api.fetchJson('/chief-of-staff/action-displays', {
              method: 'POST', readOnly: true, body: { sessionId, cardIds: [cardIdKey], includeDecision: true },
            })
            if (operation.current !== check) return
            const card = response?.cards?.[cardIdKey]
            const result = card?.deskId === fromDeskId && card?.decision
            if (result?.data?.executionId !== check.executionId) {
              setError(ct('acUnchecked'))
              return
            }
            const resolved = result.phase !== 'running' && check.ids.every(id =>
              executionStatus(result, check.executionId, id) !== 'acUnchecked')
            setCheck({ ...check, decision: result, resolved })
            if (resolved) afterExecution(check.ids, result)
            else setError(ct('acUnchecked'))
          } catch {
            setError(ct('acUnchecked'))
          } finally {
            if (operation.current === check) {
              operation.current = null
              setChecking(false)
            }
          }
        }

        const runVerb = async (verb, payloadArg, itemHint = null, batchIds = EMPTY_ARR) => {
          const ids = verb === 'execute_item' ? [itemHint.id] : batchIds
          if (operation.current || isRunning || (verb !== 'dismiss' && (!ids.length || !ids.every(canExecute)))) return
          const executionId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
          operation.current = executionId
          const uncertain = () => {
            if (verb === 'dismiss') return setError(ct('acCheckDismiss'))
            setSelectedState({ cardId: cardIdKey, ids: effectiveSelectedSet })
            setCheck({ ids, executionId, priorId: projectedId, deskId: fromDeskId })
            setError(ct('acErrTransport'))
          }
          setPending(verb === 'execute_item' ? (payloadArg?.itemId || 'execute_item') : verb)
          setPendingBatchIds(verb === 'execute' ? batchIds : EMPTY_ARR)
          setError('')
          try {
            const stopIds = ids.filter(id => stops.has(id))
            const payload = verb === 'dismiss' ? payloadArg : {
              ...payloadArg, executionId, displayTokens: Object.fromEntries(ids.map(id => [id, presentation.get(id).token])),
              ...(stopIds.length ? {
                turnIds: Object.fromEntries(stopIds.map(id => [id, stops.get(id).turnId])),
                clearQueues: Object.fromEntries(stopIds.filter(id => stops.get(id).checked).map(id => [id, stops.get(id).token])),
              } : {}),
            }
            const res = await act(verb, payload)
            if (operation.current !== executionId) return
            if (res?.status === 'refused') {
              setError(mapRefusal(res.reason))
            } else if (res?.status === 'settled') {
              setCheck(null)
              afterExecution(ids, res.decision)
            } else uncertain()
          } catch {
            uncertain()
          } finally {
            if (operation.current === executionId) operation.current = null
            setPending(null)
            setPendingBatchIds(EMPTY_ARR)
          }
        }

        const allSelectedFailed = showSelectionUi && effectiveSelectedIds.length > 0
          && effectiveSelectedIds.every(id => rawResults[id]?.ok === false)
        const primaryLabel = activeTargetIds.length === 1 && resendOnly(rawResults[activeTargetIds[0]])
          ? ct('acSendOnly') : showSelectionUi
          ? tf(ct, allSelectedFailed ? 'acRetrySel' : 'acExecSel', { n: effectiveSelectedIds.length })
          : (totalCount === 1
            ? (failedCount > 0 ? ct('acRetry') : ct('acExecOne'))
            : (runnableActions[0] && rawResults[runnableActions[0].id]?.ok === false ? ct('acRetry') : tf(ct, 'acRunRem', { n: runnableCount })))

        const statusMessage = isDismissed
          ? ct('acDismissed')
          : (phase === 'done'
            ? (skippedCount ? '' : ct('acDone'))
            : (phase === 'partial'
              ? tf(ct, 'acPartial', { done: completedCount, total: totalCount })
              : (phase === 'failed' ? ct('acFailed') : '')))

        const buildExecutePayload = targetIds => {
          const idSet = new Set(targetIds)
          const overrides = {}
          for (const a of actions) {
            if (idSet.has(a.id) && a.op === 'dispatch' && !a.modelSelection && rawResults[a.id]?.ok !== true && tierOverrides[a.id]) {
              overrides[a.id] = { workerTier: tierOverrides[a.id] }
            }
          }
          return {
            itemIds: targetIds,
            ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
          }
        }

        const buildItemPayload = it => (
          it.op === 'dispatch' && !it.modelSelection && tierOverrides[it.id]
            ? { itemId: it.id, workerTier: tierOverrides[it.id] }
            : { itemId: it.id }
        )

        const buildExpandedData = (it, res, resolvedTier, view) => {
          const rows = []
          const blocks = []
          const d = view.source
          const add = (label, value, onClick, mono = false) => {
            if (value) rows.push({ label, value, onClick, mono })
          }
          const debugRefs = parts(it.taskId, it.identifier, it.sessionId, it.routineId, it.artifactId, it.loopId, it.scheduleId, it.key,
            it.statusId, it.stage, it.chainId, d.id, d.taskId, d.statusId, d.targetStatusId, d.scheduleId, d.loopId)
          add(ct('adIntent'), parts(formatActionOpLabel(it, res), view.subject, view.intent))
          if (!view.canInspect) return { rows, blocks, debugRefs }
          if (it.label !== view.label && !isRawUid(it.label)) add(ct('adAlias'), it.label)
          if (it.reason && !isRawUid(it.reason)) add(ct('acExpReason'), it.reason)
          if (view.taskId) {
            const safeTaskIdent = view.task?.identifier || res?.identifier || ''
            const taskLinkLabel = parts(view.task?.title, safeTaskIdent && !isRawUid(safeTaskIdent) ? safeTaskIdent : '') || ct('adViewTask')
            add(ct('adViewTask'), taskLinkLabel,
              () => openBoardTask({ taskId: view.taskId }, sessionId))
          }
          if (view.sid) {
            add(ct('adViewSession'), ct('adViewSession'),
              () => openSession(view.sid, it.op === 'shift' ? null : d.deskId || fromDeskId))
          }
          if (view.relatedName && !view.taskId && !view.sid && !isRawUid(view.relatedName)) add(ct('adRelated'), view.relatedName)
          if (view.artifactId) {
            add(tr('openArtifact'), view.label, () => openArtifact(view.artifactId, sessionId))
          }
          if (it.op === 'dispatch') {
            const project = !res?.ok && view.verified && resolveClientProject(deskCtx.allBoardProjects, d.projectId || it.projectId)
            const effCwd = res?.ok ? (res.cwd || it.cwd || '') : (it.cwd || project?.cwd || (view.verified ? deskCtx.desk?.cwd : '') || '')
            const safeProjectVal = d.projectName || project?.name || (!isRawUid(it.projectId) ? it.projectId : '') || ct('adWaitProject')
            rows.push({
              label: ct('acExpProj'), value: safeProjectVal,
              sub: effCwd, subMono: true,
            })
            const defaults = view.verified && !res?.ok && deskCtx.desk?.dispatchDefaults
            const effWt = res?.ok ? res.useWorktree : d.useWorktree ?? it.useWorktree
            const effBaseRef = res?.ok ? res.baseRef : d.baseRef || it.baseRef || defaults?.baseRef
            const branchPrefix = defaults?.branchPrefix || ''
            const wtVal = effWt
              ? parts(ct('acExpWtIso'), d.workspaceName, res?.ok ? res.branchName : d.branchName || it.branchName ||
                (branchPrefix ? tf(ct, 'acExpAutoBranch', { prefix: branchPrefix }) : ct('acExpAutoBranchDef')),
                effBaseRef && tf(ct, 'acExpBaseRef', { ref: effBaseRef }))
              : effWt === false ? parts(ct('acExpWtMain'), d.workspaceName) : ct('adNotRecorded')
            add(ct('acExpWt'), wtVal)
            add(ct('acRole'), res?.ok ? res.roleId || (it.roleId && ct('adNotRecorded')) : d.roleId || it.roleId)
            const expEngBadge = dispatchEngineBadgeOf(it, deskCtx.desk, res?.ok ? res : null, getSnap()?.availableEngines)
            if (expEngBadge || res?.acpDegraded) {
              add(ct('acExpEngine'), parts(expEngBadge?.label || res?.engine, res?.acpDegraded && ct('tvAcpDegraded')))
            }
            if (expEngBadge?.modeId) add(ct('acExpAcpMode'), expEngBadge.modeId, null, true)
            add(ct('acSuggested'), suggestedTier(res?.ok ? res : it))
            add(ct('acRequested'), parts(res?.requestedRoleId, formatModelFull(res?.requestedModelSelection)))
            if (res?.requestedBaseRef && res.requestedBaseRef !== res.baseRef) add(ct('acBase'), res.requestedBaseRef)
            const effGrant = resolveDispatchGrantTier(it, res)
            if (effGrant) {
              const effBranch = resolveDispatchAllowedBranch(it, res)
              const grantText = ct(`acGrant_${effGrant}`) || effGrant
              rows.push({
                label: ct('acGrantLabel'),
                value: effBranch ? `${grantText} (${effBranch})` : grantText,
              })
            }
            add(ct('acReadPaths'), pathList(res?.readPaths || it.readPaths), null, true)
            add(ct('acWritePaths'), pathList(res?.writePaths || it.writePaths), null, true)
            if (resolvedTier) {
              const fullModel = res?.ok ? formatModelFull(resolvedTier.modelSelection)
                : formatModelFull(resolvedTier.modelSelection || modelCatalog?.fallback, modelCatalog) || ct('wtWsDef')
              const modelVal = parts(resolvedTier.tier && tierLabelOf(resolvedTier.tier), fullModel) || ct('wtFbTag')
              rows.push({
                label: ct('acExpModel'),
                value: modelVal,
                sub: resolvedTier.fallback ? ct('wtFallback') : '',
                actionLabel: resolvedTier.fallback && !res?.ok ? ct('acExpCfgFast') : '',
                onAction: resolvedTier.fallback && !res?.ok
                  ? () => openDeskPanel(details.deskId || fromDeskId || null, null, 'settings')
                  : null,
              })
            }
            const effSkills = Array.isArray(it.skills)
              ? it.skills
              : (!res?.ok && view.verified ? deskCtx.skillsHint : [])
            if (effSkills.length > 0) {
              const skillsVal = Array.isArray(it.skills)
                ? effSkills.join(', ')
                : `${effSkills.join(', ')} (${ct('acExpInherited')})`
              rows.push({ label: ct('acExpSkills'), value: skillsVal, mono: true })
            }
            add(ct('acExpFlags'), actionFlags(it, res?.watch || d.watch))
            if (it.description) blocks.push({ label: ct('acExpDesc'), text: it.description })
            if (it.brief) blocks.push({ label: ct('tvBrief'), text: it.brief })
          } else if (it.op === 'steer') {
            rows.push({ label: ct('tvBehavior'), value: ct(`tvBh_${normalizeSteerBehavior(it.behavior)}`) })
            if (it.message) blocks.push({ label: ct('tvMsg'), text: it.message })
          } else if (it.op === 'shift') {
            if (!res?.ok && it.modelSelection) rows.push({ label: ct('acExpModel'), value: formatModelFull(it.modelSelection, modelCatalog) })
            if (it.handoffNote) blocks.push({ label: ct('tvNote'), text: it.handoffNote })
          } else if (it.op === 'upsert_schedule') {
            if (it.key || it.scheduleId) rows.push({ label: ct('tvAction'), value: it.key || it.scheduleId, mono: true })
            if (it.cron) rows.push({ label: ct('acExpCron'), value: it.cron, mono: true })
            if (it.timeZone) rows.push({ label: ct('acExpTz'), value: it.timeZone, mono: true })
            if (typeof it.active === 'boolean') rows.push({ label: ct('acExpActive'), value: ct(it.active ? 'acSchResume' : 'acSchPause') })
            if (it.prompt) blocks.push({ label: ct('acExpPrompt'), text: it.prompt })
          } else if (it.op === 'upsert_loop') {
            if (it.loopId) rows.push({ label: ct('tvAction'), value: it.loopId, mono: true })
            if (it.mode) rows.push({ label: ct('ntMode'), value: it.mode === 'autonomy_l2' ? ct('acLoopL2') : ct('acLoopReport') })
            if (it.cron) rows.push({ label: ct('acExpCron'), value: it.cron, mono: true })
            if (it.timeZone) rows.push({ label: ct('acExpTz'), value: it.timeZone, mono: true })
            if (Array.isArray(it.allowedProjects) && it.allowedProjects.length > 0) {
              const safeProjectSubs = it.allowedProjects.filter(p => !isRawUid(p))
              rows.push({
                label: ct('acExpAllowed'),
                value: (d.targetProjectNames || d.projectNames)?.join(', ') || safeProjectSubs.join(', ') || ct('adNotRecorded'),
              })
            }
            if (typeof it.requireWorktree === 'boolean') {
              rows.push({ label: ct('acExpReqWt'), value: ct(it.requireWorktree ? 'acExpYes' : 'acExpNo') })
            }
            if (it.maxDispatchesPerRun !== undefined) {
              rows.push({ label: ct('acExpMaxDisp'), value: String(it.maxDispatchesPerRun), mono: true })
            }
            if (typeof it.enabled === 'boolean') {
              rows.push({ label: ct('acExpActive'), value: ct(it.enabled ? 'acSchResume' : 'acSchPause') })
            }
            if (it.playbookContent) blocks.push({ label: ct('acExpPlaybook'), text: it.playbookContent })
          } else if (PR_ACTION_OPS.has(it.op)) {
            add(ct('acPrRepo'), `${d.repo || it.repo}#${d.prNumber || it.number}`, null, true)
            if (d.headRefName && d.baseRefName) add(ct('acPrBranch'), `${d.headRefName} → ${d.baseRefName}`, null, true)
            if (d.headSha || it.expectedHeadSha) add(ct('acPrSha'), (d.headSha || it.expectedHeadSha).slice(0, 12), null, true)
            if (it.op === 'pr_merge') add(ct('acPrMethod'), (d.mergeMethod || it.mergeMethod || '').toUpperCase(), null, true)
            if (d.viewerLogin || d.expectedAccount || it.expectedAccount) {
              add(ct('acPrAccount'), `@${d.viewerLogin || d.expectedAccount || it.expectedAccount}`, null, true)
            }
            if (it.body) blocks.push({ label: ct('acPrBody'), text: it.body })
            if (it.commitMessage) blocks.push({ label: ct('acExpDesc'), text: it.commitMessage })
            if (it.brief) blocks.push({ label: ct('tvBrief'), text: it.brief })
          } else if (CHAIN_ACTION_OPS.has(it.op)) {
            const chainStepsText = formatChainTaskList(it.taskIds, deskCtx.live, fromDeskId)
            if (chainStepsText) add(ct('acChainTasks'), chainStepsText)
            if (it.maxGrantTier) add(ct('acGrantLabel'), ct(`acGrant_${it.maxGrantTier}`) || it.maxGrantTier)
            const stratText = formatChainStrategy(it.workspaceStrategy)
            if (stratText) add(ct('acChainStrategy'), stratText)
            if (it.ttlMinutes) add(ct('acChainTtl'), `${it.ttlMinutes}m`, null, true)
            if (it.fromTaskId) {
              const fromText = formatChainTaskList([it.fromTaskId], deskCtx.live, fromDeskId)
              if (fromText) add(ct('acChainFrom'), fromText)
            }
          }
          return rows.length > 0 || blocks.length > 0 ? { rows, blocks, debugRefs } : null
        }

        const onCardKeyDown = e => {
          if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || !canInteract || isRunning || !executable) return
          if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === 'Enter') {
            const target = e.target
            if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, .xterm'))) return
            if (typeof document !== 'undefined' && document.querySelector('[role="dialog"][aria-modal="true"], [data-menu-popup], [role="menu"]')) return
            e.preventDefault()
            e.stopPropagation()
            void runVerb('execute', buildExecutePayload(activeTargetIds), null, activeTargetIds)
          }
        }

        const recMatches = sameIdList(effectiveSelectedIds, recommendedTargetIds)
        const allMatches = sameIdList(effectiveSelectedIds, selectAllTargetIds)
        const pureSingleGroup = showSelectionUi && groupInfo.groups.length === 1 && actions.every(a => groupInfo.groupOf.has(a.id))

        return h('div', {
          className: 'cos-ac',
          tabIndex: canInteract && !isRunning ? 0 : undefined,
          'aria-busy': busy || checking || isServerRunning || undefined,
          'data-cos-action-card': details.deskId || 'default',
          onKeyDown: canInteract && !isRunning ? onCardKeyDown : undefined,
        },
          h('header', { className: 'cos-ac-hd' },
            h('span', { className: 'cos-ac-hl' },
              h(IconCompass, { size: 14 }),
              h('span', null, ct('acHeading'))),
            h('span', { className: 'cos-ac-hr' },
              deskName ? h('span', { className: 'cos-ac-dk' }, deskName) : null,
              isRunningAction
                ? h('span', { className: 'cos-ac-run', role: 'status' },
                  h(StateDot, { state: 'ongoing', size: 12 }),
                  renderShimmer(tf(ct, 'acRunningProg', { done: batchDone, total: batchTotal }), 'cos-ac-rt'))
                : h('span', { className: 'cos-ac-bg' },
                  completedCount > 0 || phase === 'done'
                    ? (skippedCount ? totals : tf(ct, 'acProg', { done: completedCount, total: totalCount }))
                    : tf(ct, 'acItems', { n: totalCount })))),
          h('div', { className: 'cos-ac-b' },
            summary,
            showSelectionUi ? h('div', { className: 'cos-ac-sel', 'data-cos-selbar': '' },
              h('span', { className: 'cos-ac-sel-c' }, tf(ct, 'acSelCount', { sel: effectiveSelectedIds.length, total: runnableCount })),
              h('div', { className: 'cos-ac-sel-a' },
                recommendedTargetIds.length > 0 ? h(Button, {
                  size: 'sm', variant: 'ghost',
                  disabled: isRunning || recMatches,
                  onClick: () => updateSelection(recommendedTargetIds),
                }, ct('acSelRec')) : null,
                h(Button, {
                  size: 'sm', variant: 'ghost',
                  disabled: isRunning || allMatches,
                  onClick: () => updateSelection(selectAllTargetIds),
                }, ct('acSelAll')),
                h(Button, {
                  size: 'sm', variant: 'ghost',
                  disabled: isRunning || effectiveSelectedIds.length === 0,
                  onClick: () => updateSelection(EMPTY_ARR),
                }, ct('acSelClear')))) : null,
            h('ul', {
              className: `cos-ac-ls${showSelectionUi ? ' has-sel' : ''}`,
              ...(pureSingleGroup ? { role: 'radiogroup', 'aria-label': ct('acGroupSingle') } : {}),
            }, actions.map(it => {
              const res = rawResults[it.id] && typeof rawResults[it.id] === 'object' ? rawResults[it.id] : null
              const ok = res?.ok === true
              const superseded = !ok && supersededSet.has(it.id)
              const effectiveGroup = groupInfo.groupOf.get(it.id) || ''
              const isSelected = !ok && !superseded && effectiveSelectedSet.has(it.id)
              const isThisRunning = !ok && !superseded && isRunningAction && (
                runningItemId
                  ? runningItemId === it.id
                  : (pending === it.id || (pending === 'execute' && it.id === firstQueuedId))
              )
              const isQueued = !ok && !superseded && !isThisRunning && isBatchRunning && activeBatchSet.has(it.id)
              const failed = !ok && !superseded && !isThisRunning && !isQueued && res?.ok === false
              const view = presentation.get(it.id)
              const stop = !ok && !superseded && canInteract && !lookup.loading && view.verified && stops.get(it.id)
              const retryLabel = ct(resendOnly(res) ? 'acSendOnly' : 'acRetry')
              const opLabel = formatActionOpLabel(it, res)
              const grantTier = resolveDispatchGrantTier(it, res)
              const itemLabel = parts(opLabel, view.subject, view.meta)
              const record = lookup.card?.items?.[it.id]
              const plan = it.op === 'dispatch' && record?.recommendedWorkerTier
                ? { ...it, recommendedWorkerTier: record.recommendedWorkerTier, workerTierReason: record.workerTierReason } : it
              const engineBadge = it.op === 'dispatch' && !superseded && !isDismissed
                ? dispatchEngineBadgeOf(plan, deskCtx.desk, ok ? res : null, getSnap()?.availableEngines)
                : null
              const resolvedTier = it.op !== 'dispatch' || superseded || isDismissed ? null
                : ok ? dispatchModelInfo(it, null, res, false, null)
                  : deskCtx.desk || it.modelSelection ? resolveClientDispatchTier(plan, deskCtx, res, tierOverrides[it.id]) : null
              const canToggleTier = Boolean(
                resolvedTier && !engineBadge && !ok && !superseded && !isThisRunning && !isQueued && canInteract && !isRunning && !it.modelSelection && hasFastTier,
              )
              const expandedData = buildExpandedData(plan, res, resolvedTier, view)
              const isExpanded = Boolean(expandedData && expandedSet?.has(it.id))
              const expId = `cos-ac-exp-${cardIdKey || 'c'}-${it.id}`
              const groupHintText = actionGroup(groupInfo, effectiveGroup)
              const jumpPlaybook = res?.playbookPath || ''
              const quickLink = view.sid
                ? mkLinkBtn(tr('opWrk'), () => openSession(view.sid, it.op === 'shift' ? null : view.source.deskId || fromDeskId))
                : view.artifactId
                  ? mkLinkBtn(tr('openArtifact'), () => openArtifact(view.artifactId, sessionId))
                  : jumpPlaybook && view.canInspect && !deskCtx.missing
                    ? mkLinkBtn(ct('ntOpenPlaybook'), () => openDeskPanel(view.source.deskId || fromDeskId, null, 'wiki', jumpPlaybook))
                    : view.taskId && it.op !== 'open_artifact'
                      ? mkLinkBtn(tr('opBd'), () => openBoardTask({ taskId: view.taskId }, sessionId))
                      : null
              const tierStrip = (engineBadge || resolvedTier)
                ? h('div', { className: 'cos-ac-tm' },
                  engineBadge
                    ? h(Tag, { tone: 'outline', className: 'cos-ac-eng' }, parts(engineBadge.label, engineBadge.modeId))
                    : null,
                  resolvedTier && (!engineBadge || ok)
                    ? (ok ? h('span', { className: 'cos-ac-md', title: resolvedTier.title }, resolvedTier.label)
                      : canToggleTier
                      ? wrapTip(ct('wtSwitchTip'), h('button', {
                          type: 'button',
                          className: `cos-ac-tg${resolvedTier.tier === 'fast' ? ' is-fast' : ''}`,
                          'aria-pressed': resolvedTier.tier === 'fast',
                          'aria-label': ct('wtSwitchTip'),
                          'data-cos-tier-toggle': it.id,
                          onClick: e => {
                            e.stopPropagation()
                            const nextTier = resolvedTier.tier === 'fast' ? 'default' : 'fast'
                            setTierState(prev => ({
                              cardId: cardIdKey,
                              map: { ...(prev && prev.cardId === cardIdKey ? prev.map : {}), [it.id]: nextTier },
                            }))
                          },
                        },
                        h('span', { className: `cos-ac-tgo${resolvedTier.tier !== 'fast' ? ' is-on' : ''}` }, ct('wtDefault')),
                        h('span', { className: `cos-ac-tgo${resolvedTier.tier === 'fast' ? ' is-on' : ''}` }, ct('wtFast'))), 'top')
                      : h('span', {
                          className: `cos-ac-tb${resolvedTier.tier === 'fast' ? ' is-fast' : ''}`,
                          title: resolvedTier.fallback ? ct('wtFallback') : undefined,
                        }, `${tierLabelOf(resolvedTier.tier)}${resolvedTier.fallback ? ` (${ct('wtFbTag')})` : ''}`))
                    : null,
                  !ok && resolvedTier && !engineBadge && h('span', {
                    className: 'cos-ac-md',
                    title: modelTitleOf(resolvedTier.modelSelection, resolvedTier.fallback),
                  }, modelLabelOf(resolvedTier.modelSelection, modelCatalog)))
                : null
              const isHighRiskPr = HIGH_RISK_PR_OPS.has(it.op)
              const isRetryBlocked = retryBlocked(res)
              const selectionCtrl = showSelectionUi && !isHighRiskPr
                ? (effectiveGroup
                  ? (() => {
                    const checked = ok || isSelected
                    const radioDisabled = ok || superseded || isRunning || isRetryBlocked
                    const btn = h('button', {
                      type: 'button',
                      role: 'radio',
                      className: `cos-ac-rd${checked ? ' is-on' : ''}`,
                      'aria-checked': checked,
                      'aria-label': itemLabel,
                      disabled: radioDisabled,
                      'data-cos-radio': it.id,
                      'data-cos-radio-group': effectiveGroup,
                      onClick: e => {
                        e.stopPropagation()
                        if (!radioDisabled) toggleGroupItem(it.id, effectiveGroup)
                      },
                    }, h('span', { className: 'cos-ac-rdd', 'aria-hidden': true }))
                    return pureSingleGroup
                      ? btn
                      : h('span', { className: 'cos-ac-rg', role: 'radiogroup', 'aria-label': groupHintText }, btn)
                  })()
                  : (isComp(Checkbox)
                    ? h(Checkbox, {
                        className: 'cos-ac-cb',
                        checked: ok || isSelected,
                        disabled: ok || superseded || isRunning || isRetryBlocked,
                        label: itemLabel,
                        onChange: next => {
                          if (!ok && !superseded && !isRunning && !isRetryBlocked) toggleMultiItem(it.id, Boolean(next))
                        },
                      })
                    : null))
                : null
              const expandBtn = expandedData
                ? wrapTip(isExpanded ? ct('acExpHide') : ct('acExpShow'), h('button', {
                    type: 'button',
                    className: 'cos-ac-eb',
                    'aria-expanded': isExpanded,
                    'aria-controls': expId,
                    'aria-label': parts(isExpanded ? ct('acExpHide') : ct('acExpShow'), itemLabel),
                    'data-cos-expand': it.id,
                    onClick: e => {
                      e.stopPropagation()
                      toggleExpanded(it.id)
                    },
                  },
                  h('span', { className: 'cos-ac-ec', 'aria-hidden': true },
                    isComp(IconChevronRightOutlineRegular)
                      ? h(IconChevronRightOutlineRegular, { size: 14 })
                      : (isExpanded ? '▾' : '▸'))), 'top')
                : null
              const decisionItem = normalizeDecisionItem(it, 'action_card')
              const isIrreversible = Boolean(decisionItem?.irreversible)
              const opTone = ok ? 'success' : (isThisRunning || superseded ? 'neutral' : actionOpTone(it, res))
              const isHighRisk = !ok && !superseded && (isIrreversible || grantTier === 'edit_commit_push' || isHighRiskPr || opTone === 'warning' || opTone === 'danger')
              return h('li', {
                key: it.id,
                'data-decision-item': it.id,
                'data-decision-source': 'action_card',
                'data-decision-irreversible': isIrreversible ? 'true' : 'false',
                className: `cos-ac-it${ok ? ' is-ok' : ''}${superseded ? ' is-sup' : ''}${isThisRunning ? ' is-run' : ''}${failed ? ' is-e' : ''}${isHighRisk ? ' is-risk' : ''}${isExpanded ? ' is-exp' : ''}`,
              },
                h('div', { className: 'cos-ac-row' },
                  h('div', { className: 'cos-ac-im' },
                    selectionCtrl,
                    h('div', { className: 'cos-ac-ic' },
                      h('div', { className: 'cos-ac-top' },
                        h('span', { className: 'cos-ac-il' }, view.label)),
                      h('div', { className: 'cos-ac-badges' },
                        h(Tag, {
                          tone: opTone,
                          className: 'cos-ac-op',
                        }, h('span', { className: 'cos-ac-opt', title: opLabel, 'data-cos-grant': grantTier || undefined }, opLabel)),
                        isIrreversible && !ok && !superseded ? h(Tag, { tone: 'danger', className: 'cos-di-irrev' }, ct('diIrreversible')) : null,
                        it.recommended === true ? h(Tag, { tone: 'info', className: 'cos-ac-rec' }, ct('acRec')) : null,
                        view.number ? h('span', { className: 'cos-ac-number' }, view.number) : null,
                        groupHintText ? h('span', { className: 'cos-ac-grp', title: groupHintText }, groupHintText) : null),
                      isIrreversible && !ok && !superseded ? h('div', { className: 'cos-di-warn', role: 'note' }, decisionItem.boundaryNote || ct('diBoundaryWarn')) : null,
                      renderLinkedTaskRow(view.linkedTask),
                      tierStrip,
                      view.meta ? h('span', { className: 'cos-ac-id', title: view.meta }, view.meta) : null,
                      checkedDecision && check.ids.includes(it.id) && !resendOnly(res) ? (() => {
                        const statusText = ct(executionStatus(checkedDecision, check.executionId, it.id))
                        return h('span', { className: 'cos-ac-id', title: statusText }, statusText)
                      })() : null,
                      stop && !unknownResult(res) ? h('div', { className: 'cos-ac-stop' },
                        stop.token ? h(Checkbox, {
                          checked: stop.checked, disabled: isRunning,
                          label: tf(ct, 'acClearQueue', { n: stop.queueCount }),
                          onChange: checked => setClearQueues(prev => ({ ...prev, [it.id]: checked ? stop.token : null })),
                        }) : null,
                        !stop.allowed ? ct('acStopUnavailable') : !stop.checked && parts(ct('acKeepQueue'),
                          stop.queueCount == null && ct('acQueueUnknown'),
                          stop.queueCount > 0 && !stop.token && tf(ct, 'acQueueLocked', { n: stop.queueCount }))) : null,
                      failed ? h('span', { className: 'cos-ac-ie', role: 'alert' },
                        isInterrupt(it) && (res.stopStatus || res.sendStatus) ? steerOutcome({ ...res, behavior: it.behavior }) : view.failedReason) : null,
                      canInteract && isHighRiskPr && !ok && !superseded ? h('div', { className: 'cos-ac-pr-box' },
                        h('div', { className: 'cos-ac-pr-meta' },
                          h('span', { className: 'cos-ac-pr-code' }, `${view.source.repo || it.repo}#${view.source.prNumber || it.number}`),
                          view.source.headRefName && view.source.baseRefName ? h('span', { className: 'cos-ac-pr-code' }, `${view.source.headRefName} → ${view.source.baseRefName}`) : null,
                          (view.source.headSha || it.expectedHeadSha) ? h('span', { className: 'cos-ac-pr-code' }, (view.source.headSha || it.expectedHeadSha).slice(0, 7)) : null,
                          it.op === 'pr_merge' && it.mergeMethod ? h(Tag, { tone: 'warning', size: 'sm' }, it.mergeMethod.toUpperCase()) : null,
                          (view.source.viewerLogin || view.source.expectedAccount || it.expectedAccount) ? h('span', { className: 'cos-ac-pr-code' }, `@${view.source.viewerLogin || view.source.expectedAccount || it.expectedAccount}`) : null),
                        h('div', { className: 'cos-ac-pr-foot' },
                          h('span', { className: 'cos-ac-pr-hint' }, ct('acPrSingleOnly')),
                          h(Button, {
                            size: 'sm',
                            variant: 'outline',
                            className: it.op === 'pr_merge' ? 'cos-ac-pr-merge-btn' : undefined,
                            'data-cos-danger': it.op,
                            disabled: isRunning || !canExecute(it.id),
                            onClick: () => void runVerb('execute_item', { itemId: it.id }, it),
                          }, it.op === 'pr_merge' ? ct('acPrConfirmMerge') : ct('acPrConfirmApprove')))) : null,
                      canInteract && needsReview(it.id) ? h('div', { className: 'cos-ac-review' },
                        failed ? null : h('span', null, ct('adChanged')),
                        h(Button, {
                          size: 'sm', variant: 'ghost', disabled: isRunning,
                          'aria-label': parts(ct('adReviewed'), itemLabel),
                          onClick: () => setApproved(previous => new Set(previous).add(approvalKey(it.id))),
                        }, ct('adReviewed'))) : null)),
                  h('div', { className: 'cos-ac-ia' },
                    expandBtn,
                    ok ? h(React.Fragment, null,
                      h(StateDot, { state: 'done', size: 9 }),
                      quickLink) : null,
                    superseded ? h('span', { className: 'cos-ac-sup' }, ct('acSuperseded')) : null,
                    isThisRunning ? h('span', { className: 'cos-ac-run', role: 'status' },
                      h(StateDot, { state: 'ongoing', size: 13 }),
                      renderShimmer(ct('acWorking'), 'cos-ac-rs')) : null,
                    isQueued ? h('span', { className: 'cos-ac-q' }, ct('acQueued')) : null,
                    failed ? h(React.Fragment, null,
                      h(StateDot, { state: 'error', size: 9 }),
                      quickLink,
                      !isRetryBlocked && !isRunning && canInteract ? h(Button, {
                        size: 'sm', variant: 'outline', disabled: !canExecute(it.id),
                        'aria-label': parts(retryLabel, itemLabel),
                        'data-cos-retry': it.id,
                        onClick: () => void runVerb('execute_item', buildItemPayload(it), it),
                      }, retryLabel) : null) : null,
                    !ok && !superseded && !isThisRunning && !isQueued && !failed ? quickLink : null)),
                isExpanded && expandedData ? h('div', { id: expId, className: 'cos-ac-exp', 'data-cos-expanded': it.id },
                  expandedData.rows.length > 0 ? h('dl', { className: 'cos-ac-kv' }, expandedData.rows.map((row, rIdx) => h(React.Fragment, { key: `${row.label}-${rIdx}` },
                    h('dt', { className: 'cos-ac-k' }, row.label),
                    h('dd', { className: `cos-ac-v${row.mono ? ' is-m' : ''}` },
                      row.onClick
                        ? h('button', { type: 'button', className: 'cos-ac-exp-lk', onClick: e => { e.stopPropagation(); row.onClick() } },
                          row.value,
                          isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null)
                        : h('span', null, row.value),
                      row.sub ? h('span', { className: `cos-ac-vsub${row.subMono ? ' is-m' : ''}` }, row.sub) : null,
                      row.actionLabel && row.onAction
                        ? h('button', { type: 'button', className: 'cos-ac-exp-lk', onClick: e => { e.stopPropagation(); row.onAction() } },
                          row.actionLabel,
                          isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null)
                        : null)))) : null,
                  expandedData.blocks.map((blk, bIdx) => h('div', { key: `${blk.label}-${bIdx}`, className: 'cos-ac-blk' },
                    h('span', { className: 'cos-ac-blkl' }, blk.label),
                    h('pre', { className: 'cos-ac-pre' }, blk.text))),
                  expandedData.debugRefs ? h('div', { className: 'cos-ac-exp-ft' },
                    h(Button, {
                      size: 'sm', variant: 'ghost',
                      'data-cos-copy-debug': it.id,
                      onClick: async e => {
                        e.stopPropagation()
                        if (await copyIdText(expandedData.debugRefs)) toastOk(ct('adDebugCopied'))
                      },
                    }, ct('adCopyDebug'))) : null) : null)
            })),
            statusMessage ? h('p', { role: 'status', className: 'cos-ac-st' }, statusMessage) : null,
            error ? h('p', { role: 'alert', className: 'cos-ac-err' }, error) : null,
            unconfirmed ? h(Button, {
              size: 'sm', variant: 'outline', disabled: checking || check.deskId !== fromDeskId || deskCtx.forbidden || deskCtx.missing,
              onClick: () => void queryExecution(),
            }, ct(checking ? 'acChecking' : 'acCheck')) : canRefresh ? h(Button, {
              size: 'sm', variant: 'ghost', disabled: isRunning,
              onClick: () => { lookup.reload(); void refresh() },
            }, ct('adRefresh')) : null,
            showFooter ? h('footer', { className: 'cos-ac-ft' },
              h('span', { className: 'cos-ac-sc' }, ct('acScope')),
              h('div', { className: 'cos-ac-acts' },
                h(Button, {
                  size: 'sm', variant: 'ghost', disabled: isRunning,
                  onClick: () => void runVerb('dismiss'),
                }, pending === 'dismiss' ? ct('acWorking') : ct('acDismiss')),
                activeTargetIds.length > 0 ? (() => {
                  const activeSet = new Set(activeTargetIds)
                  const hasHighRiskTarget = actions.some(a => activeSet.has(a.id) && (isDecisionItemIrreversible(a) || a.op === 'stop_chain' || a.op === 'resume_chain' || a.op === 'delete_loop' || (a.op === 'steer' && a.behavior === 'interrupt')))
                  return h(Button, {
                    size: 'sm', variant: hasHighRiskTarget ? 'outline' : 'primary',
                    'data-cos-high-risk-exec': hasHighRiskTarget ? 'true' : undefined,
                    disabled: isRunning || !executable,
                    onClick: () => void runVerb('execute', buildExecutePayload(activeTargetIds), null, activeTargetIds),
                  }, isRunningAction
                  ? h(React.Fragment, null,
                    h(StateDot, { state: 'ongoing', size: 12 }),
                    batchTotal > 1 ? tf(ct, 'acRunningBtn', { done: batchDone, total: batchTotal }) : ct('acWorking'))
                  : primaryLabel)
                })() : null)) : null))
      }

      function CosActionCardStreamingBody({ code, draft, summary, t: stT }) {
        useLocaleRev()
        const tr = stT ?? t
        const parsed = React.useMemo(() => parseStreamingCosActions(typeof code === 'string' ? code : ''), [code])
        const deskCtx = useActionDesk(parsed.deskId)
        const modelCatalog = useChatModelCatalog(false)
        const groupInfo = React.useMemo(() => buildActionGroupInfo(parsed.actions), [parsed.actions])
        const deskName = deskCtx.name || ct(deskCtx.missing ? 'adDeskMissing' : 'adWaitDesk')
        const actions = parsed.actions
        const fallbackSummary = !summary && (draft?.title || draft?.brief)
          ? h('div', { className: 'cos-ac-ss' },
            draft?.title ? h('strong', { className: 'cos-ac-st-t' }, draft.title) : null,
            draft?.brief ? h('p', { className: 'cos-ac-st-b' }, draft.brief) : null)
          : null

        return h('div', {
          className: 'cos-ac is-stream',
          'aria-busy': true,
          'data-cos-action-card-streaming': parsed.deskId || 'default',
        },
          h('header', { className: 'cos-ac-hd' },
            h('span', { className: 'cos-ac-hl' },
              h(IconCompass, { size: 14 }),
              h('span', null, ct('acHeading'))),
            h('span', { className: 'cos-ac-hr' },
              deskName ? h('span', { className: 'cos-ac-dk' }, deskName) : null,
              h('span', { className: 'cos-ac-run', role: 'status' },
                h(StateDot, { state: 'ongoing', size: 12 }),
                renderShimmer(actions.length > 0 ? tf(ct, 'acParsed', { n: actions.length }) : ct('acPreparing'), 'cos-ac-rt')))),
          h('div', { className: 'cos-ac-b' },
            summary ?? fallbackSummary,
            actions.length > 0
              ? h('ul', { className: 'cos-ac-ls' }, actions.map((it, idx) => {
                const view = actionPresentation(it, deskCtx, tr, { streaming: true })
                const opLabel = formatActionOpLabel(it)
                const grantTier = resolveDispatchGrantTier(it)
                const groupHintText = actionGroup(groupInfo, groupInfo.groupOf.get(it.id))
                const streamEngineBadge = it.op === 'dispatch'
                  ? dispatchEngineBadgeOf(it, deskCtx.desk, null, getSnap()?.availableEngines)
                  : null
                const resolvedTier = it.op === 'dispatch' && !streamEngineBadge && (deskCtx.desk || it.modelSelection)
                  ? resolveClientDispatchTier(it, deskCtx) : null
                const streamOpTone = it.partial && !grantTier ? 'neutral' : actionOpTone(it)
                const streamHighRisk = grantTier === 'edit_commit_push' || HIGH_RISK_PR_OPS.has(it.op) || streamOpTone === 'warning' || streamOpTone === 'danger'
                return h('li', {
                  key: it.id || `s-${idx}`,
                  className: `cos-ac-it${it.partial ? ' is-run' : ''}${streamHighRisk ? ' is-risk' : ''}`,
                },
                  h('div', { className: 'cos-ac-row' },
                    h('div', { className: 'cos-ac-im' },
                      h('div', { className: 'cos-ac-ic' },
                        h('div', { className: 'cos-ac-top' },
                          h('span', { className: 'cos-ac-il' }, view.label)),
                        h('div', { className: 'cos-ac-badges' },
                          h(Tag, {
                            tone: streamOpTone,
                            className: 'cos-ac-op',
                          }, h('span', { className: 'cos-ac-opt', title: opLabel, 'data-cos-grant': grantTier || undefined }, opLabel)),
                          it.recommended === true ? h(Tag, { tone: 'info', className: 'cos-ac-rec' }, ct('acRec')) : null,
                          view.number ? h('span', { className: 'cos-ac-number' }, view.number) : null,
                          groupHintText ? h('span', { className: 'cos-ac-grp' }, groupHintText) : null),
                        renderLinkedTaskRow(view.linkedTask),
                        streamEngineBadge
                          ? h('div', { className: 'cos-ac-tm' },
                              h(Tag, { tone: 'outline', className: 'cos-ac-eng' }, parts(streamEngineBadge.label, streamEngineBadge.modeId)))
                          : resolvedTier ? h('div', { className: 'cos-ac-tm' },
                              h('span', { className: `cos-ac-tb${resolvedTier.tier === 'fast' ? ' is-fast' : ''}`, title: resolvedTier.fallback ? ct('wtFallback') : undefined }, `${tierLabelOf(resolvedTier.tier)}${resolvedTier.fallback ? ` (${ct('wtFbTag')})` : ''}`),
                              h('span', { className: 'cos-ac-md', title: modelTitleOf(resolvedTier.modelSelection, resolvedTier.fallback) }, modelLabelOf(resolvedTier.modelSelection, modelCatalog))) : null,
                        view.meta ? h('span', { className: 'cos-ac-id' }, view.meta) : null)),
                    it.partial
                      ? h('div', { className: 'cos-ac-ia' }, h(StateDot, { state: 'ongoing', size: 12 }))
                      : null))
              }))
              : h('div', { className: 'cos-ac-sk', 'aria-hidden': true },
                h('span', { className: 'cos-ac-skb', style: { width: '56px' } }),
                h('span', { className: 'cos-ac-skb', style: { width: '52%' } })),
            h('footer', { className: 'cos-ac-ft' },
              h('span', { className: 'cos-ac-sc' }, ct('acStreamHint')))))
      }

      function HeaderActions({ sessionId, t: stT, mobileTray = false, hasTrailingSlot = false }) {
        useLocaleRev()
        const tr = stT ?? t
        const slice = useSlice(s => {
          const view = findViewBySession(s, sessionId)
          const isDispatched = Boolean(sessionId && Object.prototype.hasOwnProperty.call(s.dispatchedSessions ?? {}, sessionId))
          return {
            loaded: s.loaded,
            view,
            isDispatched,
            desks: s.desks,
            busy: s.busy,
          }
        })
        const [open, setOpen] = React.useState(false)
        const [adopting, setAdopting] = React.useState(false)
        if (!slice?.loaded) return null
        const { view, isDispatched, desks, busy } = slice

        if (!view) {
          if (!sessionId || isDispatched || !Array.isArray(desks) || desks.length === 0) return null
          const adoptItems = [
            { type: 'label', id: 'lbl-adopt', text: ct('adoptTitle') },
            ...desks.filter(v => !v.desk.paused).map(v => ({
              id: `adopt:${v.desk.id}`,
              label: v.desk.name,
              icon: colorDot(v.desk.color),
            })),
          ]
          if (adoptItems.length <= 1) return null
          return h('div', { className: 'cos-ha', 'data-cos-adopt': sessionId },
            h(Menu, {
              open, onClose: () => setOpen(false), portal: true, dense: true, align: 'end',
              anchor: h(Button, {
                size: 'sm', variant: 'ghost', className: 'cos-ht', disabled: busy || adopting,
                'aria-haspopup': 'menu', 'aria-expanded': open,
                onClick: () => setOpen(v => !v),
              },
              h(IconCompass, { size: 13 }),
              h('span', { className: 'cos-hn' }, ct('adoptLbl'))),
              items: adoptItems,
              onSelect: async id => {
                setOpen(false)
                if (!id.startsWith('adopt:')) return
                const targetId = id.slice(6)
                const target = desks.find(v => v.desk.id === targetId)
                setAdopting(true)
                try {
                  await fetchJson('/chief-of-staff/adopt', { method: 'POST', body: { deskId: targetId, sessionId } })
                  toastOk?.(tf(ct, 'adoptOk', { name: target?.desk?.name || targetId }))
                  await syncAfterMutation(targetId)
                } catch (err) {
                  toastErr?.(err)
                } finally {
                  setAdopting(false)
                }
              },
            }))
        }

        const { desk } = view
        const alert = deskAlertStats(view)
        const pauseIcon = desk.paused
          ? (IconPlayOutlineRegular ? h(IconPlayOutlineRegular, { size: 14 }) : h(StateDot, { state: 'done', size: 10 }))
          : (IconPauseOutlineRegular ? h(IconPauseOutlineRegular, { size: 14 }) : h(StateDot, { state: 'idle', size: 10 }))

        const items = []
        if (desks.length > 1) {
          items.push({ type: 'label', id: 'lbl-sw', text: ct('gSw') })
          for (const v of desks) {
            const st = deskAlertStats(v)
            const sfx = v.desk.paused ? ` · ${tr('paused')}` : (st.blocked > 0 ? ` · ${st.blocked}` : (st.unread > 0 ? ` · ${st.unread}` : ''))
            items.push({ id: `desk:${v.desk.id}`, label: `${v.desk.name}${sfx}`, icon: colorDot(v.desk.color) })
          }
          items.push({ type: 'separator', id: 'sep-sw' })
        }
        items.push(
          { type: 'label', id: 'lbl-cur', text: ct('gCur') },
          { id: '__shift__', label: tr('shift'), icon: h(IconShift, { size: 14 }) },
          { id: '__pause__', label: desk.paused ? tr('resume') : tr('pause'), icon: pauseIcon },
          { id: '__board__', label: tr('board'), icon: h(IconBoardMini, { size: 14 }) },
          { type: 'separator', id: 'sep-mng' },
          { type: 'label', id: 'lbl-mng', text: ct('gMng') },
          { id: '__panel__', label: tr('desk'), icon: h(IconCompass, { size: 14 }) },
          { id: '__create__', label: tr('newD'), icon: IconPlusOutlineRegular ? h(IconPlusOutlineRegular, { size: 14 }) : undefined },
        )

        const triageCount = !desk.paused ? alert.blocked : 0
        const openTriageDrawer = () => {
          const toggleBtn = typeof document !== 'undefined' && sessionId
            ? document.getElementById(`dsh-session-panel-toggle-${sessionId}`)
            : null
          if (toggleBtn && typeof toggleBtn.click === 'function' && toggleBtn.getAttribute('aria-disabled') !== 'true') {
            toggleBtn.click()
            return
          }
          openDeskPanel(desk.id)
        }

        return h('div', { className: `cos-ha${mobileTray ? ' is-tray' : ''}${hasTrailingSlot ? ' has-tray' : ''}`, 'data-cos-header': desk.id },
          h(Menu, {
            open, onClose: () => setOpen(false), portal: true, dense: true, align: 'end', selectedId: `desk:${desk.id}`,
            anchor: h(Button, {
              size: 'sm', variant: 'ghost', className: 'cos-ht',
              'data-cos-switcher': desk.id, 'aria-haspopup': 'menu', 'aria-expanded': open,
              onClick: () => setOpen(v => !v),
            },
            colorDot(desk.color),
            h('span', { className: 'cos-hn', title: desk.name }, desk.name),
            desk.paused ? h('span', { className: 'cos-hp' }, tr('paused')) : null,
            IconChevronDownOutlineRegular ? h(IconChevronDownOutlineRegular, { size: 13 }) : null),
            items,
            onSelect: id => {
              setOpen(false)
              if (id === '__panel__') openDeskPanel(desk.id)
              else if (id === '__create__') openDeskPanel(desk.id, 'create')
              else if (id === '__shift__') void triggerShift(desk.id)
              else if (id === '__pause__') void togglePauseDesk(desk)
              else if (id === '__board__') openBoard(deskBoardTarget(desk))
              else if (id.startsWith('desk:')) void openDeskChat(id.slice(5))
            },
          }),
          triageCount > 0 ? wrapTip(tf(ct, 'hdrTriageTip', { n: triageCount }), h('button', {
            type: 'button',
            className: 'cos-triage-btn',
            'data-cos-triage': desk.id,
            'aria-label': tf(ct, 'hdrTriageTip', { n: triageCount }),
            onClick: openTriageDrawer,
          },
          h(StateDot, { state: 'warning', size: 6 }),
          h('span', { className: 'cos-triage-tx' }, tf(ct, 'hdrTriage', { n: triageCount }))), 'bottom') : null,
          wrapTip(tf(ct, 'shiftTip', { name: desk.name }), h(Button, {
            size: 'sm', variant: 'ghost', className: 'cos-hi cos-ib', disabled: busy,
            'aria-label': tr('shift'), onClick: () => void triggerShift(desk.id),
          }, h(IconShift, { size: 15 })), 'bottom'))
      }

      function BackToDeskButton({ sessionId, deskId, mobileTray = false, hasTrailingSlot = false }) {
        useLocaleRev()
        const state = useSlice(s => {
          if (!sessionId || findViewBySession(s, sessionId)) return null
          const view = s.desks.find(v => v?.desk?.id === deskId)
          if (!view?.desk) return null
          return {
            id: view.desk.id,
            name: view.desk.name || view.desk.id,
            color: view.desk.color || '#6366f1',
            busy: Boolean(s.busy),
          }
        })
        if (!state) return null
        const tip = tf(ct, 'bkTip', { name: state.name })
        const label = tf(ct, 'bkLbl', { name: state.name })
        return wrapTip(tip, h('button', {
          type: 'button',
          className: `cos-bk${mobileTray ? ' is-tray' : ''}${hasTrailingSlot ? ' has-tray' : ''}`,
          disabled: state.busy,
          'data-cos-back-to-desk': state.id,
          'aria-label': tip,
          onClick: () => { void openDeskChat(state.id) },
        },
        h('span', { className: 'cos-bk-ic', 'aria-hidden': true }, h(IconArrowLeft, { size: 13 })),
        colorDot(state.color),
        h('span', { className: 'cos-bk-tx' }, label)), 'bottom')
      }


      function ComposerDockBody({ sessionId, deskId, running = EMPTY_ARR, activeChains = EMPTY_ARR, needsYouActive = EMPTY_ARR, busy = false, t: stT }) {
        useLocaleRev()
        const tr = stT ?? t
        const pendingNy = Array.isArray(needsYouActive) ? needsYouActive.filter(it => it && it.status === 'open' && !it.snoozed) : EMPTY_ARR
        if (pendingNy.length > 0 && isComp(decisionCardViews.NeedsYouDockBar)) return h(decisionCardViews.NeedsYouDockBar, { sessionId, deskId, needsYouActive: pendingNy, busy, t: tr })
        const runs = Array.isArray(running) ? running : EMPTY_ARR
        const chains = Array.isArray(activeChains) ? activeChains : EMPTY_ARR
        if (runs.length === 0 && chains.length === 0) return null
        const primaryChain = chains[0] ?? null
        const primaryRun = runs[0] ?? null
        const pct = primaryChain
          ? Math.max(0, Math.min(100, Number(primaryChain.progressPct) || 0))
          : 0
        const chainTitle = primaryChain ? resolveChainTitle(primaryChain, tr, tf) : ''
        const runTitle = primaryRun?.title || primaryRun?.identifier || ''
        const label = primaryChain
          ? tf(ct, 'dockActiveChain', { name: chainTitle })
          : (runs.length === 1
            ? tf(ct, 'dockActiveRun', { n: 1, title: runTitle })
            : tf(ct, 'dockActiveRunMany', { n: runs.length }))
        const capsuleLabel = primaryChain
          ? chainTitle
          : (runs.length === 1 ? (runTitle || tr('run')) : tf(ct, 'dockActiveRunMany', { n: runs.length }))
        const metaText = primaryChain
          ? `${primaryChain.completedSteps ?? 0}/${primaryChain.totalSteps ?? (primaryChain.steps?.length || 0)}`
          : (primaryRun?.identifier || `${runs.length}`)
        const onOpen = () => {
          if (primaryChain) { openDeskPanel(deskId, null, 'overview'); return }
          if (primaryRun?.sessionId) { openSession(primaryRun.sessionId, deskId); return }
          openDeskPanel(deskId)
        }
        return h('div', {
          className: 'cos-dk-bar',
          role: 'status',
          'data-cos-dock': deskId,
          'data-cos-dock-mode': primaryChain ? 'chain' : 'run',
          'data-input-dock-id': 'chief-of-staff',
          'data-input-dock-priority': '60',
          'data-input-dock-label': capsuleLabel,
          'data-input-dock-count': metaText,
          'data-input-dock-tone': 'accent',
        },
        h('button', { type: 'button', className: 'cos-dk-bar-main', onClick: onOpen },
          h(StateDot, { state: 'ongoing', size: 12 }),
          h('span', { className: 'cos-dk-bar-ttl', title: label }, label),
          primaryChain
            ? h('span', {
                className: 'cos-dk-bar-track',
                role: 'progressbar',
                'aria-valuenow': pct,
                'aria-valuemin': 0,
                'aria-valuemax': 100,
              }, h('span', { className: 'cos-dk-bar-fill', style: { width: `${pct}%` } }))
            : null,
          h('span', { className: 'cos-dk-bar-meta' }, metaText)),
        primaryChain?.controls?.canStop
          ? mkBtn({
              size: 'sm', variant: 'ghost', disabled: busy,
              'data-chain-action': 'stop_chain',
              onClick: () => void stopChain(deskId, primaryChain.chainId),
            }, tr('chStop'))
          : null)
      }

      const EvidenceStrip = blockViews.EvidenceStrip ?? (() => null)

      const NeedsYouCard = React.memo(function NeedsYouCard({
        deskId, item, isSnoozed, itemBusy, menuOpen, localeRev, snoozeMenuItems,
        onOpenModal, onToggleMenu, onCloseMenu, onOverflowSelect,
      }) {
        const kindLbl = ct(`nyKind_${item.kind}`) || item.kind
        const isGrant = item.kind === 'grant_request' && item.grant
        const hasOpts = Array.isArray(item.options) && item.options.length > 0
        const excerpt = React.useMemo(
          () => buildNeedsYouExcerpt(item),
          [item.kind, item.summary, item.grant?.unlocks],
        )
        const overflowItems = React.useMemo(() => {
          const isPr = item.kind === 'pr_action' && item.pr
          const navItems = []
          if (item.refs?.artifactId) navItems.push({ id: 'brief', label: ct('nyOpenBrief') })
          if (isPr && item.pr.url) navItems.push({ id: 'pr', label: ct('nyOpenPr') })
          if (item.refs?.sessionId) navItems.push({ id: 'session', label: ct('nyOpenWork') })
          const actItems = []
          if (!isGrant && !isSnoozed) actItems.push({ id: 'reply', label: ct('nyReply') })
          if (isSnoozed) {
            actItems.push({ id: 'unsnooze', label: ct('nyUnsnooze') })
          } else {
            actItems.push({
              id: 'snooze',
              label: ct('nySnooze'),
              icon: isComp(IconClockOutlineRegular) ? h(IconClockOutlineRegular, { size: 13 }) : undefined,
              submenu: snoozeMenuItems,
            })
          }
          const items = []
          if (navItems.length > 0) items.push(...navItems)
          if (navItems.length > 0 && actItems.length > 0) items.push({ type: 'separator', id: 'sep-act' })
          if (actItems.length > 0) items.push(...actItems)
          items.push({ type: 'separator', id: 'sep-dismiss' })
          items.push({
            id: 'dismiss',
            label: ct('nyDismiss'),
            danger: true,
            icon: isComp(IconTrashOutlineRegular) ? h(IconTrashOutlineRegular, { size: 13 }) : undefined,
          })
          return items
        }, [item.kind, item.grant, item.pr, item.refs?.artifactId, item.refs?.sessionId, isSnoozed, snoozeMenuItems, localeRev])
        const footMeta = isSnoozed
          ? ct('nySnoozedTag')
          : (hasOpts ? tf(ct, 'nyOptionsCount', { n: item.options.length }) : (item.refs?.identifier || ''))
        const decisionItem = React.useMemo(() => normalizeDecisionItem(item, 'needs_you'), [item])
        const isIrreversible = Boolean(decisionItem?.irreversible)
        const ctaLabel = isGrant
          ? ct('nyReviewApprove')
          : (item.kind === 'fyi' && !hasOpts ? ct('nyViewDetail') : ct('nyReviewDecide'))
        return h('div', {
          className: `cos-ny-c is-${item.kind}${isSnoozed ? ' is-sn' : ''}${isIrreversible ? ' is-risk' : ''}`,
          'data-decision-item': decisionItem?.id || item.id,
          'data-decision-source': 'needs_you',
          'data-decision-irreversible': isIrreversible ? 'true' : 'false',
          role: 'button',
          tabIndex: 0,
          onClick: () => onOpenModal(item),
          onKeyDown: e => {
            if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return
            if (e.target !== e.currentTarget) return
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onOpenModal(item)
            }
          },
        },
          h('div', { className: 'cos-ny-top' },
            h('div', { className: 'cos-ny-tags' },
              h(Tag, { tone: isGrant ? 'warning' : (item.kind === 'pr_action' ? 'accent' : 'outline'), size: 'sm' }, kindLbl),
              isIrreversible ? h(Tag, { tone: 'danger', size: 'sm', className: 'cos-di-irrev' }, ct('diIrreversible')) : null,
              isSnoozed ? h('span', { className: 'cos-ny-snb' }, ct('nySnoozedTag')) : null),
            h('div', {
              className: 'cos-ny-mw',
              onClick: e => e.stopPropagation(),
              onKeyDown: e => e.stopPropagation(),
            },
              h(Menu, {
                open: menuOpen,
                onClose: onCloseMenu,
                portal: true,
                dense: true,
                align: 'end',
                anchor: h('button', {
                  type: 'button',
                  className: 'cos-ny-more',
                  disabled: itemBusy,
                  'aria-label': ct('nyMoreActions'),
                  'aria-expanded': menuOpen,
                  onClick: e => {
                    e.stopPropagation()
                    onToggleMenu(item.id)
                  },
                }, isComp(IconEllipsisOutlineRegular) ? h(IconEllipsisOutlineRegular, { size: 14 }) : '···'),
                items: overflowItems,
                onSelect: id => onOverflowSelect(item, id),
              }))),
          h('div', { className: 'cos-ny-t', title: item.title }, item.title),
          excerpt ? h('div', { className: 'cos-ny-ex', title: excerpt }, excerpt) : null,
          isIrreversible ? h('div', { className: 'cos-di-warn', role: 'note' }, decisionItem.boundaryNote || ct('diBoundaryWarn')) : null,
          item.evidenceSummary && item.refs?.taskId
            ? h(EvidenceStrip, {
                summary: item.evidenceSummary,
                deskId,
                taskId: item.refs.taskId,
                title: item.title,
                identifier: item.refs.identifier || '',
              })
            : null,
          h('div', { className: 'cos-ny-ft' },
            footMeta ? h('span', { className: 'cos-ny-fm' }, footMeta) : h('span', { className: 'cos-ny-fm' }),
            h('span', { className: 'cos-ny-cta' },
              ctaLabel,
              isComp(IconChevronRightOutlineRegular) ? h(IconChevronRightOutlineRegular, { size: 12 }) : null)))
      })

      function NeedsYouDecisionModal({
        desk, githubBridge, modalItem, modalIsSnoozed, modalFocusReply, itemBusy, mdLabels, snoozeMenuItems,
        onClose, onRunAction, onRunPrAction, onResumePrWatch, onNavigateBrief, onNavigatePr, onNavigateSession,
      }) {
        const [selectedOptionId, setSelectedOptionId] = React.useState(() => defaultOptionIdFor(modalItem))
        const [noteDraft, setNoteDraft] = React.useState('')
        const [modalSnoozeOpen, setModalSnoozeOpen] = React.useState(false)
        const [prOp, setPrOp] = React.useState('')
        const [prMergeMethod, setPrMergeMethod] = React.useState('squash')
        const [prMethodOpen, setPrMethodOpen] = React.useState(false)
        const [prBody, setPrBody] = React.useState('')
        const [prError, setPrError] = React.useState('')

        React.useEffect(() => {
          setSelectedOptionId(defaultOptionIdFor(modalItem))
          setNoteDraft('')
          setModalSnoozeOpen(false)
          setPrOp('')
          setPrMergeMethod('squash')
          setPrMethodOpen(false)
          setPrBody('')
          setPrError('')
        }, [modalItem?.id])

        const renderedSummary = React.useMemo(
          () => restoreFlattenedMarkdown(modalItem?.summary || ''),
          [modalItem?.summary],
        )

        if (!modalItem || !isComp(Modal)) return null
        const kindLbl = ct(`nyKind_${modalItem.kind}`) || modalItem.kind
        const isGrant = modalItem.kind === 'grant_request' && modalItem.grant
        const isPr = modalItem.kind === 'pr_action' && modalItem.pr
        const prData = isPr ? modalItem.pr : null
        const ghWriteEnabled = githubBridge?.available === true && githubBridge?.write === true
        const prHasFullSha = Boolean(prData?.headSha && PR_SHA_40_RE.test(prData.headSha))
        const prHost = prData?.host || 'github.com'
        const prExpectedAccount = desk?.githubExpectedAccount || githubBridge?.expectedAccountByHost?.[prHost] || ''
        const prWatchPaused = Boolean(
          prData?.watchId
          && (prData.watchState === 'paused_human_takeover' || prData.watchState === 'paused_circuit_open' || prData.watchState === 'paused_manual'),
        )
        const opts = Array.isArray(modalItem.options) ? modalItem.options : EMPTY_ARR
        const hasOpts = opts.length > 0
        const activeOptId = selectedOptionId && opts.some(o => o.id === selectedOptionId)
          ? selectedOptionId
          : defaultOptionIdFor(modalItem)
        const trimmedNote = noteDraft.trim()

        const submitPrOp = async () => {
          if (!prData || !prOp || itemBusy) return
          setPrError('')
          try {
            await onRunPrAction(modalItem, {
              op: prOp,
              host: prHost,
              repo: prData.repo,
              number: prData.number,
              ...(prData.headSha ? { expectedHeadSha: prData.headSha } : {}),
              ...(prExpectedAccount ? { expectedAccount: prExpectedAccount } : {}),
              ...(prOp === 'pr_merge' ? { mergeMethod: prMergeMethod } : {}),
              ...(prBody.trim() ? { body: prBody.trim() } : {}),
            })
            setPrOp('')
            setPrBody('')
          } catch (err) {
            setPrError(err?.message || ct('adO_failed'))
          }
        }

        const submitPrimary = () => {
          if (itemBusy) return
          if (hasOpts && !modalIsSnoozed && activeOptId) {
            const isStall = Boolean(modalItem?.sourceKey?.startsWith('stall:'))
            const act = modalItem?.kind === 'decision' && !isStall ? 'resolve_decision' : 'resolve'
            void onRunAction(modalItem, {
              action: act,
              optionId: activeOptId,
              ...(trimmedNote ? { note: trimmedNote } : {}),
            }, { closeModal: true })
            return
          }
          if (isGrant && !modalIsSnoozed) {
            void onRunAction(modalItem, {
              action: 'approve_grant',
              ...(trimmedNote ? { note: trimmedNote } : {}),
            }, { closeModal: true })
            return
          }
          if (trimmedNote) {
            void onRunAction(modalItem, { action: 'reply', message: trimmedNote }, { closeModal: true })
          }
        }

        if (modalItem.kind === 'decision' && !modalItem.sourceKey?.startsWith('stall:') && isComp(decisionCardViews.DecisionModalBody)) return h(Modal, { open: true, onClose, title: modalItem.title, closeLabel: ct('nyClose'), rootClassName: 'cos-ny-root', className: 'cos-ny-dlg', contentClassName: 'cos-ny-dlg-ct' }, h(decisionCardViews.DecisionModalBody, { desk, item: modalItem, isSnoozed: modalIsSnoozed, kindLabel: kindLbl, EvidenceStrip, onResolved: onClose }))

        const hasNavLinks = Boolean(modalItem.refs?.artifactId || (isPr && modalItem.pr.url) || modalItem.refs?.sessionId)

        const modalFooter = h('div', { className: 'cos-ny-dlg-ft' },
          h('div', { className: 'cos-ny-dlg-fl' },
            modalIsSnoozed
              ? h(Button, {
                  size: 'sm',
                  variant: 'outline',
                  disabled: itemBusy,
                  onClick: () => void onRunAction(modalItem, { action: 'unsnooze' }, { closeModal: true }),
                }, ct('nyUnsnooze'))
              : h(Menu, {
                  open: modalSnoozeOpen,
                  onClose: () => setModalSnoozeOpen(false),
                  portal: true,
                  dense: true,
                  side: 'top',
                  align: 'start',
                  anchor: h(Button, {
                    size: 'sm',
                    variant: 'ghost',
                    disabled: itemBusy,
                    icon: isComp(IconClockOutlineRegular) ? h(IconClockOutlineRegular, { size: 13 }) : undefined,
                    onClick: () => setModalSnoozeOpen(v => !v),
                  }, ct('nySnooze')),
                  items: snoozeMenuItems,
                  onSelect: id => {
                    setModalSnoozeOpen(false)
                    if (typeof id === 'string' && id.startsWith('snooze:')) {
                      void onRunAction(modalItem, { action: 'snooze', preset: id.slice(7) }, { closeModal: true })
                    }
                  },
                }),
            h(Button, {
              size: 'sm',
              variant: 'ghost',
              disabled: itemBusy,
              onClick: () => void onRunAction(modalItem, { action: 'dismiss' }, { closeModal: true }),
            }, ct('nyDismiss'))),
          h('div', { className: 'cos-ny-dlg-fr' },
            h(Button, {
              size: 'sm',
              variant: 'ghost',
              disabled: itemBusy,
              onClick: onClose,
            }, ct('nyCancel')),
            isGrant && !modalIsSnoozed
              ? h(Button, {
                  size: 'sm',
                  variant: 'outline',
                  disabled: itemBusy,
                  onClick: () => void onRunAction(modalItem, {
                    action: 'reject_grant',
                    ...(trimmedNote ? { note: trimmedNote } : {}),
                  }, { closeModal: true }),
                }, ct('nyReject'))
              : null,
            hasOpts && !modalIsSnoozed
              ? h(Button, {
                  size: 'sm',
                  variant: prOp ? 'outline' : 'primary',
                  disabled: itemBusy || !activeOptId,
                  onClick: submitPrimary,
                }, ct('nyConfirmOpt'))
              : (isGrant && !modalIsSnoozed
                  ? h(Button, {
                      size: 'sm',
                      variant: isDecisionItemIrreversible(modalItem) ? 'outline' : 'primary',
                      disabled: itemBusy,
                      onClick: submitPrimary,
                    }, ct('nyApprove'))
                  : (!isGrant
                      ? h(Button, {
                          size: 'sm',
                          variant: prOp ? 'outline' : 'primary',
                          disabled: itemBusy || !trimmedNote,
                          onClick: submitPrimary,
                        }, ct('nySendReply'))
                      : null))))

        return h(Modal, {
          open: true,
          onClose,
          title: modalItem.title,
          closeLabel: ct('nyClose'),
          rootClassName: 'cos-ny-root',
          className: 'cos-ny-dlg',
          contentClassName: 'cos-ny-dlg-ct',
          footer: modalFooter,
        },
          h('div', { className: 'cos-ny-dlg-bd' },
            h('div', { className: 'cos-ny-meta' },
              h('div', { className: 'cos-ny-meta-l' },
                h(Tag, { tone: isGrant ? 'warning' : (modalItem.kind === 'pr_action' ? 'accent' : 'outline'), size: 'sm' }, kindLbl),
                modalIsSnoozed ? h(Tag, { tone: 'outline', size: 'sm' }, ct('nySnoozedTag')) : null,
                modalItem.refs?.identifier ? h('span', { className: 'cos-ny-mid' }, modalItem.refs.identifier) : null,
                isPr && modalItem.pr.repo ? h('span', { className: 'cos-ny-mid' }, `${modalItem.pr.repo}${modalItem.pr.number ? `#${modalItem.pr.number}` : ''}`) : null),
              hasNavLinks ? h('div', { className: 'cos-ny-meta-r' },
                modalItem.refs?.artifactId ? mkLinkBtn(ct('nyOpenBrief'), () => onNavigateBrief(modalItem)) : null,
                isPr && modalItem.pr.url ? mkLinkBtn(ct('nyOpenPr'), () => onNavigatePr(modalItem)) : null,
                modalItem.refs?.sessionId ? mkLinkBtn(ct('nyOpenWork'), () => onNavigateSession(modalItem)) : null) : null),
            isGrant && modalItem.grant.unlocks
              ? h('div', { className: 'cos-ny-ul' }, h('strong', null, `${ct('nyUnlocks')}: `), modalItem.grant.unlocks)
              : null,
            renderedSummary
              ? h('div', { className: 'cos-ny-md' },
                  isComp(MarkdownText)
                    ? h(MarkdownText, { text: renderedSummary, labels: mdLabels, variant: 'body', omitHtml: true })
                    : h('div', { className: 'cos-ny-md-fb' }, renderedSummary))
              : null,
            modalItem.evidenceSummary && modalItem.refs?.taskId
              ? h(EvidenceStrip, {
                  summary: modalItem.evidenceSummary,
                  deskId: desk.id,
                  taskId: modalItem.refs.taskId,
                  title: modalItem.title,
                  identifier: modalItem.refs.identifier || '',
                })
              : null,
            isPr && !modalIsSnoozed
              ? h('div', { className: 'cos-ny-pr-box' },
                  h('div', { className: 'cos-ny-sec-t' }, ct('nyPrQuickT')),
                  h('div', { className: 'cos-ac-pr-meta' },
                    prData.branch ? h('span', { className: 'cos-ac-pr-code' }, prData.baseBranch ? `${prData.branch} → ${prData.baseBranch}` : prData.branch) : null,
                    prData.headSha ? h('span', { className: 'cos-ac-pr-code' }, prData.headSha.slice(0, 7)) : null,
                    prData.checksStatus ? h(Tag, { tone: prData.checksStatus.toLowerCase() === 'success' ? 'success' : (['failure', 'error', 'failed'].includes(prData.checksStatus.toLowerCase()) ? 'danger' : 'outline'), size: 'sm' }, prData.checksStatus) : null,
                    prData.watchState ? h(Tag, { tone: prWatchPaused ? 'warning' : 'outline', size: 'sm' }, prData.watchState) : null,
                    prExpectedAccount ? h('span', { className: 'cos-ac-pr-code' }, `@${prExpectedAccount}`) : null),
                  h('div', { className: 'cos-ny-pr-acts' },
                    ...[
                      ['pr_fix_ci', 'nyPrFixCi', false],
                      ['pr_comment', 'nyPrComment', !ghWriteEnabled],
                      ['pr_approve', 'nyPrApprove', !ghWriteEnabled || !prHasFullSha],
                      ['pr_merge', 'nyPrMerge', !ghWriteEnabled || !prHasFullSha || prData.isDraft === true || prData.mergeable === 'CONFLICTING'],
                    ].map(([opKey, lblKey, extraDisabled]) => h(Button, {
                      key: opKey, size: 'sm', variant: 'outline', 'aria-pressed': prOp === opKey,
                      disabled: itemBusy || extraDisabled,
                      onClick: () => { setPrOp(cur => (cur === opKey ? '' : opKey)); setPrError('') },
                    }, ct(lblKey))),
                    prWatchPaused
                      ? h(Button, {
                          size: 'sm',
                          variant: 'outline',
                          disabled: itemBusy,
                          onClick: () => void onResumePrWatch(modalItem, prData.watchId),
                        }, ct('nyPrResumeWatch'))
                      : null),
                  !ghWriteEnabled ? h('div', { className: 'cos-ac-pr-hint' }, ct('nyPrWriteDisabled')) : null,
                  ghWriteEnabled && !prHasFullSha ? h('div', { className: 'cos-ac-pr-hint' }, ct('nyPrHeadMissing')) : null,
                  prOp
                    ? h('div', { className: 'cos-ny-pr-cfm' },
                        h('div', { className: 'cos-ac-pr-hint' }, ct('nyPrConfirmSummary')),
                        prOp === 'pr_merge'
                          ? h(Menu, {
                              open: prMethodOpen,
                              onClose: () => setPrMethodOpen(false),
                              portal: true,
                              dense: true,
                              selectedId: prMergeMethod,
                              anchor: h(Button, {
                                size: 'sm',
                                variant: 'outline',
                                disabled: itemBusy,
                                onClick: () => setPrMethodOpen(v => !v),
                              }, `${ct('acPrMethod')}: ${prMergeMethod.toUpperCase()}`),
                              items: [
                                { id: 'squash', label: 'SQUASH' },
                                { id: 'merge', label: 'MERGE' },
                                { id: 'rebase', label: 'REBASE' },
                              ],
                              onSelect: id => { setPrMethodOpen(false); setPrMergeMethod(id) },
                            })
                          : null,
                        (prOp === 'pr_comment' || prOp === 'pr_approve')
                          ? h('textarea', {
                              className: 'cos-ny-ta',
                              rows: 2,
                              value: prBody,
                              disabled: itemBusy,
                              placeholder: ct('nyPrBodyPh'),
                              onChange: e => setPrBody(e.target.value),
                            })
                          : null,
                        prError ? h('div', { className: 'cos-ac-ie', role: 'alert' }, prError) : null,
                        h('div', { className: 'cos-ny-pr-acts' },
                          h(Button, {
                            size: 'sm',
                            variant: (prOp === 'pr_merge' || prOp === 'pr_approve' || prOp === 'pr_comment') ? 'outline' : 'primary',
                            className: prOp === 'pr_merge' ? 'cos-ac-pr-merge-btn' : undefined,
                            'data-cos-danger': (prOp === 'pr_merge' || prOp === 'pr_approve' || prOp === 'pr_comment') ? prOp : undefined,
                            disabled: itemBusy || (prOp === 'pr_comment' && !prBody.trim()),
                            onClick: () => void submitPrOp(),
                          }, ct('nyPrConfirmBtn')),
                          h(Button, {
                            size: 'sm',
                            variant: 'ghost',
                            disabled: itemBusy,
                            onClick: () => { setPrOp(''); setPrError('') },
                          }, ct('nyPrCancelAct'))))
                    : null)
              : null,
            hasOpts && !modalIsSnoozed
              ? h('div', { className: 'cos-ny-opt-sec' },
                  h('div', { className: 'cos-ny-sec-t' }, ct('nyOptionsHeading')),
                  h('div', { className: 'cos-ny-opt-ls', role: 'radiogroup', 'aria-label': ct('nyOptionsHeading') }, opts.map(opt => {
                    const isRec = opt.recommended === true || opt.id === modalItem.recommendedOptionId
                    const isSel = opt.id === activeOptId
                    const { label, description } = splitOptionCopy(opt)
                    return h('button', {
                      key: opt.id,
                      type: 'button',
                      role: 'radio',
                      'aria-checked': isSel,
                      disabled: itemBusy,
                      className: `cos-ny-opt${isSel ? ' is-sel' : ''}${isRec ? ' is-rec' : ''}`,
                      onClick: () => setSelectedOptionId(opt.id),
                    },
                      h('span', { className: `cos-ny-rad${isSel ? ' is-sel' : ''}`, 'aria-hidden': true },
                        isSel && isComp(IconCheckOutlineRegular) ? h(IconCheckOutlineRegular, { size: 11 }) : null),
                      h('span', { className: 'cos-ny-opt-b' },
                        h('span', { className: 'cos-ny-opt-hd' },
                          h('span', { className: 'cos-ny-opt-lbl' }, label),
                          isRec ? h('span', { className: 'cos-ny-rec' }, ct('nyRec')) : null),
                        description ? h('span', { className: 'cos-ny-opt-ds' }, description) : null))
                  })))
              : null,
            !modalIsSnoozed
              ? h('div', { className: 'cos-ny-note' },
                  h('label', { className: 'cos-ny-sec-t', htmlFor: `cos-ny-note-${modalItem.id}` }, ct('nyNoteLabel')),
                  h('textarea', {
                    id: `cos-ny-note-${modalItem.id}`,
                    className: 'cos-ny-ta',
                    rows: 2,
                    value: noteDraft,
                    disabled: itemBusy,
                    placeholder: isGrant ? ct('nyGrantNotePh') : ct('nyNotePh'),
                    ...(modalFocusReply ? { 'data-modal-autofocus': '' } : {}),
                    onChange: e => setNoteDraft(e.target.value),
                    onKeyDown: e => {
                      if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault()
                        submitPrimary()
                      }
                    },
                  }))
              : null))
      }

      function NeedsYouRadarSection({ desk, needsYou, busy, dismissOverlay }) {
        const localeRev = useLocaleRev()
        const mdLabels = React.useMemo(() => ({
          code: { copyLabel: ct('mdCp'), copiedLabel: ct('mdCpd') },
          footnotes: ct('mdFn'),
        }), [localeRev])
        const snoozeMenuItems = React.useMemo(() => [
          { id: 'snooze:1h', label: ct('nySn1h') },
          { id: 'snooze:4h', label: ct('nySn4h') },
          { id: 'snooze:tomorrow_9am', label: ct('nySnTom') },
          { id: 'snooze:24h', label: ct('nySn24h') },
        ], [localeRev])
        const [actingId, setActingId] = React.useState('')
        const [menuOpenId, setMenuOpenId] = React.useState('')
        const [modalId, setModalId] = React.useState('')
        const [modalFocusReply, setModalFocusReply] = React.useState(false)
        const [showSnoozed, setShowSnoozed] = React.useState(false)

        const activeItems = Array.isArray(needsYou?.active) ? needsYou.active : EMPTY_ARR
        const snoozedItems = Array.isArray(needsYou?.snoozed) ? needsYou.snoozed : EMPTY_ARR

        const modalEntry = React.useMemo(() => {
          if (!modalId) return null
          const activeHit = activeItems.find(it => it.id === modalId)
          if (activeHit) return { item: activeHit, isSnoozed: false }
          const snoozedHit = snoozedItems.find(it => it.id === modalId)
          if (snoozedHit) return { item: snoozedHit, isSnoozed: true }
          return null
        }, [modalId, activeItems, snoozedItems])

        const modalItem = modalEntry?.item ?? null
        const modalIsSnoozed = modalEntry?.isSnoozed === true

        React.useEffect(() => {
          if (modalId && !modalItem) setModalId('')
        }, [modalId, modalItem])

        const openDecisionModal = React.useCallback((item, { focusReply = false } = {}) => {
          setMenuOpenId('')
          setModalId(item.id)
          setModalFocusReply(focusReply)
        }, [])

        const closeDecisionModal = React.useCallback(() => {
          setModalId('')
          setModalFocusReply(false)
        }, [])

        const githubBridge = useSlice(s => s.githubBridge)
        const runPrAction = React.useCallback(async (item, payload) => {
          setActingId(item.id)
          try {
            await fetchJson('/chief-of-staff/pr-action', {
              method: 'POST',
              body: {
                deskId: desk.id,
                ...payload,
              },
            })
            toastOk?.(ct('nyPrActionOk'))
            void syncAfterMutation(desk.id)
            if (payload.op === 'pr_merge' || payload.op === 'pr_fix_ci') {
              setModalId('')
            }
          } finally {
            setActingId(cur => (cur === item.id ? '' : cur))
          }
        }, [desk.id])

        const resumePrWatch = React.useCallback(async (item, watchId) => {
          setActingId(item.id)
          try {
            await fetchJson('/chief-of-staff/pr-watch', {
              method: 'POST',
              body: {
                deskId: desk.id,
                action: 'resume',
                watchId,
              },
            })
            toastOk?.(ct('nyPrWatchResumed'))
            void syncAfterMutation(desk.id)
          } catch (err) {
            toastErr?.(err?.message || ct('nyErr'))
          } finally {
            setActingId(cur => (cur === item.id ? '' : cur))
          }
        }, [desk.id])

        const runNy = React.useCallback(async (item, payload, { closeModal = false } = {}) => {
          setActingId(item.id)
          try {
            await fetchJson('/chief-of-staff/needs-you', {
              method: 'POST',
              body: {
                deskId: desk.id,
                itemId: item.id,
                sourceKey: item.sourceKey,
                stateFingerprint: item.stateFingerprint,
                kind: item.kind,
                title: item.title,
                summary: item.summary,
                pr: item.pr,
                refs: item.refs,
                ...payload,
              },
            })
            setMenuOpenId(cur => (cur === item.id ? '' : cur))
            if (closeModal) setModalId(cur => (cur === item.id ? '' : cur))
            else setModalId(cur => (cur === item.id ? '' : cur))
            toastOk?.(ct('nyOk'))
            await syncAfterMutation(desk.id)
          } catch (err) {
            toastErr?.(err)
          } finally {
            setActingId(cur => (cur === item.id ? '' : cur))
          }
        }, [desk.id])

        const navigateToBrief = React.useCallback(item => {
          if (!item?.refs?.artifactId) return
          closeDecisionModal()
          dismissOverlay?.()
          openArtifact(item.refs.artifactId)
        }, [closeDecisionModal, dismissOverlay])

        const navigateToSession = React.useCallback(item => {
          if (!item?.refs?.sessionId) return
          closeDecisionModal()
          dismissOverlay?.()
          openSession(item.refs.sessionId, desk.id)
        }, [closeDecisionModal, dismissOverlay, desk.id])

        const navigateToPr = React.useCallback(item => {
          if (!item?.pr?.url) return
          try { window.open(item.pr.url, '_blank', 'noopener,noreferrer') } catch {}
        }, [])

        const handleCloseMenu = React.useCallback(() => setMenuOpenId(''), [])
        const handleToggleMenu = React.useCallback(id => {
          setMenuOpenId(cur => (cur === id ? '' : id))
        }, [])

        const handleOverflowSelect = React.useCallback((item, actionId) => {
          setMenuOpenId('')
          if (actionId === 'brief') { navigateToBrief(item); return }
          if (actionId === 'pr') { navigateToPr(item); return }
          if (actionId === 'session') { navigateToSession(item); return }
          if (actionId === 'reply') { openDecisionModal(item, { focusReply: true }); return }
          if (actionId === 'unsnooze') { void runNy(item, { action: 'unsnooze' }); return }
          if (actionId === 'dismiss') { void runNy(item, { action: 'dismiss' }); return }
          if (typeof actionId === 'string' && actionId.startsWith('snooze:')) {
            void runNy(item, { action: 'snooze', preset: actionId.slice(7) })
          }
        }, [navigateToBrief, navigateToPr, navigateToSession, openDecisionModal, runNy])

        if (activeItems.length === 0 && snoozedItems.length === 0) return null

        return h('div', { className: 'cos-sg cos-ny-g' },
          h('div', { className: 'cos-sh' },
            h('span', null, ct('nyTitle')),
            h('span', { className: 'cos-sc' }, String(activeItems.length)),
            snoozedItems.length > 0 ? h('button', {
              type: 'button',
              className: 'cos-ny-snt',
              onClick: () => setShowSnoozed(v => !v),
            }, tf(ct, 'nySnoozed', { n: snoozedItems.length })) : null),
          h('div', { className: 'cos-ny-ls' }, activeItems.map(it => h(NeedsYouCard, {
            key: it.id,
            deskId: desk.id,
            item: it,
            isSnoozed: false,
            itemBusy: busy || actingId === it.id,
            menuOpen: menuOpenId === it.id,
            localeRev,
            snoozeMenuItems,
            onOpenModal: openDecisionModal,
            onToggleMenu: handleToggleMenu,
            onCloseMenu: handleCloseMenu,
            onOverflowSelect: handleOverflowSelect,
          }))),
          showSnoozed && snoozedItems.length > 0
            ? h('div', { className: 'cos-ny-ls is-sn' }, snoozedItems.map(it => h(NeedsYouCard, {
                key: it.id,
                deskId: desk.id,
                item: it,
                isSnoozed: true,
                itemBusy: busy || actingId === it.id,
                menuOpen: menuOpenId === it.id,
                localeRev,
                snoozeMenuItems,
                onOpenModal: openDecisionModal,
                onToggleMenu: handleToggleMenu,
                onCloseMenu: handleCloseMenu,
                onOverflowSelect: handleOverflowSelect,
              })))
            : null,
          modalItem ? h(NeedsYouDecisionModal, {
            desk,
            githubBridge,
            modalItem,
            modalIsSnoozed,
            modalFocusReply,
            itemBusy: busy || actingId === modalItem.id,
            mdLabels,
            snoozeMenuItems,
            onClose: closeDecisionModal,
            onRunAction: runNy,
            onRunPrAction: runPrAction,
            onResumePrWatch: resumePrWatch,
            onNavigateBrief: navigateToBrief,
            onNavigatePr: navigateToPr,
            onNavigateSession: navigateToSession,
          }) : null)
      }

      const collectConfirmItems = buckets => {
        const out = []
        const seen = new Set()
        for (const r of (Array.isArray(buckets?.ready) ? buckets.ready : EMPTY_ARR)) {
          const key = r?.taskId || r?.identifier
          if (key && seen.has(key)) continue
          if (key) seen.add(key)
          out.push({ row: r, kind: 'result' })
        }
        for (const r of (Array.isArray(buckets?.awaitingReview) ? buckets.awaitingReview : EMPTY_ARR)) {
          const key = r?.taskId || r?.identifier
          if (key && seen.has(key)) continue
          if (key) seen.add(key)
          out.push({ row: r, kind: 'check' })
        }
        return out
      }

      function RadarPanelActions({ sessionId, t: stT }) {
        const tr = stT ?? t
        const slice = useSlice(s => {
          const view = findViewBySession(s, sessionId)
          if (!view) return null
          const alert = deskAlertStats(view)
          const activeChains = Array.isArray(view.chains)
            ? view.chains.filter(c => classifyChain(c) === 'active').length
            : 0
          const confirm = collectConfirmItems(view.buckets).length
          return {
            paused: Boolean(view.desk?.paused),
            attn: alert.blocked,
            hasTypedNeedsYou: (view.needsYou?.counts?.total ?? 0) > 0,
            run: (view.buckets?.running?.length ?? 0) + activeChains,
            confirm,
            unread: alert.unread,
          }
        })
        if (!slice) return null
        if (slice.paused) return h('span', { className: 'cos-spm' }, tr('paused'))
        const parts = []
        const hasWarn = slice.attn > 0 && !slice.hasTypedNeedsYou
        if (hasWarn) parts.push(`${slice.attn} ${tr('attn')}`)
        if (slice.run > 0) parts.push(`${slice.run} ${tr('run')}`)
        if (slice.confirm > 0) parts.push(`${slice.confirm} ${tr('ready')}`)
        if (parts.length > 0) {
          return h('span', {
            className: `cos-spm${hasWarn ? ' is-w' : ''}`,
            'data-cos-confirm-count': String(slice.confirm),
          }, parts.join(' · '))
        }
        if (slice.unread > 0) return h('span', { className: 'cos-spm' }, tf(ct, 'unShort', { n: slice.unread }))
        return null
      }

      function RadarPanelSection({ sessionId, dismissOverlay, renderFactorySlot, t: stT }) {
        const tr = stT ?? t
        const slice = useSlice(s => {
          const view = findViewBySession(s, sessionId)
          if (!view) return null
          return {
            view,
            busy: s.busy,
            defaultDeskId: s.defaultDeskId,
            allBoardStages: s.allBoardStages,
          }
        })
        const [exp, setExp] = React.useState({})
        const view = slice?.view ?? null
        const desk = view?.desk ?? null
        const busy = Boolean(slice?.busy)
        const rowCtx = useRowContextMenu({
          tr,
          desk,
          busy,
          defaultDeskId: slice?.defaultDeskId ?? 'default',
          allBoardStages: slice?.allBoardStages ?? [],
          sessionId,
          dismissOverlay,
        })
        if (!view) return null

        const { buckets, retroQueue, wiki, needsYou } = view
        const chains = Array.isArray(view.chains) ? view.chains : []
        const hasTypedNeedsYou = (needsYou?.counts?.total ?? 0) > 0 || (needsYou?.counts?.snoozed ?? 0) > 0
        const { needsAttention, running, idleTasks, dueRoutines, settledDispatched } = buckets
        const jump = (sid, fallbackTask = null) => {
          dismissOverlay?.()
          if (sid) openSession(sid, desk.id)
          else if (fallbackTask) openBoardTask(fallbackTask, sessionId)
        }

        const foldRow = (label, expanded, onToggle, groupName) =>
          renderFactorySlot('conversation.session.panel.fold', {
            expanded, label, onToggle, name: groupName ? `${groupName}: ${label}` : label,
          })

        const group = (key, title, rows, renderRow) => {
          if (!rows.length) return null
          const open = Boolean(exp[key])
          const visible = open ? rows : rows.slice(0, FOLD_LIMIT)
          const hidden = rows.length - visible.length
          return h('div', { key, className: 'cos-sg' },
            h('div', { className: 'cos-sh' }, h('span', null, title), h('span', { className: 'cos-sc' }, String(rows.length))),
            h('div', { className: 'cos-sl' }, visible.map(renderRow)),
            (hidden > 0 || open) ? foldRow(open ? ct('less') : tf(ct, 'moreN', { n: hidden }), open, () => setExp(p => ({ ...p, [key]: !p[key] })), title) : null)
        }

        const confirmItems = collectConfirmItems(buckets)
        const chainParts = partitionChains(chains, 'sidebar')
        const onOpenChainStep = st => jump(st?.sessionId, { taskId: st?.taskId, identifier: st?.identifier })
        const hasLive = chainParts.main.length + needsAttention.length + running.length + confirmItems.length + (needsYou?.counts?.total ?? 0) > 0
        if (!hasLive && !hasTypedNeedsYou) return null
        const wikiCount = (wiki?.pages ?? []).length
        const detailSummaryParts = [
          idleTasks.length > 0 ? `${idleTasks.length} ${tr('idle')}` : '',
          dueRoutines.length > 0 ? `${dueRoutines.length} ${tr('due')}` : '',
          retroQueue.length > 0 ? `${retroQueue.length} ${tr('retQ')}` : '',
          settledDispatched.length > 0 ? `${settledDispatched.length} ${tr('settled')}` : '',
        ].filter(Boolean)

        return h('div', { className: 'cos-rd', 'data-cos-radar': desk.id },
          hasTypedNeedsYou
            ? h(NeedsYouRadarSection, { desk, needsYou, busy, sessionId, dismissOverlay })
            : group('attn', tr('attn'), needsAttention, r => {
                const di = normalizeDecisionItem(r, 'needs_you')
                return h('div', {
                  key: `${r.taskId}:${r.sessionId}`,
                  'data-decision-item': di?.id || r.taskId || r.sessionId,
                  'data-decision-source': 'needs_you',
                  'data-decision-irreversible': di?.irreversible ? 'true' : 'false',
                },
                panelRow({
                  cls: 'cos-sw',
                  icon: h(StateDot, { state: r.reason === 'error' ? 'error' : 'warning', size: 10 }),
                  title: r.title,
                  detail: [r.identifier, trLookup(tr, 'rs_', r.reason)].filter(Boolean).join(' · '),
                  tip: r.detail || undefined,
                  onClick: () => jump(r.sessionId, r),
                  onContextMenu: e => rowCtx.openAt(e, 'task', r),
                  menu: rowCtx.menuBtn('task', r),
                }),
                r.evidenceSummary ? h(EvidenceStrip, {
                  summary: r.evidenceSummary,
                  deskId: desk.id,
                  taskId: r.taskId,
                  title: r.title,
                  identifier: r.identifier,
                  cls: 'is-row',
                }) : null)
              }),
          confirmItems.length > 0 ? h('div', { className: 'cos-sg', 'data-cos-confirm-list': desk.id, 'data-cos-confirm-count': String(confirmItems.length) },
            h('div', { className: 'cos-sh' }, h('span', null, tr('ready')), h('span', { className: 'cos-sc' }, String(confirmItems.length))),
            h('div', { className: 'cos-sl' }, (exp.confirm ? confirmItems : confirmItems.slice(0, FOLD_LIMIT)).map(({ row: r, kind }) => h('div', { key: r.taskId, 'data-cos-confirm-item': r.taskId },
              panelRow({
                icon: h(StateDot, { state: kind === 'check' ? 'warning' : 'done', size: 10 }),
                title: r.title,
                detail: reviewDetail(tr, { ...r, reviewStatus: kind === 'result' ? 'ready' : 'verify' }),
                onClick: () => jump(r.sessionId, r),
                onContextMenu: e => rowCtx.openAt(e, 'task', r),
                trail: kind === 'result' ? rowCtx.doneBtn(r) : null,
                menu: rowCtx.menuBtn('task', r),
              }),
              r.evidenceSummary ? h(EvidenceStrip, {
                summary: r.evidenceSummary,
                deskId: desk.id,
                taskId: r.taskId,
                title: r.title,
                identifier: r.identifier,
                cls: 'is-row',
              }) : null))),
            (confirmItems.length > FOLD_LIMIT || exp.confirm)
              ? foldRow(exp.confirm ? ct('less') : tf(ct, 'moreN', { n: confirmItems.length - FOLD_LIMIT }), Boolean(exp.confirm), () => setExp(p => ({ ...p, confirm: !p.confirm })), tr('ready'))
              : null) : null,
          chainParts.main.length > 0 ? h(ChainList, {
            deskId: desk.id,
            chains,
            surface: 'sidebar',
            section: 'main',
            sectionHeader: true,
            maxMainVisible: 2,
            foldRow,
            busy,
            onOpenStep: onOpenChainStep,
            t: tr,
          }) : null,
          group('run', tr('run'), running, r => h('div', { key: `${r.taskId}:${r.sessionId}` }, panelRow({
            icon: h(StateDot, { state: 'ongoing', size: 12 }),
            title: r.title,
            detail: [r.identifier, stageLabel(tr, r.stage)].filter(Boolean).join(' · '),
            onClick: () => jump(r.sessionId, r),
            onContextMenu: e => rowCtx.openAt(e, 'task', r),
            menu: rowCtx.menuBtn('task', r),
          }))),
          chainParts.collapsedEnded.length > 0 ? h(ChainList, {
            deskId: desk.id,
            chains,
            surface: 'sidebar',
            section: 'ended',
            busy,
            onOpenStep: onOpenChainStep,
            t: tr,
          }) : null,
          detailSummaryParts.length > 0 ? h('div', { className: 'cos-sf' },
            h('button', {
              type: 'button',
              className: 'cos-rd-more',
              'data-cos-radar-more': desk.id,
              onClick: () => { dismissOverlay?.(); openDeskPanel(desk.id) },
            },
            h('span', null, ct('radarMoreDesk')),
            h('span', { className: 'cos-sc' }, detailSummaryParts.join(' · ')))) : null,
          wikiCount > 0 ? h('div', { className: 'cos-sf' },
            foldRow(exp.wiki ? ct('less') : `${tr('wiki')} · ${tf(ct, 'wikiN', { n: wikiCount })}`, Boolean(exp.wiki), () => setExp(p => ({ ...p, wiki: !p.wiki })), tr('wiki')),
            exp.wiki ? panelRow({
              icon: h(IconCompass, { size: 15 }),
              title: tr('wiki'),
              detail: tf(ct, 'wikiN', { n: wikiCount }),
              onClick: () => { dismissOverlay?.(); openDeskPanel(desk.id, null, 'wiki') },
            }) : null) : null,
          rowCtx.overlay)
      }

      return {
        HeaderActions,
        BackToDeskButton,
        ComposerDockBody,
        NeedsYouRadarSection,
        RadarPanelSection,
        RadarPanelActions,
        useRowContextMenu,
        DeleteTaskModal,
        ContextNoticeRow: blockViews.ContextNoticeRow,
        QuietReplyPill: blockViews.QuietReplyPill,
        CosReceiptFence: blockViews.CosReceiptFence,
        CosDispatchContextBar: blockViews.CosDispatchContextBar,
        TurnReceiptCard: blockViews.TurnReceiptCard,
        CosToolRow: blockViews.CosToolRow,
        CosToolExpandedBody: blockViews.CosToolExpandedBody,
        CosDecisionCard: decisionCardViews.CosDecisionCard,
        CosActionCardBody,
        CosActionCardStreamingBody,
        registerHighlights: blockViews.registerHighlights ?? (() => () => {}),
        parseCosContextNotice: blocksMod?.parseCosContextNotice,
        collectTurnCosReceipts: blocksMod?.collectTurnCosReceipts,
        parseCosActionDetails,
        parseStreamingCosActions,
        normalizeCosReceipt: blocksMod?.normalizeCosReceipt,
        parseCosReceiptFence: blocksMod?.parseCosReceiptFence,
        parseCosDispatchContext: blocksMod?.parseCosDispatchContext,
        isDecisionItemIrreversible,
        normalizeDecisionItem,
      }
    }

    return { createChatViews, isDecisionItemIrreversible, normalizeDecisionItem }
  },
  meta: () => ({
    stylesheets: {
      'client.chat.css': {
        text: () => `.cos-rd,.cos-spm,.cos-md-dlg,.cos-tv,.cos-ha,.cos-bk,.cos-ch-lk,.cos-cn-b,.cos-cn-hv,.cos-rc,.cos-tv-s,.cos-ac,.cos-qr,.cos-rf,.cos-dc{--c1:var(--dsw-alias-label-primary);--c2:var(--dsw-alias-label-secondary);--c3:var(--dsw-alias-label-tertiary);--cc:var(--dsw-alias-label-caption);--b1:var(--dsw-alias-border-l1);--b2:var(--dsw-alias-border-l2);--b3:var(--dsw-alias-border-l3);--bg1:var(--dsw-alias-bg-layer-1);--cf:var(--dsw-alias-card-fill);--cfh:var(--dsw-alias-card-fill-hover);--hv:var(--dsw-alias-interactive-bg-hover);--pr:var(--dsw-alias-state-business-primary);--ok:color-mix(in srgb,var(--dsw-alias-state-success-primary) 62%,var(--dsw-alias-label-primary));--wn:var(--dsw-alias-state-warn-primary);--er:var(--dsw-alias-state-error-primary);--rx:var(--dsw-radius-xs,4px);--rs:var(--dsw-radius-sm,8px);--rm:var(--dsw-radius-md,12px);--rl:var(--dsw-radius-lg,16px);--rg:var(--dsw-focus-ring-color,var(--pr));font-family:var(--dsw-font-family)}
.cos-ha{display:inline-flex;align-items:center;gap:4px;flex:none}
.cos-ht{gap:6px;padding-inline:8px;color:var(--c2);font-weight:500}
.cos-hc{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;corner-shape:round;background:var(--hv);color:var(--c2);font-size:11px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}
.cos-hc.is-w{background:color-mix(in srgb,var(--wn) 16%,transparent);color:var(--wn)}
.cos-hn{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:128px;color:var(--c1)}
.cos-hp{font-size:11.5px;color:var(--c3)}
.cos-triage-btn{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border:.5px solid color-mix(in srgb,var(--wn) 42%,transparent);border-radius:999px;corner-shape:round;background:color-mix(in srgb,var(--wn) 10%,transparent);color:var(--wn);font:inherit;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;font-variant-numeric:tabular-nums;cursor:pointer;flex:none;transition:background-color 120ms ease,border-color 120ms ease}
.cos-triage-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}
.cos-triage-tx{white-space:nowrap}
.cos-bk{display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;height:28px;min-width:28px;max-width:196px;padding:0 9px 0 8px;border:0;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l4,var(--dsw-alias-border-l3));border-radius:var(--rs);background:transparent;color:var(--c2);font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer;flex:none;transition:background-color 120ms ease,color 120ms ease}
.cos-bk:disabled{opacity:.55;cursor:default}
.cos-bk:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-2px;background:var(--hv);color:var(--c1)}
.cos-bk-ic{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--c3)}
.cos-bk-tx{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--c1)}
.cos-ch-lk{display:inline-flex;align-items:center;gap:3px;height:22px;padding:0 6px;border:0;border-radius:var(--rx);background:transparent;color:var(--pr);font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none;transition:background-color 120ms ease}
.cos-ch-tb{gap:4px;height:22px;padding-inline:6px;font-size:11.5px;color:var(--c3)}
.cos-cn-tx,.cos-cn-mv,.cos-rc-t,.cos-rc-st,.cos-ac-il,.cos-ac-id{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button.cos-rc-hd{border:0;background:transparent;cursor:pointer;font-family:inherit;min-height:28px}
button.cos-rc-hd:focus-visible{outline:2px solid var(--rg);outline-offset:-2px}
.cos-ac-stop{font-size:12px;line-height:1.5;color:var(--c2)}
.cos-ac-stop label{display:flex;align-items:center;gap:6px;min-height:28px;color:var(--c1)}
.cos-ac{container-type:inline-size;display:flex;flex-direction:column;min-width:0;max-width:100%;overflow:hidden;color:var(--c1);border-radius:var(--rm)}
.cos-ac:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:1px}
.cos-ac-hd{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 20px;border-bottom:.5px solid var(--b1);font-size:12px;line-height:1.5;color:var(--c2)}
.cos-ac-hl,.cos-ac-hr{display:inline-flex;align-items:center;gap:8px;min-width:0}
.cos-ac-hl{font-weight:500;color:var(--c1)}
.cos-ac-dk{color:var(--c3);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:160px}
.cos-ac-bg{flex:none;color:var(--c3);font-variant-numeric:tabular-nums}
.cos-ac-b{padding:14px 20px 18px}
.cos-ac-sel{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding:6px 4px;border-top:.5px solid var(--b1)}
.cos-ac-sel-c{font-size:12px;line-height:18px;color:var(--c3);font-variant-numeric:tabular-nums;white-space:nowrap}
.cos-ac-sel-a{display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap}
.cos-ac-ls{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;border-top:.5px solid var(--b1)}
.cos-ac-ls.has-sel{margin-top:0}
.cos-ac-it{display:flex;flex-direction:column;min-width:0;padding:9px 6px;border-bottom:.5px solid var(--b1);box-sizing:border-box;transition:background-color 120ms ease}
.cos-ac-it.is-risk{background:color-mix(in srgb,var(--wn) 6%,transparent);box-shadow:inset 2.5px 0 0 var(--wn);padding-inline:11px 6px;border-radius:var(--rs)}
.cos-ac-it.is-ok{background:color-mix(in srgb,var(--ok) 6%,transparent);padding-inline:8px;border-radius:var(--rs)}
.cos-ac-it.is-run{background:color-mix(in srgb,var(--pr) 6%,transparent);padding-inline:8px;border-radius:var(--rs)}
.cos-ac-it.is-e{background:color-mix(in srgb,var(--er) 7%,transparent);padding-inline:8px;border-radius:var(--rs)}
.cos-ac-it.is-sup .cos-ac-im{opacity:.56}
.cos-ac-row{display:flex;align-items:flex-start;justify-content:space-between;gap:6px 10px;min-width:0;min-height:24px;flex-wrap:wrap}
.cos-ac-cb{flex:none;gap:0;margin-top:2px}
.cos-ac-cb>span:last-child{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.cos-ac-rg{display:inline-flex;align-items:center;flex:none;margin-top:2px}
.cos-ac-rd{position:relative;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:16px;height:16px;padding:0;border:1.5px solid var(--b3);border-radius:999px;corner-shape:round;background:var(--bg1);cursor:pointer;flex:none;transition:border-color 120ms ease,background-color 120ms ease}
.cos-ac-rd.is-on{border-color:var(--pr);background:var(--pr)}
.cos-ac-rdd{width:6px;height:6px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-label-on-color);opacity:0;transform:scale(.5);transition:opacity 120ms ease,transform 120ms ease}
.cos-ac-rd.is-on .cos-ac-rdd{opacity:1;transform:scale(1)}
.cos-ac-rd:disabled{opacity:.5;cursor:default}
.cos-ac-rd:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:2px}
.cos-ac-run{display:inline-flex;align-items:center;gap:6px;flex:none;font-variant-numeric:tabular-nums}
.cos-ac-rt,.cos-ac-rs{font-size:12px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--c2)}
.cos-ac-q,.cos-ac-sup{font-size:11.5px;line-height:16px;color:var(--c3);white-space:nowrap}
.cos-ac-sk{display:flex;align-items:center;gap:8px;margin-top:10px;padding:10px 4px;border-top:.5px solid var(--b1)}
.cos-ac-skb{display:inline-block;height:12px;border-radius:var(--rx);background:var(--dsw-alias-bg-skeleton)}
.cos-ac-ss{display:flex;flex-direction:column;gap:4px}
.cos-ac-st-t{font-size:16px;line-height:1.5;font-weight:500;color:var(--c1)}
.cos-ac-st-b{margin:0;font-size:13px;line-height:1.7;color:var(--c2)}
.cos-ac-im{display:flex;align-items:flex-start;gap:10px;flex:1 1 220px;min-width:0;max-width:100%}
.cos-ac-ia{margin-inline-start:auto;flex-wrap:wrap;max-width:100%}
.cos-ac-badges{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;min-width:0;max-width:100%;margin-top:3px}
.cos-ac-op{flex:0 1 auto;max-width:100%;min-width:0}
.cos-ac-op[data-tone="success"]{color:var(--ok)}
.cos-ac-opt{display:inline-block;max-width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-ac-ic{display:flex;flex-direction:column;gap:2px;flex:1 1 0;min-width:0;max-width:100%}
.cos-ac-top{display:flex;align-items:center;flex-wrap:wrap;gap:2px 6px;min-width:0}
.cos-ac .cos-ac-il,.cos-ac .cos-ac-id,.cos-ac .cos-ac-dk{white-space:normal;overflow-wrap:anywhere}
.cos-ac-number{display:inline-flex;align-items:center;height:19px;padding:0 6px;border:.5px solid var(--b2);border-radius:999px;corner-shape:round;background:var(--bg1);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:1;color:var(--c2);user-select:text;max-width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.cos-ac-review{display:flex;flex-wrap:wrap;align-items:center;gap:4px;color:var(--er);font-size:12px}
.cos-ac-hr,.cos-ac-hd,.cos-ac-acts{flex-wrap:wrap}
.cos-ac-il{flex:0 1 auto;font-size:13.5px;line-height:20px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--c1)}
.cos-ac-sub{display:flex;align-items:baseline;gap:5px;min-width:0;font-size:12px;line-height:17px;color:var(--c2)}
.cos-ac-sub-k{flex:none;font-size:11.5px;color:var(--c3)}
.cos-ac-sub-id{flex:none;font-size:11.5px;font-weight:500;color:var(--c2);font-variant-numeric:tabular-nums;user-select:text}
.cos-ac-sub-t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--c2)}
.cos-ac-rec{flex:none}
.cos-ac-grp{flex:none;min-width:0;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;line-height:17px;color:var(--c3);padding:0 6px;border-radius:999px;corner-shape:round;background:var(--bg1);border:.5px solid var(--b1)}
.cos-ac-tm{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;margin-top:2px}
.cos-ac-tb{display:inline-flex;align-items:center;padding:0 6px;height:18px;border-radius:999px;corner-shape:round;border:.5px solid var(--b2);background:var(--cf);color:var(--c2);font-size:11px;font-weight:500;line-height:1;white-space:nowrap;flex:none}
.cos-ac-tb.is-fast{border-color:color-mix(in srgb,var(--pr) 36%,transparent);background:color-mix(in srgb,var(--pr) 10%,transparent);color:var(--pr)}
.cos-ac-tg{display:inline-flex;align-items:center;gap:1px;padding:1px;height:20px;border-radius:999px;corner-shape:round;border:.5px solid var(--b2);background:var(--bg1);color:var(--c3);font-size:11px;font-weight:500;line-height:1;cursor:pointer;flex:none;transition:border-color 120ms ease,background-color 120ms ease}
.cos-ac-tgo{display:inline-flex;align-items:center;padding:0 6px;height:16px;border-radius:999px;corner-shape:round;white-space:nowrap;transition:background-color 120ms ease,color 120ms ease}
.cos-ac-tgo.is-on{background:var(--cf);color:var(--c1);box-shadow:0 0 0 .5px var(--b1)}
.cos-ac-tg.is-fast .cos-ac-tgo.is-on{background:color-mix(in srgb,var(--pr) 14%,transparent);color:var(--pr);box-shadow:none}
.cos-ac-md{font-size:11.5px;line-height:16px;color:var(--c2);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:min(260px,100%)}
.cos-ac-id{font-size:11.5px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--c3)}
.cos-ac-ie{font-size:11.5px;line-height:16px;color:var(--er);overflow-wrap:anywhere}
.cos-ac-ia{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.cos-ac-eb{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--rx);background:transparent;color:var(--c3);cursor:pointer;flex:none;transition:background-color 120ms ease,color 120ms ease}
.cos-ac-ec{display:inline-flex;align-items:center;justify-content:center;transition:transform 140ms ease}
.cos-ac-eb[aria-expanded="true"] .cos-ac-ec{transform:rotate(90deg)}
.cos-ac-exp{display:flex;flex-direction:column;gap:8px;margin:8px 0 2px 4px;padding:8px 10px;border-left:1.5px solid var(--b3);border-radius:0 var(--rs) var(--rs) 0;background:var(--bg1);min-width:0}
.cos-ac-kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px;margin:0;align-items:baseline}
.cos-ac-k{font-size:11.5px;line-height:18px;font-weight:500;color:var(--c3);white-space:nowrap}
.cos-ac-v{margin:0;display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;font-size:12px;line-height:18px;color:var(--c1);min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.cos-ac-v.is-m{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px}
.cos-ac-vsub{font-size:11.5px;color:var(--c3);overflow-wrap:anywhere}
.cos-ac-vsub.is-m{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px}
.cos-ac-exp-lk{display:inline-flex;align-items:center;gap:3px;padding:0;border:0;background:transparent;color:var(--pr);font:inherit;font-weight:500;cursor:pointer;text-align:left;max-width:100%;overflow-wrap:anywhere}
.cos-ac-blk{display:flex;flex-direction:column;gap:4px;min-width:0}
.cos-ac-blkl{font-size:11px;line-height:16px;font-weight:500;color:var(--c3)}
.cos-ac-pre{margin:0;padding:8px 10px;border:.5px solid var(--b1);border-radius:var(--rx);background:var(--cf);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:1.5;color:var(--c2);white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;overscroll-behavior:contain}
.cos-ac-st{margin:12px 0 0;font-size:12px;line-height:1.6;font-variant-numeric:tabular-nums;color:var(--c2)}
.cos-ac-err{margin:10px 0 0;font-size:12px;line-height:1.6;color:var(--er)}
.cos-ac-ft{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px;padding-top:12px;flex-wrap:wrap}
.cos-ac-sc{font-size:12px;line-height:1.5;color:var(--c3)}
.cos-ac-acts{display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap}
.cos-ch-lk:focus-visible,.cos-cn-row.is-lk:focus-visible,.cos-cn-wlk:focus-visible,.cos-rc-main:focus-visible,.cos-rc-ib:focus-visible,.cos-tv-vlk:focus-visible,.cos-ac-tg:focus-visible,.cos-ac-eb:focus-visible,.cos-ac-exp-lk:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}
@media (hover:hover){.cos-bk:hover:not(:disabled),.cos-ch-lk:hover,.cos-cn-row.is-lk:hover,.cos-rc-ib:hover,.cos-ac-eb:hover{background:var(--hv)}.cos-triage-btn:hover{background:color-mix(in srgb,var(--wn) 16%,transparent);border-color:color-mix(in srgb,var(--wn) 60%,transparent)}.cos-bk:hover:not(:disabled),.cos-bk:hover:not(:disabled) .cos-bk-ic,.cos-rc-ib:hover:not(:disabled),.cos-ac-eb:hover{color:var(--c1)}.cos-rc-row:hover{background:var(--cfh)}.cos-ac-it:hover{background:var(--hv)}.cos-ac-it.is-risk:hover{background:color-mix(in srgb,var(--wn) 10%,transparent)}.cos-ac-tg:hover,.cos-ac-rd:hover:not(:disabled){border-color:var(--pr)}.cos-cn-wlk:hover,.cos-tv-vlk:hover,.cos-ac-exp-lk:hover{text-decoration:underline}.cos-ac-exp-ft{display:flex;justify-content:flex-end;margin-top:6px}}
@media (pointer:coarse){.cos-ac-eb{width:32px;height:32px}.cos-ac-rd::after{content:"";position:absolute;inset:-8px}}
@container (max-width:460px){.cos-bk:not(.is-tray){padding:0 7px;box-shadow:none}.cos-bk:not(.is-tray) .cos-bk-tx{display:none}.cos-ac-hd{padding:8px 12px}.cos-ac-b{padding:10px 12px 14px}.cos-ac-sel{flex-wrap:wrap}.cos-ac-it{padding:8px 4px}.cos-ac-it.is-risk{padding-inline:10px 6px}.cos-ac-row>.cos-ac-im{flex:1 1 100%}.cos-ac-ia{width:100%;justify-content:flex-end;margin-top:2px;padding-left:26px;box-sizing:border-box}.cos-ac-kv{grid-template-columns:minmax(0,1fr);gap:2px}}
@media (min-width:640px){.cos-mv-trail{display:none}}
@media (max-width:639px){.cos-mv-trail{display:inline-flex;align-items:center;gap:4px;max-width:100%}.cos-ha.has-tray,.cos-bk.has-tray{display:none}.cos-ha.is-tray .cos-hi,.cos-ha.is-tray .cos-triage-btn{display:none}.cos-ha.is-tray .cos-ht{height:26px;padding-inline:8px;border-radius:999px;background:var(--hv);font-size:12px}.cos-bk.is-tray{height:26px;padding:0 9px 0 7px;border-radius:999px;background:var(--hv);box-shadow:none;font-size:12px}.cos-bk.is-tray .cos-bk-tx{display:inline;max-width:116px}.cos-bk:not(.is-tray){padding:0 7px;box-shadow:none}.cos-bk:not(.is-tray) .cos-bk-tx{display:none}.cos-ha:not(.is-tray) .cos-hn{display:none}.cos-cn-act{display:none}.cos-hi{display:none}.cos-hn{max-width:92px}.cos-triage-btn{padding:0 7px;font-size:11.5px}.cos-ac-hd{padding:8px 12px}.cos-ac-b{padding:10px 12px 14px}.cos-ac-sel{flex-wrap:wrap}.cos-ac-row{flex-wrap:wrap}.cos-ac-row>.cos-ac-im{flex:1 1 100%}.cos-ac-ia{width:100%;justify-content:flex-end;margin-top:2px;padding-left:26px;box-sizing:border-box}.cos-ac-ft{gap:8px;margin-top:10px;padding-top:10px}.cos-ac-kv{grid-template-columns:minmax(0,1fr);gap:2px}}
@media (prefers-reduced-motion:reduce){.cos-bk,.cos-ch-lk,.cos-cn-row,.cos-rc-row,.cos-rc-ib,.cos-ac-it,.cos-ac-tg,.cos-ac-tgo,.cos-ac-rd,.cos-ac-rdd,.cos-ac-eb,.cos-ac-ec{transition:none}}
.cos-ny-g,.cos-ny-dlg{--c1:var(--dsw-alias-label-primary);--c2:var(--dsw-alias-label-secondary);--c3:var(--dsw-alias-label-tertiary);--cc:var(--dsw-alias-label-caption);--b1:var(--dsw-alias-border-l1);--b2:var(--dsw-alias-border-l2);--b3:var(--dsw-alias-border-l3);--bg0:var(--dsw-alias-bg-base);--bg1:var(--dsw-alias-bg-layer-1);--bg2:var(--dsw-alias-bg-layer-2);--cf:var(--dsw-alias-card-fill);--cfh:var(--dsw-alias-card-fill-hover);--hv:var(--dsw-alias-interactive-bg-hover);--pr:var(--dsw-alias-state-business-primary);--ok:color-mix(in srgb,var(--dsw-alias-state-success-primary) 62%,var(--dsw-alias-label-primary));--wn:var(--dsw-alias-state-warn-primary);--er:var(--dsw-alias-state-error-primary);--fg:var(--dsw-alias-label-on-color);--rx:var(--dsw-radius-xs,4px);--rs:var(--dsw-radius-sm,8px);--rm:var(--dsw-radius-md,12px);--rl:var(--dsw-radius-lg,16px);--rg:var(--dsw-focus-ring-color,var(--pr));font-family:var(--dsw-font-family)}
.cos-ny-g,.cos-ny-ls,.cos-ny-c,.cos-ny-dlg-bd,.cos-ny-md,.cos-ny-opt-sec,.cos-ny-opt-ls,.cos-ny-opt-b,.cos-ny-note{min-width:0}
.cos-ny-g{display:flex;flex-direction:column;gap:6px}
.cos-ny-ls{display:flex;flex-direction:column;gap:6px}
.cos-ny-c{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--cf);overflow:hidden;cursor:pointer;transition:background-color 120ms ease,border-color 120ms ease}
.cos-ny-c.is-grant_request{border-color:color-mix(in srgb,var(--wn) 45%,var(--b2))}
.cos-ny-c.is-sn{opacity:.72}
.cos-ny-c:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}
.cos-ny-top{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.cos-ny-tags{display:flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap}
.cos-ny-snb{font-size:11px;color:var(--c3);white-space:nowrap}
.cos-ny-mw{flex:none;display:inline-flex;align-items:center}
.cos-ny-more{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--rx);background:transparent;color:var(--c3);font:inherit;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}
.cos-ny-more:disabled{opacity:.45;cursor:default}
.cos-ny-more:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}
.cos-ny-t{min-width:0;font-size:12.5px;font-weight:600;line-height:1.35;color:var(--c1);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cos-ny-ex{min-width:0;font-size:12px;line-height:1.4;color:var(--c2);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cos-ny-ft{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:2px;padding-top:5px;border-top:.5px solid var(--b1)}
.cos-ny-fm{font-size:11px;color:var(--c3);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-ny-cta{display:inline-flex;align-items:center;gap:2px;font-size:12px;font-weight:500;color:var(--pr);white-space:nowrap;flex:none}
.cos-ny-snt{margin-left:auto;border:0;background:transparent;color:var(--c3);font:inherit;font-size:11px;cursor:pointer}
.cos-ny-dlg{width:min(720px,100%);max-height:100%}
.cos-ny-dlg-ct{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.cos-ny-dlg-bd{display:flex;flex-direction:column;gap:14px;padding-bottom:4px}
.cos-ny-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.cos-ny-meta-l,.cos-ny-meta-r{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.cos-ny-mid{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;color:var(--c3)}
.cos-ny-ul{font-size:12.5px;line-height:1.5;color:var(--c1);padding:8px 10px;border:.5px solid color-mix(in srgb,var(--wn) 38%,var(--b2));border-radius:var(--rs);background:color-mix(in srgb,var(--wn) 10%,transparent);overflow-wrap:anywhere}
.cos-ny-md{font-size:13.5px;line-height:1.65;color:var(--c1);overflow-wrap:anywhere}
.cos-ny-md>div{max-width:100%}
.cos-ny-md table{width:max-content;min-width:100%;border-collapse:collapse;font-size:12.5px;line-height:1.5}
.cos-ny-md div:has(>table){max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;margin:8px 0;border:.5px solid var(--b2);border-radius:var(--rs)}
.cos-ny-md table :is(th,td){padding:6px 10px;border-bottom:.5px solid var(--b1);text-align:left;vertical-align:top}
.cos-ny-md table th{background:var(--bg1);font-weight:600;color:var(--c1);white-space:nowrap}
.cos-ny-md table tr:last-child td{border-bottom:0}
.cos-ny-md-fb{font-size:13px;line-height:1.6;color:var(--c1);white-space:pre-wrap;overflow-wrap:anywhere}
.cos-ny-opt-sec{display:flex;flex-direction:column;gap:8px}
.cos-ny-sec-t{font-size:12px;font-weight:600;color:var(--c2)}
.cos-ny-opt-ls{display:flex;flex-direction:column;gap:8px}
.cos-ny-opt{display:flex;align-items:flex-start;gap:10px;width:100%;box-sizing:border-box;height:auto;min-height:44px;padding:10px 12px;border:1px solid var(--b2);border-radius:var(--rs);background:var(--cf);color:var(--c1);font:inherit;text-align:left;white-space:normal;overflow-wrap:anywhere;cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease}
.cos-ny-opt:disabled{opacity:.55;cursor:default}
.cos-ny-opt.is-sel{border-color:var(--pr);background:color-mix(in srgb,var(--pr) 8%,var(--cf))}
.cos-ny-opt:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}
.cos-ny-rad{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;margin-top:2px;border:1.5px solid var(--b3);border-radius:999px;corner-shape:round;background:transparent;color:var(--fg);transition:border-color 120ms ease,background-color 120ms ease}
.cos-ny-rad.is-sel{border-color:var(--pr);background:var(--pr)}
.cos-ny-opt-b{display:flex;flex-direction:column;gap:4px;flex:1 1 auto}
.cos-ny-opt-hd{display:flex;align-items:flex-start;flex-wrap:wrap;gap:6px;min-width:0}
.cos-ny-opt-lbl{font-size:13px;font-weight:600;line-height:1.45;color:var(--c1);overflow-wrap:anywhere}
.cos-ny-rec{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;corner-shape:round;background:color-mix(in srgb,var(--pr) 14%,transparent);color:var(--pr);font-size:11px;font-weight:600;line-height:1;white-space:nowrap;flex:none;margin-top:1px}
.cos-ny-opt-ds{font-size:12px;line-height:1.5;color:var(--c2);overflow-wrap:anywhere}
.cos-ny-note{display:flex;flex-direction:column;gap:6px}
.cos-ny-ta{width:100%;box-sizing:border-box;min-height:60px;padding:8px 10px;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--bg1);color:var(--c1);font:inherit;font-size:12.5px;line-height:1.5;resize:vertical}
.cos-ny-ta:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px;border-color:var(--pr)}
.cos-ny-dlg-ft{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;width:100%}
.cos-ny-dlg-fl,.cos-ny-dlg-fr{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.cos-ny-dlg-fr{margin-left:auto}
@media (hover:hover){.cos-ny-c:hover{background:var(--cfh);border-color:var(--b3)}.cos-ny-more:hover:not(:disabled){background:var(--hv);color:var(--c1)}.cos-ny-opt:hover:not(:disabled){border-color:var(--b3);background:var(--cfh)}.cos-ny-opt.is-sel:hover:not(:disabled){border-color:var(--pr);background:color-mix(in srgb,var(--pr) 10%,var(--cf))}}
@media (max-width:640px){.cos-ny-root{align-items:flex-end;padding:max(24px,var(--dsh-frame-overlay-top,24px)) 0 0}.cos-ny-dlg{width:100%;max-height:88dvh;border-radius:var(--rl) var(--rl) 0 0}.cos-ny-dlg-ft{padding-bottom:env(safe-area-inset-bottom,0px)}}
@media (pointer:coarse){.cos-ny-ta{font-size:16px}.cos-ny-more{min-width:32px;min-height:32px}}
@media (prefers-reduced-motion:reduce){.cos-ny-c,.cos-ny-more,.cos-ny-opt,.cos-ny-rad{transition:none}}
.cos-spm{font:var(--dsw-font-xxs-12);color:var(--c3);white-space:nowrap;font-variant-numeric:tabular-nums}
.cos-spm.is-w{color:var(--wn);font-weight:500}
.cos-rd,.cos-sg,.cos-sl,.cos-fm{display:flex;flex-direction:column;min-width:0}
.cos-rd{gap:6px}
.cos-sh{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;padding:4px 6px 2px;font:var(--dsw-font-xxs-12);font-weight:500;color:var(--c3)}
.cos-sh>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-sc{font-variant-numeric:tabular-nums}
.cos-sw{background:color-mix(in srgb,var(--wn) 7%,transparent)}
.cos-sm{color:var(--c2)}
.cos-se{padding:4px 6px;font:var(--dsw-font-xxs-12);color:var(--c3)}
.cos-sf{padding-top:4px;border-top:.5px solid var(--b2)}
.cos-rb{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:var(--rx);background:transparent;color:var(--c3);cursor:pointer;flex:none}
.cos-rb:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}
.cos-ib{width:28px;min-width:28px;padding:0;color:var(--c2)}
.cos-fb{margin:0;line-height:1.6;color:var(--c2);white-space:pre-wrap}
.cos-srh{font-size:12px;line-height:17px;color:var(--c3)}
.cos-md-dlg{width:min(520px,100%);max-height:100%;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.cos-del-dlg{width:min(420px,100%)}
.cos-md-ct{flex:1 1 auto;min-height:0;overflow:hidden}
.cos-md-ct>:first-child{flex:none}
.cos-md-ct>:not(:first-child):last-child{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-block:2px}
.cos-md-ct+*{flex:none}
.cos-fm{gap:14px}
.cos-mf{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;width:100%}
.cos-mfr{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cos-db{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-on-color);--dsw-alias-label-primary-foreground:var(--dsw-alias-label-on-color)}
.cos-ac-pr-box{display:flex;flex-direction:column;gap:6px;margin-top:6px;padding:8px 10px;border:.5px solid color-mix(in srgb,var(--wn) 42%,var(--b2));border-radius:var(--rs);background:color-mix(in srgb,var(--wn) 7%,var(--bg1))}
.cos-ac-pr-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.cos-ac-pr-code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;color:var(--c1);padding:1px 6px;border-radius:var(--rx);background:var(--cf);border:.5px solid var(--b2);overflow-wrap:anywhere}
.cos-ac-pr-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.cos-ac-pr-hint{font-size:11.5px;line-height:1.45;color:var(--c2)}
.cos-ac-pr-merge-btn{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-on-color);--dsw-alias-label-primary-foreground:var(--dsw-alias-label-on-color)}
.cos-ny-pr-box{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--bg1)}
.cos-ny-pr-acts{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.cos-ny-pr-cfm{display:flex;flex-direction:column;gap:8px;padding:8px 10px;border:.5px solid color-mix(in srgb,var(--wn) 45%,var(--b2));border-radius:var(--rs);background:color-mix(in srgb,var(--wn) 6%,var(--cf))}
.cos-ev-strip{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;margin-top:4px}
.cos-ev-strip.is-row{padding:0 8px 6px 26px}
.cos-ev-pill{display:inline-flex;align-items:center;min-width:0;max-width:100%;padding:2px 8px;border:.5px solid var(--b2);border-radius:999px;corner-shape:round;background:var(--bg1);color:var(--c2);font:inherit;font-size:11px;line-height:16px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-ev-pill.is-ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 42%,transparent);color:var(--dsw-alias-state-success-primary)}
.cos-ev-pill.is-warn{border-color:color-mix(in srgb,var(--wn) 48%,transparent);color:var(--wn)}
.cos-ev-ths{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
.cos-ev-th{display:inline-flex;align-items:center;justify-content:center;width:36px;height:28px;padding:0;border:.5px solid var(--b2);border-radius:var(--dsw-radius-xs,4px);overflow:hidden;background:var(--bg1);cursor:pointer;flex:none}
.cos-ev-th img{width:100%;height:100%;object-fit:cover;display:block}
.cos-ev-th.is-broken{border-style:dashed;color:var(--c3)}
.cos-ev-th-fb{font-size:11px;font-weight:600}
.cos-ev-th-more{display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 6px;border:.5px solid var(--b2);border-radius:var(--dsw-radius-xs,4px);background:var(--bg1);color:var(--c2);font:inherit;font-size:11px;font-variant-numeric:tabular-nums;cursor:pointer}
.cos-ev-pill:focus-visible,.cos-ev-th:focus-visible,.cos-ev-th-more:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
@media (hover:hover){.cos-ev-pill:hover,.cos-ev-th-more:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--c1)}.cos-ev-th:hover{border-color:var(--dsw-alias-state-business-primary)}}
div.cos-rf-bar{cursor:default}
.cos-dk-bar{display:flex;align-items:center;gap:8px;min-height:30px;max-height:40px;padding:4px 10px;border:.5px solid var(--b2);border-radius:var(--rm,10px);background:var(--bg1);color:var(--c1);font-size:12px;line-height:18px;box-sizing:border-box;min-width:0;overflow:hidden}.cos-dk-bar-main{display:inline-flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;border:0;background:transparent;padding:0;color:inherit;font:inherit;text-align:left;cursor:pointer}.cos-dk-bar-ttl{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.cos-dk-bar-meta{flex:none;font-size:11.5px;color:var(--c3);font-variant-numeric:tabular-nums}.cos-dk-bar-track{flex:0 0 56px;height:4px;border-radius:999px;background:var(--b2);overflow:hidden}.cos-dk-bar-fill{height:100%;background:var(--pr);border-radius:999px;transition:width 180ms ease}.cos-di-irrev{font-weight:600}.cos-di-warn{margin-top:4px;padding:4px 7px;border-radius:var(--rx,6px);border:.5px solid color-mix(in srgb,var(--er) 38%,transparent);background:color-mix(in srgb,var(--er) 7%,transparent);color:var(--er);font-size:11.5px;line-height:16px}.cos-rd-more{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:6px 8px;border:.5px solid var(--b2);border-radius:var(--rs,8px);background:transparent;color:var(--c2);font:inherit;font-size:12px;line-height:18px;cursor:pointer;text-align:left}.cos-rd-more:hover{background:var(--hv);color:var(--c1)}`,
      },
    },
  }),
})
