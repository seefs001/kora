window.__ModuleLoader__.load({
  id: 'dsh-chief-of-staff',
  chunk: 'client.chains.js',
  factory(require) {
    const React = require('react')
    const {
      Button,
      StateDot,
      Tag,
      IconChevronDownOutlineRegular,
      IconChevronRightOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement

    const RAW_TASK_UID_RE = /^tsk_[A-Za-z0-9_-]+$/i
    const RAW_CHAIN_UID_RE = /^chn_[A-Za-z0-9_-]+$/i
    const AUDIT_REASON_RE = /^(?:Owner\s+(?:explicitly|approved|authorized|re-confirmed)|User\s+(?:explicitly|approved|authorized)|Auto-|Chain\s+)/i
    const LIFECYCLE_SET = new Set(['active', 'paused', 'halted', 'ended', 'archived'])

    const isRawTaskUid = s => typeof s === 'string' && RAW_TASK_UID_RE.test(s.trim())
    const isRawChainUid = s => typeof s === 'string' && RAW_CHAIN_UID_RE.test(s.trim())
    const isAuditReason = s => typeof s === 'string' && AUDIT_REASON_RE.test(s.trim())
    const containsRawUid = s => typeof s === 'string' && (/\btsk_[A-Za-z0-9_-]+\b/i.test(s) || /\bchn_[A-Za-z0-9_-]+\b/i.test(s))

    function cleanText(raw, maxLen = 96) {
      const flat = String(raw ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
      if (!flat) return ''
      return flat.length <= maxLen ? flat : `${flat.slice(0, Math.max(1, maxLen - 1)).trim()}…`
    }

    function cleanStepIdent(st, fallbackIdx = 0) {
      const id = typeof st?.identifier === 'string' ? st.identifier.trim() : ''
      if (id && !isRawTaskUid(id) && !isRawChainUid(id)) return id
      const tid = typeof st?.taskId === 'string' ? st.taskId.trim() : ''
      if (tid && !isRawTaskUid(tid) && !isRawChainUid(tid)) return tid
      const idx = Number.isInteger(st?.index) && st.index > 0 ? st.index : fallbackIdx + 1
      return `#${idx}`
    }

    function cleanStepTitle(st, fallbackIdx = 0) {
      const short = typeof st?.shortTitle === 'string' ? cleanText(st.shortTitle, 52) : ''
      if (short && !isRawTaskUid(short) && !isRawChainUid(short)) return short
      const full = typeof st?.title === 'string' ? cleanText(st.title, 72) : ''
      if (full && !isRawTaskUid(full) && !isRawChainUid(full)) {
        return full.replace(/^\[[^\]]+\]\s*/, '').trim() || full
      }
      return cleanStepIdent(st, fallbackIdx)
    }

    function resolveChainTitle(ch, tr, tf) {
      if (!ch || typeof ch !== 'object') return ''
      const explicit = typeof ch.title === 'string' ? cleanText(ch.title, 80) : ''
      if (explicit && !isRawChainUid(explicit) && !isRawTaskUid(explicit) && !isAuditReason(explicit)) {
        return explicit
      }
      const steps = Array.isArray(ch.steps) ? ch.steps : []
      const cleanIdents = steps
        .map((s, idx) => cleanStepIdent(s, idx))
        .filter(id => id && !id.startsWith('#'))
      if (cleanIdents.length >= 2) return `${cleanIdents[0]} – ${cleanIdents[cleanIdents.length - 1]}`
      if (cleanIdents.length === 1) {
        const stTitle = cleanStepTitle(steps[0], 0)
        return stTitle && stTitle !== cleanIdents[0] ? `${cleanIdents[0]} ${stTitle}` : cleanIdents[0]
      }
      const reason = typeof ch.grantReason === 'string' ? cleanText(ch.grantReason, 80) : ''
      if (reason && reason.length <= 48 && !isAuditReason(reason) && !containsRawUid(reason)) {
        return reason
      }
      const total = Number(ch.totalSteps) || steps.length
      if (typeof tf === 'function' && typeof tr === 'function') {
        const fb = tf(tr, 'chFallbackTitle', { n: total })
        if (fb && fb !== 'chFallbackTitle') return fb
      }
      return total > 0 ? `连续任务（${total} 步）` : '连续任务'
    }

    function formatChainStopReason(ch, tr, trLookup) {
      if (!ch || typeof ch !== 'object') return ''
      const rawCode = typeof ch.stopReason === 'string' ? ch.stopReason.trim() : ''
      const rawDetail = typeof ch.stopDetail === 'string' ? cleanText(ch.stopDetail, 140) : ''
      if (rawDetail && !isAuditReason(rawDetail) && !containsRawUid(rawDetail)) {
        return rawDetail
      }
      if (rawCode && typeof trLookup === 'function' && typeof tr === 'function') {
        const mapped = trLookup(tr, 'chRs_', rawCode)
        if (mapped) return mapped
      }
      if (rawCode && !/^[a-z0-9_]+$/i.test(rawCode) && !isAuditReason(rawCode) && !containsRawUid(rawCode)) {
        return cleanText(rawCode, 100)
      }
      if (typeof tr === 'function') {
        const fallback = tr('chRs_default')
        if (fallback && fallback !== 'chRs_default') return fallback
      }
      return '执行已中断'
    }

    function classifyChain(ch) {
      if (!ch || typeof ch !== 'object') return 'ended'
      if (typeof ch.lifecycle === 'string' && LIFECYCLE_SET.has(ch.lifecycle)) return ch.lifecycle
      const st = typeof ch.status === 'string' ? ch.status : ''
      const rp = typeof ch.runProgress === 'string' ? ch.runProgress : ''
      if (st === 'archived') return 'archived'
      if (st === 'completed' || st === 'superseded_done' || rp === 'done') return 'ended'
      if (st === 'active' || (!st && (rp === 'running' || rp === 'verifying' || rp === 'queued'))) return 'active'
      if (st === 'paused' || st === 'stopped_cancelled' || rp === 'cancelled') {
        return ch.controls?.canResume ? 'paused' : 'ended'
      }
      return ch.controls?.canResume ? 'halted' : 'ended'
    }

    function partitionChains(rawChains, surface = 'sidebar') {
      const list = Array.isArray(rawChains) ? rawChains : []
      const active = []
      const halted = []
      const paused = []
      const ended = []
      for (const ch of list) {
        if (!ch || typeof ch !== 'object') continue
        const lc = classifyChain(ch)
        if (lc === 'archived') continue
        if (lc === 'active') active.push(ch)
        else if (lc === 'halted') halted.push(ch)
        else if (lc === 'paused') paused.push(ch)
        else ended.push(ch)
      }
      const main = surface === 'page'
        ? [...active, ...halted, ...paused]
        : [...active, ...halted]
      const collapsedEnded = surface === 'page'
        ? ended
        : [...ended, ...paused]
      return { active, halted, paused, ended, main, collapsedEnded }
    }

    function pickCurrentAndNextSteps(ch) {
      const steps = Array.isArray(ch?.steps) ? ch.steps : []
      if (steps.length === 0) return { currentStep: null, nextStep: null }
      let curIdx = -1
      if (ch.activeStepTaskId) {
        curIdx = steps.findIndex(s => s?.taskId === ch.activeStepTaskId)
      }
      if (curIdx < 0) {
        curIdx = steps.findIndex(s => s?.runProgress === 'running' || s?.runProgress === 'verifying' || s?.runProgress === 'waiting_owner')
      }
      if (curIdx < 0) {
        curIdx = steps.findIndex(s => s?.runProgress !== 'done' && s?.runProgress !== 'cancelled')
      }
      if (curIdx < 0) curIdx = steps.length - 1
      const currentStep = steps[curIdx] ?? null
      let nextStep = null
      for (let i = curIdx + 1; i < steps.length; i += 1) {
        const cand = steps[i]
        if (cand && cand.runProgress !== 'done' && cand.runProgress !== 'cancelled') {
          nextStep = cand
          break
        }
      }
      return { currentStep, nextStep }
    }

    function stepDotState(rp) {
      if (rp === 'running' || rp === 'verifying') return 'running'
      if (rp === 'done') return 'ready'
      if (rp === 'failed') return 'error'
      if (rp === 'waiting_owner') return 'warning'
      return 'idle'
    }

    function createChainViews(api) {
      const {
        t,
        tf,
        trLookup,
        stopChain = () => Promise.resolve(null),
        resumeChain = () => Promise.resolve(null),
        clearEndedChains = () => Promise.resolve(null),
      } = api

      const renderBtn = (props, label) => {
        if (typeof Button === 'function' || (Button && typeof Button === 'object')) {
          return h(Button, { size: 'sm', ...props }, label)
        }
        return h('button', { type: 'button', ...props }, label)
      }

      function StepTimeline({ steps, onOpenStep, tr }) {
        if (!Array.isArray(steps) || steps.length === 0) return null
        return h('div', { className: 'cos-ch-steps-list' }, steps.map((st, idx) => {
          const sRp = st.runProgress || 'queued'
          const ident = cleanStepIdent(st, idx)
          const title = cleanStepTitle(st, idx)
          const showTitle = title && title !== ident
          const statusLbl = trLookup(tr, 'chSt_', sRp) || sRp
          return h('button', {
            key: st.taskId || `${idx}`,
            type: 'button',
            className: `cos-ch-step-row is-${sRp}`,
            title: [ident, st.title && !isRawTaskUid(st.title) ? st.title : title, statusLbl].filter(Boolean).join(' · '),
            onClick: () => onOpenStep?.(st),
          },
          h(StateDot, { state: stepDotState(sRp), size: 7 }),
          h('span', { className: 'cos-ch-step-id' }, ident),
          showTitle ? h('span', { className: 'cos-ch-step-ttl' }, title) : null,
          h('span', { className: 'cos-ch-step-st' }, statusLbl))
        }))
      }

      function ActiveChainCard({ ch, deskId, busy, onOpenStep, tr }) {
        const [stepsOpen, setStepsOpen] = React.useState(false)
        const rp = ch.runProgress || 'running'
        const pct = Math.max(0, Math.min(100, Number(ch.progressPct) || 0))
        const steps = Array.isArray(ch.steps) ? ch.steps : []
        const title = resolveChainTitle(ch, tr, tf)
        const { currentStep, nextStep } = pickCurrentAndNextSteps(ch)
        const dotState = rp === 'waiting_owner' ? 'warning' : 'running'
        const total = Number(ch.totalSteps) || steps.length
        const done = Number(ch.completedSteps) || 0

        return h('div', {
          className: `cos-ch-card is-${rp}`,
          'data-chain-id': ch.chainId,
          'data-chain-lifecycle': 'active',
        },
        h('div', { className: 'cos-ch-head' },
          h(StateDot, { state: dotState, size: 8 }),
          h('span', { className: 'cos-ch-ttl', title }, title),
          h('span', { className: 'cos-ch-cnt' }, `${done}/${total}`),
          ch.controls?.canStop ? renderBtn({
            variant: 'outline',
            disabled: busy,
            'data-chain-action': 'stop_chain',
            onClick: () => void stopChain(deskId, ch.chainId),
          }, tr('chStop')) : null),
        h('div', {
          className: 'cos-ch-bar',
          role: 'progressbar',
          'aria-valuenow': pct,
          'aria-valuemin': 0,
          'aria-valuemax': 100,
        }, h('div', { className: `cos-ch-fill is-${rp}`, style: { width: `${pct}%` } })),
        !stepsOpen && (currentStep || nextStep) ? h('div', { className: 'cos-ch-preview' },
          currentStep ? h('button', {
            type: 'button',
            className: 'cos-ch-pv-row is-cur',
            onClick: () => onOpenStep?.(currentStep),
          },
          h('span', { className: 'cos-ch-pv-k' }, tr('chCurStep')),
          h('span', { className: 'cos-ch-pv-id' }, cleanStepIdent(currentStep, 0)),
          cleanStepTitle(currentStep, 0) !== cleanStepIdent(currentStep, 0)
            ? h('span', { className: 'cos-ch-pv-t' }, cleanStepTitle(currentStep, 0))
            : null) : null,
          nextStep ? h('button', {
            type: 'button',
            className: 'cos-ch-pv-row is-nxt',
            onClick: () => onOpenStep?.(nextStep),
          },
          h('span', { className: 'cos-ch-pv-k' }, tr('chNextStep')),
          h('span', { className: 'cos-ch-pv-id' }, cleanStepIdent(nextStep, 1)),
          cleanStepTitle(nextStep, 1) !== cleanStepIdent(nextStep, 1)
            ? h('span', { className: 'cos-ch-pv-t' }, cleanStepTitle(nextStep, 1))
            : null) : null) : null,
        stepsOpen ? h(StepTimeline, { steps, onOpenStep, tr }) : null,
        steps.length > 0 ? h('button', {
          type: 'button',
          className: 'cos-ch-toggle',
          'aria-expanded': stepsOpen,
          'data-chain-steps-toggle': ch.chainId,
          onClick: () => setStepsOpen(v => !v),
        },
        h(stepsOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { size: 12 }),
        h('span', null, stepsOpen ? tr('chStepsHide') : tf(tr, 'chStepsShow', { n: steps.length }))) : null)
      }

      function HaltedChainStrip({ ch, deskId, busy, onOpenStep, tr }) {
        const [open, setOpen] = React.useState(false)
        const rp = ch.runProgress || 'failed'
        const pct = Math.max(0, Math.min(100, Number(ch.progressPct) || 0))
        const steps = Array.isArray(ch.steps) ? ch.steps : []
        const title = resolveChainTitle(ch, tr, tf)
        const reasonText = formatChainStopReason(ch, tr, trLookup)
        const dotState = rp === 'failed' ? 'error' : 'warning'
        const total = Number(ch.totalSteps) || steps.length
        const done = Number(ch.completedSteps) || 0

        return h('div', {
          className: `cos-ch-alert is-${rp}${open ? ' is-open' : ''}`,
          'data-chain-id': ch.chainId,
          'data-chain-lifecycle': 'halted',
        },
        h('div', { className: 'cos-ch-alert-row' },
          h(StateDot, { state: dotState, size: 8 }),
          h('div', { className: 'cos-ch-alert-txt' },
            h('span', { className: 'cos-ch-ttl', title }, title),
            reasonText ? h('span', { className: 'cos-ch-alert-rs', title: reasonText }, reasonText) : null),
          renderBtn({
            variant: 'outline',
            'aria-expanded': open,
            'data-chain-action': 'toggle_reason',
            onClick: () => setOpen(v => !v),
          }, open ? tr('chWhyHide') : tr('chWhy'))),
        open ? h('div', { className: 'cos-ch-alert-body' },
          h('div', { className: 'cos-ch-alert-meta' },
            h('div', {
              className: 'cos-ch-bar',
              role: 'progressbar',
              'aria-valuenow': pct,
              'aria-valuemin': 0,
              'aria-valuemax': 100,
            }, h('div', { className: `cos-ch-fill is-${rp}`, style: { width: `${pct}%` } })),
            h('span', { className: 'cos-ch-cnt' }, `${done}/${total}`)),
          reasonText ? h('div', { className: 'cos-ch-note' }, reasonText) : null,
          h(StepTimeline, { steps, onOpenStep, tr }),
          h('div', { className: 'cos-ch-acts' },
            ch.controls?.canResume ? renderBtn({
              variant: 'outline',
              disabled: busy,
              'data-chain-action': 'resume_chain',
              onClick: () => void resumeChain(deskId, ch.chainId, ch.controls.resumeFromTaskId),
            }, tr('chResume')) : null,
            renderBtn({
              variant: 'ghost',
              disabled: busy,
              'data-chain-action': 'archive_chain',
              onClick: () => void clearEndedChains(deskId, [ch.chainId]),
            }, tr('chArchive')))) : null)
      }

      function PausedChainCard({ ch, deskId, busy, onOpenStep, tr }) {
        const [stepsOpen, setStepsOpen] = React.useState(false)
        const rp = ch.runProgress || 'cancelled'
        const pct = Math.max(0, Math.min(100, Number(ch.progressPct) || 0))
        const steps = Array.isArray(ch.steps) ? ch.steps : []
        const title = resolveChainTitle(ch, tr, tf)
        const total = Number(ch.totalSteps) || steps.length
        const done = Number(ch.completedSteps) || 0

        return h('div', {
          className: `cos-ch-card is-${rp}`,
          'data-chain-id': ch.chainId,
          'data-chain-lifecycle': 'paused',
        },
        h('div', { className: 'cos-ch-head' },
          h(StateDot, { state: 'idle', size: 8 }),
          h('span', { className: 'cos-ch-ttl', title }, title),
          Tag ? h(Tag, { tone: 'neutral' }, trLookup(tr, 'chSt_', rp) || rp) : null,
          h('span', { className: 'cos-ch-cnt' }, `${done}/${total}`),
          ch.controls?.canResume ? renderBtn({
            variant: 'outline',
            disabled: busy,
            'data-chain-action': 'resume_chain',
            onClick: () => void resumeChain(deskId, ch.chainId, ch.controls.resumeFromTaskId),
          }, tr('chResume')) : null),
        h('div', {
          className: 'cos-ch-bar',
          role: 'progressbar',
          'aria-valuenow': pct,
          'aria-valuemin': 0,
          'aria-valuemax': 100,
        }, h('div', { className: `cos-ch-fill is-${rp}`, style: { width: `${pct}%` } })),
        stepsOpen ? h(StepTimeline, { steps, onOpenStep, tr }) : null,
        steps.length > 0 ? h('button', {
          type: 'button',
          className: 'cos-ch-toggle',
          'aria-expanded': stepsOpen,
          'data-chain-steps-toggle': ch.chainId,
          onClick: () => setStepsOpen(v => !v),
        },
        h(stepsOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { size: 12 }),
        h('span', null, stepsOpen ? tr('chStepsHide') : tf(tr, 'chStepsShow', { n: steps.length }))) : null)
      }

      function EndedChainRow({ ch, onOpenStep, tr }) {
        const [open, setOpen] = React.useState(false)
        const rp = ch.runProgress || 'done'
        const steps = Array.isArray(ch.steps) ? ch.steps : []
        const title = resolveChainTitle(ch, tr, tf)
        const total = Number(ch.totalSteps) || steps.length
        const done = Number(ch.completedSteps) || 0
        const dotState = rp === 'done' ? 'ready' : 'idle'
        const folded = Number(ch.foldedCount) || 0

        return h('div', {
          className: 'cos-ch-end-it',
          'data-chain-id': ch.chainId,
          'data-chain-lifecycle': 'ended',
        },
        h('button', {
          type: 'button',
          className: 'cos-ch-end-row',
          'aria-expanded': open,
          onClick: () => setOpen(v => !v),
        },
        h(StateDot, { state: dotState, size: 7 }),
        h('span', { className: 'cos-ch-end-ttl', title }, title),
        folded > 0 ? h('span', { className: 'cos-ch-end-fold' }, tf(tr, 'chFolded', { n: folded })) : null,
        h('span', { className: 'cos-ch-cnt' }, `${done}/${total}`),
        h('span', { className: 'cos-ch-end-st' }, trLookup(tr, 'chSt_', rp) || rp)),
        open ? h('div', { className: 'cos-ch-end-body' },
          h(StepTimeline, { steps, onOpenStep, tr })) : null)
      }

      function ChainList({
        deskId,
        chains = [],
        surface = 'sidebar',
        section = 'all',
        busy = false,
        onOpenStep,
        t: overrideT,
        maxMainVisible = 0,
        foldRow,
        sectionHeader = false,
      }) {
        const tr = overrideT ?? t
        const [mainExpanded, setMainExpanded] = React.useState(false)
        const [endedOpen, setEndedOpen] = React.useState(false)
        const { main: allMain, collapsedEnded: allEnded } = partitionChains(chains, surface)
        const main = section === 'ended' ? [] : allMain
        const collapsedEnded = section === 'main' ? [] : allEnded
        if (main.length === 0 && collapsedEnded.length === 0) return null

        const useLimit = maxMainVisible > 0 && !mainExpanded && main.length > maxMainVisible
        const visibleMain = useLimit ? main.slice(0, maxMainVisible) : main
        const hiddenMain = main.length - visibleMain.length

        const renderMainItem = ch => {
          const lc = classifyChain(ch)
          if (lc === 'active') {
            return h(ActiveChainCard, { key: ch.chainId, ch, deskId, busy, onOpenStep, tr })
          }
          if (lc === 'halted') {
            return h(HaltedChainStrip, { key: ch.chainId, ch, deskId, busy, onOpenStep, tr })
          }
          return h(PausedChainCard, { key: ch.chainId, ch, deskId, busy, onOpenStep, tr })
        }

        return h('div', {
          className: `cos-ch-wrap is-${surface}`,
          'data-cos-chains': deskId,
        },
        main.length > 0 ? h('div', { className: 'cos-ch-main' },
          sectionHeader ? h('div', { className: 'cos-sh' },
            h('span', null, tr('chSec')),
            h('span', { className: 'cos-sc' }, String(main.length))) : null,
          h('div', { className: 'cos-ch-ls' }, visibleMain.map(renderMainItem)),
          (hiddenMain > 0 || (maxMainVisible > 0 && mainExpanded && main.length > maxMainVisible))
            ? (typeof foldRow === 'function'
                ? foldRow(mainExpanded ? tr('sbCol') : tf(tr, 'chShowMore', { n: hiddenMain }), mainExpanded, () => setMainExpanded(v => !v), tr('chSec'))
                : h('button', {
                    type: 'button',
                    className: 'cos-ch-toggle',
                    'aria-expanded': mainExpanded,
                    onClick: () => setMainExpanded(v => !v),
                  }, mainExpanded ? tr('sbCol') : tf(tr, 'chShowMore', { n: hiddenMain })))
            : null) : null,
        collapsedEnded.length > 0 ? h('div', {
          className: 'cos-ch-ended',
          'data-cos-chains-ended': deskId,
        },
        h('div', { className: 'cos-ch-ended-hd' },
          h('button', {
            type: 'button',
            className: 'cos-ch-ended-tgl',
            'aria-expanded': endedOpen,
            'data-cos-chains-ended-toggle': deskId,
            onClick: () => setEndedOpen(v => !v),
          },
          h(endedOpen ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { size: 12 }),
          h('span', null, tf(tr, 'chEndedSec', { n: collapsedEnded.length }))),
          renderBtn({
            variant: 'ghost',
            disabled: busy,
            'data-chain-action': 'clear_ended',
            onClick: () => void clearEndedChains(deskId),
          }, tr('chClear'))),
        endedOpen ? h('div', { className: 'cos-ch-ended-ls' },
          collapsedEnded.map(ch => h(EndedChainRow, { key: ch.chainId, ch, onOpenStep, tr }))) : null) : null)
      }

      return {
        ChainList,
        resolveChainTitle,
        formatChainStopReason,
        classifyChain,
        partitionChains,
      }
    }

    return {
      createChainViews,
      resolveChainTitle,
      formatChainStopReason,
      classifyChain,
      partitionChains,
    }
  },
  meta: () => ({
    stylesheets: {
      'client.chains.css': {
        text: () => `.cos-ch-wrap{--c1:var(--dsw-alias-label-primary);--c2:var(--dsw-alias-label-secondary);--c3:var(--dsw-alias-label-tertiary);--b1:var(--dsw-alias-border-l1);--b2:var(--dsw-alias-border-l2);--b3:var(--dsw-alias-border-l3);--bg0:var(--dsw-alias-bg-base);--bg1:var(--dsw-alias-bg-layer-1);--cf:var(--dsw-alias-card-fill);--hv:var(--dsw-alias-interactive-bg-hover);--pr:var(--dsw-alias-state-business-primary);--ok:var(--dsw-alias-state-success-primary);--wn:var(--dsw-alias-state-warning-primary);--er:var(--dsw-alias-state-error-primary);--rg:var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));--rs:var(--dsw-radius-s,8px);--rx:var(--dsw-radius-xs,5px);display:flex;flex-direction:column;gap:8px;min-width:0}
.cos-ch-main{display:flex;flex-direction:column;gap:6px;min-width:0}
.cos-ch-ls{display:flex;flex-direction:column;gap:6px;min-width:0}
.cos-ch-wrap.is-sidebar .cos-ch-ls{padding:2px 4px}
.cos-ch-card{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--cf);min-width:0}
.cos-ch-wrap.is-page .cos-ch-card{padding:10px 12px;background:var(--bg0)}
.cos-ch-head{display:flex;align-items:center;gap:6px;min-width:0}
.cos-ch-ttl{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:500;color:var(--c1)}
.cos-ch-cnt{flex:none;font-size:11px;color:var(--c3);font-variant-numeric:tabular-nums}
.cos-ch-bar{flex:1 1 auto;height:4px;border-radius:999px;corner-shape:round;background:var(--b1);overflow:hidden}
.cos-ch-fill{height:100%;border-radius:999px;corner-shape:round;background:var(--pr);transition:width 180ms ease}
.cos-ch-fill.is-done{background:var(--ok)}
.cos-ch-fill.is-waiting_owner{background:var(--wn)}
.cos-ch-fill.is-failed{background:var(--er)}
.cos-ch-fill.is-cancelled{background:var(--c3)}
.cos-ch-preview{display:flex;flex-direction:column;gap:3px;min-width:0}
.cos-ch-pv-row{display:flex;align-items:center;gap:6px;width:100%;padding:2px 4px;border:0;border-radius:var(--rx);background:transparent;color:var(--c2);font:inherit;font-size:11.5px;line-height:17px;text-align:left;cursor:pointer;min-width:0;transition:background-color 120ms ease}
.cos-ch-pv-row.is-cur{color:var(--c1)}
.cos-ch-pv-row.is-nxt{color:var(--c3)}
.cos-ch-pv-k{flex:none;font-size:10.5px;color:var(--c3);min-width:34px}
.cos-ch-pv-id{flex:none;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--c2)}
.cos-ch-pv-t{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-ch-toggle{display:inline-flex;align-items:center;gap:4px;align-self:flex-start;padding:2px 4px;border:0;border-radius:var(--rx);background:transparent;color:var(--c3);font:inherit;font-size:11px;line-height:16px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}
.cos-ch-steps-list{display:flex;flex-direction:column;gap:2px;min-width:0;padding-top:2px}
.cos-ch-step-row{display:flex;align-items:center;gap:6px;width:100%;padding:3px 6px;border:0;border-radius:var(--rx);background:transparent;color:var(--c2);font:inherit;font-size:11.5px;line-height:17px;text-align:left;cursor:pointer;min-width:0;transition:background-color 120ms ease}
.cos-ch-step-row.is-running,.cos-ch-step-row.is-verifying{color:var(--c1);background:color-mix(in srgb,var(--pr) 6%,transparent)}
.cos-ch-step-row.is-failed{color:var(--er)}
.cos-ch-step-id{flex:none;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--c2)}
.cos-ch-step-ttl{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-ch-step-st{flex:none;font-size:10.5px;color:var(--c3)}
.cos-ch-alert{display:flex;flex-direction:column;gap:6px;padding:7px 9px;border:.5px solid color-mix(in srgb,var(--er) 34%,var(--b2));border-radius:var(--rs);background:color-mix(in srgb,var(--er) 5%,var(--cf));min-width:0}
.cos-ch-alert.is-waiting_owner{border-color:color-mix(in srgb,var(--wn) 38%,var(--b2));background:color-mix(in srgb,var(--wn) 6%,var(--cf))}
.cos-ch-alert-row{display:flex;align-items:center;gap:7px;min-width:0}
.cos-ch-alert-txt{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.cos-ch-alert-rs{font-size:11px;line-height:15px;color:var(--c2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-ch-alert-body{display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:.5px solid var(--b1)}
.cos-ch-alert-meta{display:flex;align-items:center;gap:8px;min-width:0}
.cos-ch-note{font-size:11.5px;line-height:1.45;color:var(--c2);overflow-wrap:anywhere}
.cos-ch-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.cos-ch-ended{display:flex;flex-direction:column;gap:4px;min-width:0}
.cos-ch-wrap.is-sidebar .cos-ch-ended{padding:2px 4px}
.cos-ch-ended-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.cos-ch-ended-tgl{display:inline-flex;align-items:center;gap:4px;min-width:0;padding:3px 4px;border:0;border-radius:var(--rx);background:transparent;color:var(--c3);font:inherit;font-size:11.5px;line-height:16px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}
.cos-ch-ended-ls{display:flex;flex-direction:column;gap:3px;min-width:0;padding-top:2px}
.cos-ch-end-it{display:flex;flex-direction:column;border:.5px solid var(--b1);border-radius:var(--rx);background:var(--bg1);min-width:0}
.cos-ch-end-row{display:flex;align-items:center;gap:6px;width:100%;padding:5px 8px;border:0;border-radius:var(--rx);background:transparent;color:var(--c2);font:inherit;font-size:11.5px;line-height:17px;text-align:left;cursor:pointer;min-width:0;transition:background-color 120ms ease}
.cos-ch-end-ttl{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--c2)}
.cos-ch-end-fold{flex:none;font-size:10.5px;color:var(--c3)}
.cos-ch-end-st{flex:none;font-size:10.5px;color:var(--c3)}
.cos-ch-end-body{padding:4px 6px 6px;border-top:.5px solid var(--b1)}
.cos-ch-pv-row:focus-visible,.cos-ch-toggle:focus-visible,.cos-ch-step-row:focus-visible,.cos-ch-ended-tgl:focus-visible,.cos-ch-end-row:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-1px}
@media (hover:hover){.cos-ch-pv-row:hover,.cos-ch-step-row:hover,.cos-ch-end-row:hover{background:var(--hv)}.cos-ch-toggle:hover,.cos-ch-ended-tgl:hover{background:var(--hv);color:var(--c1)}}
@media (prefers-reduced-motion:reduce){.cos-ch-fill,.cos-ch-pv-row,.cos-ch-toggle,.cos-ch-step-row,.cos-ch-ended-tgl,.cos-ch-end-row{transition:none}}`,
      },
    },
  }),
})
