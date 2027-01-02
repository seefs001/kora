window.__ModuleLoader__.load({
  id: 'dsh-chief-of-staff',
  chunk: 'client.decision-card.js',
  factory(require) {
    const React = require('react')
    const {
      Button, Checkbox, DisclosureRow, Menu, StateDot, Tag,
      IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconClockOutlineRegular,
      IconCopyOutlineRegular, IconRightUpOutlineRegular, IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement
    const EMPTY_ARR = Object.freeze([])
    const SAFE_EDITABLE_FIELDS = Object.freeze(['title', 'brief', 'message', 'workerTier'])
    const SAFE_EDITABLE_SET = new Set(SAFE_EDITABLE_FIELDS)
    const PR_WRITE_OPS = new Set(['pr_comment', 'pr_approve', 'pr_merge'])

    function buildInitialOptionDraft(opt) {
      const actions = Array.isArray(opt?.actions) ? opt.actions : EMPTY_ARR
      const selected = {}
      const overrides = {}
      for (const act of actions) {
        if (!act?.id) continue
        selected[act.id] = true
        overrides[act.id] = {
          title: typeof act.title === 'string' ? act.title : '',
          brief: typeof act.brief === 'string' ? act.brief : '',
          message: typeof act.message === 'string' ? act.message : '',
          workerTier: typeof act.workerTier === 'string' ? act.workerTier : '',
        }
      }
      return { selected, overrides, note: '' }
    }

    function allowedFieldsForOption(opt) {
      if (Array.isArray(opt?.editableFields) && opt.editableFields.length > 0) {
        return new Set(opt.editableFields.filter(f => SAFE_EDITABLE_SET.has(f)))
      }
      return SAFE_EDITABLE_SET
    }

    function tierDisplayLabel(tier, ct) {
      if (tier === 'fast') return ct('dcTierFast')
      if (tier === 'default') return ct('dcTierStandard')
      return ct('dcTierInherit')
    }

    function describeActionTitle(act, ct) {
      const opLbl = act?.op ? (ct(`acOp_${act.op}`) || '') : ''
      const name = act?.label || act?.title || act?.identifier || ''
      if (opLbl && name && opLbl !== name) return `${opLbl} · ${name}`
      return name || opLbl || ct('dcStepDone')
    }

    function buildOverridePayload(opt, draft) {
      const actions = Array.isArray(opt?.actions) ? opt.actions : EMPTY_ARR
      const allowed = allowedFieldsForOption(opt)
      const selectedActionIds = []
      const actionOverrides = {}
      for (const act of actions) {
        if (!act?.id) continue
        if (draft?.selected?.[act.id] !== false) {
          selectedActionIds.push(act.id)
          const cur = draft?.overrides?.[act.id]
          if (!cur) continue
          const patch = {}
          if (allowed.has('title')) {
            const origTitle = typeof act.title === 'string' ? act.title : ''
            const nextTitle = typeof cur.title === 'string' ? cur.title.trim() : ''
            if (nextTitle && nextTitle !== origTitle.trim()) patch.title = nextTitle
          }
          if (allowed.has('brief')) {
            const origBrief = typeof act.brief === 'string' ? act.brief : ''
            const nextBrief = typeof cur.brief === 'string' ? cur.brief.trim() : ''
            if (nextBrief && nextBrief !== origBrief.trim()) patch.brief = nextBrief
          }
          if (allowed.has('message')) {
            const origMsg = typeof act.message === 'string' ? act.message : ''
            const nextMsg = typeof cur.message === 'string' ? cur.message.trim() : ''
            if (nextMsg && nextMsg !== origMsg.trim()) patch.message = nextMsg
          }
          if (allowed.has('workerTier') && act.op === 'dispatch') {
            const origTier = typeof act.workerTier === 'string' ? act.workerTier : ''
            const nextTier = typeof cur.workerTier === 'string' ? cur.workerTier.trim() : ''
            if (nextTier && nextTier !== origTier) patch.workerTier = nextTier
          }
          if (Object.keys(patch).length > 0) actionOverrides[act.id] = patch
        }
      }
      return { selectedActionIds, actionOverrides }
    }

    function summarizeOverrides(overrides, ct, tf) {
      if (!overrides || typeof overrides !== 'object') return ''
      const labels = []
      const seen = new Set()
      for (const patch of Object.values(overrides)) {
        if (!patch || typeof patch !== 'object') continue
        if (patch.title && !seen.has('title')) { seen.add('title'); labels.push(ct('dcAdjTitle')) }
        if (patch.brief && !seen.has('brief')) { seen.add('brief'); labels.push(ct('dcAdjBrief')) }
        if (patch.message && !seen.has('message')) { seen.add('message'); labels.push(ct('dcAdjMsg')) }
        if (patch.workerTier) {
          const k = `tier:${patch.workerTier}`
          if (!seen.has(k)) {
            seen.add(k)
            labels.push(tf(ct, 'dcAdjTier', { tier: tierDisplayLabel(patch.workerTier, ct) }))
          }
        }
      }
      return labels.join(' · ')
    }

    function findNeedsYouItemInSnap(snap, deskId, itemId) {
      if (!snap || !itemId) return null
      const desks = Array.isArray(snap.desks) ? snap.desks : EMPTY_ARR
      const searchDesk = view => {
        const ny = view?.needsYou
        if (!ny) return null
        const active = Array.isArray(ny.active) ? ny.active : EMPTY_ARR
        const hitActive = active.find(it => it?.id === itemId)
        if (hitActive) return { item: hitActive, isSnoozed: hitActive.snoozed === true, deskId: view.desk?.id || deskId || '' }
        const snoozed = Array.isArray(ny.snoozed) ? ny.snoozed : EMPTY_ARR
        const hitSnoozed = snoozed.find(it => it?.id === itemId)
        if (hitSnoozed) return { item: hitSnoozed, isSnoozed: true, deskId: view.desk?.id || deskId || '' }
        const resolved = Array.isArray(ny.resolved) ? ny.resolved : EMPTY_ARR
        const hitResolved = resolved.find(it => it?.id === itemId)
        if (hitResolved) return { item: hitResolved, isSnoozed: false, deskId: view.desk?.id || deskId || '' }
        return null
      }
      if (deskId) {
        const target = desks.find(v => v?.desk?.id === deskId)
        if (target) {
          const found = searchDesk(target)
          if (found) return found
        }
      }
      for (const v of desks) {
        if (deskId && v?.desk?.id === deskId) continue
        const found = searchDesk(v)
        if (found) return found
      }
      return null
    }

    function createDecisionCardViews(api, shared) {
      const {
        t, tf, isFn, isComp, fetchJson, useLocaleRev, useSlice, getSnap,
        findViewBySession, syncAfterMutation, openSession, openArtifact, openBoardTask,
        openDeskPanel, toastOk, toastErr,
      } = api
      const { ct } = shared

      function CosDecisionCard({
        itemId,
        deskId: propDeskId = '',
        fallbackItem = null,
        sessionId = '',
        variant = 'default',
        renderOptionExtra = null,
        onResolved = null,
        onOpenInChat = null,
        onOpenRadar = null,
        t: stT,
      }) {
        useLocaleRev()
        const tr = stT ?? t
        const effectiveId = itemId || fallbackItem?.id || ''
        const liveEntry = useSlice(s => findNeedsYouItemInSnap(s, propDeskId, effectiveId))
        const [localItem, setLocalItem] = React.useState(null)
        const [busyKey, setBusyKey] = React.useState('')
        const [errorMsg, setErrorMsg] = React.useState('')
        const [customOpen, setCustomOpen] = React.useState(false)
        const [customDraft, setCustomDraft] = React.useState('')
        const [reportOpen, setReportOpen] = React.useState(false)
        const [editingOptId, setEditingOptId] = React.useState('')
        const [editDraft, setEditDraft] = React.useState(null)
        const [tierMenuKey, setTierMenuKey] = React.useState('')

        React.useEffect(() => {
          setEditingOptId('')
          setEditDraft(null)
          setTierMenuKey('')
          setCustomOpen(false)
          setCustomDraft('')
          setReportOpen(false)
          setErrorMsg('')
        }, [effectiveId])

        React.useEffect(() => {
          if (liveEntry?.item && localItem) {
            const liveTs = Number(liveEntry.item.updatedAt) || 0
            const localTs = Number(localItem.updatedAt) || 0
            if (liveEntry.item.status === localItem.status && liveTs >= localTs) {
              setLocalItem(null)
            }
          }
        }, [liveEntry?.item, localItem])

        const item = (localItem && (!liveEntry?.item || (Number(localItem.updatedAt) || 0) >= (Number(liveEntry.item.updatedAt) || 0)))
          ? localItem
          : (liveEntry?.item || fallbackItem)
        if (!item) return null

        const effectiveDeskId = liveEntry?.deskId
          || item.deskId
          || propDeskId
          || findViewBySession(getSnap(), sessionId, true)?.desk?.id
          || ''
        const isSnoozed = item.status === 'open' && (liveEntry ? liveEntry.isSnoozed : Boolean(item.snoozed || (item.snoozedUntil && item.snoozedUntil > Date.now())))
        const isOpen = item.status === 'open'
        const isBusy = Boolean(busyKey)
        const isCompact = variant === 'compact'
        const isModal = variant === 'modal'
        const options = Array.isArray(item.options) ? item.options : EMPTY_ARR
        const tradeoffs = Array.isArray(item.tradeoffs) ? item.tradeoffs : EMPTY_ARR
        const execResults = Array.isArray(item.executionResults) ? item.executionResults : EMPTY_ARR
        const res = item.resolution && typeof item.resolution === 'object' ? item.resolution : null
        const detailsRef = item.detailsRef && typeof item.detailsRef === 'object' ? item.detailsRef : null
        const refArtifactId = detailsRef?.artifactId || item.refs?.artifactId || ''
        const refTaskId = detailsRef?.taskId || item.refs?.taskId || ''
        const refIdentifier = detailsRef?.identifier || item.refs?.identifier || ''
        const refSessionId = detailsRef?.sessionId || item.refs?.sessionId || ''
        const refWorkerNotePath = detailsRef?.workerNotePath || ''
        const refUrl = detailsRef?.url || item.pr?.url || ''
        const hasReportRef = Boolean(refArtifactId || refTaskId || refIdentifier || refSessionId || refWorkerNotePath || refUrl)
        const isGrant = item.kind === 'grant_request' && item.grant
        const isPr = item.kind === 'pr_action' && item.pr

        const submitAction = async (key, body, okMsgKey) => {
          if (isBusy || !item.id) return
          setBusyKey(key)
          setErrorMsg('')
          try {
            const resp = await fetchJson('/chief-of-staff/needs-you', {
              method: 'POST',
              body: {
                deskId: effectiveDeskId || undefined,
                itemId: item.id,
                sourceKey: item.sourceKey || undefined,
                ...body,
              },
            })
            if (resp?.item) setLocalItem(resp.item)
            if (key === 'custom') {
              setCustomOpen(false)
              setCustomDraft('')
            }
            if (key.startsWith('opt:') || key.startsWith('edit:')) {
              setEditingOptId('')
              setEditDraft(null)
              setTierMenuKey('')
            }
            if (okMsgKey) toastOk?.(ct(okMsgKey))
            if (effectiveDeskId) void syncAfterMutation?.(effectiveDeskId)
            if (isFn(onResolved)) onResolved(resp?.item || item, body.action)
          } catch (err) {
            setErrorMsg(err?.message || ct('dcErr'))
          } finally {
            setBusyKey('')
          }
        }

        const copyNotePath = async pathStr => {
          if (!pathStr) return
          try {
            await globalThis.navigator?.clipboard?.writeText?.(pathStr)
            toastOk?.(ct('dcPathCopied'))
          } catch {}
        }

        const openOptionEditor = opt => {
          if (editingOptId === opt.id) {
            setEditingOptId('')
            setEditDraft(null)
            setTierMenuKey('')
            return
          }
          setCustomOpen(false)
          setErrorMsg('')
          setEditingOptId(opt.id)
          setEditDraft(buildInitialOptionDraft(opt))
          setTierMenuKey('')
        }

        const toggleActionChecked = (actId, nextChecked) => {
          setEditDraft(prev => {
            if (!prev) return prev
            return {
              ...prev,
              selected: { ...prev.selected, [actId]: Boolean(nextChecked) },
            }
          })
        }

        const updateActionOverride = (actId, field, value) => {
          setEditDraft(prev => {
            if (!prev) return prev
            const cur = prev.overrides?.[actId] || {}
            return {
              ...prev,
              overrides: {
                ...prev.overrides,
                [actId]: { ...cur, [field]: value },
              },
            }
          })
        }

        const submitEditedOption = opt => {
          const hasActions = Array.isArray(opt.actions) && opt.actions.length > 0
          const trimmedNote = typeof editDraft?.note === 'string' ? editDraft.note.trim() : ''
          const payload = {
            action: 'resolve_decision',
            optionId: opt.id,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          }
          if (hasActions) {
            const { selectedActionIds, actionOverrides } = buildOverridePayload(opt, editDraft)
            payload.selectedActionIds = selectedActionIds
            if (Object.keys(actionOverrides).length > 0) {
              payload.actionOverrides = actionOverrides
            }
          }
          void submitAction(`edit:${opt.id}`, payload, 'dcDecidedToast')
        }

        const dotStatus = !isOpen
          ? (item.status === 'dismissed' ? 'idle' : 'done')
          : (isSnoozed ? 'idle' : 'warning')
        const statusLabel = !isOpen
          ? ct(item.status === 'dismissed' ? 'dcStatusDismissed' : 'dcStatusDecided')
          : ct(isSnoozed ? 'dcStatusSnoozed' : 'dcStatusOpen')
        const statusTone = !isOpen
          ? (item.status === 'dismissed' ? 'outline' : 'success')
          : (isSnoozed ? 'outline' : 'warning')

        const renderReportDisclosure = () => {
          if (!hasReportRef) return null
          const links = []
          if (refArtifactId) {
            links.push(h('button', {
              key: 'art',
              type: 'button',
              className: 'cos-dc-lnk',
              onClick: () => openArtifact?.(refArtifactId, sessionId),
            }, ct('nyOpenBrief'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          if (refTaskId || refIdentifier) {
            links.push(h('button', {
              key: 'task',
              type: 'button',
              className: 'cos-dc-lnk',
              onClick: () => openBoardTask?.({ taskId: refTaskId, identifier: refIdentifier }, sessionId),
            }, refIdentifier || tr('opBd'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          if (refSessionId) {
            links.push(h('button', {
              key: 'sess',
              type: 'button',
              className: 'cos-dc-lnk',
              onClick: () => openSession?.(refSessionId, effectiveDeskId || null),
            }, ct('nyOpenWork'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          if (refUrl) {
            links.push(h('a', {
              key: 'url',
              className: 'cos-dc-lnk',
              href: refUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            }, ct('nyViewDetail'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          const reportBody = h('div', { className: 'cos-dc-rep-bd' },
            links.length > 0 ? h('div', { className: 'cos-dc-rep-lnks' }, links) : null,
            refWorkerNotePath
              ? h('div', { className: 'cos-dc-rep-note' },
                  h('span', { className: 'cos-dc-sk' }, ct('dcReportNote')),
                  h('code', { className: 'cos-dc-path', title: refWorkerNotePath }, refWorkerNotePath.split('/').slice(-2).join('/')),
                  h('button', {
                    type: 'button',
                    className: 'cos-dc-fa',
                    onClick: () => void copyNotePath(refWorkerNotePath),
                  }, isComp(IconCopyOutlineRegular) ? h(IconCopyOutlineRegular, { size: 12 }) : null, ct('dcCopyPath')))
              : null)

          if (isComp(DisclosureRow)) {
            return h('div', { className: 'cos-dc-rep' },
              h(DisclosureRow, {
                icon: isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 13 }) : null,
                title: ct('dcViewReport'),
                open: reportOpen,
                expandable: true,
                expandOnRowClick: true,
                previewChevron: true,
                onToggle: () => setReportOpen(v => !v),
              }, reportBody))
          }
          return h('div', { className: 'cos-dc-rep' },
            h('button', {
              type: 'button',
              className: 'cos-dc-fa cos-dc-rep-tg',
              'aria-expanded': reportOpen,
              onClick: () => setReportOpen(v => !v),
            }, ct('dcViewReport')),
            reportOpen ? reportBody : null)
        }

        const renderActionEditorRow = (opt, act, allowed) => {
          const checked = editDraft?.selected?.[act.id] !== false
          const ov = editDraft?.overrides?.[act.id] || {}
          const label = describeActionTitle(act, ct)
          const showTitle = allowed.has('title') && (typeof act.title === 'string' || act.op === 'dispatch' || act.op === 'upsert_schedule')
          const showBrief = allowed.has('brief') && (typeof act.brief === 'string' || act.op === 'dispatch' || act.op === 'pr_fix_ci')
          const showMsg = allowed.has('message') && (typeof act.message === 'string' || act.op === 'steer')
          const showTier = allowed.has('workerTier') && act.op === 'dispatch'
          const curTier = ov.workerTier || ''
          const menuId = `${opt.id}:${act.id}`
          const tierItems = [
            { id: 'tier:', label: ct('dcTierInherit'), checked: curTier === '' },
            { id: 'tier:default', label: ct('dcTierStandard'), checked: curTier === 'default' },
            { id: 'tier:fast', label: ct('dcTierFast'), checked: curTier === 'fast' },
          ]

          return h('div', {
            key: act.id,
            className: `cos-dc-ed-act${checked ? '' : ' is-off'}`,
            'data-cos-action-id': act.id,
          },
          isComp(Checkbox)
            ? h(Checkbox, {
                checked,
                disabled: isBusy,
                label,
                className: 'cos-dc-ed-chk',
                onChange: next => toggleActionChecked(act.id, next),
              })
            : h('label', { className: 'cos-dc-ed-chk' },
                h('input', {
                  type: 'checkbox',
                  checked,
                  disabled: isBusy,
                  onChange: e => toggleActionChecked(act.id, e.target.checked),
                }),
                h('span', null, label)),
          checked && (showTitle || showBrief || showMsg || showTier)
            ? h('div', { className: 'cos-dc-ed-flds' },
                showTitle
                  ? h('label', { className: 'cos-dc-fld' },
                      h('span', { className: 'cos-dc-fld-l' }, ct('dcEdTitle')),
                      h('input', {
                        type: 'text',
                        className: 'cos-dc-inp',
                        value: ov.title ?? '',
                        disabled: isBusy,
                        placeholder: ct('dcEdTitlePh'),
                        onChange: e => updateActionOverride(act.id, 'title', e.target.value),
                      }))
                  : null,
                showTier
                  ? h('div', { className: 'cos-dc-fld is-row' },
                      h('span', { className: 'cos-dc-fld-l' }, ct('dcEdTier')),
                      isComp(Menu)
                        ? h(Menu, {
                            open: tierMenuKey === menuId,
                            onClose: () => setTierMenuKey(''),
                            portal: true,
                            dense: true,
                            side: 'bottom',
                            align: 'start',
                            anchor: h('button', {
                              type: 'button',
                              className: 'cos-dc-sel-btn',
                              disabled: isBusy,
                              'aria-expanded': tierMenuKey === menuId,
                              onClick: () => setTierMenuKey(cur => (cur === menuId ? '' : menuId)),
                            },
                            h('span', null, tierDisplayLabel(curTier, ct)),
                            isComp(IconChevronDownOutlineRegular) ? h(IconChevronDownOutlineRegular, { size: 12 }) : null),
                            items: tierItems,
                            onSelect: id => {
                              setTierMenuKey('')
                              if (typeof id === 'string' && id.startsWith('tier:')) {
                                updateActionOverride(act.id, 'workerTier', id.slice(5))
                              }
                            },
                          })
                        : h('select', {
                            className: 'cos-dc-sel',
                            value: curTier,
                            disabled: isBusy,
                            onChange: e => updateActionOverride(act.id, 'workerTier', e.target.value),
                          },
                          h('option', { value: '' }, ct('dcTierInherit')),
                          h('option', { value: 'default' }, ct('dcTierStandard')),
                          h('option', { value: 'fast' }, ct('dcTierFast'))))
                  : null,
                showBrief
                  ? h('label', { className: 'cos-dc-fld' },
                      h('span', { className: 'cos-dc-fld-l' }, ct('dcEdBrief')),
                      h('textarea', {
                        className: 'cos-dc-ta',
                        rows: 2,
                        value: ov.brief ?? '',
                        disabled: isBusy,
                        placeholder: ct('dcEdBriefPh'),
                        onChange: e => updateActionOverride(act.id, 'brief', e.target.value),
                      }))
                  : null,
                showMsg
                  ? h('label', { className: 'cos-dc-fld' },
                      h('span', { className: 'cos-dc-fld-l' }, ct('dcEdMsg')),
                      h('textarea', {
                        className: 'cos-dc-ta',
                        rows: 2,
                        value: ov.message ?? '',
                        disabled: isBusy,
                        placeholder: ct('dcEdMsgPh'),
                        onChange: e => updateActionOverride(act.id, 'message', e.target.value),
                      }))
                  : null)
            : null)
        }

        const renderOptionEditor = opt => {
          const actions = Array.isArray(opt.actions) ? opt.actions : EMPTY_ARR
          const hasActions = actions.length > 0
          const allowed = allowedFieldsForOption(opt)
          const selectedCount = hasActions
            ? actions.filter(a => a?.id && editDraft?.selected?.[a.id] !== false).length
            : 0
          const editBusy = busyKey === `edit:${opt.id}`

          return h('div', { className: 'cos-dc-ed', 'data-cos-option-editor': opt.id },
            hasActions
              ? h('div', { className: 'cos-dc-ed-sec' },
                  h('div', { className: 'cos-dc-fld-l' }, ct('dcEdActions')),
                  h('div', { className: 'cos-dc-ed-list' },
                    actions.map(act => renderActionEditorRow(opt, act, allowed))),
                  selectedCount === 0 ? h('div', { className: 'cos-dc-ed-hint' }, ct('dcEdNoActions')) : null)
              : null,
            h('label', { className: 'cos-dc-fld' },
              h('span', { className: 'cos-dc-fld-l' }, ct('dcEdNote')),
              h('textarea', {
                className: 'cos-dc-ta',
                rows: 2,
                value: editDraft?.note ?? '',
                disabled: isBusy,
                placeholder: ct('dcEdNotePh'),
                onChange: e => setEditDraft(prev => ({ ...(prev || buildInitialOptionDraft(opt)), note: e.target.value })),
              })),
            h('div', { className: 'cos-dc-ed-ft' },
              isComp(Button)
                ? h(Button, {
                    size: 'sm',
                    variant: 'ghost',
                    disabled: isBusy,
                    onClick: () => { setEditingOptId(''); setEditDraft(null); setTierMenuKey('') },
                  }, ct('dcCancel'))
                : h('button', {
                    type: 'button',
                    className: 'cos-dc-btn',
                    disabled: isBusy,
                    onClick: () => { setEditingOptId(''); setEditDraft(null); setTierMenuKey('') },
                  }, ct('dcCancel')),
              isComp(Button)
                ? h(Button, {
                    size: 'sm',
                    variant: 'primary',
                    disabled: isBusy,
                    onClick: () => submitEditedOption(opt),
                  }, editBusy ? ct('dcWorking') : ct(hasActions ? 'dcConfirmRun' : 'dcConfirmPick'))
                : h('button', {
                    type: 'button',
                    className: 'cos-dc-btn is-pr',
                    disabled: isBusy,
                    onClick: () => submitEditedOption(opt),
                  }, editBusy ? ct('dcWorking') : ct(hasActions ? 'dcConfirmRun' : 'dcConfirmPick'))))
        }

        const renderOptionCard = opt => {
          const isRec = opt.recommended === true || opt.id === item.recommendedOptionId
          const hasActions = Array.isArray(opt.actions) && opt.actions.length > 0
          const isEditing = editingOptId === opt.id
          const optKey = `opt:${opt.id}`
          const optBusy = busyKey === optKey
          const ctaText = optBusy
            ? ct('dcWorking')
            : (isRec
                ? ct(hasActions ? 'dcRunRec' : 'dcPickRec')
                : ct(hasActions ? 'dcRunOpt' : 'dcPickOpt'))
          const editToggleText = ct(hasActions ? 'dcCustomizeRun' : 'dcAddNote')
          return h('div', {
            key: opt.id,
            className: `cos-dc-opt${isRec ? ' is-rec' : ''}${isEditing ? ' is-ed' : ''}`,
            'data-cos-option-id': opt.id,
            'data-cos-recommended': isRec ? 'true' : undefined,
          },
          h('div', { className: 'cos-dc-opt-hd' },
            h('div', { className: 'cos-dc-opt-t' },
              h('span', { className: 'cos-dc-opt-lbl' }, opt.label),
              isRec && isComp(Tag) ? h(Tag, { tone: 'accent', size: 'sm' }, ct('nyRec')) : (isRec ? h('span', { className: 'cos-dc-rec-pill' }, ct('nyRec')) : null),
              hasActions ? h('span', { className: 'cos-dc-opt-actc' }, tf(ct, 'dcOptActions', { n: opt.actions.length })) : null),
            h('div', { className: 'cos-dc-opt-acts' },
              isComp(Button)
                ? h(Button, {
                    size: 'sm',
                    variant: 'ghost',
                    disabled: isBusy,
                    'aria-expanded': isEditing,
                    onClick: () => openOptionEditor(opt),
                  }, editToggleText)
                : h('button', {
                    type: 'button',
                    className: 'cos-dc-btn',
                    disabled: isBusy,
                    'aria-expanded': isEditing,
                    onClick: () => openOptionEditor(opt),
                  }, editToggleText),
              isComp(Button)
                ? h(Button, {
                    size: 'sm',
                    variant: isRec ? 'primary' : 'outline',
                    disabled: isBusy,
                    onClick: () => void submitAction(optKey, { action: 'resolve_decision', optionId: opt.id }, 'dcDecidedToast'),
                  }, ctaText)
                : h('button', {
                    type: 'button',
                    className: `cos-dc-btn${isRec ? ' is-pr' : ''}`,
                    disabled: isBusy,
                    onClick: () => void submitAction(optKey, { action: 'resolve_decision', optionId: opt.id }, 'dcDecidedToast'),
                  }, ctaText))),
          opt.summary ? h('div', { className: 'cos-dc-opt-sm' }, opt.summary) : null,
          opt.consequence ? h('div', { className: 'cos-dc-opt-cs' }, `${ct('dcConsequencePrefix')}${opt.consequence}`) : null,
          isEditing ? renderOptionEditor(opt) : null,
          isFn(renderOptionExtra) ? renderOptionExtra({ item, option: opt, busy: isBusy }) : null)
        }

        const renderResultLinks = entry => {
          const nodes = []
          if (entry.taskId || entry.identifier) {
            nodes.push(h('button', {
              key: 'task',
              type: 'button',
              className: 'cos-dc-lnk',
              onClick: () => openBoardTask?.({ taskId: entry.taskId, identifier: entry.identifier }, sessionId),
            }, entry.identifier || tr('opBd'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          if (entry.sessionId) {
            nodes.push(h('button', {
              key: 'sess',
              type: 'button',
              className: 'cos-dc-lnk',
              onClick: () => openSession?.(entry.sessionId, effectiveDeskId || null),
            }, ct('nyOpenWork'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          if (entry.artifactId) {
            nodes.push(h('button', {
              key: 'art',
              type: 'button',
              className: 'cos-dc-lnk',
              onClick: () => openArtifact?.(entry.artifactId, sessionId),
            }, ct('nyOpenBrief'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          if (entry.url) {
            nodes.push(h('a', {
              key: 'url',
              className: 'cos-dc-lnk',
              href: entry.url,
              target: '_blank',
              rel: 'noopener noreferrer',
            }, ct('nyViewDetail'), isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null))
          }
          return nodes.length > 0 ? h('span', { className: 'cos-dc-res-lnks' }, nodes) : null
        }

        const adjustedSummary = summarizeOverrides(res?.overrides, ct, tf)

        return h('section', {
          className: `cos-dc-card${isOpen ? '' : ' is-done'}${isSnoozed ? ' is-sn' : ''}${isCompact ? ' is-compact' : ''}${isModal ? ' is-modal' : ''}`,
          'data-cos-decision-card': item.id,
          'data-cos-decision-status': item.status,
          'data-cos-decision-variant': variant,
        },
        !isModal
          ? h('div', { className: 'cos-dc-hd' },
              h('div', { className: 'cos-dc-hl' },
                isComp(StateDot) ? h(StateDot, { state: dotStatus, status: dotStatus, size: 10 }) : h('span', { className: `cos-dc-dot is-${dotStatus}` }),
                h('span', { className: 'cos-dc-title' }, item.title)),
              h('div', { className: 'cos-dc-hr' },
                isFn(onOpenInChat)
                  ? h('button', {
                      type: 'button',
                      className: 'cos-dc-lnk',
                      onClick: () => onOpenInChat(item.id),
                    }, ct('dcLocateChat'))
                  : null,
                isComp(Tag) ? h(Tag, { tone: statusTone, size: 'sm' }, statusLabel) : h('span', { className: 'cos-dc-st' }, statusLabel)))
          : null,
        renderReportDisclosure(),
        item.summary ? h('div', { className: 'cos-dc-sum' }, item.summary) : null,
        isGrant && item.grant?.unlocks ? h('div', { className: 'cos-dc-sum' }, item.grant.unlocks) : null,
        tradeoffs.length > 0
          ? h('ul', { className: 'cos-dc-pts' }, tradeoffs.map((pt, idx) => h('li', { key: `${idx}:${pt.slice(0, 24)}`, className: 'cos-dc-pt' }, pt)))
          : null,
        isOpen
          ? h(React.Fragment, null,
              options.length > 0 ? h('div', { className: 'cos-dc-opts' }, options.map(renderOptionCard)) : null,
              isGrant
                ? h('div', { className: 'cos-dc-opt-acts cos-dc-grant-acts' },
                    isComp(Button)
                      ? h(Button, {
                          size: 'sm',
                          variant: 'outline',
                          disabled: isBusy,
                          onClick: () => void submitAction('grant:reject', { action: 'reject_grant' }, 'nyOk'),
                        }, ct('dcGrantReject'))
                      : null,
                    isComp(Button)
                      ? h(Button, {
                          size: 'sm',
                          variant: 'primary',
                          disabled: isBusy,
                          onClick: () => void submitAction('grant:approve', { action: 'approve_grant' }, 'nyOk'),
                        }, ct('dcGrantApprove'))
                      : null)
                : null,
              isPr && isFn(onOpenRadar)
                ? h('div', { className: 'cos-dc-opt-acts' },
                    isComp(Button)
                      ? h(Button, { size: 'sm', variant: 'outline', onClick: () => onOpenRadar(item) }, ct('dcOpenInRadar'))
                      : null)
                : null,
              errorMsg ? h('div', { className: 'cos-dc-err', role: 'alert' }, errorMsg) : null,
              customOpen
                ? h('div', { className: 'cos-dc-cust' },
                    h('input', {
                      type: 'text',
                      className: 'cos-dc-inp',
                      value: customDraft,
                      disabled: isBusy,
                      placeholder: ct('dcCustomPh'),
                      onChange: e => setCustomDraft(e.target.value),
                      onKeyDown: e => {
                        if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return
                        if (e.key === 'Enter' && customDraft.trim()) {
                          e.preventDefault()
                          void submitAction('custom', { action: 'custom_reply', note: customDraft.trim() }, 'dcCustomSentToast')
                        }
                      },
                    }),
                    isComp(Button)
                      ? h(Button, {
                          size: 'sm',
                          variant: 'primary',
                          disabled: isBusy || !customDraft.trim(),
                          onClick: () => void submitAction('custom', { action: 'custom_reply', note: customDraft.trim() }, 'dcCustomSentToast'),
                        }, busyKey === 'custom' ? ct('dcWorking') : ct('dcCustomSend'))
                      : h('button', {
                          type: 'button',
                          className: 'cos-dc-btn is-pr',
                          disabled: isBusy || !customDraft.trim(),
                          onClick: () => void submitAction('custom', { action: 'custom_reply', note: customDraft.trim() }, 'dcCustomSentToast'),
                        }, ct('dcCustomSend')),
                    isComp(Button)
                      ? h(Button, { size: 'sm', variant: 'ghost', disabled: isBusy, onClick: () => { setCustomOpen(false); setCustomDraft('') } }, ct('nyCancel'))
                      : null)
                : null,
              h('div', { className: 'cos-dc-ft' },
                !isGrant
                  ? h('button', {
                      type: 'button',
                      className: 'cos-dc-fa',
                      disabled: isBusy,
                      onClick: () => { setEditingOptId(''); setEditDraft(null); setCustomOpen(v => !v) },
                    }, ct('dcCustomBtn'))
                  : null,
                h('button', {
                  type: 'button',
                  className: 'cos-dc-fa',
                  disabled: isBusy,
                  onClick: () => void submitAction(
                    'snooze',
                    isSnoozed ? { action: 'unsnooze' } : { action: 'snooze', preset: '4h' },
                    isSnoozed ? 'dcResumedToast' : 'dcSnoozedToast',
                  ),
                }, isComp(IconClockOutlineRegular) ? h(IconClockOutlineRegular, { size: 12 }) : null, ct(isSnoozed ? 'dcUnsnooze' : 'dcSnooze')),
                h('button', {
                  type: 'button',
                  className: 'cos-dc-fa',
                  disabled: isBusy,
                  onClick: () => void submitAction('dismiss', { action: 'dismiss' }, 'dcDismissedToast'),
                }, ct('dcDismiss'))))
          : h('div', { className: 'cos-dc-settled' },
              res?.optionLabel
                ? h('div', { className: 'cos-dc-srow' },
                    isComp(IconCheckOutlineRegular) ? h(IconCheckOutlineRegular, { size: 13 }) : null,
                    h('span', { className: 'cos-dc-sk' }, ct('dcChosen')),
                    h('span', { className: 'cos-dc-sv' }, res.optionLabel))
                : null,
              adjustedSummary
                ? h('div', { className: 'cos-dc-srow' },
                    h('span', { className: 'cos-dc-sk' }, ct('dcAdjustedTag')),
                    h('span', { className: 'cos-dc-sv' }, adjustedSummary))
                : null,
              res?.note
                ? h('div', { className: 'cos-dc-srow' },
                    h('span', { className: 'cos-dc-sk' }, ct(res.optionLabel ? 'dcNoteTag' : 'dcCustomDone')),
                    h('span', { className: 'cos-dc-sv' }, res.note))
                : null,
              execResults.length > 0
                ? h('div', { className: 'cos-dc-resls' }, execResults.map((entry, idx) => {
                    const skipped = entry.skipped === true
                    const failed = !skipped && !entry.ok
                    return h('div', {
                      key: entry.actionId || `${entry.op || 'act'}:${idx}`,
                      className: `cos-dc-res${failed ? ' is-err' : (skipped ? ' is-skip' : '')}`,
                    },
                    skipped
                      ? (isComp(Tag) ? h(Tag, { tone: 'outline', size: 'sm' }, ct('dcStepSkipped')) : h('span', { className: 'cos-dc-res-skip' }, ct('dcStepSkipped')))
                      : (entry.ok
                          ? (isComp(IconCheckOutlineRegular) ? h(IconCheckOutlineRegular, { size: 12 }) : null)
                          : (isComp(IconWarningTriangleOutlineRegular) ? h(IconWarningTriangleOutlineRegular, { size: 12 }) : null)),
                    h('span', { className: 'cos-dc-res-t' }, entry.label || entry.summary || ct('dcStepDone')),
                    failed ? h('span', { className: 'cos-dc-res-e' }, entry.error || ct('dcStepFailed')) : null,
                    !skipped ? renderResultLinks(entry) : null)
                  }))
                : null,
              item.status === 'resolved'
                ? h('div', { className: 'cos-dc-sh' },
                    res?.wokeDesk === true
                      ? ct('dcWoke')
                      : (execResults.length > 0 ? ct('dcApplied') : ct('dcResolvedDone')))
                : null))
      }

      function NeedsYouDockBar({
        sessionId,
        deskId,
        needsYouActive = EMPTY_ARR,
        busy = false,
        t: stT,
      }) {
        useLocaleRev()
        const tr = stT ?? t
        const [focusId, setFocusId] = React.useState('')
        const [expanded, setExpanded] = React.useState(false)
        const [pickerOpen, setPickerOpen] = React.useState(false)
        const [quickBusyId, setQuickBusyId] = React.useState('')

        const pendingNy = React.useMemo(() => (
          Array.isArray(needsYouActive)
            ? needsYouActive.filter(it => it && it.status === 'open' && !it.snoozed)
            : EMPTY_ARR
        ), [needsYouActive])

        React.useEffect(() => {
          if (pendingNy.length === 0) {
            setExpanded(false)
            setPickerOpen(false)
            return
          }
          if (!focusId || !pendingNy.some(it => it.id === focusId)) {
            setFocusId(pendingNy[0].id)
          }
        }, [pendingNy, focusId])

        if (pendingNy.length === 0) return null

        const curIdx = Math.max(0, pendingNy.findIndex(it => it.id === focusId))
        const curItem = pendingNy[curIdx] || pendingNy[0]
        const total = pendingNy.length
        const isMulti = total >= 2
        const isStructuredDec = curItem.kind === 'decision' && !curItem.sourceKey?.startsWith('stall:')
        const opts = Array.isArray(curItem.options) ? curItem.options : EMPTY_ARR
        const recOpt = isStructuredDec
          ? (opts.find(o => o.recommended === true || o.id === curItem.recommendedOptionId) ?? null)
          : null
        const recHasHighRisk = Boolean(
          recOpt
          && Array.isArray(recOpt.actions)
          && recOpt.actions.some(a => PR_WRITE_OPS.has(a?.op)),
        )
        const canQuickRec = Boolean(recOpt && !recHasHighRisk)
        const recHasActions = Boolean(recOpt && Array.isArray(recOpt.actions) && recOpt.actions.length > 0)
        const quickBusy = quickBusyId === curItem.id
        const fullLabel = isMulti
          ? tf(ct, 'dockNyMulti', { n: total, idx: curIdx + 1, title: curItem.title })
          : tf(ct, 'dockNySingle', { title: curItem.title })
        const capsuleLabel = isMulti
          ? tf(ct, 'dockNyCompactCount', { n: total })
          : (curItem.title || ct('dockNyCompactSingle'))

        const locateChatCard = id => {
          if (!id || typeof document === 'undefined') return false
          const all = document.querySelectorAll?.('[data-cos-decision-card][data-cos-decision-variant="default"]')
          if (!all) return false
          for (const el of all) {
            if (el.getAttribute('data-cos-decision-card') === id) {
              el.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
              el.classList?.add('cos-dc-flash')
              setTimeout(() => el.classList?.remove('cos-dc-flash'), 1400)
              setExpanded(false)
              return true
            }
          }
          return false
        }

        const hasChatCard = (() => {
          if (typeof document === 'undefined') return false
          const all = document.querySelectorAll?.('[data-cos-decision-card][data-cos-decision-variant="default"]')
          if (!all) return false
          for (const el of all) {
            if (el.getAttribute('data-cos-decision-card') === curItem.id) return true
          }
          return false
        })()

        const runQuickRec = async () => {
          if (!canQuickRec || quickBusy || busy) return
          setQuickBusyId(curItem.id)
          try {
            await fetchJson('/chief-of-staff/needs-you', {
              method: 'POST',
              body: {
                deskId,
                itemId: curItem.id,
                sourceKey: curItem.sourceKey || undefined,
                action: 'resolve_decision',
                optionId: recOpt.id,
              },
            })
            toastOk?.(ct('dcDecidedToast'))
            if (total <= 1) setExpanded(false)
            if (deskId) void syncAfterMutation?.(deskId)
          } catch (err) {
            toastErr?.(err)
          } finally {
            setQuickBusyId(cur => (cur === curItem.id ? '' : cur))
          }
        }

        const stepFocus = delta => {
          if (!isMulti) return
          const nextIdx = (curIdx + delta + total) % total
          setFocusId(pendingNy[nextIdx].id)
        }

        const pickerItems = pendingNy.map((it, idx) => ({
          id: `ny:${it.id}`,
          label: `${idx + 1}/${total} · ${it.title}`,
          checked: it.id === curItem.id,
        }))

        const renderBtn = (props, label) => (
          isComp(Button)
            ? h(Button, props, label)
            : h('button', {
                type: 'button',
                className: `cos-dc-btn${props.variant === 'primary' ? ' is-pr' : ''}`,
                disabled: props.disabled,
                'aria-expanded': props['aria-expanded'],
                onClick: props.onClick,
              }, label)
        )

        return h('div', {
          className: `cos-dk-ny${expanded ? ' is-exp' : ''}`,
          role: 'region',
          'aria-label': capsuleLabel,
          'data-cos-dock': deskId,
          'data-cos-dock-mode': 'needs-you',
          'data-input-dock-id': 'chief-of-staff',
          'data-input-dock-priority': '80',
          'data-input-dock-label': capsuleLabel,
          'data-input-dock-count': String(total),
          'data-input-dock-tone': 'warn',
          'data-input-dock-expanded': expanded ? 'true' : undefined,
        },
        expanded
          ? h('div', { className: 'cos-dk-ny-panel' },
              h(CosDecisionCard, {
                itemId: curItem.id,
                deskId,
                fallbackItem: curItem,
                sessionId,
                variant: 'compact',
                onOpenInChat: hasChatCard ? locateChatCard : null,
                onOpenRadar: () => openDeskPanel?.(deskId, null, 'overview'),
                onResolved: () => {
                  if (total <= 1) setExpanded(false)
                },
                t: tr,
              }))
          : null,
        h('div', { className: 'cos-dk-ny-bar' },
          h('div', { className: 'cos-dk-ny-main' },
            isComp(StateDot) ? h(StateDot, { state: 'warning', status: 'warning', size: 10 }) : h('span', { className: 'cos-dc-dot is-warning' }),
            isMulti && isComp(Menu)
              ? h(Menu, {
                  open: pickerOpen,
                  onClose: () => setPickerOpen(false),
                  portal: true,
                  dense: true,
                  side: 'top',
                  align: 'start',
                  anchor: h('button', {
                    type: 'button',
                    className: 'cos-dk-ny-pick',
                    title: fullLabel,
                    'aria-label': ct('dockNySwitch'),
                    'aria-expanded': pickerOpen,
                    onClick: () => setPickerOpen(v => !v),
                  },
                  h('span', { className: 'cos-dk-ny-full' }, fullLabel),
                  h('span', { className: 'cos-dk-ny-short' }, tf(ct, 'dockNyCompactCount', { n: total })),
                  isComp(IconChevronDownOutlineRegular) ? h(IconChevronDownOutlineRegular, { size: 12 }) : null),
                  items: pickerItems,
                  onSelect: id => {
                    setPickerOpen(false)
                    if (typeof id === 'string' && id.startsWith('ny:')) {
                      setFocusId(id.slice(3))
                      setExpanded(true)
                    }
                  },
                })
              : h('button', {
                  type: 'button',
                  className: 'cos-dk-ny-pick',
                  title: fullLabel,
                  onClick: () => setExpanded(v => !v),
                },
                h('span', { className: 'cos-dk-ny-full' }, fullLabel),
                h('span', { className: 'cos-dk-ny-short' }, isMulti ? tf(ct, 'dockNyCompactCount', { n: total }) : curItem.title))),
          h('div', { className: 'cos-dk-ny-acts' },
            isMulti
              ? h('div', { className: 'cos-dk-ny-nav' },
                  h('button', {
                    type: 'button',
                    className: 'cos-dk-ny-navb',
                    'aria-label': ct('dockNyPrev'),
                    onClick: () => stepFocus(-1),
                  }, '‹'),
                  h('button', {
                    type: 'button',
                    className: 'cos-dk-ny-navb',
                    'aria-label': ct('dockNyNext'),
                    onClick: () => stepFocus(1),
                  }, '›'))
              : null,
            h('span', { className: 'cos-dk-ny-desk-acts' },
              renderBtn({
                size: 'sm',
                variant: 'ghost',
                disabled: busy || quickBusy,
                'aria-expanded': expanded,
                onClick: () => setExpanded(v => !v),
              }, ct(expanded ? 'dockNyCollapse' : 'dockNyExpand')),
              canQuickRec && !expanded
                ? renderBtn({
                    size: 'sm',
                    variant: 'primary',
                    disabled: busy || quickBusy,
                    onClick: () => void runQuickRec(),
                  }, quickBusy ? ct('dcWorking') : ct(recHasActions ? 'dcRunRec' : 'dcPickRec'))
                : null),
            h('span', { className: 'cos-dk-ny-mob-acts' },
              renderBtn({
                size: 'sm',
                variant: expanded ? 'ghost' : 'primary',
                disabled: busy || quickBusy,
                'aria-expanded': expanded,
                onClick: () => setExpanded(v => !v),
              }, ct(expanded ? 'dockNyCollapse' : 'dockNyHandle'))))))
      }

      function DecisionModalBody({ desk, item, isSnoozed, kindLabel, EvidenceStrip, onResolved }) {
        return h('div', { className: 'cos-ny-dlg-bd' },
          h('div', { className: 'cos-ny-meta' },
            h('div', { className: 'cos-ny-meta-l' },
              isComp(Tag) ? h(Tag, { tone: 'outline', size: 'sm' }, kindLabel) : null,
              isSnoozed && isComp(Tag) ? h(Tag, { tone: 'outline', size: 'sm' }, ct('nySnoozedTag')) : null,
              item.refs?.identifier ? h('span', { className: 'cos-ny-mid' }, item.refs.identifier) : null)),
          item.evidenceSummary && item.refs?.taskId && isComp(EvidenceStrip)
            ? h(EvidenceStrip, {
                summary: item.evidenceSummary,
                deskId: desk.id,
                taskId: item.refs.taskId,
                title: item.title,
                identifier: item.refs.identifier || '',
              })
            : null,
          h(CosDecisionCard, {
            itemId: item.id,
            deskId: desk.id,
            fallbackItem: item,
            sessionId: desk.activeSessionId || '',
            variant: 'modal',
            onResolved,
          }))
      }

      return { CosDecisionCard, NeedsYouDockBar, DecisionModalBody, findNeedsYouItemInSnap }
    }

    return { createDecisionCardViews, findNeedsYouItemInSnap }
  },
})
