window.__ModuleLoader__.load({
  id: 'dsh-chief-of-staff',
  chunk: 'client.chat-blocks.js',
  factory(require) {
    const React = require('react')
    const {
      Button, DisclosureRow, InspectButton, MarkdownText, StateDot, Tag, TextShimmer,
      IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconCodeOutlineRegular,
      IconCopyOutlineRegular, IconRightUpOutlineRegular, IconSparkleRegular, IconWarningTriangleOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement
    const EMPTY_ARR = Object.freeze([])
    const COS_SOURCE_KINDS = new Set(['chief-of-staff', 'chief-of-staff-auto-relay', 'chief-of-staff-reply-only'])
    const RECEIPT_TOOLS = new Set(['cos_dispatch', 'cos_steer', 'cos_artifact', 'cos_shift', 'cos_manage', 'cos_chain', 'cos_propose'])
    const PR_ACTION_OPS = new Set(['pr_comment', 'pr_approve', 'pr_merge', 'pr_fix_ci'])
    const MAX_SUBCALL_DEPTH = 16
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
    const isUnknownActionResult = res => res?.unknown === true || res?.code === 'dispatch_outcome_unknown'

    const COS_RECEIPT_STATUSES = ['done', 'review', 'blocked', 'partial', 'failed']
    const COS_RECEIPT_MODES = ['read_only', 'edit_uncommitted', 'committed', 'pushed']
    const COS_RECEIPT_NEXT_ACTIONS = ['none', 'review_diff', 'commit_push', 'owner_decision', 'follow_up_dispatch']
    const COS_RECEIPT_CHECK_STATUSES = ['pass', 'fail', 'skip']
    const COS_RECEIPT_SHA_RE = /^[0-9a-f]{7,40}$/i
    const COS_RECEIPT_FILE_BAD_RE = /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)|[\r\n\0]/
    const COS_RECEIPT_REF_RE = /^[A-Za-z0-9._/@-]+$/

    function cleanReceiptLine(text, maxChars) {
      const flat = String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
      if (flat.length <= maxChars) return flat
      return `${flat.slice(0, Math.max(1, maxChars - 1))}…`
    }

    function normalizeCosReceipt(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      const rawStatus = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
      const status = COS_RECEIPT_STATUSES.includes(rawStatus) ? rawStatus : 'partial'
      const rawMode = typeof raw.mode === 'string' ? raw.mode.trim().toLowerCase() : ''
      const mode = COS_RECEIPT_MODES.includes(rawMode) ? rawMode : null
      const summary = typeof raw.summary === 'string' && raw.summary.trim()
        ? cleanReceiptLine(raw.summary, 400)
        : ''
      const changedFiles = []
      if (Array.isArray(raw.changedFiles)) {
        const seen = new Set()
        for (const item of raw.changedFiles) {
          if (typeof item !== 'string') continue
          const p = item.trim()
          if (!p || p.length > 256 || COS_RECEIPT_FILE_BAD_RE.test(p) || seen.has(p)) continue
          seen.add(p)
          changedFiles.push(p)
          if (changedFiles.length >= 32) break
        }
      }
      const checks = []
      if (Array.isArray(raw.checks)) {
        for (const c of raw.checks) {
          if (!c || typeof c !== 'object' || Array.isArray(c)) continue
          const cmd = typeof c.cmd === 'string' ? cleanReceiptLine(c.cmd, 120) : ''
          if (!cmd) continue
          const st = COS_RECEIPT_CHECK_STATUSES.includes(c.status) ? c.status : 'skip'
          const detail = typeof c.detail === 'string' && c.detail.trim()
            ? cleanReceiptLine(c.detail, 120)
            : ''
          checks.push({ cmd, status: st, ...(detail ? { detail } : {}) })
          if (checks.length >= 8) break
        }
      }
      const unverified = []
      if (Array.isArray(raw.unverified)) {
        for (const item of raw.unverified) {
          if (typeof item !== 'string') continue
          const clean = cleanReceiptLine(item, 160)
          if (clean) unverified.push(clean)
          if (unverified.length >= 6) break
        }
      }
      const commits = []
      if (Array.isArray(raw.commits)) {
        const seen = new Set()
        for (const item of raw.commits) {
          if (typeof item !== 'string') continue
          const sha = item.trim().toLowerCase()
          if (!COS_RECEIPT_SHA_RE.test(sha) || seen.has(sha)) continue
          seen.add(sha)
          commits.push(sha)
          if (commits.length >= 8) break
        }
      }
      const rawPushed = typeof raw.pushedRef === 'string' ? raw.pushedRef.trim() : ''
      const pushedRef = rawPushed
        && rawPushed.length <= 128
        && COS_RECEIPT_REF_RE.test(rawPushed)
        && !rawPushed.includes('..')
        && !rawPushed.startsWith('-')
        ? rawPushed
        : null
      const rawNext = typeof raw.nextAction === 'string' ? raw.nextAction.trim().toLowerCase() : ''
      const nextAction = COS_RECEIPT_NEXT_ACTIONS.includes(rawNext) ? rawNext : null
      const recoveryPoint = typeof raw.recoveryPoint === 'string' && raw.recoveryPoint.trim()
        ? cleanReceiptLine(raw.recoveryPoint, 160)
        : null
      if (!summary && changedFiles.length === 0 && checks.length === 0 && commits.length === 0 && !rawStatus) {
        return null
      }
      return {
        v: 1,
        status,
        ...(mode ? { mode } : {}),
        summary,
        ...(changedFiles.length > 0 ? { changedFiles } : {}),
        ...(checks.length > 0 ? { checks } : {}),
        ...(unverified.length > 0 ? { unverified } : {}),
        ...(commits.length > 0 ? { commits } : {}),
        ...(pushedRef ? { pushedRef } : {}),
        ...(nextAction ? { nextAction } : {}),
        ...(raw.verificationBlocked === true ? { verificationBlocked: true } : {}),
        ...(recoveryPoint ? { recoveryPoint } : {}),
      }
    }

    function parseCosReceiptFence(code, streaming = false) {
      const raw = typeof code === 'string' ? code : ''
      const trimmed = raw.trim()
      if (!trimmed) {
        return streaming
          ? { phase: 'streaming', receipt: null, parsedRaw: null, raw, error: '' }
          : { phase: 'invalid', receipt: null, parsedRaw: null, raw, error: 'empty' }
      }
      let parsed = null
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        return streaming
          ? { phase: 'streaming', receipt: null, parsedRaw: null, raw, error: '' }
          : { phase: 'invalid', receipt: null, parsedRaw: null, raw, error: 'syntax' }
      }
      const receipt = normalizeCosReceipt(parsed)
      if (!receipt) {
        return streaming
          ? { phase: 'streaming', receipt: null, parsedRaw: null, raw, error: '' }
          : { phase: 'invalid', receipt: null, parsedRaw: null, raw, error: 'schema' }
      }
      return { phase: 'ready', receipt, parsedRaw: parsed, raw, error: '' }
    }

    const COS_DC_GRANT_TIERS = ['read_only', 'edit_verify', 'edit_commit', 'edit_commit_push']
    const COS_DC_CAP_KEYS = new Set(['read', 'edit', 'verify', 'card_receipt', 'git_commit', 'git_push', 'service_restart'])

    function pathTailName(p) {
      const clean = String(p ?? '').trim().replace(/[\\/]+$/, '')
      if (!clean) return ''
      const parts = clean.split(/[\\/]/)
      return parts[parts.length - 1] || clean
    }

    function shortFolderPath(p) {
      const clean = String(p ?? '').trim().replace(/[\\/]+$/, '')
      if (!clean) return ''
      const parts = clean.split(/[\\/]/).filter(Boolean)
      return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : clean
    }

    function parseNoteBullet(rawLine) {
      const body = rawLine.slice(2).trim()
      if (!body) return null
      let splitIdx = body.indexOf('.md (')
      if (splitIdx !== -1) splitIdx += 3
      else if (body.endsWith(')')) splitIdx = body.indexOf(' (')
      if (splitIdx > 0 && body.endsWith(')')) {
        const path = body.slice(0, splitIdx).trim()
        const title = body.slice(splitIdx + 2, -1).trim()
        const fileName = pathTailName(path)
        return { path, fileName, title: title || fileName }
      }
      const fileName = pathTailName(body)
      return { path: body, fileName, title: fileName }
    }

    function normalizeTaskPointer(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      const uid = typeof raw.uid === 'string' ? raw.uid.trim() : ''
      const path = typeof raw.path === 'string' ? raw.path.trim() : ''
      const rev = typeof raw.rev === 'number' && Number.isSafeInteger(raw.rev) ? raw.rev : null
      if (!id && !uid) return null
      return { uid, id, path, rev }
    }

    function normalizePathArray(raw) {
      if (!Array.isArray(raw)) return null
      const out = []
      const seen = new Set()
      for (const item of raw) {
        if (typeof item !== 'string') continue
        const clean = item.trim()
        if (!clean || seen.has(clean)) continue
        seen.add(clean)
        out.push(clean)
      }
      return out
    }

    function parseCosDispatchContext(rawText, fallbackData = null) {
      const trimmed = typeof rawText === 'string' ? rawText.trim() : ''
      if (!trimmed && !fallbackData) return null
      const lines = trimmed ? trimmed.split(/\r?\n/) : []
      let shared = null
      let binding = null
      let mode = ''
      let inNotes = false
      let expectNoteHint = false
      let pendingBindingJson = false

      for (const rawLine of lines) {
        const ln = rawLine.trim()
        if (!ln) {
          if (mode === 'shared') {
            mode = ''
            inNotes = false
            expectNoteHint = false
          }
          continue
        }
        if (ln === '[Desk shared context]') {
          mode = 'shared'
          inNotes = false
          expectNoteHint = false
          pendingBindingJson = false
          if (!shared) {
            shared = {
              deskName: '',
              deskId: '',
              wikiIndexPath: '',
              wikiPages: [],
              recentNotes: [],
              writableNotePath: '',
              workerNotesDir: '',
              executionNote: '',
            }
          }
          continue
        }
        if (ln === '[Task binding]') {
          mode = 'binding'
          inNotes = false
          expectNoteHint = false
          pendingBindingJson = true
          continue
        }
        if (mode === 'shared' && shared) {
          if (ln.startsWith('Desk: ')) {
            inNotes = false
            expectNoteHint = false
            const val = ln.slice(6).trim()
            const m = val.match(/^(.+?)\s+\(([^()]+)\)$/)
            if (m) {
              shared.deskName = m[1].trim()
              shared.deskId = m[2].trim()
            } else {
              shared.deskName = val
            }
          } else if (ln.startsWith('Shared Wiki (read-only reference): ')) {
            inNotes = false
            expectNoteHint = false
            shared.wikiIndexPath = ln.slice(35).trim()
          } else if (ln.startsWith('Shared Wiki: ')) {
            inNotes = false
            expectNoteHint = false
            shared.wikiIndexPath = ln.slice(13).trim()
          } else if (ln.startsWith('Wiki pages: ')) {
            inNotes = false
            expectNoteHint = false
            const seen = new Set(shared.wikiPages)
            for (const part of ln.slice(12).split(',')) {
              const p = part.trim()
              if (p && !seen.has(p)) {
                seen.add(p)
                shared.wikiPages.push(p)
              }
            }
          } else if (ln.startsWith('Recent sibling worker notes')) {
            inNotes = true
            expectNoteHint = false
          } else if (inNotes && ln.startsWith('- ')) {
            const note = parseNoteBullet(ln)
            if (note) shared.recentNotes.push(note)
          } else if (ln.startsWith('Writable worker note path: ')) {
            inNotes = false
            expectNoteHint = true
            shared.writableNotePath = ln.slice(27).trim()
          } else if (expectNoteHint && ln.startsWith('If you uncover reusable ')) {
            expectNoteHint = false
          } else if (ln.startsWith('Worker notes directory: ')) {
            inNotes = false
            expectNoteHint = false
            shared.workerNotesDir = ln.slice(24).trim()
          } else if (ln.startsWith('Execution target note: ')) {
            inNotes = false
            expectNoteHint = false
            shared.executionNote = ln.slice(23).trim()
          }
          continue
        }
        if (mode === 'binding' && pendingBindingJson) {
          pendingBindingJson = false
          if (ln.startsWith('{') && ln.endsWith('}')) {
            try {
              const obj = JSON.parse(ln)
              if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                const rawTier = typeof obj.grantTier === 'string' ? obj.grantTier.trim().toLowerCase() : ''
                const grantTier = COS_DC_GRANT_TIERS.includes(rawTier) ? rawTier : null
                const writePaths = normalizePathArray(obj.writePaths)
                const readPaths = normalizePathArray(obj.readPaths)
                const writeScope = typeof obj.writeScope === 'string' ? obj.writeScope.trim() : ''
                const targetStage = typeof obj.targetStage === 'string' ? obj.targetStage.trim() : ''
                const capabilities = Array.isArray(obj.capabilities)
                  ? [...new Set(obj.capabilities.filter(c => typeof c === 'string' && c.trim()).map(c => c.trim()))]
                  : []
                const inputs = Array.isArray(obj.inputs)
                  ? obj.inputs.map(normalizeTaskPointer).filter(Boolean)
                  : []
                const inferredReadOnly = !grantTier
                  && ((Array.isArray(writePaths) && writePaths.length === 0) || /\bread-only\b/i.test(writeScope))
                binding = {
                  dispatchId: typeof obj.dispatchId === 'string' ? obj.dispatchId.trim() : '',
                  boundTask: normalizeTaskPointer(obj.boundTask),
                  inputs,
                  grantTier,
                  inferredReadOnly,
                  capabilities,
                  writeScope,
                  targetStage,
                  allowedBranch: typeof obj.allowedBranch === 'string' && obj.allowedBranch.trim() ? obj.allowedBranch.trim() : null,
                  requestedBaseRef: typeof obj.requestedBaseRef === 'string' && obj.requestedBaseRef.trim() ? obj.requestedBaseRef.trim() : null,
                  readPaths,
                  writePaths,
                }
              }
            } catch {}
          }
        }
      }

      if (shared && !shared.deskName && !shared.deskId && !shared.wikiIndexPath && shared.wikiPages.length === 0 && shared.recentNotes.length === 0) {
        shared = null
      }
      if (!shared && !binding) {
        if (!fallbackData) return null
        if (fallbackData.hasShared) {
          shared = {
            deskName: typeof fallbackData.deskName === 'string' ? fallbackData.deskName : '',
            deskId: typeof fallbackData.deskId === 'string' ? fallbackData.deskId : '',
            wikiIndexPath: fallbackData.hasWiki ? 'index.md' : '',
            wikiPages: [],
            recentNotes: [],
            writableNotePath: '',
            workerNotesDir: '',
            executionNote: '',
          }
        }
        if (fallbackData.hasBinding) {
          const rawTier = typeof fallbackData.grantTier === 'string' ? fallbackData.grantTier.trim().toLowerCase() : ''
          const grantTier = COS_DC_GRANT_TIERS.includes(rawTier) ? rawTier : null
          binding = {
            dispatchId: '',
            boundTask: fallbackData.taskId ? { uid: '', id: fallbackData.taskId, path: '', rev: null } : null,
            inputs: [],
            grantTier,
            inferredReadOnly: false,
            capabilities: [],
            writeScope: '',
            targetStage: '',
            allowedBranch: null,
            requestedBaseRef: null,
            readPaths: null,
            writePaths: null,
          }
        }
      }
      if (!shared && !binding) return null
      return {
        shared,
        binding,
        raw: trimmed,
        leading: Boolean(fallbackData?.leading),
      }
    }


    const cleanStr = (v, max = 240) => {
      if (typeof v !== 'string') return ''
      const s = v.replace(/\s+/g, ' ').trim()
      return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s
    }

    const cleanRawStr = (v, max = 240) => {
      if (typeof v !== 'string') return ''
      const s = v.trim()
      return s ? s.slice(0, max) : ''
    }

    const shortSid = sid => (typeof sid === 'string' && sid.length > 16 ? `${sid.slice(0, 8)}…${sid.slice(-4)}` : String(sid || ''))

    const extractContentText = content => {
      if (typeof content === 'string') return content
      if (!Array.isArray(content)) return ''
      return content
        .filter(c => c && typeof c === 'object' && c.type === 'text' && typeof c.text === 'string')
        .map(c => c.text)
        .join('\n')
    }

    const WORKER_UPDATE_KV_RE = /(?:^|\|\s*)(?:outcome|receipt|card|hostGit|autoStage|anomaly)=/i
    const WORKER_TRAILING_META_RE = /\s*\((?:(?:coordinator[-_\s]?only|ready)\s*;\s*)?(?:worker|outcome|receipt|card|hostGit|autoStage|anomaly)=[^)]+\)\s*$/iu

    const parseWorkerMetaFields = metaStr => {
      const fields = {}
      for (const part of String(metaStr || '').split(/\s*[|;]\s*/)) {
        const eq = part.indexOf('=')
        if (eq <= 0) continue
        const key = part.slice(0, eq).trim().toLowerCase()
        const val = part.slice(eq + 1).trim()
        if (key && val) fields[key] = val
      }
      return fields
    }

    const classifyWorkerMetaStatus = fields => {
      const outcome = (fields.outcome || fields.worker || '').toLowerCase()
      const receipt = (fields.receipt || '').toLowerCase()
      const anomaly = (fields.anomaly || '').trim()
      if (
        anomaly
        || /error|fail/.test(outcome)
        || /\((?:error|failed|invalid)\)|^(?:error|failed|invalid)$/.test(receipt)
      ) {
        return 'error'
      }
      if (
        /needs_attention|blocked|partial|interrupt|warn/.test(outcome)
        || /\((?:blocked|partial|unconfirmed)\)|^(?:missing|unconfirmed|blocked)$/.test(receipt)
      ) {
        return 'warning'
      }
      return 'done'
    }

    const parseWorkerUpdateBullet = (text, section, sessionId = '') => {
      const m = /^\[([^\]]+)\]\s+(.+)$/.exec(text)
      if (!m || !WORKER_UPDATE_KV_RE.test(m[2])) return null
      const ident = m[1].trim()
      const fields = parseWorkerMetaFields(m[2])
      const status = classifyWorkerMetaStatus(fields)
      const isAttn = status === 'error' || status === 'warning'
      return {
        status,
        identifier: ident,
        title: '',
        detail: isAttn ? (status === 'error' ? 'error' : 'needs_attention') : 'turn_ready',
        sessionId,
        kind: isAttn ? 'needs_attention' : 'turn_ready',
        section,
        workerMeta: fields,
      }
    }

    const parseBulletItem = (rawLine, section) => {
      const line = rawLine.replace(/^\s*-\s+/, '').trim()
      if (!line) return null
      const sessMatch = /\(?session=([^\s)]+)\)?/i.exec(line)
      const sessionId = sessMatch ? sessMatch[1] : ''
      const withoutSess = sessMatch ? line.replace(sessMatch[0], '').trim() : line

      const workerBullet = parseWorkerUpdateBullet(withoutSess, section, sessionId)
      if (workerBullet) return workerBullet

      const attnM = /^\[NEEDS_ATTENTION\]\s+(\S+)(?:\s+\([^)]+\))?\s+"([^"]*)"(.*)$/.exec(withoutSess)
      if (attnM) {
        const reasonM = /\breason=([^\s]+)/.exec(attnM[3] || '')
        const reason = reasonM ? reasonM[1] : 'blocked'
        return {
          status: reason === 'error' ? 'error' : 'warning',
          identifier: attnM[1],
          title: attnM[2] || attnM[1],
          detail: reason,
          sessionId,
          kind: 'needs_attention',
          section,
        }
      }

      const runM = /^\[RUNNING\]\s+(\S+)(?:\s+\([^)]+\))?\s+"([^"]*)"/.exec(withoutSess)
      if (runM) {
        return {
          status: 'ongoing',
          identifier: runM[1],
          title: runM[2] || runM[1],
          detail: 'running',
          sessionId,
          kind: 'running',
          section,
        }
      }

      const readyM = /^\[READY:([^\]]+)\]\s+(\S+)(?:\s+\([^)]+\))?\s+"([^"]*)"/.exec(withoutSess)
      if (readyM) {
        return {
          status: 'done',
          identifier: readyM[2],
          title: readyM[3] || readyM[2],
          detail: 'ready',
          sessionId,
          kind: 'ready',
          section,
        }
      }

      const rtM = /^\[ROUTINE_DUE\]\s+(\S+)\s+"([^"]*)"/.exec(withoutSess)
      if (rtM) {
        return {
          status: 'warning',
          identifier: rtM[1],
          title: rtM[2] || rtM[1],
          detail: 'routine_due',
          sessionId: '',
          kind: 'routine_due',
          section,
        }
      }

      const revM = /^\[AWAITING_REVIEW\]\s+(\S+)\s+"([^"]*)"(?:\s+stage=([^\s(]+))?/.exec(withoutSess)
      if (revM) {
        return {
          status: 'done',
          identifier: revM[1],
          title: revM[2] || revM[1],
          detail: revM[3] || 'Review',
          sessionId,
          kind: 'awaiting_review',
          section,
        }
      }

      const idleM = /^\[NO_SESSION\]\s+(\S+)\s+"([^"]*)"(?:\s+stage=([^\s(]+))?/.exec(withoutSess)
      if (idleM) {
        return {
          status: 'idle',
          identifier: idleM[1],
          title: idleM[2] || idleM[1],
          detail: idleM[3] || '',
          sessionId: '',
          kind: 'no_session',
          section,
        }
      }

      const retroM = /^\[RETRO_CANDIDATE\]\s+(\S+)\s+(.+)$/.exec(withoutSess)
      if (retroM) {
        return {
          status: 'idle',
          identifier: retroM[1],
          title: retroM[2].trim(),
          detail: 'retro_candidate',
          sessionId,
          kind: 'retro_candidate',
          section,
        }
      }

      const inboxTagM = /^\[([a-z0-9_]+)[:/]([^\]]+)\]\s+(\S+?)[:]?\s+(.+)$/i.exec(withoutSess)
      if (inboxTagM) {
        const tagKind = inboxTagM[1].toLowerCase()
        const ident = inboxTagM[3]
        const summary = inboxTagM[4].trim()
        const st = tagKind === 'needs_attention'
          ? (/error/i.test(summary) ? 'error' : 'warning')
          : (tagKind === 'routine_due' ? 'warning' : (tagKind === 'turn_ready' ? 'done' : 'idle'))
        return {
          status: st,
          identifier: ident,
          title: summary,
          detail: tagKind,
          sessionId,
          kind: tagKind,
          section,
        }
      }

      if (section === 'retro-candidates') {
        const retroShort = /^(\S+)\s+\(([^)]+)\)/.exec(withoutSess)
        if (retroShort) {
          return {
            status: 'idle',
            identifier: retroShort[1],
            title: retroShort[1],
            detail: retroShort[2],
            sessionId,
            kind: 'retro_candidate',
            section,
          }
        }
      }

      const trailingMeta = WORKER_TRAILING_META_RE.exec(withoutSess)
      const cleanedLine = trailingMeta ? withoutSess.slice(0, trailingMeta.index).trim() : withoutSess
      const trailingFields = trailingMeta ? parseWorkerMetaFields(trailingMeta[0].replace(/^\s*\(|\)\s*$/g, '')) : null
      const relayIdent = /^([A-Z][A-Z0-9_-]*-\d+)\b(.*)$/.exec(cleanedLine)
      const metaStatus = trailingFields ? classifyWorkerMetaStatus(trailingFields) : null
      const isAttn = metaStatus === 'error' || metaStatus === 'warning' || /needs attention|blocked|error|failed/i.test(withoutSess)
      const isDone = metaStatus === 'done' || /finished|ready|completed/i.test(withoutSess)
      const resolvedStatus = metaStatus || (/error|failed/i.test(withoutSess) ? 'error' : (isAttn ? 'warning' : (isDone ? 'done' : 'idle')))
      return {
        status: resolvedStatus,
        identifier: relayIdent ? relayIdent[1] : '',
        title: relayIdent ? (relayIdent[2].replace(/^[\s:：-]+/, '').trim() || relayIdent[1]) : cleanedLine,
        detail: isAttn ? 'needs_attention' : (isDone ? 'turn_ready' : ''),
        sessionId,
        kind: isAttn ? 'needs_attention' : (isDone ? 'turn_ready' : 'state_change'),
        section,
      }
    }

    function parseCosContextNotice(data) {
      if (!data || typeof data !== 'object') return null
      const source = data.source && typeof data.source === 'object' ? data.source : null
      const sourceKind = typeof source?.kind === 'string' ? source.kind : ''
      if (!COS_SOURCE_KINDS.has(sourceKind)) return null

      const rawText = extractContentText(data.content).trim()
      const sourceSummary = typeof source?.summary === 'string' ? source.summary.trim() : ''
      let kind = 'radar_sync'
      if (sourceKind === 'chief-of-staff-reply-only') kind = 'reply_only'
      else if (
        sourceKind === 'chief-of-staff-auto-relay'
        || rawText.startsWith('[Chief of Staff Background Relay:')
        || rawText.startsWith('[CoS Relay:')
      ) kind = 'auto_relay'
      else if (rawText.startsWith('[Chief of Staff Shift Handoff:') || /shift\s+(?:handoff|kickoff)/i.test(sourceSummary)) kind = 'shift_handoff'

      let deskId = ''
      let deskName = ''
      let loopMode = ''
      let loopPlaybookPath = ''
      const xmlDesk = /<chief-of-staff-context\s+desk="([^"]+)"/.exec(rawText)
      if (xmlDesk) deskId = xmlDesk[1]
      const loopTag = /<chief-of-staff-loop\s+desk="([^"]+)"\s+loop="([^"]+)"\s+mode="([^"]+)"/.exec(rawText)
      if (loopTag) {
        if (!deskId) deskId = loopTag[1]
        kind = 'loop_run'
        loopMode = loopTag[3]
      }
      const headM = /^\[(?:Chief of Staff (?:Shift Handoff|Background Relay)|CoS Relay):\s*(.+?)\s*\(([^)]+)\)\]/.exec(rawText)
      if (headM) {
        deskName = headM[1].trim()
        deskId = headM[2].trim()
      }

      let scopedProjects = ''
      let wikiIndex = ''
      let handoffNote = ''
      let allClear = false
      let relaySource = ''
      let authTier = ''
      const items = []
      const seenKeys = new Set()
      const pushItem = it => {
        if (!it) return
        const k = `${it.kind}:${it.identifier}:${it.sessionId}:${it.title}`
        if (seenKeys.has(k)) return
        seenKeys.add(k)
        items.push(it)
      }

      const lines = rawText.split(/\r?\n/)
      let curSection = ''
      let inFence = false
      let curMail = null
      let curExt = null
      let curWorker = null
      const flushWorker = () => {
        if (!curWorker) return
        pushItem(curWorker)
        curWorker = null
      }
      const flushMail = () => {
        if (!curMail) return
        pushItem({
          status: curMail.mailKind === 'escalation' ? 'warning' : 'done',
          identifier: curMail.from || curMail.mailId || 'mail',
          title: curMail.subject || curMail.mailKind || 'Desk Mail',
          detail: curMail.mailKind || 'desk_mail',
          sessionId: '',
          kind: 'desk_mail',
          section: 'cos-desk-mail',
        })
        curMail = null
      }
      const flushExt = () => {
        if (!curExt) return
        const evType = curExt.eventType || ''
        const status = /failed|error/i.test(evType)
          ? 'error'
          : (/attention|warn/i.test(evType) ? 'warning' : 'done')
        pushItem({
          status,
          identifier: curExt.trigger || curExt.projectSlug || curExt.source || curExt.eventId || 'event',
          title: curExt.subject || evType || curExt.source || 'External Event',
          detail: evType || curExt.source || '',
          sessionId: '',
          kind: curExt.source === 'paseo-hub' ? 'paseo_event' : 'router_event',
          section: curExt.section || 'cos-external-event',
        })
        curExt = null
      }
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line || line.startsWith('<chief-of-staff-context') || line === '</chief-of-staff-context>' || line.startsWith('<chief-of-staff-loop') || line === '</chief-of-staff-loop>') continue
        if (line.startsWith('~~~')) {
          if (!inFence) {
            inFence = true
            curSection = line.replace(/^~~~+\S*\s*/, '').trim()
          } else {
            flushWorker()
            flushMail()
            flushExt()
            inFence = false
            curSection = ''
          }
          continue
        }
        if (inFence) {
          if (/All tracked active tasks and due routines in this desk are currently clear/i.test(line)) {
            allClear = true
            continue
          }
          if (curSection === 'wiki-index-preview') continue
          if (curSection === 'worker-updates') {
            if (line.startsWith('- ')) {
              flushWorker()
              const parsed = parseBulletItem(line, curSection)
              if (parsed) curWorker = parsed
              continue
            }
            if (curWorker) {
              if (line.startsWith('summary:')) {
                const sum = line.slice('summary:'.length).trim()
                if (sum) curWorker.title = sum
                continue
              }
              if (line.startsWith('unverified:')) {
                const unv = line.slice('unverified:'.length).trim()
                if (unv && !curWorker.title) curWorker.title = unv
                continue
              }
              if (line.startsWith('checks:') || line.startsWith('changed:') || line.startsWith('ruledOut:')) {
                continue
              }
            }
            continue
          }
          if (curSection === 'cos-loop-playbook') {
            const pbHdr = /^loopId=(\S+)\s+path=wiki\/(\S+)\s+mode=(\S+)/i.exec(line)
            if (pbHdr) {
              if (!loopPlaybookPath) loopPlaybookPath = pbHdr[2]
              if (!loopMode) loopMode = pbHdr[3]
              pushItem({
                status: pbHdr[3] === 'autonomy_l2' ? 'warning' : 'done',
                identifier: pbHdr[1],
                title: `wiki/${pbHdr[2]}`,
                detail: pbHdr[3],
                sessionId: '',
                kind: 'loop_playbook',
                playbookPath: pbHdr[2],
                section: 'cos-loop-playbook',
              })
            }
            continue
          }
          if (curSection === 'cos-desk-mail') {
            if (line === '---') {
              flushMail()
              continue
            }
            const hdr = /^mailId=(\S+)\s+from=(.+?)\s+kind=([a-z0-9_]+)/i.exec(line)
            if (hdr) {
              flushMail()
              curMail = { mailId: hdr[1], from: hdr[2].trim(), mailKind: hdr[3].toLowerCase(), subject: '' }
            } else if (curMail && line.startsWith('subject:')) {
              curMail.subject = line.slice('subject:'.length).trim()
            }
            continue
          }
          if (curSection === 'cos-paseo-event' || curSection === 'cos-router-event' || curSection === 'cos-external-event') {
            const evHdr = /^eventId=(\S+)\s+source=(\S+)/i.exec(line)
            if (evHdr) {
              flushExt()
              const typeM = /\btype=(\S+)/i.exec(line)
              const slugM = /\bprojectSlug=(\S+)/i.exec(line)
              const trigM = /\btrigger=(\S+)/i.exec(line)
              curExt = {
                eventId: evHdr[1],
                source: evHdr[2],
                eventType: typeM ? typeM[1] : '',
                projectSlug: slugM ? slugM[1] : '',
                trigger: trigM ? trigM[1] : '',
                subject: '',
                section: curSection,
              }
              if (!relaySource) relaySource = curExt.source
            } else if (curExt && line.startsWith('subject:')) {
              curExt.subject = line.slice('subject:'.length).trim()
            }
            continue
          }
          if (line.startsWith('- ')) pushItem(parseBulletItem(line, curSection))
          continue
        }
        const extSrcM = /^Incoming external desk event from\s+(\S+)\s+\(/i.exec(line)
        if (extSrcM) {
          relaySource = extSrcM[1]
          continue
        }
        if (/^Incoming cross-desk\s+/i.test(line)) {
          relaySource = 'desk_mail'
          continue
        }
        if (line.startsWith('[Authorization: L2 Scoped Dispatch]')) {
          authTier = 'L2'
          continue
        }
        if (line.startsWith('[Authorization: L3 Read-only]') || line.startsWith('Tools that dispatch workers or mutate files are blocked in this single read-only relay turn.')) {
          if (!authTier) authTier = 'L3'
          continue
        }
        if (line.startsWith('Scoped projects:')) {
          scopedProjects = line.slice('Scoped projects:'.length).trim()
        } else if (line.startsWith('Standalone domain workspace:')) {
          scopedProjects = line.slice('Standalone domain workspace:'.length).trim()
        } else if (line.startsWith('Wiki index:')) {
          wikiIndex = line.slice('Wiki index:'.length).trim()
        } else if (line.startsWith('Shift handoff note:')) {
          handoffNote = line.slice('Shift handoff note:'.length).trim()
        } else if (line.startsWith('- ')) {
          pushItem(parseBulletItem(line, kind))
        }
      }
      flushWorker()
      flushMail()
      flushExt()

      return {
        kind,
        deskId,
        deskName,
        sourceSummary,
        relaySource,
        authTier,
        scopedProjects,
        wikiIndex,
        handoffNote,
        allClear,
        loopMode,
        loopPlaybookPath,
        items,
        rawText,
      }
    }

    const normalizeToolName = raw => {
      if (typeof raw !== 'string') return ''
      const s = raw.trim()
      if (RECEIPT_TOOLS.has(s)) return s
      const tail = s.split(/[.:/]|__/).pop() || ''
      return RECEIPT_TOOLS.has(tail) ? tail : ''
    }

    const parseBlockArgs = block => {
      const raw = block?.kind === 'tool-result' ? (block.call?.argsRaw ?? block.args?.raw) : (block?.argsRaw ?? block?.args?.raw)
      if (typeof raw === 'string' && raw.trim()) {
        try { const p = JSON.parse(raw); if (p && typeof p === 'object' && !Array.isArray(p)) return p } catch {}
      }
      if (typeof block?.args?.parsed === 'function') {
        try { const p = block.args.parsed(); if (p && typeof p === 'object' && !Array.isArray(p)) return p } catch {}
      }
      return {}
    }

    const isArtifactId = value => typeof value === 'string' && /^[\w-]{1,160}$/.test(value)
    const looksLikeIdent = s => typeof s === 'string' && /^[A-Z][A-Z0-9_]{1,11}-\d+$/i.test(s.trim())
    const RAW_UID_RE = /\b(?:tsk|stg|chn|prj)_[a-z0-9_-]+\b/i
    const isRawUid = s => typeof s === 'string' && RAW_UID_RE.test(s)
    const stripRawUids = s => (typeof s === 'string' ? s.replace(/\b(?:tsk|stg|chn|prj)_[a-z0-9_-]+\b/gi, '').replace(/\brev\s+\d+\b/gi, '').replace(/\s{2,}/g, ' ').trim() : '')
    const readableTaskId = (id, uid) => {
      if (typeof id === 'string' && id.trim() && !isRawUid(id)) return id.trim()
      if (typeof uid === 'string' && uid.trim() && !isRawUid(uid)) return uid.trim()
      return ''
    }
    const STAGE_UID_TO_KEY = {
      stg_todo: 'sg_todo',
      stg_prog: 'sg_prog',
      stg_progress: 'sg_prog',
      stg_in_progress: 'sg_prog',
      stg_wait: 'sg_wait',
      stg_waiting: 'sg_wait',
      stg_rev: 'sg_rev',
      stg_review: 'sg_rev',
      stg_done: 'sg_done',
      stg_canc: 'sg_canc',
      stg_cancelled: 'sg_canc',
    }
    const formatTargetStageText = (trFn, stageLabelFn, raw) => {
      if (typeof raw !== 'string') return ''
      const s = raw.trim()
      if (!s) return ''
      const mappedKey = STAGE_UID_TO_KEY[s.toLowerCase()]
      if (mappedKey) return trFn(mappedKey)
      const cleaned = stripRawUids(s)
      if (!cleaned) return ''
      return stageLabelFn ? stageLabelFn(trFn, cleaned) : cleaned
    }
    const receiptTitle = raw => typeof raw === 'string' && !/(?:^|\s)(?:~?\/|\w:[\\/])|[\r\n]/.test(raw) ? cleanStr(raw, 160) : ''

    const resultDisplay = (raw, kind, id) => (
      raw?.v === 1 && raw.kind === kind && (!id || !raw.id || id === raw.id) ? raw : null
    )

    const taskSnapshot = (p, args, linked = false) => {
      const task = p?.task
      const ref = String((linked ? p?.linkedTask : task?.id || p?.taskId || p?.dispatch?.taskId) || args.taskId || '')
      const taskId = looksLikeIdent(ref) ? '' : ref
      const worker = resultDisplay(p?.display, 'worker', p?.sessionId)
      const display = resultDisplay(linked || worker ? p?.related : p?.display, 'task', taskId)
      const identifier = display?.identifier || (!linked && (task?.identifier || p?.identifier || p?.dispatch?.identifier || args.identifier))
      return {
        taskId,
        identifier: looksLikeIdent(identifier) ? identifier.trim() : looksLikeIdent(ref) ? ref : '',
        title: receiptTitle(display?.title || (!linked && (task?.title || p?.title || p?.dispatch?.title || worker?.title || args.title))),
        projectId: cleanStr(display?.projectId || task?.projectId || p?.dispatch?.projectId || (!linked && (p?.projectId || args.projectId))),
        projectName: cleanStr(display?.projectName, 100),
        statusId: cleanStr(display?.statusId || task?.statusId),
        stage: cleanStr(display?.stageName || task?.stage || (!linked && p?.stage), 100),
      }
    }

    const pathList = value => Array.isArray(value) ? value.filter(p => typeof p === 'string' && p.trim()).join('\n') : ''
    const isInterrupt = it => it.op === 'steer' && it.behavior === 'interrupt'
    const unknownResult = res => isUnknownActionResult(res)
    const retryBlocked = res => unknownResult(res)
    const resendOnly = res => res?.sendStatus === 'failed' && !unknownResult(res)
    const successfulReceipt = r => r.status === 'ok' && !r.startFailed && !r.bookkeepingPending && !unknownResult(r)
      && (r.kind !== 'steer' || r.behavior !== 'interrupt' || r.cancelled || r.alreadyIdle)

    const normMatchTitle = raw => (typeof raw === 'string' ? raw.trim().toLowerCase().replace(/\s+/g, ' ') : '')
    const sameId = (x, y) => Boolean(x && y && x === y)
    const extractReceiptErrorText = (payload, block, text) => {
      const raw = [payload?.message, payload?.error, block?.error?.message, text].find(v => typeof v === 'string' && v.trim()) || ''
      if (!raw) return ''
      const cut = raw.trim().split(/\r?\nReceived arguments:\r?\n/)[0]
      return cleanStr(cut.replace(/^(?:Error:\s*)+/i, '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim(), 240)
    }
    const sameReceiptTarget = (prev, next) => {
      const a = prev.item
      const b = next.item
      if (a.kind !== b.kind || (a.deskId && b.deskId && a.deskId !== b.deskId)) return false
      if (a.kind === 'board' && a.action !== b.action) return false
      if (a.kind === 'shift') return true
      if (a.kind === 'artifact') return sameId(a.artifactId, b.artifactId) || sameId(prev.matchTitle, next.matchTitle)
      if (a.kind === 'steer' && sameId(a.sessionId, b.sessionId)) return true
      return sameId(a.taskId, b.taskId)
        || sameId(a.identifier?.toLowerCase(), b.identifier?.toLowerCase())
        || (a.kind === 'dispatch' && sameId(prev.idempotencyKey, next.idempotencyKey))
        || sameId(prev.matchTitle, next.matchTitle)
    }
    const withRetryMeta = (item, retriedCount, retriedError) => (
      retriedCount > 0 ? { ...item, retriedCount, ...(retriedError ? { retriedError } : {}) } : item
    )

    function collectTurnCosReceipts(snapshot, turn, isCosSession = false, extractToolTextFn = null) {
      const turnNum = typeof turn === 'number' ? turn : turn?.turn
      if (!snapshot || typeof turnNum !== 'number') return EMPTY_ARR
      const keys = snapshot.locations?.getTurn?.(turnNum)
      if (!Array.isArray(keys) || keys.length === 0) return EMPTY_ARR

      const seenCallIds = new Set()
      const rawList = []
      const pushReceipt = (item, matchTitle = '', idempotencyKey = '') => {
        rawList.push({ item, matchTitle: normMatchTitle(matchTitle), idempotencyKey })
      }

      const visit = (block, depth) => {
        if (!block || typeof block !== 'object' || depth > MAX_SUBCALL_DEPTH) return
        const callId = typeof block.callId === 'string' ? block.callId : ''
        if (callId) {
          if (seenCallIds.has(callId)) return
          seenCallIds.add(callId)
        }

        const tool = normalizeToolName(block.name || block.call?.name || '')
        if (tool) {
          const args = parseBlockArgs(block)
          const settled = block.kind === 'tool-result'
          const interrupted = settled && block.error?.code === 'interrupted'
          const text = settled && extractToolTextFn ? extractToolTextFn(block) : ''
          let payload = null
          if (text) {
            try {
              const p = JSON.parse(text)
              if (p && typeof p === 'object') payload = p
            } catch {}
          }
          const isError = settled && !interrupted && (block.isError === true || payload?.ok === false)
          const status = !settled ? 'running' : (interrupted ? 'stopped' : (isError ? 'error' : 'ok'))
          const deskId = String(payload?.deskId || payload?.desk?.id || args.deskId || '')
          const error = status === 'error' ? extractReceiptErrorText(payload, block, text) : ''
          const base = { callId, status, deskId, ...(error ? { error } : {}) }

          if (status !== 'stopped' && tool === 'cos_dispatch') {
            const task = taskSnapshot(payload, args)
            const sessionId = String(payload?.sessionId || '')
            const target = sessionId || task.taskId || task.identifier
            pushReceipt({
              ...base, ...task, kind: 'dispatch', sessionId,
              key: callId || `dispatch:${target}`,
              dedupeKey: target ? `dispatch:${deskId}:${target}` : '',
              workerTier: settled ? normalizeResolvedTier(payload?.workerTier) : normalizeWorkerTier(args.workerTier),
              modelSelection: normalizeModelSel(settled ? payload?.modelSelection : args.modelSelection),
              workerTierFallback: payload?.workerTierFallback === true,
              useWorktree: payload?.useWorktree,
              branchName: cleanStr(payload?.branchName, 128),
              grantTier: cleanStr(payload?.grantTier || args.grantTier, 32),
              allowedBranch: cleanStr(payload?.allowedBranch || args.allowedBranch, 128),
              executionTarget: cleanStr(payload?.executionTarget, 40),
              targetHost: cleanStr(payload?.targetHost, 120),
              requestedExecutionTarget: cleanStr(payload?.requestedExecutionTarget, 40),
              requestedTargetHost: cleanStr(payload?.requestedTargetHost, 120),
              executionDegraded: payload?.executionDegraded === true,
              executionWarning: payload?.executionWarning && typeof payload.executionWarning === 'object'
                ? { code: cleanStr(payload.executionWarning.code, 80), message: cleanStr(payload.executionWarning.message, 240) }
                : null,
              roleId: cleanStr(payload?.roleId, 128),
              bookkeepingPending: payload?.bookkeepingPending === true,
              unknown: payload?.unknown === true,
              code: payload?.code,
            }, task.title || args.title || payload?.title || payload?.task?.title || payload?.dispatch?.title, cleanStr(args.idempotencyKey, 160))
          } else if (status !== 'stopped' && tool === 'cos_steer') {
            const task = taskSnapshot(payload, args)
            const sessionId = String(payload?.sessionId || args.sessionId || '')
            pushReceipt({
              ...base, ...task, kind: 'steer', sessionId,
              key: callId || `steer:${sessionId || task.taskId}:${rawList.length}`,
              behavior: normalizeSteerBehavior(payload?.behavior ?? args.behavior),
              alreadyIdle: payload?.alreadyIdle === true,
              cancelled: payload?.cancelled === true,
              prompted: payload?.prompted === true,
              stopStatus: payload?.stopStatus,
              sendStatus: payload?.sendStatus,
              clearedCount: payload?.clearedCount,
            }, task.title || args.title || payload?.title || payload?.task?.title)
          } else if (status !== 'stopped' && tool === 'cos_artifact') {
            const artifactId = isArtifactId(payload?.artifactId) ? payload.artifactId : ''
            const display = resultDisplay(payload?.display, 'artifact', artifactId)
            const title = receiptTitle(display?.title || payload?.title || args.title)
            pushReceipt({
              ...base, kind: 'artifact', artifactId,
              key: callId || `artifact:${artifactId || rawList.length}`,
              dedupeKey: artifactId ? `artifact:${artifactId}` : '',
              title,
              related: payload?.linkedTask ? taskSnapshot(payload, args, true) : null,
            }, title || args.title || payload?.title)
          } else if (status !== 'stopped' && tool === 'cos_shift') {
            const sessionId = String(payload?.sessionId || '')
            const display = resultDisplay(payload?.display, 'desk', deskId)
            pushReceipt({
              ...base, kind: 'shift', sessionId,
              key: callId || `shift:${sessionId || 'pending'}`,
              dedupeKey: sessionId ? `shift:${sessionId}` : '',
              title: receiptTitle(display?.deskName || display?.title || payload?.desk?.name),
              handedOver: payload?.handedOverWorkers,
              queued: payload?.carriedQueuedMessages,
            })
          }
        }

        if (Array.isArray(block.subCalls)) {
          for (const child of block.subCalls) visit(child, depth + 1)
        }
      }

      for (const nodeKey of keys) {
        const node = snapshot.nodes?.get?.(nodeKey)
        if (node?.kind === 'tool-call' && node.data?.root) visit(node.data.root, 0)
      }

      if (rawList.length === 0) return EMPTY_ARR
      const folded = []
      for (const entry of rawList) {
        if (successfulReceipt(entry.item)) {
          let retriedCount = entry.item.retriedCount || 0
          let retriedError = entry.item.retriedError || ''
          for (let i = folded.length - 1; i >= 0; i -= 1) {
            if (folded[i].item.status === 'error' && sameReceiptTarget(folded[i], entry)) {
              retriedCount += 1 + (folded[i].item.retriedCount || 0)
              if (!retriedError && folded[i].item.error) retriedError = folded[i].item.error
              folded.splice(i, 1)
            }
          }
          entry.item = withRetryMeta(entry.item, retriedCount, retriedError)
        }
        folded.push(entry)
      }

      const deduped = []
      const idxByDedupe = new Map()
      for (const { item } of folded) {
        const key = successfulReceipt(item) && item.dedupeKey
        if (key && idxByDedupe.has(key)) {
          const prev = deduped[idxByDedupe.get(key)]
          deduped[idxByDedupe.get(key)] = withRetryMeta(item, (prev.retriedCount || 0) + (item.retriedCount || 0), item.retriedError || prev.retriedError || '')
        } else {
          if (key) idxByDedupe.set(key, deduped.length)
          deduped.push(item)
        }
      }
      return deduped
    }


    const receiptListSig = list => {
      if (!Array.isArray(list) || list.length === 0) return ''
      return list.map(r => `${r.key}|${r.status}|${r.taskId}|${r.identifier}|${r.sessionId}|${r.artifactId}|${r.count || 0}|${r.retriedCount || 0}|${r.startFailed ? 1 : 0}|${r.bookkeepingPending ? 1 : 0}|${r.workerTier || ''}|${r.modelSelection ? `${r.modelSelection.provider}:${r.modelSelection.model}:${r.modelSelection.reasoningEffort || ''}` : ''}|${r.workerTierFallback ? 1 : 0}|${r.grantTier || ''}|${r.allowedBranch || ''}|${r.branchName || ''}|${r.useWorktree === true ? 1 : (r.useWorktree === false ? 0 : '')}|${r.executionTarget || ''}|${r.targetHost || ''}|${r.executionDegraded ? 1 : 0}|${r.error || ''}`).join(';')
    }

    const DEFAULT_ACTION_OPS = new Set([
      'dispatch', 'mark_done', 'set_stage', 'steer', 'shift', 'run_routine', 'open_artifact',
      'upsert_schedule', 'toggle_schedule', 'upsert_loop', 'toggle_loop', 'delete_loop',
      'pr_comment', 'pr_approve', 'pr_merge', 'pr_fix_ci',
      'start_chain', 'stop_chain', 'resume_chain',
    ])
    const CHAIN_ACTION_OPS = new Set(['start_chain', 'stop_chain', 'resume_chain'])
    const CHAIN_ID_RE = /^chn_[A-Za-z0-9_-]{4,64}$/
    const CHAIN_WORKSPACE_STRATEGIES = new Set(['shared_worktree', 'per_wave_worktree', 'local_direct'])
    const CHAIN_MAX_TASKS = 12
    const PR_SHA_40_RE = /^[0-9a-f]{40}$/i
    const PR_MERGE_METHODS = new Set(['squash', 'merge', 'rebase'])
    const MAX_ACTION_ITEMS = 8

    const ACTION_GRANT_TIERS = ['read_only', 'edit_verify', 'edit_commit', 'edit_commit_push']

    function parseCosActionDetails(raw, opsSet = DEFAULT_ACTION_OPS) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      let deskId = ''
      if (raw.deskId !== undefined) {
        deskId = cleanRawStr(raw.deskId, 64)
        if (!deskId) return null
      }
      if (!Array.isArray(raw.actions) || raw.actions.length < 1 || raw.actions.length > MAX_ACTION_ITEMS) return null
      const seen = new Set()
      const actions = []
      for (const item of raw.actions) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null
        const id = cleanRawStr(item.id, 64)
        if (!id || seen.has(id)) return null
        seen.add(id)
        const op = cleanRawStr(item.op, 32)
        if (!opsSet.has(op)) return null
        const label = cleanRawStr(item.label, 120)
        const reason = cleanRawStr(item.reason, 180)
        const group = cleanRawStr(item.group, 48)
        const base = {
          id,
          op,
          label,
          hint: item.display?.v === 1 ? cleanStr(item.display.title, 160) : '',
          ...(typeof item.recommended === 'boolean' ? { recommended: item.recommended } : {}),
          ...(reason ? { reason } : {}),
          ...(group ? { group } : {}),
          ...(typeof item.irreversible === 'boolean' ? { irreversible: item.irreversible } : {}),
          ...(cleanRawStr(item.leaseScope, 40) ? { leaseScope: cleanRawStr(item.leaseScope, 40) } : {}),
          ...(Array.isArray(item.leaseScopes) ? { leaseScopes: item.leaseScopes.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()).slice(0, 8) } : {}),
          ...(cleanRawStr(item.boundaryNote, 200) ? { boundaryNote: cleanRawStr(item.boundaryNote, 200) } : {}),
          ...(cleanRawStr(item.decisionKind, 48) ? { decisionKind: cleanRawStr(item.decisionKind, 48) } : {}),
        }
        const watch = item.watch === 'notify' || item.watch === 'inbox' ? item.watch : undefined
        if (op === 'dispatch') {
          const taskId = cleanRawStr(item.taskId, 128)
          const identifier = cleanRawStr(item.identifier, 64)
          const title = cleanRawStr(item.title, 200)
          if (!taskId && !identifier && !title) return null
          const rawTier = cleanRawStr(item.workerTier, 16).toLowerCase()
          if (rawTier && rawTier !== 'default' && rawTier !== 'fast') return null
          let modelSelection = null
          if (item.modelSelection !== undefined && item.modelSelection !== null) {
            modelSelection = normalizeModelSel(item.modelSelection)
            if (!modelSelection) return null
          }
          const skills = Array.isArray(item.skills)
            ? item.skills.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim()).slice(0, 16)
            : undefined
          let grantTier = ''
          if (item.grantTier !== undefined && item.grantTier !== null && item.grantTier !== '') {
            if (typeof item.grantTier !== 'string') return null
            const cleanGrant = item.grantTier.trim().toLowerCase()
            if (cleanGrant) {
              if (!ACTION_GRANT_TIERS.includes(cleanGrant)) return null
              grantTier = cleanGrant
            }
          }
          const allowedBranch = cleanRawStr(item.allowedBranch, 128)
          const grantReason = cleanRawStr(item.grantReason, 320)
          actions.push({
            ...base,
            taskId,
            identifier,
            title,
            description: cleanRawStr(item.description, 4000),
            projectId: cleanRawStr(item.projectId ?? item.project, 128),
            cwd: cleanRawStr(item.cwd, 512),
            brief: cleanRawStr(item.brief ?? item.prompt, 4000),
            priority: cleanRawStr(item.priority, 16),
            ...(watch ? { watch } : {}),
            ...(typeof item.useWorktree === 'boolean' ? { useWorktree: item.useWorktree } : {}),
            ...(item.force === true ? { force: true } : {}),
            ...(item.allowDuplicate === true ? { allowDuplicate: true } : {}),
            branchName: cleanRawStr(item.branchName, 128),
            baseRef: cleanRawStr(item.baseRef, 128),
            roleId: cleanRawStr(item.roleId, 128),
            readPaths: item.readPaths,
            writePaths: item.writePaths,
            ...(grantTier ? { grantTier } : {}),
            ...(allowedBranch ? { allowedBranch } : {}),
            ...(grantReason ? { grantReason } : {}),
            recommendedWorkerTier: normalizeWorkerTier(item.recommendedWorkerTier),
            workerTierReason: cleanRawStr(item.workerTierReason, 32),
            ...(cleanRawStr(item.engine, 64) ? { engine: cleanRawStr(item.engine, 64) } : {}),
            ...(cleanRawStr(item.acpModeId, 64) ? { acpModeId: cleanRawStr(item.acpModeId, 64) } : {}),
            ...(skills !== undefined ? { skills } : {}),
            ...(rawTier ? { workerTier: rawTier } : {}),
            ...(modelSelection ? { modelSelection } : {}),
          })
        } else if (op === 'mark_done') {
          const taskId = cleanRawStr(item.taskId, 128)
          const identifier = cleanRawStr(item.identifier, 64)
          if (!taskId && !identifier) return null
          actions.push({ ...base, taskId, identifier })
        } else if (op === 'set_stage') {
          const taskId = cleanRawStr(item.taskId, 128)
          const identifier = cleanRawStr(item.identifier, 64)
          const statusId = cleanRawStr(item.statusId, 128)
          const stage = cleanRawStr(item.stage, 64)
          if ((!taskId && !identifier) || (!statusId && !stage)) return null
          actions.push({ ...base, taskId, identifier, statusId, stage })
        } else if (op === 'steer') {
          const sessionId = cleanRawStr(item.sessionId, 128)
          const taskId = cleanRawStr(item.taskId, 128)
          const identifier = cleanRawStr(item.identifier, 64)
          const rawBehavior = cleanRawStr(item.behavior, 32).toLowerCase()
          if (rawBehavior && rawBehavior !== 'followup' && rawBehavior !== 'steer' && rawBehavior !== 'interrupt') return null
          const behavior = rawBehavior || 'followup'
          const message = cleanRawStr(item.message, 2000)
          if (!sessionId && !taskId && !identifier) return null
          if (behavior !== 'interrupt' && !message) return null
          actions.push({ ...base, sessionId, taskId, identifier, message, behavior })
        } else if (op === 'shift') {
          const modelSelection = normalizeModelSel(item.modelSelection)
          actions.push({
            ...base,
            handoffNote: cleanRawStr(item.handoffNote, 400),
            ...(modelSelection ? { modelSelection } : {}),
          })
        } else if (op === 'run_routine') {
          const routineId = cleanRawStr(item.routineId, 128)
          if (!routineId) return null
          actions.push({
            ...base,
            routineId,
            ...(typeof item.autoStart === 'boolean' ? { autoStart: item.autoStart } : {}),
            ...(watch ? { watch } : {}),
          })
        } else if (op === 'open_artifact') {
          const artifactId = item.artifactId
          if (!isArtifactId(artifactId)) return null
          actions.push({ ...base, artifactId })
        } else if (op === 'upsert_schedule') {
          const scheduleId = cleanRawStr(item.scheduleId, 128)
          const key = cleanRawStr(item.key ?? item.scheduleKey, 64)
          const title = cleanRawStr(item.title, 120)
          const cron = cleanRawStr(item.cron, 120)
          const timeZone = cleanRawStr(item.timeZone ?? item.time_zone, 64)
          const prompt = cleanRawStr(item.prompt, 4000)
          if (!scheduleId && !key && !title) return null
          actions.push({
            ...base,
            scheduleId,
            key,
            title,
            cron,
            timeZone,
            prompt,
            ...(typeof item.active === 'boolean' ? { active: item.active } : {}),
          })
        } else if (op === 'toggle_schedule') {
          const scheduleId = cleanRawStr(item.scheduleId, 128)
          const key = cleanRawStr(item.key ?? item.scheduleKey, 64)
          if (!scheduleId && !key) return null
          const active = typeof item.active === 'boolean'
            ? item.active
            : (typeof item.paused === 'boolean' ? !item.paused : undefined)
          actions.push({
            ...base,
            scheduleId,
            key,
            ...(active !== undefined ? { active } : {}),
          })
        } else if (op === 'upsert_loop') {
          const loopId = cleanRawStr(item.loopId, 48)
          const name = cleanRawStr(item.name ?? item.title, 80)
          const cron = cleanRawStr(item.cron, 120)
          const timeZone = cleanRawStr(item.timeZone ?? item.time_zone, 64)
          const mode = cleanRawStr(item.mode, 32)
          if (!loopId && !name) return null
          const maxDispatchesPerRun = typeof item.maxDispatchesPerRun === 'number' && Number.isInteger(item.maxDispatchesPerRun)
            ? item.maxDispatchesPerRun
            : undefined
          const playbookContent = typeof item.playbookContent === 'string' ? item.playbookContent.slice(0, 4000) : ''
          actions.push({
            ...base,
            loopId,
            name,
            cron,
            timeZone,
            mode,
            ...(typeof item.enabled === 'boolean' ? { enabled: item.enabled } : {}),
            ...(typeof item.requireWorktree === 'boolean' ? { requireWorktree: item.requireWorktree } : {}),
            ...(maxDispatchesPerRun !== undefined ? { maxDispatchesPerRun } : {}),
            ...(playbookContent ? { playbookContent } : {}),
            ...(Array.isArray(item.allowedProjects) ? { allowedProjects: item.allowedProjects.filter(p => typeof p === 'string' && p.trim()).slice(0, 16) } : {}),
          })
        } else if (op === 'toggle_loop') {
          const loopId = cleanRawStr(item.loopId ?? item.key, 48)
          if (!loopId) return null
          const enabled = typeof item.enabled === 'boolean'
            ? item.enabled
            : (typeof item.active === 'boolean' ? item.active : (typeof item.paused === 'boolean' ? !item.paused : undefined))
          actions.push({
            ...base,
            loopId,
            ...(enabled !== undefined ? { enabled } : {}),
          })
        } else if (op === 'delete_loop') {
          const loopId = cleanRawStr(item.loopId ?? item.key, 48)
          if (!loopId) return null
          actions.push({ ...base, loopId })
        } else if (PR_ACTION_OPS.has(op)) {
          const repo = cleanRawStr(item.repo, 160)
          const number = Number.isInteger(item.number) ? item.number : null
          if (!repo || !repo.includes('/') || !number || number <= 0) return null
          const host = cleanRawStr(item.host, 128) || 'github.com'
          const expectedHeadSha = cleanRawStr(item.expectedHeadSha, 64)
          const expectedAccount = cleanRawStr(item.expectedAccount, 64)
          if (op === 'pr_comment') {
            const body = cleanRawStr(item.body, 8000)
            if (!body) return null
            actions.push({ ...base, host, repo, number, body, expectedHeadSha, expectedAccount })
          } else if (op === 'pr_approve') {
            if (!PR_SHA_40_RE.test(expectedHeadSha)) return null
            actions.push({ ...base, host, repo, number, expectedHeadSha, expectedAccount, body: cleanRawStr(item.body, 4000), explicitSingleClickOnly: true })
          } else if (op === 'pr_merge') {
            const mergeMethod = cleanRawStr(item.mergeMethod, 16).toLowerCase()
            if (!PR_MERGE_METHODS.has(mergeMethod) || !PR_SHA_40_RE.test(expectedHeadSha)) return null
            actions.push({
              ...base,
              host,
              repo,
              number,
              mergeMethod,
              expectedHeadSha,
              expectedAccount,
              commitTitle: cleanRawStr(item.commitTitle, 256),
              commitMessage: cleanRawStr(item.commitMessage, 4000),
              explicitSingleClickOnly: true,
            })
          } else {
            actions.push({
              ...base,
              host,
              repo,
              number,
              expectedHeadSha,
              projectId: cleanRawStr(item.projectId ?? item.project, 128),
              taskId: cleanRawStr(item.taskId, 128),
              engine: cleanRawStr(item.engine, 64),
              acpModeId: cleanRawStr(item.acpModeId, 64),
              useWorktree: typeof item.useWorktree === 'boolean' ? item.useWorktree : true,
              brief: cleanRawStr(item.brief ?? item.prompt, 4000),
            })
          }
        } else if (op === 'start_chain') {
          if (!Array.isArray(item.taskIds) || item.taskIds.length < 1 || item.taskIds.length > CHAIN_MAX_TASKS) return null
          const taskIds = []
          for (const rawId of item.taskIds) {
            const clean = cleanRawStr(rawId, 128)
            if (!clean) return null
            if (!taskIds.includes(clean)) taskIds.push(clean)
          }
          const maxGrantTier = item.maxGrantTier !== undefined ? cleanRawStr(item.maxGrantTier, 32) : 'edit_verify'
          if (!ACTION_GRANT_TIERS.includes(maxGrantTier)) return null
          const workspaceStrategy = item.workspaceStrategy !== undefined ? cleanRawStr(item.workspaceStrategy, 32) : ''
          if (workspaceStrategy && !CHAIN_WORKSPACE_STRATEGIES.has(workspaceStrategy)) return null
          let ttlMinutes
          if (item.ttlMinutes !== undefined && item.ttlMinutes !== null) {
            const n = Number(item.ttlMinutes)
            if (!Number.isInteger(n) || n < 15 || n > 1440) return null
            ttlMinutes = n
          }
          const grantReason = cleanRawStr(item.grantReason, 320)
          actions.push({
            ...base,
            taskIds,
            maxGrantTier,
            ...(workspaceStrategy ? { workspaceStrategy } : {}),
            ...(ttlMinutes !== undefined ? { ttlMinutes } : {}),
            ...(grantReason ? { grantReason } : {}),
            ...(item.allowTerminalPushOrRestart === true ? { allowTerminalPushOrRestart: true } : {}),
          })
        } else if (op === 'stop_chain') {
          const chainId = cleanRawStr(item.chainId, 80)
          if (!chainId || !CHAIN_ID_RE.test(chainId)) return null
          const stopReason = cleanRawStr(item.reason, 180)
          actions.push({
            ...base,
            chainId,
            ...(stopReason ? { reason: stopReason } : {}),
          })
        } else if (op === 'resume_chain') {
          const chainId = cleanRawStr(item.chainId, 80)
          if (!chainId || !CHAIN_ID_RE.test(chainId)) return null
          const fromTaskId = cleanRawStr(item.fromTaskId, 128)
          let ttlMinutes
          if (item.ttlMinutes !== undefined && item.ttlMinutes !== null) {
            const n = Number(item.ttlMinutes)
            if (!Number.isInteger(n) || n < 15 || n > 1440) return null
            ttlMinutes = n
          }
          actions.push({
            ...base,
            chainId,
            ...(fromTaskId ? { fromTaskId } : {}),
            ...(ttlMinutes !== undefined ? { ttlMinutes } : {}),
          })
        }
      }
      return { deskId, actions }
    }

    const STREAM_ACTION_FIELDS = new Set([
      'id', 'op', 'label', 'reason', 'group', 'taskId', 'identifier', 'title', 'name', 'stage', 'statusId',
      'sessionId', 'routineId', 'artifactId', 'scheduleId', 'key', 'scheduleKey', 'loopId', 'mode',
      'cron', 'timeZone', 'projectId', 'project', 'cwd', 'branchName', 'baseRef', 'priority', 'watch',
      'workerTier', 'recommendedWorkerTier', 'engine', 'acpModeId', 'roleId', 'grantTier', 'allowedBranch', 'grantReason',
      'message', 'behavior', 'handoffNote',
      'host', 'repo', 'expectedHeadSha', 'expectedAccount', 'mergeMethod', 'body', 'commitTitle',
      'chainId', 'maxGrantTier', 'workspaceStrategy', 'fromTaskId',
    ])
    const STREAM_BOOL_FIELDS = new Set([
      'recommended', 'useWorktree', 'autoStart', 'active', 'enabled', 'requireWorktree', 'force', 'allowDuplicate',
      'allowTerminalPushOrRestart',
    ])

    const readJsonString = (src, start) => {
      let out = ''
      let i = start + 1
      while (i < src.length) {
        const ch = src[i]
        if (ch === '"') return { value: out, end: i + 1, closed: true }
        if (ch === '\\') {
          if (i + 1 >= src.length) return { value: out, end: src.length, closed: false }
          const esc = src[i + 1]
          if (esc === '"' || esc === '\\' || esc === '/') { out += esc; i += 2 }
          else if (esc === 'b') { out += '\b'; i += 2 }
          else if (esc === 'f') { out += '\f'; i += 2 }
          else if (esc === 'n') { out += '\n'; i += 2 }
          else if (esc === 'r') { out += '\r'; i += 2 }
          else if (esc === 't') { out += '\t'; i += 2 }
          else if (esc === 'u') {
            if (i + 6 > src.length) return { value: out, end: src.length, closed: false }
            const hex = src.slice(i + 2, i + 6)
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              out += String.fromCharCode(parseInt(hex, 16))
              i += 6
            } else {
              out += esc
              i += 2
            }
          } else {
            out += esc
            i += 2
          }
          continue
        }
        out += ch
        i += 1
      }
      return { value: out, end: src.length, closed: false }
    }

    const normalizeStreamAction = (raw, partial) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      const skills = Array.isArray(raw.skills)
        ? raw.skills.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim()).slice(0, 16)
        : undefined
      const rawGrant = cleanRawStr(raw.grantTier, 32).toLowerCase()
      const grantTier = ACTION_GRANT_TIERS.includes(rawGrant) ? rawGrant : ''
      const allowedBranch = cleanRawStr(raw.allowedBranch, 128)
      const grantReason = cleanRawStr(raw.grantReason, 320)
      const item = {
        id: cleanRawStr(raw.id, 64),
        op: cleanRawStr(raw.op, 32),
        label: cleanRawStr(raw.label, 120),
        ...(typeof raw.recommended === 'boolean' ? { recommended: raw.recommended } : {}),
        reason: cleanRawStr(raw.reason, 180),
        group: cleanRawStr(raw.group, 48),
        taskId: cleanRawStr(raw.taskId, 128),
        identifier: cleanRawStr(raw.identifier, 64),
        title: cleanRawStr(raw.title, 200),
        projectId: cleanRawStr(raw.projectId ?? raw.project, 128),
        cwd: cleanRawStr(raw.cwd, 512),
        stage: cleanRawStr(raw.stage, 64),
        statusId: cleanRawStr(raw.statusId, 128),
        sessionId: cleanRawStr(raw.sessionId, 128),
        routineId: cleanRawStr(raw.routineId, 128),
        ...(typeof raw.autoStart === 'boolean' ? { autoStart: raw.autoStart } : {}),
        artifactId: isArtifactId(raw.artifactId) ? raw.artifactId : '',
        scheduleId: cleanRawStr(raw.scheduleId, 128),
        key: cleanRawStr(raw.key ?? raw.scheduleKey, 64),
        loopId: cleanRawStr(raw.loopId, 48),
        name: cleanRawStr(raw.name, 80),
        mode: cleanRawStr(raw.mode, 32),
        cron: cleanRawStr(raw.cron, 120),
        branchName: cleanRawStr(raw.branchName, 128),
        baseRef: cleanRawStr(raw.baseRef, 128),
        ...(typeof raw.useWorktree === 'boolean' ? { useWorktree: raw.useWorktree } : {}),
        ...(skills !== undefined ? { skills } : {}),
        workerTier: normalizeWorkerTier(raw.workerTier),
        recommendedWorkerTier: normalizeWorkerTier(raw.recommendedWorkerTier),
        ...(cleanRawStr(raw.engine, 64) ? { engine: cleanRawStr(raw.engine, 64) } : {}),
        ...(cleanRawStr(raw.acpModeId, 64) ? { acpModeId: cleanRawStr(raw.acpModeId, 64) } : {}),
        roleId: cleanRawStr(raw.roleId, 128),
        ...(grantTier ? { grantTier } : {}),
        ...(allowedBranch ? { allowedBranch } : {}),
        ...(grantReason ? { grantReason } : {}),
        ...(Array.isArray(raw.writePaths) ? { writePaths: raw.writePaths } : {}),
        ...(normalizeModelSel(raw.modelSelection) ? { modelSelection: normalizeModelSel(raw.modelSelection) } : {}),
        ...(typeof raw.active === 'boolean' ? { active: raw.active } : {}),
        ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
        timeZone: cleanRawStr(raw.timeZone, 64),
        priority: cleanRawStr(raw.priority, 16),
        watch: cleanRawStr(raw.watch, 16),
        force: raw.force === true,
        allowDuplicate: raw.allowDuplicate === true,
        message: Boolean(cleanRawStr(raw.message)),
        behavior: normalizeSteerBehavior(raw.behavior),
        handoffNote: Boolean(cleanRawStr(raw.handoffNote)),
        partial: Boolean(partial),
      }
      const hasAny = Boolean(
        item.op || item.label || item.title || item.name || item.identifier
        || item.taskId || item.sessionId || item.routineId || item.artifactId || item.scheduleId || item.key || item.loopId,
      )
      return hasAny ? item : null
    }

    const parsePartialObjectFields = slice => {
      const out = {}
      let depth = 0
      let i = 0
      while (i < slice.length) {
        const ch = slice[i]
        if (ch === '{' || ch === '[') { depth += 1; i += 1; continue }
        if (ch === '}' || ch === ']') { depth -= 1; i += 1; continue }
        if (ch === '"') {
          const str = readJsonString(slice, i)
          i = str.end
          if (depth === 1 && str.closed) {
            let j = i
            while (j < slice.length && /\s/.test(slice[j])) j += 1
            if (slice[j] === ':') {
              j += 1
              while (j < slice.length && /\s/.test(slice[j])) j += 1
              if (slice[j] === '"') {
                const val = readJsonString(slice, j)
                if (val.closed && STREAM_ACTION_FIELDS.has(str.value)) out[str.value] = val.value
                i = val.end
              } else if (STREAM_BOOL_FIELDS.has(str.value)) {
                if (slice.startsWith('true', j) && (j + 4 >= slice.length || /[\s,}\]]/.test(slice[j + 4]))) {
                  out[str.value] = true
                  i = j + 4
                } else if (slice.startsWith('false', j) && (j + 5 >= slice.length || /[\s,}\]]/.test(slice[j + 5]))) {
                  out[str.value] = false
                  i = j + 5
                }
              } else if (str.value === 'skills' && slice[j] === '[') {
                const arr = []
                let k = j + 1
                while (k < slice.length && slice[k] !== ']') {
                  if (slice[k] === '"') {
                    const elem = readJsonString(slice, k)
                    if (elem.closed && elem.value.trim()) arr.push(elem.value.trim())
                    k = elem.end
                    continue
                  }
                  k += 1
                }
                if (arr.length > 0 || slice[k] === ']') out.skills = arr
                i = slice[k] === ']' ? k + 1 : k
              }
            }
          }
          continue
        }
        i += 1
      }
      return out
    }

    function parseStreamingCosActions(code) {
      if (typeof code !== 'string') return { deskId: '', actions: [] }
      const trimmed = code.trim()
      if (!trimmed) return { deskId: '', actions: [] }
      if (trimmed.endsWith('}')) {
        try {
          const full = JSON.parse(trimmed)
          const rawDetails = full && typeof full === 'object' && !Array.isArray(full) ? full.details : null
          if (rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)) {
            const deskId = cleanRawStr(rawDetails.deskId, 64)
            const list = Array.isArray(rawDetails.actions)
              ? rawDetails.actions.slice(0, MAX_ACTION_ITEMS).map(a => normalizeStreamAction(a, false)).filter(Boolean)
              : []
            return { deskId, actions: list }
          }
        } catch {}
      }

      let deskId = ''
      let actionsStart = -1
      let i = 0
      while (i < trimmed.length) {
        if (trimmed[i] === '"') {
          const key = readJsonString(trimmed, i)
          i = key.end
          if (!key.closed) break
          let j = i
          while (j < trimmed.length && /\s/.test(trimmed[j])) j += 1
          if (trimmed[j] === ':') {
            j += 1
            while (j < trimmed.length && /\s/.test(trimmed[j])) j += 1
            if (key.value === 'deskId' && !deskId && trimmed[j] === '"') {
              const val = readJsonString(trimmed, j)
              if (val.closed) deskId = cleanRawStr(val.value, 64)
              i = val.end
              continue
            }
            if (key.value === 'actions' && trimmed[j] === '[') {
              actionsStart = j + 1
              break
            }
          }
          continue
        }
        i += 1
      }
      if (actionsStart < 0) return { deskId, actions: [] }

      const actions = []
      let pos = actionsStart
      while (pos < trimmed.length && actions.length < MAX_ACTION_ITEMS) {
        while (pos < trimmed.length && /[\s,]/.test(trimmed[pos])) pos += 1
        if (pos >= trimmed.length || trimmed[pos] === ']') break
        if (trimmed[pos] !== '{') { pos += 1; continue }
        const objStart = pos
        let depth = 0
        let objEnd = -1
        while (pos < trimmed.length) {
          const ch = trimmed[pos]
          if (ch === '"') {
            pos = readJsonString(trimmed, pos).end
            continue
          }
          if (ch === '{') depth += 1
          else if (ch === '}') {
            depth -= 1
            if (depth === 0) {
              objEnd = pos + 1
              pos = objEnd
              break
            }
          }
          pos += 1
        }
        if (objEnd > objStart) {
          const rawSlice = trimmed.slice(objStart, objEnd)
          let parsed = null
          try { parsed = JSON.parse(rawSlice) } catch { parsed = parsePartialObjectFields(rawSlice) }
          const item = normalizeStreamAction(parsed, false)
          if (item) actions.push(item)
        } else {
          const item = normalizeStreamAction(parsePartialObjectFields(trimmed.slice(objStart)), true)
          if (item) actions.push(item)
          break
        }
      }
      return { deskId, actions }
    }

    function createChatBlockViews(api, shared) {
      const {
        t, tf, trLookup, stageLabel, reviewDetail, relTime, extractToolText, wrapTip, colorDot, isFn, isComp, isStr,
        btn: mkBtn, copyIdText, toastOk, IconCompass, IconShift, IconBoardMini, useLocaleRev, useSlice, getSnap,
        findViewBySession, clippedText, openSession, openArtifact, openBoardTask, openBoardRoutine, openDeskPanel, openDeskChat,
        openEvidenceGallery, openEvidenceLightbox,
      } = api
      const {
        ct, useChatModelCatalog, useRowContextMenu, dispatchEngineBadgeOf, dispatchModelInfo,
        formatActionErrorText, launchWarning, suggestedTier, watchLabel, steerOutcome, actionPresentation,
        parts, change, actionText, formatModelFull, getLiveIndex, CosDecisionCard,
      } = shared


      function ContextNoticeRow({ role, node, defaultModel, disclosure, inBatch, sessionId, renderFactorySlot, t: stT }) {
        useLocaleRev()
        const tr = stT ?? t
        const payload = node?.source ? node : node?.data
        const notice = React.useMemo(() => parseCosContextNotice(payload), [payload])
        const deskCtx = useSlice(s => ({
          name: notice?.deskId ? (getLiveIndex(s.desks).view(notice.deskId)?.desk?.name || '') : '',
          fromId: notice?.deskId || findViewBySession(s, sessionId, true)?.desk?.id || '',
        }))
        if (!notice || !isFn(renderFactorySlot)) return null

        const deskLabel = notice.deskName || deskCtx.name || ''
        const fromDeskId = deskCtx.fromId
        const title = ct(`nt_${notice.kind}`)
        const entity = deskLabel ? `${title} · ${deskLabel}` : title
        const items = notice.items
        const errorCount = items.filter(it => it.status === 'error').length
        const urgentCount = items.filter(it => it.status === 'warning' || it.status === 'error').length
        const ongoingCount = items.filter(it => it.status === 'ongoing').length

        const stateDot = errorCount > 0
          ? 'error'
          : (urgentCount > 0
              ? 'warning'
              : (ongoingCount > 0 ? 'ongoing' : (notice.allClear || items.some(it => it.status === 'done') ? 'done' : undefined)))
        const icon = notice.kind === 'loop_run'
          ? 'schedule'
          : (notice.relaySource === 'desk_mail' ? 'agent' : (notice.relaySource ? 'webhook' : 'goal'))

        const sourceTagLabel = notice.relaySource === 'paseo-hub'
          ? ct('ntSrcPaseo')
          : (notice.relaySource === 'event-router'
              ? ct('ntSrcRouter')
              : (notice.relaySource === 'desk_mail' ? ct('ntSrcDeskMail') : ''))
        const tierTagLabel = notice.authTier === 'L2'
          ? ct('ntTierL2')
          : (notice.authTier === 'L3' && notice.relaySource ? ct('ntTierL3') : '')
        const loopModeTagLabel = notice.loopMode === 'autonomy_l2'
          ? ct('ntLoopL2')
          : (notice.loopMode === 'report_only' ? ct('ntLoopReport') : '')

        let statusLabel
        let statusTone
        let statusKind = ''
        if (urgentCount > 0) {
          statusLabel = tf(ct, 'ntAttn', { n: urgentCount })
          statusTone = errorCount > 0 ? 'danger' : 'warning'
          statusKind = 'attn'
        } else if (loopModeTagLabel) {
          statusLabel = loopModeTagLabel
          statusTone = notice.loopMode === 'autonomy_l2' ? 'warning' : 'neutral'
          statusKind = 'mode'
        } else if (tierTagLabel) {
          statusLabel = tierTagLabel
          statusTone = notice.authTier === 'L2' ? 'warning' : 'neutral'
          statusKind = 'tier'
        } else if (sourceTagLabel) {
          statusLabel = sourceTagLabel
          statusTone = 'info'
          statusKind = 'source'
        } else if (items.length > 0) {
          statusLabel = tf(ct, 'ntCount', { n: items.length })
          statusTone = 'neutral'
          statusKind = 'count'
        }

        const metadata = []
        if (loopModeTagLabel && statusKind !== 'mode') metadata.push({ label: ct('ntMode'), value: loopModeTagLabel })
        if (sourceTagLabel && statusKind !== 'source') metadata.push({ label: ct('ntSrc'), value: sourceTagLabel })
        if (tierTagLabel && statusKind !== 'tier') metadata.push({ label: ct('ntTier'), value: tierTagLabel })

        const hasTaskLink = it => looksLikeIdent(it.identifier)
          && !['desk_mail', 'router_event', 'paseo_event', 'loop_playbook', 'routine_due'].includes(it.kind)

        const openNoticeItem = it => {
          if (it.kind === 'loop_playbook' && it.playbookPath) openDeskPanel(notice.deskId || fromDeskId || null, null, 'wiki', it.playbookPath)
          else if (it.sessionId) openSession(it.sessionId, fromDeskId)
          else if (it.kind === 'routine_due' && it.identifier) openBoardRoutine({ routineId: it.identifier }, sessionId)
          else if (hasTaskLink(it)) openBoardTask({ identifier: it.identifier }, sessionId)
          else if (notice.deskId) openDeskPanel(notice.deskId)
        }

        let quickAction = null
        if (notice.kind === 'loop_run' && notice.loopPlaybookPath) {
          quickAction = {
            id: 'cos-playbook',
            label: ct('ntOpenPlaybook'),
            icon: 'instructions',
            onClick: () => openDeskPanel(notice.deskId || fromDeskId || null, null, 'wiki', notice.loopPlaybookPath),
          }
        } else if (items.length === 1) {
          const only = items[0]
          if (only.sessionId) {
            quickAction = { id: 'cos-worker', label: tr('opWrk'), icon: 'agent', onClick: () => openSession(only.sessionId, fromDeskId) }
          } else if (only.kind === 'routine_due' && only.identifier) {
            quickAction = { id: 'cos-routine', label: ct('ntOpenRt'), icon: 'schedule', onClick: () => openBoardRoutine({ routineId: only.identifier }, sessionId) }
          } else if (hasTaskLink(only)) {
            quickAction = { id: 'cos-task', label: ct('ntOpenTask'), icon: 'goal', onClick: () => openBoardTask({ identifier: only.identifier }, sessionId) }
          }
        } else if (notice.kind === 'shift_handoff' && notice.wikiIndex) {
          quickAction = {
            id: 'cos-wiki',
            label: ct('opWk'),
            icon: 'instructions',
            onClick: () => openDeskPanel(notice.deskId || null, null, 'wiki', 'index.md'),
          }
        }

        const humanizeRelayText = raw => {
          if (!raw || typeof raw !== 'string') return ''
          const text = raw.trim()
          if (WORKER_UPDATE_KV_RE.test(text)) {
            const bracketM = /^\[([^\]]+)\]\s*(.+)$/.exec(text)
            const ident = bracketM ? bracketM[1].trim() : ''
            const fields = parseWorkerMetaFields(bracketM ? bracketM[2] : text)
            const st = classifyWorkerMetaStatus(fields)
            const body = st === 'error'
              ? ct('ntTurnFailed')
              : (st === 'warning' ? ct('ntTurnBlocked') : ct('ntTurnDone'))
            return ident && ident.toLowerCase() !== 'task' ? `${ident} · ${body}` : body
          }
          const attnMatch = /^(?:([A-Z][A-Z0-9_-]*-\d+|task)\s+)?needs attention(?:\s*\(([^)]+)\))?\s*$/iu.exec(text)
          if (attnMatch) {
            const ident = attnMatch[1] && attnMatch[1].toLowerCase() !== 'task' ? attnMatch[1] : ''
            const detail = attnMatch[2] ? attnMatch[2].trim() : ''
            const reason = /interrupt|abort/iu.test(detail)
              ? ct('ntTurnInterrupted')
              : (/error|fail/iu.test(detail) ? ct('ntTurnFailed') : detail)
            const body = reason ? `${ct('ntTurnBlocked')}（${reason}）` : ct('ntTurnBlocked')
            return ident ? `${ident} ${body}` : body
          }
          const match = /^(?:([A-Z][A-Z0-9_-]*-\d+|task)\s+)?finished a turn\s*\(([^)]+)\)\s*$/iu.exec(text)
          if (!match) {
            const stripped = text.replace(WORKER_TRAILING_META_RE, '').trim()
            return stripped || text
          }
          const ident = match[1] && match[1].toLowerCase() !== 'task' ? match[1] : ''
          const meta = match[2]
          const isCoord = /coordinator[-_\s]?only/iu.test(meta)
          const isReady = /\bready\b/iu.test(meta)
          const workerMatch = /worker\s*=\s*([^;]+)/iu.exec(meta)
          const workerState = workerMatch ? workerMatch[1].trim().toLowerCase() : ''
          const base = /error|fail/iu.test(workerState)
            ? ct('ntTurnFailed')
            : (/block|wait|attn|need/iu.test(workerState) ? ct('ntTurnBlocked') : ct('ntTurnDone'))
          const scope = isCoord ? ct('ntTurnCoord') : (isReady ? ct('ntTurnReady') : '')
          const body = scope ? `${base}（${scope}）` : base
          return ident ? `${ident} · ${body}` : body
        }

        const formatItemDetail = it => {
          if (it.kind === 'loop_playbook') return it.detail === 'autonomy_l2' ? ct('ntLoopL2') : ct('ntLoopReport')
          if (it.kind === 'desk_mail') return trLookup(ct, 'tvMail_', it.detail) || ct('ntSrcDeskMail')
          if (it.kind === 'needs_attention') return it.detail === 'needs_attention' ? tr('attn') : trLookup(tr, 'rs_', it.detail) || tr('attn')
          if (it.kind === 'running') return tr('run')
          if (it.kind === 'ready' || it.kind === 'turn_ready') return tr('stRd')
          if (it.kind === 'routine_due') return tr('kd_routine_due')
          if (it.kind === 'retro_candidate') return trLookup(tr, 'rr_', it.detail) || tr('rTag')
          if (it.kind === 'awaiting_review' || it.kind === 'no_session') return stageLabel(tr, it.detail) || tr('idle')
          if (it.status === 'error') return tr('rs_error')
          if (it.status === 'warning') return tr('attn')
          if (it.status === 'done') return ct('rcLiveDone')
          return trLookup(tr, 'kd_', it.detail)
        }

        const displaySourceSummary = humanizeRelayText(notice.sourceSummary)
        const displayItemTitle = it => {
          const cleanTitle = humanizeRelayText(it.title) || it.title
          if (cleanTitle) return cleanTitle
          if (it.workerMeta) {
            return it.status === 'error'
              ? ct('ntTurnFailed')
              : (it.status === 'warning' ? ct('ntTurnBlocked') : ct('ntTurnDone'))
          }
          return it.identifier
        }

        let summary
        if (items.length) {
          const priority = { error: 4, warning: 3, ongoing: 2, done: 1, idle: 0 }
          const first = items.reduce((best, item) => priority[item.status] > priority[best.status] ? item : best)
          const firstLabel = displayItemTitle(first)
          const brief = cleanStr(firstLabel, 64)
          summary = [
            brief,
            items.length === 1 && first.identifier !== brief && looksLikeIdent(first.identifier) ? first.identifier : '',
            formatItemDetail(first),
            items.length > 1 ? tf(ct, 'ntMore', { n: items.length - 1 }) : '',
          ].filter(Boolean).join(' · ')
        } else if (notice.handoffNote) {
          summary = ct('ntNote')
        } else if (notice.allClear) {
          summary = ct('ntClear')
        } else if (notice.scopedProjects) {
          summary = cleanStr(notice.scopedProjects, 80)
        } else {
          summary = displaySourceSummary || ct('ntEmpty')
        }

        const mdLines = []
        if (notice.handoffNote) mdLines.push(`${ct('ntNote')}: ${notice.handoffNote}`)
        if (notice.scopedProjects) mdLines.push(`${ct('ntProj')}: ${notice.scopedProjects}`)
        for (const it of items) {
          const det = formatItemDetail(it)
          const itTitle = displayItemTitle(it)
          const head = it.identifier && itTitle && itTitle !== it.identifier ? `${it.identifier} ${itTitle}` : (itTitle || it.identifier)
          mdLines.push(`- ${head}${det ? ` (${det})` : ''}`)
        }
        if (mdLines.length === 0) mdLines.push(notice.allClear ? ct('ntClear') : (displaySourceSummary || ct('ntEmpty')))
        if (notice.wikiIndex) mdLines.push(`${ct('ntWiki')}: ${notice.wikiIndex}`)
        const markdown = mdLines.join('\n')

        const body = h('div', { className: 'cos-cn-b', 'data-cos-notice': notice.kind },
          notice.handoffNote ? h('div', { className: 'cos-cn-meta' },
            h('span', { className: 'cos-cn-mk' }, ct('ntNote')),
            h('span', { className: 'cos-cn-mv', title: notice.handoffNote }, notice.handoffNote)) : null,
          notice.scopedProjects ? h('div', { className: 'cos-cn-meta' },
            h('span', { className: 'cos-cn-mk' }, ct('ntProj')),
            h('span', { className: 'cos-cn-mv', title: notice.scopedProjects }, notice.scopedProjects)) : null,
          items.length > 0 ? h('div', { className: 'cos-cn-ls' }, items.map((it, idx) => {
            const det = formatItemDetail(it)
            const clickable = Boolean(it.sessionId || hasTaskLink(it) || (it.kind === 'routine_due' && it.identifier) || it.playbookPath || notice.deskId)
            const itTitle = displayItemTitle(it)
            const rowInner = h(React.Fragment, null,
              h(StateDot, { state: it.status, size: 9 }),
              it.identifier ? h('span', { className: 'cos-cn-id', title: it.identifier }, it.identifier) : null,
              h('span', { className: 'cos-cn-tx', title: itTitle }, itTitle),
              det ? h('span', { className: 'cos-cn-dt', title: det }, det) : null,
              clickable && isComp(IconRightUpOutlineRegular) ? h('span', { className: 'cos-cn-go', 'aria-hidden': true }, h(IconRightUpOutlineRegular, { size: 12 })) : null)
            return clickable
              ? h('button', { key: `${it.identifier || idx}:${idx}`, type: 'button', className: 'cos-cn-row is-lk', onClick: () => openNoticeItem(it) }, rowInner)
              : h('div', { key: `${it.identifier || idx}:${idx}`, className: 'cos-cn-row' }, rowInner)
          })) : (!notice.handoffNote && !notice.scopedProjects ? (() => {
            const empText = notice.allClear ? ct('ntClear') : (displaySourceSummary || ct('ntEmpty'))
            return h('div', { className: 'cos-cn-emp', title: empText }, empText)
          })() : null),
          notice.wikiIndex ? h('div', { className: 'cos-cn-meta' },
            h('span', { className: 'cos-cn-mk' }, ct('ntWiki')),
            h('button', {
              type: 'button',
              className: 'cos-cn-wlk',
              title: notice.wikiIndex,
              onClick: () => openDeskPanel(notice.deskId || null, null, 'wiki', 'index.md'),
            }, notice.wikiIndex)) : null)

        const hoverPreview = items.length > 0 || notice.handoffNote || notice.scopedProjects
          ? h('div', { className: 'cos-cn-hv' },
            notice.handoffNote ? h('div', { className: 'cos-cn-hvm' }, `${ct('ntNote')}: ${notice.handoffNote}`) : null,
            notice.scopedProjects && !notice.handoffNote ? h('div', { className: 'cos-cn-hvm' }, `${ct('ntProj')}: ${notice.scopedProjects}`) : null,
            items.length > 0 ? h('ul', { className: 'cos-cn-hvl' }, items.slice(0, 6).map((it, idx) => {
              const det = formatItemDetail(it)
              const itTitle = displayItemTitle(it)
              return h('li', { key: `${it.identifier || idx}:${idx}`, className: 'cos-cn-hvr' },
                h(StateDot, { state: it.status, size: 7 }),
                it.identifier ? h('span', { className: 'cos-cn-id', title: it.identifier }, it.identifier) : null,
                h('span', { className: 'cos-cn-tx', title: itTitle }, itTitle),
                det ? h('span', { className: 'cos-cn-dt', title: det }, det) : null)
            })) : null,
            items.length > 6 ? h('div', { className: 'cos-cn-hvmr' }, tf(ct, 'ntMore', { n: items.length - 6 })) : null)
          : undefined

        const headerActions = quickAction
          ? h('button', {
            type: 'button',
            className: 'cos-ch-lk cos-cn-act',
            onClick: e => { e.stopPropagation(); quickAction.onClick() },
          }, quickAction.label, isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 12 }) : null)
          : undefined

        const actions = quickAction ? [{ ...quickAction, placement: 'toolbar' }] : undefined
        const rawText = defaultModel?.rawText ?? notice.rawText
        const hasNeedsAttention = items.some(it => it.kind === 'needs_attention')
          || /\[needs_attention\]|\bneeds_attention\b|\bchain_halt\b|\bescalation\b/i.test(notice.sourceSummary || '')
        const sourceSalience = typeof payload?.source?.salience === 'string' ? payload.source.salience.toLowerCase() : ''
        const sourceSeverity = typeof payload?.source?.severity === 'string' ? payload.source.severity.toLowerCase() : ''
        const hasAlert = errorCount > 0
          || urgentCount > 0
          || hasNeedsAttention
          || sourceSalience === 'attention'
          || sourceSeverity === 'error'
          || sourceSeverity === 'warning'
          || sourceSeverity === 'urgent'
          || sourceSeverity === 'attention'
          || sourceSeverity === 'critical'
        const salience = hasAlert
          ? 'attention'
          : (notice.kind === 'radar_sync' ? 'ambient' : 'normal')

        const model = {
          ...defaultModel,
          sourceKind: payload?.source?.kind ?? defaultModel?.sourceKind ?? 'chief-of-staff',
          salience,
          stateDot,
          icon,
          entity,
          statusLabel,
          statusTone,
          summary,
          time: role === 'turn-trigger' ? (payload?.time ?? defaultModel?.time) : undefined,
          markdown,
          rawText,
          hasReadableView: true,
          metadata: metadata.length > 0 ? metadata : defaultModel?.metadata,
          expandable: true,
        }

        return renderFactorySlot('conversation.chat.event-notice.shell', {
          role: role || 'context',
          node: payload,
          model,
          disclosure,
          body,
          hoverPreview,
          headerActions,
          actions,
          inBatch,
        })
      }

      const taskCaption = (task, live) => {
        const title = task.title || live?.title || ct('rcTaskMissing')
        const ident = readableTaskId(task.identifier || live?.identifier, '')
        return ident && ident !== title ? `${title} · ${ident}` : title
      }

      const liveIndexes = new WeakMap()

      function QuietReplyPill({ rawText }) {
        useLocaleRev()
        const [open, setOpen] = React.useState(false)
        return h('div', {
          className: 'cos-qr',
          'data-cos-quiet-reply': open ? 'expanded' : 'collapsed',
        },
        h('button', {
          type: 'button',
          className: 'cos-qr-pill',
          'aria-expanded': open,
          onClick: () => setOpen(v => !v),
        },
        h('span', { className: 'cos-qr-dot', 'aria-hidden': true }),
        h('span', { className: 'cos-qr-lb' }, ct('qrLabel')),
        h('span', { className: 'cos-qr-sep', 'aria-hidden': true }, '·'),
        h('span', { className: 'cos-qr-act' }, ct(open ? 'qrHide' : 'qrShow')),
        isComp(IconChevronRightOutlineRegular)
          ? h('span', { className: `cos-qr-ch${open ? ' is-o' : ''}`, 'aria-hidden': true }, h(IconChevronRightOutlineRegular, { size: 12 }))
          : null),
        open ? h('div', { className: 'cos-qr-body', 'data-cos-quiet-reply-raw': '' },
          h('pre', { className: 'cos-qr-raw' }, rawText),
          h('button', {
            type: 'button',
            className: 'cos-qr-cp',
            onClick: async () => {
              if (await copyIdText(rawText)) toastOk(ct('qrCopied'))
            },
          }, ct('qrCopy'))) : null)
      }

      function CosReceiptFence({ code, streaming }) {
        useLocaleRev()
        const parsed = React.useMemo(() => parseCosReceiptFence(code, Boolean(streaming)), [code, streaming])
        const [open, setOpen] = React.useState(false)
        const [invalidOpen, setInvalidOpen] = React.useState(true)
        const [showRaw, setShowRaw] = React.useState(false)
        const [copied, setCopied] = React.useState(false)
        const copyTimerRef = React.useRef(null)

        React.useEffect(() => () => {
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        }, [])

        const copyRaw = async (text, msgKey) => {
          if (!text) return
          if (await copyIdText(text)) {
            setCopied(true)
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
            copyTimerRef.current = setTimeout(() => setCopied(false), 1800)
            toastOk(ct(msgKey))
          }
        }

        if (parsed.phase === 'streaming') {
          return h('section', {
            className: 'cos-rf is-stream',
            'data-cos-receipt-fence': 'streaming',
            'data-text-interaction-exclude': '',
          },
          h('div', { className: 'cos-rf-stream', role: 'status' },
            isComp(StateDot)
              ? h(StateDot, { state: 'ongoing', size: 11 })
              : h('span', { className: 'cos-rf-dot is-review', 'aria-hidden': true }),
            h('span', { className: 'cos-rf-k' }, ct('rfStreaming'))))
        }

        if (parsed.phase === 'invalid') {
          const hasRaw = parsed.raw.trim().length > 0
          const statusKey = parsed.error === 'empty' ? 'rfEmpty' : 'rfInvalid'
          const headInner = h('span', { className: 'cos-rf-main' },
            h('span', { className: 'cos-rf-lead' },
              isComp(IconWarningTriangleOutlineRegular)
                ? h('span', { className: 'cos-rf-ic is-warn', 'aria-hidden': true }, h(IconWarningTriangleOutlineRegular, { size: 12 }))
                : h('span', { className: 'cos-rf-dot is-warn', 'aria-hidden': true }),
              h('span', { className: 'cos-rf-k' }, ct('rfTitle')),
              h('span', { className: 'cos-rf-sep', 'aria-hidden': true }, '·'),
              h('span', { className: 'cos-rf-st is-warn' }, ct(statusKey))))
          return h('section', {
            className: 'cos-rf',
            'data-cos-receipt-fence': 'invalid',
            'data-open': hasRaw && invalidOpen ? '1' : '0',
            'data-text-interaction-exclude': '',
          },
          hasRaw
            ? h('button', {
                type: 'button',
                className: 'cos-rf-bar',
                'aria-expanded': invalidOpen,
                onClick: () => setInvalidOpen(v => !v),
              },
              headInner,
              isComp(IconChevronRightOutlineRegular)
                ? h('span', { className: `cos-rf-ch${invalidOpen ? ' is-o' : ''}`, 'aria-hidden': true }, h(IconChevronRightOutlineRegular, { size: 12 }))
                : null)
            : h('div', { className: 'cos-rf-bar' }, headInner),
          hasRaw && invalidOpen
            ? h('div', { className: 'cos-rf-body' },
                h('div', { className: 'cos-rf-inv-hd' },
                  h('span', { className: 'cos-rf-inv-h' }, ct('rfInvalidHint')),
                  h('button', {
                    type: 'button',
                    className: 'cos-rf-act',
                    onClick: () => copyRaw(parsed.raw.trim(), 'qrCopied'),
                  },
                  isComp(IconCopyOutlineRegular) ? h(IconCopyOutlineRegular, { size: 11 }) : null,
                  h('span', null, copied ? ct('qrCopied') : ct('rfCopyRaw')))),
                h('pre', { className: 'cos-rf-raw', 'data-cos-receipt-raw': '' },
                  h('code', null, parsed.raw)))
            : null)
        }

        const r = parsed.receipt
        const checks = Array.isArray(r.checks) ? r.checks : EMPTY_ARR
        const files = Array.isArray(r.changedFiles) ? r.changedFiles : EMPTY_ARR
        const unverified = Array.isArray(r.unverified) ? r.unverified : EMPTY_ARR
        const commits = Array.isArray(r.commits) ? r.commits : EMPTY_ARR

        let passCount = 0
        let failCount = 0
        let skipCount = 0
        for (const c of checks) {
          if (c.status === 'pass') passCount += 1
          else if (c.status === 'fail') failCount += 1
          else skipCount += 1
        }

        const pills = []
        if (r.mode) {
          pills.push({ key: 'mode', cls: '', text: ct(`rfMode_${r.mode}`) })
        }
        if (checks.length > 0) {
          if (failCount > 0) {
            pills.push({ key: 'chk', cls: 'is-er', text: tf(ct, 'rfChkFail', { fail: failCount, total: checks.length }) })
          } else if (passCount === checks.length) {
            pills.push({ key: 'chk', cls: 'is-ok', text: tf(ct, 'rfChkPassAll', { pass: passCount, total: checks.length }) })
          } else if (passCount > 0) {
            pills.push({ key: 'chk', cls: '', text: tf(ct, 'rfChkMixed', { pass: passCount, total: checks.length }) })
          } else {
            pills.push({ key: 'chk', cls: '', text: tf(ct, 'rfChkSkipOnly', { skip: skipCount }) })
          }
        }
        if (files.length > 0) {
          pills.push({
            key: 'files',
            cls: '',
            text: files.length === 1 ? ct('rfFilesOne') : tf(ct, 'rfFilesMany', { n: files.length }),
          })
        }
        if (unverified.length > 0) {
          pills.push({
            key: 'unv',
            cls: 'is-wn',
            text: unverified.length === 1 ? ct('rfUnvOne') : tf(ct, 'rfUnvMany', { n: unverified.length }),
          })
        } else if (r.verificationBlocked) {
          pills.push({ key: 'unv', cls: 'is-wn', text: ct('rfVerBlocked') })
        }

        const renderStatusIcon = () => {
          if (r.status === 'done' && isComp(IconCheckOutlineRegular)) {
            return h('span', { className: 'cos-rf-ic is-done', 'aria-hidden': true }, h(IconCheckOutlineRegular, { size: 12 }))
          }
          if ((r.status === 'failed' || r.status === 'blocked') && isComp(IconWarningTriangleOutlineRegular)) {
            return h('span', { className: `cos-rf-ic is-${r.status}`, 'aria-hidden': true }, h(IconWarningTriangleOutlineRegular, { size: 12 }))
          }
          return h('span', { className: `cos-rf-dot is-${r.status}`, 'aria-hidden': true })
        }

        const gitTotal = commits.length + (r.pushedRef ? 1 : 0)
        const gitLabel = commits.length > 0 && r.pushedRef
          ? ct('rfSecGit')
          : (commits.length > 0 ? ct('rfSecCommits') : ct('rfSecPush'))
        const renderCommitChip = sha => h('button', {
          key: sha,
          type: 'button',
          className: 'cos-rf-sha',
          title: sha,
          onClick: async () => {
            if (await copyIdText(sha)) toastOk(tf(ct, 'rfShaCopied', { sha: sha.slice(0, 7) }))
          },
        }, sha.slice(0, 7))

        const rawDisplay = showRaw
          ? (() => {
              try { return JSON.stringify(parsed.parsedRaw, null, 2) } catch { return parsed.raw }
            })()
          : ''

        return h('section', {
          className: 'cos-rf',
          'data-cos-receipt-fence': 'ready',
          'data-status': r.status,
          'data-open': open ? '1' : '0',
          'data-text-interaction-exclude': '',
        },
        h('button', {
          type: 'button',
          className: 'cos-rf-bar',
          'aria-expanded': open,
          'aria-label': open ? ct('rfCollapse') : ct('rfExpand'),
          onClick: () => setOpen(v => !v),
        },
        h('span', { className: 'cos-rf-main' },
          h('span', { className: 'cos-rf-lead' },
            renderStatusIcon(),
            h('span', { className: 'cos-rf-k' }, ct('rfTitle')),
            h('span', { className: 'cos-rf-sep', 'aria-hidden': true }, '·'),
            h('span', { className: `cos-rf-st is-${r.status}` }, ct(`rfSt_${r.status}`))),
          pills.length > 0
            ? h('span', { className: 'cos-rf-pills' },
                pills.map(p => h('span', { key: p.key, className: `cos-rf-pill${p.cls ? ` ${p.cls}` : ''}` }, p.text)))
            : null),
        isComp(IconChevronRightOutlineRegular)
          ? h('span', { className: `cos-rf-ch${open ? ' is-o' : ''}`, 'aria-hidden': true }, h(IconChevronRightOutlineRegular, { size: 12 }))
          : null),
        open
          ? h('div', { className: 'cos-rf-body', 'data-cos-receipt-body': '' },
              r.summary ? h('p', { className: 'cos-rf-sum' }, r.summary) : null,
              checks.length > 0
                ? h('div', { className: 'cos-rf-sec' },
                    h('div', { className: 'cos-rf-lbl' },
                      h('span', null, ct('rfSecChecks')),
                      checks.length > 1 ? h('span', { className: 'cos-rf-cnt' }, String(checks.length)) : null),
                    h('div', { className: 'cos-rf-chks' },
                      checks.map((c, idx) => h('div', { key: `${c.cmd}:${idx}`, className: 'cos-rf-chk' },
                        h('span', { className: `cos-rf-cst is-${c.status}` }, ct(`rfChk_${c.status}`)),
                        h('code', { className: 'cos-rf-cmd' }, c.cmd),
                        c.detail ? h('span', { className: 'cos-rf-cdet' }, c.detail) : null))))
                : null,
              files.length === 1
                ? h('div', { className: 'cos-rf-kv' },
                    h('span', { className: 'cos-rf-lbl' }, ct('rfSecFiles')),
                    h('code', { className: 'cos-rf-path' }, files[0]))
                : files.length > 1
                  ? h('div', { className: 'cos-rf-sec' },
                      h('div', { className: 'cos-rf-lbl' },
                        h('span', null, ct('rfSecFiles')),
                        h('span', { className: 'cos-rf-cnt' }, String(files.length))),
                      h('div', { className: 'cos-rf-chips' },
                        files.map(f => h('code', { key: f, className: 'cos-rf-path' }, f))))
                  : null,
              gitTotal === 1
                ? h('div', { className: 'cos-rf-kv' },
                    h('span', { className: 'cos-rf-lbl' }, gitLabel),
                    commits.length === 1
                      ? renderCommitChip(commits[0])
                      : h('code', { className: 'cos-rf-ref' }, `→ ${r.pushedRef}`))
                : gitTotal > 1
                  ? h('div', { className: 'cos-rf-sec' },
                      h('div', { className: 'cos-rf-lbl' }, gitLabel),
                      h('div', { className: 'cos-rf-chips' },
                        commits.map(renderCommitChip),
                        r.pushedRef ? h('code', { key: 'ref', className: 'cos-rf-ref' }, `→ ${r.pushedRef}`) : null))
                  : null,
              (unverified.length > 0 || r.verificationBlocked)
                ? h('div', { className: 'cos-rf-sec' },
                    h('div', { className: 'cos-rf-lbl' },
                      h('span', null, ct('rfSecUnverified')),
                      unverified.length > 1 ? h('span', { className: 'cos-rf-cnt' }, String(unverified.length)) : null,
                      r.verificationBlocked ? h('span', { className: 'cos-rf-pill is-wn' }, ct('rfVerBlocked')) : null),
                    unverified.length === 1
                      ? h('span', { className: 'cos-rf-txt' }, unverified[0])
                      : unverified.length > 1
                        ? h('ul', { className: 'cos-rf-ul' }, unverified.map((u, idx) => h('li', { key: idx }, u)))
                        : null)
                : null,
              r.recoveryPoint
                ? h('div', { className: 'cos-rf-kv' },
                    h('span', { className: 'cos-rf-lbl' }, ct('rfSecRecovery')),
                    h('span', { className: 'cos-rf-txt' }, r.recoveryPoint))
                : null,
              r.nextAction
                ? h('div', { className: 'cos-rf-kv' },
                    h('span', { className: 'cos-rf-lbl' }, ct('rfSecNext')),
                    h('span', { className: `cos-rf-next ${r.nextAction === 'none' ? 'is-m' : 'is-a'}` }, ct(`rfNext_${r.nextAction}`)))
                : null,
              h('div', { className: 'cos-rf-ft' },
                h('button', {
                  type: 'button',
                  className: 'cos-rf-act',
                  'aria-expanded': showRaw,
                  onClick: () => setShowRaw(v => !v),
                },
                isComp(IconCodeOutlineRegular) ? h(IconCodeOutlineRegular, { size: 11 }) : null,
                h('span', null, ct(showRaw ? 'rfRawHide' : 'rfRawShow'))),
                h('button', {
                  type: 'button',
                  className: 'cos-rf-act',
                  onClick: () => copyRaw(parsed.raw.trim(), 'rfCopied'),
                },
                copied
                  ? (isComp(IconCheckOutlineRegular) ? h(IconCheckOutlineRegular, { size: 11 }) : null)
                  : (isComp(IconCopyOutlineRegular) ? h(IconCopyOutlineRegular, { size: 11 }) : null),
                h('span', null, copied ? ct('qrCopied') : ct('rfCopy')))),
              showRaw
                ? h('pre', { className: 'cos-rf-raw', 'data-cos-receipt-raw': '' }, h('code', null, rawDisplay))
                : null)
          : null)
      }

      function CosDispatchContextBar({ node, raw, interactive = true, sessionId }) {
        useLocaleRev()
        const fallbackData = node?.data ?? null
        const parsed = React.useMemo(() => parseCosDispatchContext(raw, fallbackData), [raw, fallbackData])
        const [open, setOpen] = React.useState(false)
        const [showRaw, setShowRaw] = React.useState(false)
        const [copied, setCopied] = React.useState(false)
        const copyTimerRef = React.useRef(null)

        React.useEffect(() => () => {
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        }, [])

        const copyRawText = async () => {
          const text = parsed?.raw || (typeof raw === 'string' ? raw.trim() : '')
          if (!text) return
          if (await copyIdText(text)) {
            setCopied(true)
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
            copyTimerRef.current = setTimeout(() => setCopied(false), 1800)
            toastOk(ct('dcCopied'))
          }
        }

        const copyPathValue = async p => {
          if (!p) return
          if (await copyIdText(p)) toastOk(ct('dcPathCopied'))
        }

        if (!parsed) {
          return typeof raw === 'string' && raw ? h('span', null, raw) : null
        }

        const shared = parsed.shared
        const binding = parsed.binding
        const task = binding?.boundTask ?? null
        const deskLabel = shared?.deskName || shared?.deskId || ''
        const deskId = shared?.deskId || ''
        const effectiveGrant = binding?.grantTier || (binding?.inferredReadOnly ? 'read_only' : null)
        const writePaths = binding?.writePaths ?? null
        const readPaths = binding?.readPaths ?? null
        const wikiCount = shared ? shared.wikiPages.length : 0
        const noteCount = shared ? shared.recentNotes.length : 0
        const hasWiki = Boolean(shared && (shared.wikiIndexPath || wikiCount > 0))

        const safeTaskLabel = readableTaskId(task?.id, task?.uid)
        const primaryLabel = safeTaskLabel
          || deskLabel
          || ct(binding ? 'dcBindingOnly' : 'dcSharedOnly')

        if (!interactive) {
          const inlineParts = [ct('dcTitle')]
          if (safeTaskLabel) inlineParts.push(safeTaskLabel)
          if (deskLabel) inlineParts.push(deskLabel)
          if (effectiveGrant) inlineParts.push(ct(`dcGrant_${effectiveGrant}`))
          return h('span', {
            className: 'cos-dc-inl',
            'data-cos-dispatch-context': 'inline',
          }, inlineParts.join(' · '))
        }

        const pills = []
        if (safeTaskLabel && deskLabel) {
          pills.push({ key: 'desk', cls: '', text: deskLabel })
        }
        if (effectiveGrant) {
          const gCls = effectiveGrant === 'edit_commit_push'
            ? 'is-wn'
            : (effectiveGrant === 'edit_commit' ? 'is-pr' : '')
          pills.push({ key: 'grant', cls: gCls, text: ct(`dcGrant_${effectiveGrant}`) })
        }
        if (Array.isArray(writePaths)) {
          if (writePaths.length === 0) {
            if (effectiveGrant !== 'read_only') {
              pills.push({ key: 'write', cls: '', text: ct('dcWriteNone') })
            }
          } else {
            pills.push({
              key: 'write',
              cls: '',
              text: writePaths.length === 1
                ? ct('dcWriteOne')
                : tf(ct, 'dcWriteMany', { n: writePaths.length }),
            })
          }
        }
        if (hasWiki && wikiCount > 0 && noteCount > 0) {
          pills.push({
            key: 'wiki',
            cls: '',
            text: noteCount === 1
              ? tf(ct, 'dcWikiOneNote', { w: wikiCount })
              : tf(ct, 'dcWikiNotes', { w: wikiCount, n: noteCount }),
          })
        } else if (hasWiki && wikiCount > 0) {
          pills.push({ key: 'wiki', cls: '', text: tf(ct, 'dcWikiPages', { w: wikiCount }) })
        } else if (hasWiki && noteCount > 0) {
          pills.push({
            key: 'wiki',
            cls: '',
            text: noteCount === 1 ? ct('dcWikiWithOneNote') : tf(ct, 'dcWikiWithNotes', { n: noteCount }),
          })
        } else if (hasWiki) {
          pills.push({ key: 'wiki', cls: '', text: ct('dcWikiOnly') })
        } else if (noteCount > 0) {
          pills.push({
            key: 'notes',
            cls: '',
            text: noteCount === 1 ? ct('dcNotesOne') : tf(ct, 'dcNotesMany', { n: noteCount }),
          })
        }

        const capLabel = cap => (COS_DC_CAP_KEYS.has(cap) ? ct(`dcCap_${cap}`) : cap)
        const dispatchShort = binding?.dispatchId ? binding.dispatchId.slice(0, 8) : ''
        const canOpenTask = Boolean(isFn(openBoardTask) && (task?.uid || task?.id))
        const canOpenDesk = Boolean(isFn(openDeskPanel) && deskId)

        return h('span', {
          className: 'cos-dc',
          role: 'group',
          'aria-label': ct('dcTitle'),
          'data-cos-dispatch-context': open ? 'open' : 'collapsed',
          'data-leading': parsed.leading ? '' : undefined,
          'data-grant': effectiveGrant || undefined,
          'data-text-interaction-exclude': '',
        },
        h('button', {
          type: 'button',
          className: 'cos-dc-bar',
          'aria-expanded': open,
          'aria-label': ct(open ? 'dcCollapse' : 'dcExpand'),
          onClick: () => setOpen(v => !v),
        },
        h('span', { className: 'cos-dc-main' },
          h('span', { className: 'cos-dc-lead' },
            isComp(IconCompass)
              ? h('span', { className: 'cos-dc-ic', 'aria-hidden': true }, h(IconCompass, { size: 12 }))
              : h('span', { className: 'cos-dc-dot', 'aria-hidden': true }),
            h('span', { className: 'cos-dc-k' }, ct('dcTitle')),
            h('span', { className: 'cos-dc-sep', 'aria-hidden': true }, '·'),
            h('span', { className: 'cos-dc-st' }, primaryLabel)),
          pills.length > 0
            ? h('span', { className: 'cos-dc-pills' },
                pills.map(p => h('span', { key: p.key, className: `cos-dc-pill${p.cls ? ` ${p.cls}` : ''}` }, p.text)))
            : null),
        isComp(IconChevronRightOutlineRegular)
          ? h('span', { className: `cos-dc-ch${open ? ' is-o' : ''}`, 'aria-hidden': true }, h(IconChevronRightOutlineRegular, { size: 12 }))
          : null),
        open
          ? h('span', { className: 'cos-dc-body', 'data-cos-dispatch-body': '' },
              (task || dispatchShort)
                ? h('span', { className: 'cos-dc-kv' },
                    h('span', { className: 'cos-dc-lbl' }, ct('dcSecTask')),
                    h('span', { className: 'cos-dc-chips' },
                      task && (safeTaskLabel || canOpenTask)
                        ? (canOpenTask
                            ? h('button', {
                                type: 'button',
                                className: 'cos-dc-link',
                                title: safeTaskLabel || ct('adViewTask'),
                                onClick: () => openBoardTask({ taskId: task.uid, identifier: task.id }, sessionId),
                              }, safeTaskLabel || ct('adViewTask'))
                            : h('code', { className: 'cos-dc-path' }, safeTaskLabel))
                        : null,
                      dispatchShort
                        ? h('button', {
                            type: 'button',
                            className: 'cos-dc-code-btn',
                            title: binding.dispatchId,
                            onClick: async () => {
                              if (await copyIdText(binding.dispatchId)) toastOk(tf(ct, 'dcIdCopied', { id: dispatchShort }))
                            },
                          }, `#${dispatchShort}`)
                        : null))
                : null,
              deskLabel
                ? h('span', { className: 'cos-dc-kv' },
                    h('span', { className: 'cos-dc-lbl' }, ct('dcSecDesk')),
                    h('span', { className: 'cos-dc-chips' },
                      canOpenDesk
                        ? h('button', {
                            type: 'button',
                            className: 'cos-dc-link',
                            onClick: () => openDeskPanel(deskId),
                          }, deskLabel)
                        : h('span', { className: 'cos-dc-txt' }, deskLabel),
                      deskId && shared.deskName && deskId !== shared.deskName && !isRawUid(deskId)
                        ? h('code', { className: 'cos-dc-path' }, deskId)
                        : null))
                : null,
              (effectiveGrant || (binding?.capabilities?.length ?? 0) > 0 || binding?.allowedBranch || binding?.requestedBaseRef)
                ? h('span', { className: 'cos-dc-kv' },
                    h('span', { className: 'cos-dc-lbl' }, ct('dcSecGrant')),
                    h('span', { className: 'cos-dc-chips' },
                      effectiveGrant
                        ? h('span', {
                            className: `cos-dc-pill${effectiveGrant === 'edit_commit_push' ? ' is-wn' : (effectiveGrant === 'edit_commit' ? ' is-pr' : '')}`,
                          }, ct(`dcGrant_${effectiveGrant}`))
                        : null,
                      ...(binding?.capabilities ?? EMPTY_ARR).map(cap => h('span', { key: cap, className: 'cos-dc-cap' }, capLabel(cap))),
                      binding?.allowedBranch
                        ? h('code', { className: 'cos-dc-ref' }, tf(ct, 'dcBranch', { name: binding.allowedBranch }))
                        : null,
                      binding?.requestedBaseRef
                        ? h('code', { className: 'cos-dc-path' }, tf(ct, 'dcBaseRef', { ref: binding.requestedBaseRef }))
                        : null))
                : null,
              (Array.isArray(writePaths) || binding?.writeScope)
                ? h('span', { className: 'cos-dc-sec' },
                    h('span', { className: 'cos-dc-lbl' },
                      h('span', null, ct('dcSecWrite')),
                      Array.isArray(writePaths) && writePaths.length > 1
                        ? h('span', { className: 'cos-dc-cnt' }, String(writePaths.length))
                        : null),
                    Array.isArray(writePaths)
                      ? (writePaths.length === 0
                          ? h('span', { className: 'cos-dc-txt' }, ct('dcReadOnlyPaths'))
                          : h('span', { className: 'cos-dc-chips' },
                              writePaths.map(p => h('code', { key: p, className: 'cos-dc-path' }, p))))
                      : null,
                    binding?.writeScope && !isRawUid(binding.writeScope) ? h('span', { className: 'cos-dc-txt' }, stripRawUids(binding.writeScope)) : null)
                : null,
              Array.isArray(readPaths) && readPaths.length > 0
                ? h('span', { className: 'cos-dc-sec' },
                    h('span', { className: 'cos-dc-lbl' },
                      h('span', null, ct('dcSecRead')),
                      readPaths.length > 1 ? h('span', { className: 'cos-dc-cnt' }, String(readPaths.length)) : null),
                    h('span', { className: 'cos-dc-chips' },
                      readPaths.map(p => h('code', { key: p, className: 'cos-dc-path' }, p))))
                : null,
              binding?.inputs?.length > 0
                ? h('span', { className: 'cos-dc-kv' },
                    h('span', { className: 'cos-dc-lbl' }, ct('dcSecInputs')),
                    h('span', { className: 'cos-dc-chips' },
                      binding.inputs.map((inp, inpIdx) => {
                        const inpLbl = readableTaskId(inp.id, inp.uid)
                        return isFn(openBoardTask) && (inp.uid || inp.id)
                          ? h('button', {
                              key: inp.uid || inp.id || inpIdx,
                              type: 'button',
                              className: 'cos-dc-link',
                              title: inpLbl || ct('adViewTask'),
                              onClick: () => openBoardTask({ taskId: inp.uid, identifier: inp.id }, sessionId),
                            }, inpLbl || ct('adViewTask'))
                          : (inpLbl ? h('code', { key: inp.uid || inp.id || inpIdx, className: 'cos-dc-path' }, inpLbl) : null)
                      })))
                : null,
              binding?.targetStage && formatTargetStageText(t, stageLabel, binding.targetStage)
                ? h('span', { className: 'cos-dc-kv' },
                    h('span', { className: 'cos-dc-lbl' }, ct('dcSecTarget')),
                    h('span', { className: 'cos-dc-txt' }, formatTargetStageText(t, stageLabel, binding.targetStage)))
                : null,
              hasWiki
                ? h('span', { className: 'cos-dc-sec' },
                    h('span', { className: 'cos-dc-sec-hd' },
                      h('span', { className: 'cos-dc-lbl' },
                        h('span', null, ct('dcSecWiki')),
                        wikiCount > 0 ? h('span', { className: 'cos-dc-cnt' }, String(wikiCount)) : null),
                      canOpenDesk
                        ? h('button', {
                            type: 'button',
                            className: 'cos-dc-act',
                            onClick: () => openDeskPanel(deskId, null, 'wiki', 'index.md'),
                          }, ct('dcOpenWiki'))
                        : null),
                    wikiCount > 0
                      ? h('span', { className: 'cos-dc-chips' },
                          shared.wikiPages.map(page => (canOpenDesk
                            ? h('button', {
                                key: page,
                                type: 'button',
                                className: 'cos-dc-code-btn',
                                onClick: () => openDeskPanel(deskId, null, 'wiki', page),
                              }, page)
                            : h('code', { key: page, className: 'cos-dc-path' }, page))))
                      : (shared.wikiIndexPath
                          ? h('button', {
                              type: 'button',
                              className: 'cos-dc-code-btn',
                              title: shared.wikiIndexPath,
                              onClick: () => copyPathValue(shared.wikiIndexPath),
                            }, shortFolderPath(shared.wikiIndexPath))
                          : null))
                : null,
              noteCount > 0
                ? h('span', { className: 'cos-dc-sec' },
                    h('span', { className: 'cos-dc-lbl' },
                      h('span', null, ct('dcSecNotes')),
                      noteCount > 1 ? h('span', { className: 'cos-dc-cnt' }, String(noteCount)) : null),
                    h('span', { className: 'cos-dc-notes' },
                      shared.recentNotes.map((note, idx) => h('button', {
                        key: `${note.path}:${idx}`,
                        type: 'button',
                        className: 'cos-dc-note',
                        title: note.path,
                        onClick: () => copyPathValue(note.path),
                      }, note.title))))
                : null,
              shared?.writableNotePath
                ? h('span', { className: 'cos-dc-kv' },
                    h('span', { className: 'cos-dc-lbl' }, ct('dcSecNoteOut')),
                    h('button', {
                      type: 'button',
                      className: 'cos-dc-code-btn',
                      title: shared.writableNotePath,
                      onClick: () => copyPathValue(shared.writableNotePath),
                    }, pathTailName(shared.writableNotePath)))
                : (shared?.workerNotesDir
                    ? h('span', { className: 'cos-dc-kv' },
                        h('span', { className: 'cos-dc-lbl' }, ct('dcSecNotesDir')),
                        h('button', {
                          type: 'button',
                          className: 'cos-dc-code-btn',
                          title: shared.workerNotesDir,
                          onClick: () => copyPathValue(shared.workerNotesDir),
                        }, shortFolderPath(shared.workerNotesDir)))
                    : null),
              shared?.executionNote
                ? h('span', { className: 'cos-dc-kv' },
                    h('span', { className: 'cos-dc-lbl' }, ct('dcSecExec')),
                    h('span', { className: 'cos-dc-txt' }, shared.executionNote))
                : null,
              h('span', { className: 'cos-dc-ft' },
                h('button', {
                  type: 'button',
                  className: 'cos-dc-act',
                  'aria-expanded': showRaw,
                  onClick: () => setShowRaw(v => !v),
                },
                isComp(IconCodeOutlineRegular) ? h(IconCodeOutlineRegular, { size: 11 }) : null,
                h('span', null, ct(showRaw ? 'dcRawHide' : 'dcRawShow'))),
                h('button', {
                  type: 'button',
                  className: 'cos-dc-act',
                  onClick: copyRawText,
                },
                copied
                  ? (isComp(IconCheckOutlineRegular) ? h(IconCheckOutlineRegular, { size: 11 }) : null)
                  : (isComp(IconCopyOutlineRegular) ? h(IconCopyOutlineRegular, { size: 11 }) : null),
                h('span', null, copied ? ct('qrCopied') : ct('dcCopy')))),
              showRaw
                ? h('span', { className: 'cos-dc-raw', 'data-cos-dispatch-raw': '' }, h('code', null, parsed.raw))
                : null)
          : null)
      }

      function TurnReceiptCard({ turn, sessionId, useChat, t: stT }) {
        useLocaleRev()
        const tr = stT ?? t
        const storeSlice = useSlice(s => {
          const view = findViewBySession(s, sessionId, true)
          return {
            isCos: Boolean(view),
            desk: view?.desk ?? null,
            desks: s.desks,
            busy: s.busy,
            defaultDeskId: s.defaultDeskId,
            allBoardStages: s.allBoardStages,
          }
        })

        const liveIdx = getLiveIndex(storeSlice.desks)

        const selCacheRef = React.useRef({ snap: null, turn: null, isCos: false, sig: '', list: EMPTY_ARR })
        const turnNum = typeof turn === 'number' ? turn : turn?.turn
        const useReadChat = isFn(useChat) ? useChat : () => EMPTY_ARR
        const receipts = useReadChat(snapshot => {
          const c = selCacheRef.current
          if (c.snap === snapshot && c.turn === turnNum && c.isCos === storeSlice.isCos) return c.list
          const next = collectTurnCosReceipts(snapshot, turnNum, storeSlice.isCos, extractToolText)
          const sig = receiptListSig(next)
          if (sig === c.sig) {
            c.snap = snapshot
            c.turn = turnNum
            c.isCos = storeSlice.isCos
            return c.list
          }
          c.snap = snapshot
          c.turn = turnNum
          c.isCos = storeSlice.isCos
          c.sig = sig
          c.list = next
          return next
        })

        const rowCtx = useRowContextMenu({
          tr,
          desk: storeSlice.desk,
          busy: storeSlice.busy,
          defaultDeskId: storeSlice.defaultDeskId,
          allBoardStages: storeSlice.allBoardStages,
          sessionId,
          btnCls: 'cos-rc-ib',
        })
        const hasRunningDispatch = Array.isArray(receipts) && receipts.some(r => r.kind === 'dispatch' && r.status === 'running')
        const modelCatalog = useChatModelCatalog(hasRunningDispatch)
        const [expandedTurn, setExpandedTurn] = React.useState(null)

        if (!receipts || receipts.length === 0) return null

        const successCount = receipts.filter(successfulReceipt).length
        const grouped = successCount > 1
        const expanded = expandedTurn?.turnNum === turnNum && expandedTurn?.sessionId === sessionId
        const visible = grouped && !expanded ? receipts.filter(r => !successfulReceipt(r)) : receipts

        const renderReceiptRow = r => {
          const effDeskId = r.deskId || storeSlice.desk?.id || ''
          const targetDesk = liveIdx.view(effDeskId)?.desk
          const isTask = r.kind === 'dispatch' || r.kind === 'steer' || r.kind === 'board'
          const live = isTask && r.action !== 'delete' ? liveIdx.task({ ...r, deskId: effDeskId }) : null
          const effTaskId = r.taskId || live?.taskId || ''
          const effIdent = r.identifier || live?.identifier || ''
          const stageName = r.stage || (r.statusId && storeSlice.allBoardStages?.find(stage => stage.id === r.statusId)?.name)
          const effSid = r.sessionId || live?.sessionId || ''
          const taskTarget = { taskId: effTaskId, identifier: effIdent, projectId: live?.projectId || r.projectId }
          const dispatchTierInfo = r.kind === 'dispatch' && r.status !== 'error'
            ? dispatchModelInfo(r, targetDesk, r, r.status === 'running', modelCatalog)
            : null

          let dotState = 'done'
          let statusLabel = ct(`rc_${r.kind}`)
          let isWarn = false
          let isErr = false
          if (r.status === 'error') {
            dotState = 'error'
            statusLabel = ct('rcErr')
            isErr = true
          } else if (r.status === 'stopped') {
            dotState = 'idle'
            statusLabel = ct('rcStop')
          } else if (r.status === 'running') {
            dotState = 'ongoing'
            statusLabel = ct('rcRunning')
          } else if (r.kind === 'steer') {
            statusLabel = steerOutcome(r)
          } else if (r.kind === 'board') {
            statusLabel = ct(`rcBoard_${r.action}`)
            if (r.startFailed) {
              statusLabel = ct('rcStartFailed')
              dotState = 'warning'
              isWarn = true
            } else if (r.autoStarted) statusLabel = ct('rcStarted')
          }

          const subParts = [statusLabel]
          if (isErr) subParts.push(r.kind === 'steer' && r.stopStatus ? steerOutcome(r) : launchWarning(r) || ct('rcCheck'))
          if (r.status === 'ok') {
            if (r.retriedCount > 0) subParts.push(tf(ct, 'rcRetried', { n: r.retriedCount }))
            if (stageName) subParts.push(stageLabel(tr, stageName))
            if (r.related) {
              const related = liveIdx.task({ ...r.related, deskId: effDeskId })
              subParts.push(`${ct('tvLinked')}: ${taskCaption(r.related, related)}`)
            }
            if (r.handedOver > 0) subParts.push(`${ct('tvHandover')}: ${r.handedOver}`)
            if (r.queued > 0) subParts.push(`${ct('tvQueued')}: ${r.queued}`)
            if (r.kind === 'dispatch') {
              if (launchWarning(r)) {
                isWarn = true
                dotState = 'warning'
                subParts.push(launchWarning(r))
              }
              if (r.executionTarget && r.executionTarget !== 'local_direct' && r.executionTarget !== 'local_worktree') {
                subParts.push([r.executionTarget, r.targetHost].filter(Boolean).join('@'))
              } else if (r.executionDegraded) {
                subParts.push(ct('tvExecDegraded'))
              }
              if (r.grantTier && r.grantTier !== 'edit_verify') {
                const gLabel = ct(`acGrant_${r.grantTier}`) || r.grantTier
                subParts.push(r.allowedBranch ? `${gLabel} (${r.allowedBranch})` : gLabel)
              }
              if (typeof r.useWorktree === 'boolean') subParts.push(ct(r.useWorktree ? 'acExpWtIso' : 'acExpWtMain'))
              if (r.useWorktree && r.branchName) subParts.push(r.branchName)
              if (r.roleId) subParts.push(`${ct('acRole')}: ${r.roleId}`)
              if (!live) subParts.push(ct('rcUnknown'))
            }
            if (live) {
              const current = []
              if (r.title && live.title !== r.title) current.push(live.title)
              if (r.identifier && live.identifier !== r.identifier) current.push(live.identifier)
              if (live.bucket === 'needsAttention') {
                dotState = live.reason === 'error' ? 'error' : 'warning'
                current.push(trLookup(tr, 'rs_', live.reason) || ct('rcLiveAttn'))
                isWarn = live.reason !== 'error'
                isErr = live.reason === 'error'
              } else if (live.bucket === 'running') {
                dotState = 'ongoing'
                current.push(ct('rcLiveRun'))
              } else if (live.bucket === 'ready' || live.bucket === 'awaitingReview') {
                current.push(reviewDetail(tr, live) || ct('rcLiveReady'))
              } else if (live.bucket !== 'settledDispatched') {
                dotState = 'idle'
              }
              const stage = stageLabel(tr, live.stage)
              if (stage && !current.some(s => s?.includes(stage)) && stage !== stageLabel(tr, stageName)) current.push(stage)
              if (current.length) subParts.push(`${ct('rcNow')}: ${current.filter(Boolean).join(' · ')}`)
            }
          }
          if (r.projectName) subParts.push(r.projectName)
          const subText = subParts.filter(Boolean).join(' · ')
          const primaryTitle = isTask
            ? r.title || live?.title || ct('rcTaskMissing')
            : r.title || (r.kind === 'shift' ? targetDesk?.name || ct('tvDesk') : ct('rcArtifactMissing'))
          const activeDesk = sessionId && storeSlice.desk?.activeSessionId === sessionId && storeSlice.desk.id === effDeskId
          const taskMenuObj = activeDesk && live?.statusId && r.status === 'ok' && (r.taskId || r.sessionId) && !r.count ? live : null

          const onPrimaryClick = () => {
            if (r.kind === 'artifact' && r.artifactId) {
              openArtifact(r.artifactId, sessionId)
            } else if (r.kind === 'shift' && effSid) {
              openSession(effSid)
            } else if (effSid) {
              openSession(effSid, effDeskId)
            } else if (effTaskId || effIdent) {
              openBoardTask(taskTarget, sessionId)
            }
          }

          const canOpenPrimary = r.action !== 'delete' && Boolean(r.artifactId || effSid || effTaskId || effIdent)
          const showQuickBoard = isTask && (effTaskId || effIdent) && r.action !== 'delete'

          const leadIcon = r.kind === 'shift'
            ? h(IconShift, { size: 15 })
            : (r.kind === 'artifact'
              ? (isComp(IconSparkleRegular) ? h(IconSparkleRegular, { size: 15 }) : h(IconCompass, { size: 15 }))
              : (r.kind === 'board'
                ? h(IconBoardMini, { size: 15 })
                : h(StateDot, { state: dotState, size: 10 })))

          return h('div', {
            key: r.key,
            className: `cos-rc-row${isWarn ? ' is-w' : ''}${isErr ? ' is-e' : ''}`,
            onContextMenu: taskMenuObj ? e => rowCtx.openAt(e, 'task', taskMenuObj) : undefined,
          },
          h('button', {
            type: 'button',
            className: 'cos-rc-main',
            disabled: !canOpenPrimary,
            onClick: onPrimaryClick,
          },
          h('span', { className: 'cos-rc-ic', 'aria-hidden': true }, leadIcon),
          h('span', { className: 'cos-rc-bd' },
            h('span', { className: 'cos-rc-t' }, primaryTitle,
              effIdent && effIdent !== primaryTitle ? h('small', { className: 'cos-rc-id' }, effIdent) : null,
              r.count > 1 ? ` · ${tf(ct, 'ntMore', { n: r.count - 1 })}` : null),
            h('span', { className: 'cos-rc-s' },
              r.kind !== 'dispatch' && r.kind !== 'steer' ? h(StateDot, { state: dotState, size: 8 }) : null,
              h('span', {
                className: 'cos-rc-st',
                title: (isErr ? formatActionErrorText(r.error) : formatActionErrorText(r.retriedError)) || undefined,
              }, subText),
              dispatchTierInfo ? h('span', {
                className: `cos-rc-tm${dispatchTierInfo.tier === 'fast' ? ' is-fast' : ''}`,
                title: dispatchTierInfo.title,
              }, dispatchTierInfo.label) : null,
            ))),
          h('div', { className: 'cos-rc-tr' },
            r.kind === 'artifact' && r.artifactId ? h(Button, {
              size: 'sm', variant: 'outline', className: 'cos-rc-ob',
              onClick: () => openArtifact(r.artifactId, sessionId),
            }, tr('openArtifact')) : null,
            r.kind === 'shift' && effSid ? h(Button, {
              size: 'sm', variant: 'outline', className: 'cos-rc-ob',
              onClick: () => openSession(effSid),
            }, ct('rcNewShift')) : null,
            taskMenuObj && live.category !== 'cancelled' ? rowCtx.doneBtn(taskMenuObj) : null,
            showQuickBoard ? wrapTip(tr('opBd'), h('button', {
              type: 'button',
              className: 'cos-rc-ib',
              'aria-label': tr('opBd'),
              onClick: e => {
                e.stopPropagation()
                openBoardTask(taskTarget, sessionId)
              },
            }, h(IconBoardMini, { size: 13 })), 'top') : null,
            taskMenuObj ? rowCtx.menuBtn('task', taskMenuObj) : null))
        }

        return h('section', {
          className: 'cos-rc',
          'data-cos-receipt': String(turnNum ?? ''),
          'aria-label': ct('rcHead'),
        },
        receipts.length > 1 ? h(grouped ? 'button' : 'div', {
          className: 'cos-rc-hd',
          ...(grouped ? {
            type: 'button', 'aria-expanded': expanded,
            onClick: () => setExpandedTurn(expanded ? null : { turnNum, sessionId }),
          } : {}),
        },
          h('span', { className: 'cos-rc-hl' },
            h(IconCompass, { size: 13 }),
            h('span', null, ct('rcHead'))),
          h('span', { className: 'cos-rc-hc' }, grouped
            ? tf(ct, 'rcSuccesses', { n: successCount })
            : tf(ct, 'rcCount', { n: receipts.length })),
          grouped ? h('span', { 'aria-hidden': true }, expanded ? '▾' : '▸') : null) : null,
        h('div', { className: 'cos-rc-ls' }, visible.map(renderReceiptRow)),
        rowCtx.overlay)
      }

      function CosToolExpandedBody({ toolName, st, args, payload, inText, outText, inspect, sessionId, t: stT }) {
        useLocaleRev()
        const tr = stT ?? t
        const a = args && typeof args === 'object' ? args : {}
        const p = payload && typeof payload === 'object' ? payload : null
        const { liveIdx, fromDeskId } = useSlice(s => ({
          liveIdx: getLiveIndex(s.desks),
          fromDeskId: p?.deskId || p?.fromDeskId || p?.desk?.id || a.deskId || findViewBySession(s, sessionId, true)?.desk?.id || '',
        }))
        const deskCtx = liveIdx.view(fromDeskId)?.desk
        const deskName = p?.display?.deskName || p?.desk?.name || p?.fromDeskName || deskCtx?.name
        const pendingDispatch = toolName === 'cos_dispatch' && (st === 'running' || st === 'preparing')
        const modelCatalog = useChatModelCatalog(pendingDispatch)
        const [showRaw, setShowRaw] = React.useState(false)

        const rows = []
        const add = (label, value, opts = {}) => {
          if (value === undefined || value === null || value === '') return
          rows.push({ label, value: String(value), ...opts })
        }

        const addTask = (label, task, sid = '') => {
          const live = liveIdx.task({ ...task, deskId: fromDeskId, sessionId: sid })
          const target = live || task
          add(label, taskCaption(task, live), target.taskId || target.identifier ? {
            onClick: () => openBoardTask(target, sessionId),
          } : {})
          if (task.title && live?.title && task.title !== live.title) add(ct('rcNow'), taskCaption(live))
          return live
        }

        if (toolName === 'cos_dispatch' || toolName === 'cos_steer' || toolName === 'cos_worker_inspect') {
          const sid = p?.sessionId || a.sessionId || ''
          const task = taskSnapshot(p, a)
          const live = addTask(ct('tvTask'), task, sid)
          if (sid) {
            const workerName = p?.display?.kind === 'worker' && p.display.title
            const workerLabel = [workerName || task.title || live?.title || tr('opWrk'), shortSid(sid)].join(' · ')
            add(ct(toolName === 'cos_dispatch' ? 'tvWorker' : 'tvTarget'), workerLabel, {
              onClick: () => openSession(sid, fromDeskId),
            })
          }
          add(ct('tvProj'), [task.projectName || live?.projectName || a.project, deskName].filter(Boolean).join(' · '))
        }

        if (toolName === 'cos_dispatch') {
          const launch = pendingDispatch ? a : p
          const engineBadge = dispatchEngineBadgeOf(a, deskCtx, pendingDispatch ? null : p, getSnap()?.availableEngines)
          if (engineBadge || p?.acpDegraded) {
            add(ct('tvEngine'), parts(engineBadge?.label || p?.engine, p?.acpDegraded && ct('tvAcpDegraded')))
          }
          add(ct('tvAcpMode'), p?.acpModeId || a.acpModeId)
          const model = dispatchModelInfo(a, deskCtx, p, pendingDispatch, modelCatalog)
          if (model) add(ct('tvModel'), model.label, { title: model.title })
          add(ct('tvCwd'), p?.remoteCwd || p?.cwd, { mono: true })
          const execActual = parts(
            launch?.executionTarget,
            launch?.targetHost && `@${launch.targetHost}`,
            p?.executionDegraded && ct('tvExecDegraded'),
          )
          add(ct('tvExecTarget'), execActual)
          if (p?.executionWarning?.message) add(ct('tvExecWarn'), p.executionWarning.message, { multiline: true })
          const watch = p?.watch || a.watch || (pendingDispatch && deskCtx?.dispatchDefaults?.watch)
          add(ct('tvWatch'), watchLabel(watch))
          if (typeof launch?.useWorktree === 'boolean') add(ct('tvWt'), launch.useWorktree
            ? parts(ct('acExpWtIso'), launch.branchName, launch.baseRef && tf(ct, 'acExpBaseRef', { ref: launch.baseRef }))
            : ct('acExpWtMain'))
          add(ct('acRole'), launch?.roleId)
          if (!pendingDispatch) add(ct('acRequested'), parts(p?.requestedRoleId, formatModelFull(p?.requestedModelSelection)))
          add(ct('acSuggested'), suggestedTier(launch))
          if (p?.requestedBaseRef && p.requestedBaseRef !== p.baseRef) add(ct('acBase'), p.requestedBaseRef)
          const grantTierVal = p?.grantTier || a.grantTier || (Array.isArray(p?.writePaths || a.writePaths) && (p?.writePaths || a.writePaths).length === 0 ? 'read_only' : '')
          if (grantTierVal) {
            const grantText = ct(`acGrant_${grantTierVal}`) || grantTierVal
            const branchVal = p?.grantMeta?.allowedBranch || p?.allowedBranch || a.allowedBranch || ''
            add(ct('acGrantLabel'), branchVal ? `${grantText} (${branchVal})` : grantText)
          }
          add(ct('acReadPaths'), pathList(p?.readPaths || a.readPaths), { multiline: true, mono: true })
          add(ct('acWritePaths'), pathList(p?.writePaths || a.writePaths), { multiline: true, mono: true })
          add(ct('tvPhase'), launchWarning(p))
          add(ct('tvBrief'), a.brief || a.prompt, { multiline: true })
        } else if (toolName === 'cos_steer') {
          const bh = normalizeSteerBehavior(p?.behavior ?? a.behavior)
          add(ct('tvBehavior'), ct(`tvBh_${bh}`))
          if (bh === 'interrupt' && (st === 'ok' || p?.stopStatus)) add(ct('tvAbortState'), steerOutcome({ ...p, behavior: bh }))
          const msgText = typeof a.message === 'string' && a.message.trim() ? a.message : ''
          if (msgText) {
            add(ct('tvMsg'), msgText, { multiline: true })
          } else if (bh === 'interrupt') {
            add(ct('tvMsg'), ct('acSteerPureAbort'))
          }
        } else if (toolName === 'cos_artifact') {
          const artifact = resultDisplay(p?.display, 'artifact', p?.artifactId)
          add(ct('tvTitle'), artifact?.title || p?.title || a.title || ct('rcArtifactMissing'), isArtifactId(p?.artifactId) ? {
            onClick: () => openArtifact(p.artifactId, sessionId),
          } : {})
          if (p?.linkedTask || (st !== 'ok' && a.taskId)) addTask(ct('tvLinked'), taskSnapshot(p, a, true))
          else if (a.taskId) add(ct('tvLinked'), ct('tvUnlinked'))
          add(ct('tvSummary'), a.summary, { multiline: true })
          if (Array.isArray(a.options) && a.options.length > 0) {
            add(ct('tvOptions'), a.options.map(o => (typeof o === 'string' ? o : (o?.title || o?.label || o?.summary || o?.description))).filter(Boolean).join(' · '))
          }
        } else if (toolName === 'cos_overview') {
          add(ct('tvDesk'), deskName || ct('tvDeskMissing'), p?.desk?.id ? { onClick: () => openDeskPanel(p.desk.id) } : {})
          const b = p?.buckets
          if (b) {
            const counts = [
              b.needsAttention?.length ? `${tr('attn')} ${b.needsAttention.length}` : '',
              b.running?.length ? `${tr('run')} ${b.running.length}` : '',
              (b.ready?.length || b.awaitingReview?.length) ? `${tr('ready')} ${(b.ready?.length ?? 0) + (b.awaitingReview?.length ?? 0)}` : '',
              b.idleTasks?.length ? `${tr('idle')} ${b.idleTasks.length}` : '',
              p?.unconsumedInbox?.length ? tf(tr, 'unShort', { n: p.unconsumedInbox.length }) : '',
              b.dueRoutines?.length ? `${tr('due')} ${b.dueRoutines.length}` : '',
              p?.retroQueue?.length ? `${tr('retQ')} ${p.retroQueue.length}` : '',
            ].filter(Boolean)
            add(ct('tvRadar'), counts.length > 0 ? counts.join(' · ') : ct('ntClear'))
          }
          if (p?.availableEngines) {
            const engNames = [
              p.availableEngines.dshAvailable !== false ? 'DSH' : '',
              ...(Array.isArray(p.availableEngines.acpProviders)
                ? p.availableEngines.acpProviders.map(ep => ep.label || ep.id)
                : []),
            ].filter(Boolean)
            if (engNames.length > 0) add(ct('tvEngines'), engNames.join(' · '))
          }
          if (p?.wiki?.pages) {
            add(ct('tvWiki'), tf(tr, 'wikiN', { n: p.wiki.pages.length }), p?.desk?.id ? { onClick: () => openDeskPanel(p.desk.id, null, 'wiki') } : {})
          }
        } else if (toolName === 'cos_wiki') {
          add(ct('tvAction'), trLookup(ct, 'tvWiki_', a.action))
          const page = p?.path || a.page || ''
          add(ct('tvPage'), page, page ? { mono: true, onClick: () => openDeskPanel(p?.deskId || null, null, 'wiki', page) } : {})
          add(ct('tvTitle'), a.title)
          add(ct('tvClaim'), a.claim || a.summaryForIndex, { multiline: true })
          if (Array.isArray(p?.applied)) {
            add(ct('tvApplied'), tf(ct, 'tvApplyFmt', { applied: p.applied.length, rejected: Array.isArray(p.rejected) ? p.rejected.length : 0 }))
          }
        } else if (toolName === 'cos_shift') {
          add(ct('tvDesk'), deskName || ct('tvDeskMissing'))
          if (p?.sessionId) add(ct('tvNewSess'), [deskName, ct('rcNewShift')].filter(Boolean).join(' · '), {
            onClick: () => openSession(p.sessionId),
          })
          if (typeof p?.handedOverWorkers === 'number') add(ct('tvHandover'), String(p.handedOverWorkers))
          if (typeof p?.carriedQueuedMessages === 'number' && p.carriedQueuedMessages > 0) add(ct('tvQueued'), String(p.carriedQueuedMessages))
          add(ct('tvNote'), a.handoffNote, { multiline: true })
        } else if (toolName === 'cos_worker_inspect') {
          if (p?.phase) add(ct('tvPhase'), p.phase === 'startup' ? ct('tvStartup') : ct('rcLiveRun'))
          if (typeof p?.turnsCount === 'number' || typeof p?.toolCallsCount === 'number') {
            add(ct('tvStats'), tf(ct, 'tvStatFmt', {
              turns: p?.turnsCount ?? 0,
              tools: p?.toolCallsCount ?? 0,
              msgs: p?.assistantMessagesCount ?? 0,
            }))
          }
          const stateLabel = state => {
            if (state === 'needs_attention') return ct('rcLiveAttn')
            if (state === 'ready') return ct('rcLiveReady')
            if (state === 'running') return ct('rcLiveRun')
            if (state === 'idle') return ct('tvIdleState')
            if (state === 'archived') return ct('tvArchived')
            if (state === 'error') return tr('rs_error')
            return ''
          }
          const stateText = [
            stateLabel(p?.runtime?.state || p?.display?.state),
            p?.acp?.state ? `ACP: ${stateLabel(p.acp.state) || p.acp.state}` : '',
            p?.acp?.pendingInteractions?.length ? tf(ct, 'tvAcpPending', { n: p.acp.pendingInteractions.length }) : '',
            p?.acp?.lastError || p?.acp?.lastTurnError ? tr('rs_error') : '',
          ].filter(Boolean).join(' · ')
          add(ct('tvState'), stateText, { tone: (p?.acp?.lastError || p?.acp?.lastTurnError) ? 'error' : '' })
        } else if (toolName === 'cos_desk_send') {
          const targetDesk = p?.toDeskId || a.toDeskId || ''
          const recipient = p?.toDeskName || liveIdx.view(targetDesk)?.desk?.name
          add(ct('tvToDesk'), recipient || ct('tvDeskMissing'), recipient && targetDesk ? { onClick: () => openDeskPanel(targetDesk) } : {})
          add(ct('tvMailKind'), trLookup(ct, 'tvMail_', p?.kind || a.kind))
          add(ct('tvSubject'), p?.subject || a.subject)
          if (p?.hop !== undefined && p?.hop !== null) add(ct('tvHop'), String(p.hop))
          const delivered = p?.effectiveDelivery || p?.delivery || a.delivery
          const reason = p?.deduplicated ? 'deduplicated' : p?.downgradeReason
          const delivery = st === 'ok'
            ? ct(delivered === 'wake_once' ? 'tvWake' : 'tvInbox')
            : ct(delivered === 'wake_once' ? 'tvRequestWake' : 'tvInboxOnly')
          add(ct('tvDelivery'), [!p?.deduplicated && delivery, trLookup(ct, 'tvReason_', reason)].filter(Boolean).join(' · '))
          const refs = p?.refs || a.refs
          const refList = key => Array.isArray(refs?.[key]) ? refs[key] : EMPTY_ARR
          refList('artifactIds').forEach((artifactId, idx) => {
            if (!isArtifactId(artifactId)) return
            const ref = resultDisplay(p?.refDisplays?.artifactIds?.[idx], 'artifact', artifactId)
            add(tr('openArtifact'), ref?.title || `${ct('rcArtifactMissing')} · ${shortSid(artifactId)}`, {
              onClick: () => openArtifact(artifactId, sessionId),
            })
          })
          refList('taskIds').forEach((taskId, idx) => {
            if (isStr(taskId)) addTask(ct('tvLinked'), taskSnapshot({ taskId, display: p?.refDisplays?.taskIds?.[idx] }, {}))
          })
          for (const page of refList('wikiPages')) {
            if (!isStr(page)) continue
            const name = page.split(/[\\/]/).pop().replace(/\.md$/i, '')
            add(ct('tvWiki'), name || ct('tvPage'), fromDeskId ? { onClick: () => openDeskPanel(fromDeskId, null, 'wiki', page) } : {})
          }
          add(ct('tvBody'), a.body, { multiline: true })
        } else if (toolName === 'cos_pr_watch') {
          add(ct('tvAction'), a.action)
          add(ct('acPrRepo'), p?.watch ? `${p.watch.repo}#${p.watch.number}` : (a.repo ? `${a.repo}${a.number ? `#${a.number}` : ''}` : a.url))
          if (p?.watch) {
            add(ct('tvState'), parts(p.watch.state, p.watch.pauseReason))
            if (p.watch.lastKnownHeadSha) add(ct('acPrSha'), p.watch.lastKnownHeadSha.slice(0, 7), { mono: true })
          }
          if (Array.isArray(p?.watches)) add(ct('tvRadar'), String(p.watches.length))
        } else if (toolName === 'cos_chain') {
          const chainActionMap = { start: ct('acOp_start_chain'), stop: ct('acOp_stop_chain'), resume: ct('acOp_resume_chain'), list: ct('tv_cos_overview') }
          add(ct('tvAction'), chainActionMap[a.action] || a.action)
          const chTitle = p?.chain?.title && !isRawUid(p.chain.title) ? p.chain.title : ''
          if (chTitle) add(ct('tvChainId'), chTitle)
          if (p?.chain?.status) add(ct('tvState'), trLookup(tr, 'chSt_', p.chain.status) || (p.chain.status === 'active' ? tr('run') : p.chain.status))
          const resolveStepLabel = stepOrId => {
            if (stepOrId && typeof stepOrId === 'object') {
              const ident = readableTaskId(stepOrId.identifier, '')
              const live = !ident && stepOrId.taskId ? liveIdx.task({ taskId: stepOrId.taskId, deskId: fromDeskId }) : null
              const lbl = ident || readableTaskId(live?.identifier, '') || stepOrId.title || live?.title || ct('adTask')
              const stLbl = trLookup(tr, 'chSt_', stepOrId.status)
              return stLbl ? `${lbl}（${stLbl}）` : lbl
            }
            const rawId = String(stepOrId || '')
            if (readableTaskId(rawId, '')) return rawId
            const live = liveIdx.task({ taskId: rawId, deskId: fromDeskId })
            return readableTaskId(live?.identifier, '') || live?.title || ct('adTask')
          }
          if (Array.isArray(p?.chain?.steps) && p.chain.steps.length > 0) {
            add(ct('tvTasks'), p.chain.steps.map(resolveStepLabel).join(' → '))
          } else if (Array.isArray(a.taskIds) && a.taskIds.length > 0) {
            add(ct('tvTasks'), a.taskIds.map(resolveStepLabel).join(' → '))
          }
          if (Array.isArray(p?.chains)) add(ct('tvRadar'), `${p.activeCount ?? 0} / ${p.chains.length}`)
        } else if (toolName === 'cos_propose') {
          add(ct('tvTitle'), stripRawUids(p?.title || a.title))
          add(ct('tvBrief'), stripRawUids(p?.brief || a.brief), { multiline: true })
          const proposedActions = Array.isArray(p?.actions) ? p.actions : (Array.isArray(a.actions) ? a.actions : [])
          if (proposedActions.length > 0) {
            add(ct('tvActions'), proposedActions.map(item => {
              const opLbl = ct(`acOp_${item.op}`) || item.op
              const cleanLbl = stripRawUids(item.label || '')
              return cleanLbl ? `${opLbl} · ${cleanLbl}` : opLbl
            }).join('\n'), { multiline: true })
          }
        } else if (toolName === 'cos_manage') {
          add(ct('tvDomain'), a.domain)
          add(ct('tvAction'), a.action || a.payload?.action)
          if (p?.watch) add(ct('acPrRepo'), `${p.watch.repo}#${p.watch.number}`)
          if (p?.subscription?.name) add(ct('tvTitle'), p.subscription.name)
          if (p?.deskProposal?.name) add(ct('tvTitle'), p.deskProposal.name)
        }

        const recentEvents = toolName === 'cos_worker_inspect' && Array.isArray(p?.recentEvents)
          ? p.recentEvents.slice(-5)
          : []
        const errLine = st === 'error' ? ct('tvCheckRaw') : ''

        return h('div', { className: 'cos-tv-s' },
          errLine ? h('div', { className: 'cos-tv-err', role: 'alert' },
            isComp(IconWarningTriangleOutlineRegular) ? h(IconWarningTriangleOutlineRegular, { size: 13 }) : null,
            h('span', null, errLine)) : null,
          rows.length > 0 ? h('dl', { className: 'cos-tv-kv' }, rows.map((row, idx) => h(React.Fragment, { key: `${row.label}:${idx}` },
            h('dt', { className: 'cos-tv-k' }, row.label),
            h('dd', { className: `cos-tv-v${row.mono ? ' is-m' : ''}${row.multiline ? ' is-ml' : ''}${row.tone === 'error' ? ' is-e' : ''}`, title: row.title || undefined },
              row.onClick
                ? h('button', { type: 'button', className: 'cos-tv-vlk', onClick: row.onClick }, row.value, isComp(IconRightUpOutlineRegular) ? h(IconRightUpOutlineRegular, { size: 11 }) : null)
                : row.value)))) : null,
          recentEvents.length > 0 ? h('div', { className: 'cos-tv-ev' },
            h('span', { className: 'cos-tv-k' }, ct('tvEvents')),
            h('ul', { className: 'cos-tv-evl' }, recentEvents.map((ev, idx) => h('li', { key: `${ev.seq ?? idx}:${idx}`, className: 'cos-tv-evi' },
              h('span', { className: 'cos-tv-evt' }, ev.type || 'event'),
              ev.summary ? h('span', { className: 'cos-tv-evs', title: ev.summary }, ev.summary) : null)))) : null,
          h('div', { className: 'cos-tv-ft' },
            (inText || outText) ? h(Button, {
              size: 'sm',
              variant: 'ghost',
              className: 'cos-ch-tb',
              onClick: () => setShowRaw(v => !v),
            },
            isComp(IconCodeOutlineRegular) ? h(IconCodeOutlineRegular, { size: 12 }) : null,
            showRaw ? ct('tvRawHide') : ct('tvRaw')) : null,
            inspect && isComp(InspectButton) ? h(InspectButton, { label: ct('tvIns'), onClick: inspect }) : null),
          showRaw ? h('div', { className: 'cos-tv-io' },
            inText ? h('div', { className: 'cos-tv-c' }, h('span', { className: 'cos-tv-l' }, ct('tvIn')), h('pre', { className: 'cos-tv-p' }, inText)) : null,
            outText ? h('div', { className: 'cos-tv-c' }, h('span', { className: 'cos-tv-l' }, ct('tvOut')), h('pre', { className: `cos-tv-p${st === 'error' ? ' is-e' : ''}` }, outText)) : null) : null)
      }

      function CosToolRow({ toolName, phase, block, inspect, sessionId, useDisclosure, t: stT }) {
        const tr = stT ?? t
        const [localOpen, setLocalOpen] = React.useState(false)
        const useReadDisclosure = isFn(useDisclosure) ? useDisclosure : () => null
        const disc = useReadDisclosure() ?? { expanded: localOpen, toggle: () => setLocalOpen(v => !v) }
        const settled = phase === 'result' || phase === 'settled'
        const call = settled && block && 'call' in block ? block.call : block
        let args = {}
        try {
          const p = JSON.parse(call?.argsRaw ?? '{}')
          if (p && typeof p === 'object' && !Array.isArray(p)) args = p
        } catch {}
        const text = extractToolText(block)
        let payload = null
        if (text) { try { payload = JSON.parse(text) } catch {} }
        const st = phase === 'preparing' ? 'preparing' : !settled ? 'running' : block?.error?.code === 'interrupted' ? 'stopped' : (block?.isError || payload?.ok === false) ? 'error' : 'ok'
        if (toolName === 'cos_propose' && settled && st === 'ok' && isComp(CosDecisionCard) && (payload?.itemId || payload?.item)) {
          return h(CosDecisionCard, {
            itemId: payload.itemId || payload.item?.id || '',
            deskId: payload.deskId || payload.item?.deskId || '',
            fallbackItem: payload.item || null,
            sessionId,
            t: tr,
          })
        }
        const title = ct(`tv_${toolName}`) || ct('tv_cos_artifact')
        const result = payload || {}
        const modelSource = settled ? result : args
        const model = modelSource.modelSelection
        const dispTag = toolName === 'cos_dispatch' && [
          trLookup(tr, 'wt_', modelSource.workerTier),
          model?.model && `${model.model}${model.reasoningEffort ? ` (${model.reasoningEffort})` : ''}`,
        ].filter(Boolean).join(' · ')
        const display = result.display
        const ref = toolName !== 'cos_artifact' && (display?.identifier || result.identifier || result.dispatch?.identifier || args.identifier || args.taskId)
        const identifier = isStr(ref) && /^\w{2,12}-\d+$/.test(ref) ? ref : ''
        const page = toolName === 'cos_wiki' && String(result.path || args.page || '').split(/[\\/]/).pop().replace(/\.md$/, '')
        const name = display ? display.title || (display.kind === 'desk' && display.deskName) : result.title || result.dispatch?.title || result.subject || result.desk?.name || page || args.title || args.subject
        const rawSubject = isStr(name) && !/(?:^|[\s"'(=：:])(?:~?\/|\w:[\\/])|:\/\/|[\p{Cc}\p{Cf}]|(?:token|secret|password|api[_-]?key)\s*[:=]/iu.test(name) ? name : ''
        const subject = stripRawUids(rawSubject)
        const pending = !settled && !subject && ref
        let state = ct('tvOk')
        if (st === 'stopped') state = ct('tvStp')
        else if (st === 'error') state = ct('tvFail')
        else if (!settled) state = ct(pending ? 'tvFind' : 'tvRun')
        else if (!payload) state = ct('tvUnknown')
        else if (result.deduplicated) state = ct('tvDup')
        else if (toolName === 'cos_dispatch') state = ct('tvDis')
        else if (toolName === 'cos_desk_send') state = ct(result.wokeSessionId ? 'tvWake' : 'tvInbox')
        else if (toolName === 'cos_steer') state = [
          result.cancelled ? ct('tvStop') : result.alreadyIdle ? ct('tvIdle') : '',
          result.prompted ? ct(result.mode === 'queue' ? 'tvQueue' : 'tvSent') : '',
        ].filter(Boolean).join(' · ') || state
        const summary = [pending ? state : subject, identifier, dispTag].filter(Boolean).join(' · ')

        const targetSid = payload?.sessionId || ''
        const inText = Object.keys(args).length > 0 ? JSON.stringify(args, null, 2) : ''
        const outText = payload !== null ? JSON.stringify(payload, null, 2) : text
        const expandable = st !== 'preparing' && Boolean(inText || outText)
        const isOpen = disc.expanded && expandable
        const mkLk = (lbl, fn) => h('button', { type: 'button', className: 'cos-tv-lk', onClick: e => { e.stopPropagation(); fn() } }, lbl, h(IconRightUpOutlineRegular, { size: 12 }))
        let accessory = null
        if (st === 'ok') {
          if (targetSid) accessory = mkLk(tr('opWrk'), () => openSession(targetSid, toolName === 'cos_shift' ? null : (payload?.deskId || getSnap().sessionMap.get(sessionId)?.deskId || null)))
          else if (toolName === 'cos_artifact' && payload?.artifactId) accessory = mkLk(tr('openArtifact'), () => openArtifact(payload.artifactId, sessionId))
          else if (toolName === 'cos_wiki' && (payload?.deskId || payload?.path || args?.page)) accessory = mkLk(ct('opWk'), () => openDeskPanel(payload?.deskId || null, null, 'wiki', payload?.path || args?.page || 'index.md'))
          else if (payload?.taskId || payload?.identifier) accessory = mkLk(tr('opBd'), () => openBoardTask(payload, sessionId))
          else if (toolName === 'cos_overview' && payload?.desk?.id) accessory = mkLk(ct('opDk'), () => openDeskPanel(payload.desk.id))
        }
        const collapsed = h(React.Fragment, null,
          h('span', { className: 'cos-tv-sp', 'aria-hidden': true, 'data-shimmer-decoration': '' }),
          summary && clippedText('cos-tv-sm', summary),
          !pending && clippedText(`cos-tv-sm${st === 'error' ? ' is-e' : ''}`, summary ? ` · ${state}` : state, { flexShrink: 0 }))

        if (!isComp(DisclosureRow)) return h('div', { className: 'cos-tv' }, h('span', { className: 'cos-tv-t' }, title), collapsed, accessory)
        return h('div', { className: 'cos-tv' },
          h(DisclosureRow, {
            icon: h(IconCompass, { size: 16 }), title, open: isOpen, expandable, onToggle: disc.toggle,
            running: st === 'running' || st === 'preparing', expandOnRowClick: expandable, keepContentWhenOpen: true,
            collapsedContent: collapsed, headerAccessory: accessory, rowClassName: 'cos-tv-r',
          },
          isOpen ? h('div', { className: 'cos-tv-b' },
            h(CosToolExpandedBody, { toolName, st, args, payload, text, inText, outText, inspect, sessionId, t: tr })) : null))
      }


      function registerHighlights(reg) {
        if (!reg || typeof reg.register !== 'function') return () => {}
        const offs = []
        const parseArgs = block => {
          const raw = block?.call?.argsRaw ?? block?.argsRaw
          if (typeof raw === 'string' && raw.trim()) {
            try { const o = JSON.parse(raw); if (o && typeof o === 'object' && !Array.isArray(o)) return o } catch {}
          }
          return {}
        }
        const parsePayload = block => {
          const txt = extractToolText(block)
          if (!txt || !txt.trim().startsWith('{')) return null
          try { const o = JSON.parse(txt); return o && typeof o === 'object' && !Array.isArray(o) ? o : null } catch { return null }
        }
        const okBlock = (block, payload) => Boolean(block && 'kind' in block && !block.isError && payload?.ok !== false)
        const s = v => (isStr(v) ? v.trim() : '')

        offs.push(reg.register('cos_dispatch', ({ block, locale }) => {
          const payload = parsePayload(block)
          if (!okBlock(block, payload)) return null
          const args = parseArgs(block)
          const taskId = s(payload?.identifier || payload?.dispatch?.identifier || payload?.taskId || args.taskId)
          const title = s(payload?.title || payload?.dispatch?.title || args.title)
          const workerSid = s(payload?.sessionId)
          const deskId = s(payload?.deskId)
          const zh = locale === 'zh'
          const target = taskId || title
          return {
            id: `cos:disp:${block.callId}`,
            dedupeKey: taskId ? `cos:dispatch:${taskId}` : `cos:dispatch:${block.callId}`,
            priority: 1,
            tone: 'accent',
            icon: 'agent',
            label: target ? `${zh ? '派发' : 'Dispatch'} · ${target}` : (zh ? '派发任务' : 'Dispatched'),
            detail: [taskId, title].filter(Boolean).join(' · ') || undefined,
            callId: block.callId,
            onActivate: ({ sessionId }) => {
              if (workerSid) openSession(workerSid, deskId || null)
              else if (taskId) openBoardTask(payload || { taskId }, sessionId)
              else openDeskPanel(deskId || null)
            },
          }
        }))

        offs.push(reg.register('cos_shift', ({ block, locale }) => {
          const payload = parsePayload(block)
          if (!okBlock(block, payload)) return null
          const args = parseArgs(block)
          const nextSid = s(payload?.sessionId)
          const deskId = s(payload?.deskId)
          const zh = locale === 'zh'
          return {
            id: `cos:shift:${block.callId}`,
            dedupeKey: 'cos:shift',
            priority: 1,
            tone: 'accent',
            icon: 'sync',
            label: zh ? '换班交接' : 'Desk shift',
            detail: s(args.handoffNote) || s(payload?.desk?.name) || undefined,
            callId: block.callId,
            onActivate: () => (nextSid ? openSession(nextSid, null) : openDeskPanel(deskId || null)),
          }
        }))

        offs.push(reg.register('cos_artifact', ({ block, locale }) => {
          const payload = parsePayload(block)
          if (!okBlock(block, payload)) return null
          const args = parseArgs(block)
          const artifactId = payload?.artifactId
          if (!isArtifactId(artifactId)) return null
          const title = s(payload?.title || args.title)
          const zh = locale === 'zh'
          return {
            id: `cos:artifact:${block.callId}`,
            dedupeKey: `artifact:${artifactId}`,
            priority: 1,
            tone: 'accent',
            icon: 'board',
            label: zh ? '决策稿已送审' : 'Decision brief submitted',
            detail: title || undefined,
            callId: block.callId,
            onActivate: ({ sessionId }) => openArtifact(artifactId, sessionId),
          }
        }))

        offs.push(reg.register('cos_desk_send', ({ block, locale }) => {
          const payload = parsePayload(block)
          if (!okBlock(block, payload)) return null
          const args = parseArgs(block)
          const toDeskId = s(args.toDeskId || payload?.toDeskId)
          const toDeskName = s(payload?.toDeskName) || toDeskId
          const kind = s(args.kind || payload?.kind).toLowerCase()
          const wokeSid = s(payload?.wokeSessionId)
          const urgent = kind === 'escalation' || Boolean(wokeSid)
          const zh = locale === 'zh'
          return {
            id: `cos:mail:${block.callId}`,
            dedupeKey: `cos:mail:${toDeskId || 'desk'}`,
            priority: 2,
            tone: urgent ? 'accent' : 'neutral',
            icon: 'message',
            label: toDeskName ? `${zh ? '发信' : 'Mail'} → ${toDeskName}` : (zh ? '跨台发信' : 'Desk mail'),
            detail: s(args.subject) || kind || undefined,
            callId: block.callId,
            onActivate: () => (wokeSid ? openSession(wokeSid, null) : openDeskPanel(toDeskId || null)),
          }
        }))

        offs.push(reg.register('cos_steer', ({ block, locale }) => {
          const payload = parsePayload(block)
          if (!okBlock(block, payload)) return null
          const args = parseArgs(block)
          const beh = s(args.behavior).toLowerCase()
          const interrupted = beh === 'interrupt' || Boolean(payload?.cancelled)
          const target = s(payload?.identifier || args.taskId || payload?.sessionId || args.sessionId)
          const workerSid = s(payload?.sessionId || args.sessionId)
          const deskId = s(payload?.deskId)
          const zh = locale === 'zh'
          const verb = interrupted ? (zh ? '中断执行' : 'Interrupted') : (zh ? '干预执行' : 'Steered')
          return {
            id: `cos:steer:${block.callId}`,
            dedupeKey: `cos:steer:${target || 'worker'}`,
            priority: 2,
            tone: interrupted ? 'warning' : 'neutral',
            icon: 'agent',
            label: target ? `${verb} · ${target}` : verb,
            detail: s(args.message) || undefined,
            callId: block.callId,
            onActivate: () => (workerSid ? openSession(workerSid, deskId || null) : openDeskPanel(deskId || null)),
          }
        }))

        offs.push(reg.register('cos_wiki', ({ block, locale }) => {
          const payload = parsePayload(block)
          if (!okBlock(block, payload)) return null
          const args = parseArgs(block)
          const action = s(args.action)
          if (action !== 'ingest' && action !== 'apply_tidy_up') return null
          const rawPage = s(payload?.path || args.page)
          const page = rawPage.split(/[\\/]/).pop().replace(/\.md$/, '')
          const deskId = s(payload?.deskId)
          const zh = locale === 'zh'
          return {
            id: `cos:wiki:${block.callId}`,
            dedupeKey: `cos:wiki:${page || action}`,
            priority: 2,
            tone: 'neutral',
            icon: 'memory',
            label: page ? `Wiki · ${page}` : (zh ? '更新 Wiki' : 'Wiki updated'),
            detail: s(args.claim || args.title) || rawPage || undefined,
            callId: block.callId,
            onActivate: () => openDeskPanel(deskId || null, null, 'wiki', rawPage || 'index.md'),
          }
        }))

        if (typeof reg.registerNode === 'function') {
          offs.push(reg.registerNode('context', ({ node, locale }) => {
            const notice = parseCosContextNotice(node?.data)
            if (!notice) return null
            const items = Array.isArray(notice.items) ? notice.items : []
            if (notice.kind === 'radar_sync' && notice.allClear && items.length === 0) return null
            const errorCount = items.filter(it => it.status === 'error').length
            const warnCount = items.filter(it => it.status === 'warning').length
            const zh = locale === 'zh'
            const deskLabel = notice.deskName || notice.deskId || ''
            if (errorCount > 0) {
              return {
                id: `cos:ctx:${node.key}`,
                dedupeKey: 'ctx:cos:error',
                priority: 0,
                tone: 'error',
                icon: 'warning',
                label: zh ? `幕僚告警 (${errorCount})` : `Desk alert (${errorCount})`,
                detail: deskLabel || undefined,
                nodeKey: node.key,
              }
            }
            if (warnCount > 0) {
              return {
                id: `cos:ctx:${node.key}`,
                dedupeKey: 'ctx:cos:warn',
                priority: 2,
                tone: 'warning',
                icon: 'warning',
                label: zh ? `等你处理 (${warnCount})` : `Needs you (${warnCount})`,
                detail: deskLabel || undefined,
                nodeKey: node.key,
              }
            }
            const kindLabel = notice.kind === 'shift_handoff' ? (zh ? '换班交接' : 'Shift handoff')
              : notice.kind === 'loop_run' ? (zh ? '巡检触发' : 'Loop run')
                : notice.kind === 'reply_only' ? (zh ? '回复注入' : 'Reply notice')
                  : notice.relaySource === 'desk_mail' ? (zh ? '跨台来信' : 'Desk mail')
                    : notice.kind === 'auto_relay' ? (zh ? '后台中继' : 'Relay')
                      : (zh ? '雷达同步' : 'Radar sync')
            return {
              id: `cos:ctx:${node.key}`,
              dedupeKey: `ctx:cos:${notice.kind}`,
              priority: 2,
              tone: 'neutral',
              icon: notice.kind === 'loop_run' ? 'schedule' : 'message',
              label: deskLabel ? `${kindLabel} · ${deskLabel}` : kindLabel,
              detail: items.length > 0 ? `${items.length}` : undefined,
              nodeKey: node.key,
            }
          }))
        }

        return () => {
          while (offs.length) offs.pop()?.()
        }
      }

      const isSafeThumbSrc = src => {
        if (typeof src !== 'string' || /\s/.test(src)) return false
        for (let i = 0; i < src.length; i += 1) {
          const c = src.charCodeAt(i)
          if (c < 32 || c === 127) return false
        }
        return src.startsWith('/task-board/asset?id=') || src.startsWith('/task-board/file-raw?')
      }

      function EvidenceStrip({ summary, deskId, taskId, title = '', identifier = '', cls = '' }) {
        const [broken, setBroken] = React.useState(() => new Set())
        if (!summary || !taskId) return null
        const reqTotal = Array.isArray(summary.required) ? summary.required.length : 0
        const missCount = Array.isArray(summary.missingRequired) ? summary.missingRequired.length : 0
        const reqDone = Math.max(0, reqTotal - missCount)
        const segs = []
        if (reqTotal > 0) segs.push(tf(ct, 'evReq', { done: reqDone, total: reqTotal }))
        else if ((summary.count || 0) > 0) segs.push(tf(ct, 'evCount', { n: summary.count }))
        if ((summary.imageCount || 0) > 0) segs.push(tf(ct, 'evImg', { n: summary.imageCount }))
        if ((summary.patchCount || 0) > 0) segs.push(tf(ct, 'evPatch', { n: summary.patchCount }))
        if ((summary.artifactCount || 0) > 0) segs.push(tf(ct, 'evBrief', { n: summary.artifactCount }))
        if ((summary.prCount || 0) > 0) segs.push(tf(ct, 'evPr', { n: summary.prCount }))
        const thumbs = (Array.isArray(summary.thumbs) ? summary.thumbs : []).filter(th => isSafeThumbSrc(th?.src)).slice(0, 3)
        if (segs.length === 0 && thumbs.length === 0) return null
        const moreImgs = Math.max(0, (summary.imageCount || 0) - thumbs.length)
        const pillCls = `cos-ev-pill${reqTotal > 0 ? (missCount > 0 ? ' is-warn' : ' is-ok') : ''}`
        return h('div', {
          className: `cos-ev-strip${cls ? ` ${cls}` : ''}`,
          onClick: e => e.stopPropagation(),
          onKeyDown: e => e.stopPropagation(),
        },
        segs.length > 0
          ? h('button', {
              type: 'button',
              className: pillCls,
              title: `${ct('evOpen')} · ${segs.join(' · ')}`,
              onClick: e => {
                e.stopPropagation()
                openEvidenceGallery?.({ deskId, taskId, title, identifier })
              },
            }, segs.join(' · '))
          : null,
        thumbs.length > 0
          ? h('div', { className: 'cos-ev-ths' },
              thumbs.map((th, idx) => {
                const isBroken = broken.has(th.src)
                return h('button', {
                  key: th.src,
                  type: 'button',
                  className: `cos-ev-th${isBroken ? ' is-broken' : ''}`,
                  title: th.title || ct('evThumbAlt'),
                  'aria-label': th.title || ct('evThumbAlt'),
                  onClick: e => {
                    e.stopPropagation()
                    if (isBroken) {
                      openEvidenceGallery?.({ deskId, taskId, title, identifier, initialTab: 'images' })
                      return
                    }
                    openEvidenceLightbox?.({
                      items: thumbs.map(tItem => ({ src: tItem.src, alt: tItem.title || '' })),
                      index: idx,
                    })
                  },
                }, isBroken
                  ? h('span', { className: 'cos-ev-th-fb', 'aria-hidden': true }, '!')
                  : h('img', {
                      src: th.src,
                      alt: th.title || '',
                      loading: 'lazy',
                      onError: () => setBroken(prev => {
                        if (prev.has(th.src)) return prev
                        const next = new Set(prev)
                        next.add(th.src)
                        return next
                      }),
                    }))
              }),
              moreImgs > 0
                ? h('button', {
                    type: 'button',
                    className: 'cos-ev-th-more',
                    title: ct('evOpen'),
                    onClick: e => {
                      e.stopPropagation()
                      openEvidenceGallery?.({ deskId, taskId, title, identifier, initialTab: 'images' })
                    },
                  }, `+${moreImgs}`)
                : null)
          : null)
      }


      return {
        ContextNoticeRow,
        EvidenceStrip,
        QuietReplyPill,
        CosReceiptFence,
        CosDispatchContextBar,
        TurnReceiptCard,
        CosToolRow,
        CosToolExpandedBody,
        registerHighlights,
      }
    }

    const NY_SEP_ROW_RE = /^\|(?:\s*:?-{3,}:?\s*\|){2,}$/
    const NY_SEP_INLINE_RE = /\|(?:\s*:?-{3,}:?\s*\|){2,}/
    const collectUnescapedPipeIndices = text => {
      const indices = []
      let inCode = false
      let codeTickLen = 0
      for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (ch === '\\' && !inCode) { i += 1; continue }
        if (ch === '`') {
          let run = 1
          while (i + run < text.length && text[i + run] === '`') run += 1
          if (!inCode) { inCode = true; codeTickLen = run }
          else if (run === codeTickLen) { inCode = false; codeTickLen = 0 }
          i += run - 1
          continue
        }
        if (!inCode && ch === '|') indices.push(i)
      }
      return indices
    }
    const takeTrailingTableRow = (text, cols) => {
      const trimmed = text.trimEnd()
      if (!trimmed.endsWith('|')) return null
      const pipeIndices = collectUnescapedPipeIndices(trimmed)
      if (pipeIndices.length < cols + 1 || pipeIndices[pipeIndices.length - 1] !== trimmed.length - 1) return null
      const start = pipeIndices[pipeIndices.length - (cols + 1)]
      return { before: trimmed.slice(0, start).trim(), row: trimmed.slice(start).trim() }
    }
    const takeLeadingTableRow = (text, cols) => {
      const trimmed = text.trimStart()
      if (!trimmed.startsWith('|')) return null
      const pipeIndices = collectUnescapedPipeIndices(trimmed)
      if (pipeIndices.length < cols + 1 || pipeIndices[0] !== 0) return null
      const end = pipeIndices[cols] + 1
      return { row: trimmed.slice(0, end).trim(), rest: trimmed.slice(end).trim() }
    }
    const restoreFlattenedMarkdown = raw => {
      if (typeof raw !== 'string') return ''
      const normalized = raw.replace(/\r\n?/g, '\n').trim()
      if (!normalized || !normalized.includes('|')) return normalized
      const lines = normalized.split('\n')
      const out = []
      let inFence = false
      let fenceChar = ''
      let fenceLen = 0
      for (const line of lines) {
        const trimmed = line.trim()
        const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
        if (fenceMatch) {
          const marker = fenceMatch[1]
          if (!inFence) { inFence = true; fenceChar = marker[0]; fenceLen = marker.length }
          else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === '') {
            inFence = false; fenceChar = ''; fenceLen = 0
          }
          out.push(line)
          continue
        }
        if (inFence || !trimmed || NY_SEP_ROW_RE.test(trimmed)) { out.push(line); continue }
        const sepMatch = NY_SEP_INLINE_RE.exec(line)
        if (!sepMatch) { out.push(line); continue }
        const sepStr = sepMatch[0].trim()
        const cols = (sepStr.match(/-{3,}/g) || []).length
        if (cols < 2) { out.push(line); continue }
        const headSplit = takeTrailingTableRow(line.slice(0, sepMatch.index), cols)
        if (!headSplit) { out.push(line); continue }
        let rest = line.slice(sepMatch.index + sepMatch[0].length)
        const bodyRows = []
        while (rest.trimStart().startsWith('|')) {
          const next = takeLeadingTableRow(rest, cols)
          if (!next) break
          bodyRows.push(next.row)
          rest = next.rest
        }
        if (headSplit.before) out.push(headSplit.before, '')
        out.push(headSplit.row, sepStr, ...bodyRows)
        if (rest.trim()) out.push('', rest.trim())
      }
      return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    }
    const stripMarkdownInline = text => text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/(\*\*|~~)/g, '')
      .replace(/(^|[\s([{"'.,;:!?])__([^_]+)__(?=$|[\s)\]}"'.,;:!?])/g, '$1$2')
      .replace(/(^|[\s([{"'.,;:!?])_([^_\s][^_]*[^_\s]|[^_\s])_(?=$|[\s)\]}"'.,;:!?])/g, '$1$2')
      .replace(/(^|[\s([{"'.,;:!?])\*([^*\s][^*]*[^*\s]|[^*\s])\*(?=$|[\s)\]}"'.,;:!?])/g, '$1$2')
      .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, '')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const buildNeedsYouExcerpt = item => {
      const primary = item?.kind === 'grant_request' && item.grant?.unlocks
        ? item.grant.unlocks
        : (item?.summary || item?.grant?.unlocks || '')
      if (!primary) return ''
      const restored = restoreFlattenedMarkdown(primary)
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/~~~[\s\S]*?~~~/g, ' ')
      const lines = restored.split('\n')
      const prose = []
      const tableFallback = []
      for (const rawLine of lines) {
        const tLine = rawLine.trim()
        if (!tLine) continue
        if (NY_SEP_ROW_RE.test(tLine) || /^\|?[\s:|-]+\|?$/.test(tLine)) continue
        if (tLine.startsWith('|') && tLine.endsWith('|')) {
          if (tableFallback.length < 2) {
            const cells = tLine.slice(1, -1).split('|').map(c => stripMarkdownInline(c)).filter(Boolean)
            if (cells.length > 0) tableFallback.push(cells.join(' · '))
          }
          continue
        }
        const cleanLine = stripMarkdownInline(tLine)
        if (cleanLine) prose.push(cleanLine)
      }
      const joined = (prose.length > 0 ? prose : tableFallback).join(' ').replace(/\s+/g, ' ').trim()
      return joined.length > 180 ? `${joined.slice(0, 179)}…` : joined
    }
    const splitOptionCopy = opt => {
      const cleanVal = v => {
        if (typeof v !== 'string') return ''
        const s = v.replace(/\s+/g, ' ').trim()
        return s && s !== '[object Object]' ? s : ''
      }
      const rawLabel = cleanVal(opt?.label)
      const rawTitle = cleanVal(opt?.title)
      const rawDesc = cleanVal(opt?.summary || opt?.description)
      const label = rawLabel || rawTitle || rawDesc || cleanVal(opt?.id)
      const description = rawDesc && rawDesc !== label ? rawDesc : ''
      return { label, description }
    }
    const defaultOptionIdFor = item => {
      const opts = Array.isArray(item?.options) ? item.options : EMPTY_ARR
      if (opts.length === 0) return ''
      if (item.recommendedOptionId && opts.some(o => o.id === item.recommendedOptionId)) return item.recommendedOptionId
      const recOpt = opts.find(o => o.recommended)
      return recOpt ? recOpt.id : opts[0].id
    }

    return {
      createChatBlockViews,
      parseCosContextNotice,
      collectTurnCosReceipts,
      normalizeCosReceipt,
      parseCosReceiptFence,
      parseCosDispatchContext,
      parseCosActionDetails,
      parseStreamingCosActions,
      restoreFlattenedMarkdown,
      buildNeedsYouExcerpt,
      splitOptionCopy,
      defaultOptionIdFor,
    }
  },
  meta: () => ({
    stylesheets: {
      'client.chat-blocks.css': {
        text: () => `.cos-rd,.cos-spm,.cos-md-dlg,.cos-tv,.cos-ha,.cos-bk,.cos-ch-lk,.cos-cn-b,.cos-cn-hv,.cos-rc,.cos-tv-s,.cos-ac,.cos-qr,.cos-rf,.cos-dc{--c1:var(--dsw-alias-label-primary);--c2:var(--dsw-alias-label-secondary);--c3:var(--dsw-alias-label-tertiary);--cc:var(--dsw-alias-label-caption);--b1:var(--dsw-alias-border-l1);--b2:var(--dsw-alias-border-l2);--b3:var(--dsw-alias-border-l3);--bg1:var(--dsw-alias-bg-layer-1);--cf:var(--dsw-alias-card-fill);--cfh:var(--dsw-alias-card-fill-hover);--hv:var(--dsw-alias-interactive-bg-hover);--pr:var(--dsw-alias-state-business-primary);--ok:color-mix(in srgb,var(--dsw-alias-state-success-primary) 62%,var(--dsw-alias-label-primary));--wn:var(--dsw-alias-state-warn-primary);--er:var(--dsw-alias-state-error-primary);--rx:var(--dsw-radius-xs,4px);--rs:var(--dsw-radius-sm,8px);--rm:var(--dsw-radius-md,12px);--rl:var(--dsw-radius-lg,16px);--rg:var(--dsw-focus-ring-color,var(--pr));font-family:var(--dsw-font-family)}
.cos-cn-b{box-sizing:border-box;display:flex;flex-direction:column;gap:6px;min-width:0;color:var(--c2)}
.cos-cn-ls{display:flex;flex-direction:column;gap:2px}
.cos-cn-row{display:flex;align-items:center;gap:8px;min-width:0;min-height:28px;padding:3px 6px;border:0;border-radius:var(--rx);background:transparent;color:var(--c1);font:inherit;font-size:12.5px;line-height:18px;text-align:left;width:100%;box-sizing:border-box;transition:background-color 120ms ease}
.cos-cn-row.is-lk{cursor:pointer}
.cos-cn-id{flex:none;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--c2)}
.cos-cn-tx{flex:1 1 auto;color:var(--c1)}
.cos-cn-dt{flex:none;font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--c3);white-space:nowrap}
.cos-cn-go{display:inline-flex;align-items:center;flex:none;color:var(--c3)}
.cos-cn-meta{display:flex;align-items:baseline;gap:8px;min-width:0;font-size:12px;line-height:17px;padding:0 4px}
.cos-cn-mk{flex:none;color:var(--c3);font-weight:500}
.cos-cn-mv{flex:1 1 auto;color:var(--c2)}
.cos-cn-wlk{padding:0;border:0;background:transparent;color:var(--pr);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;text-align:left;cursor:pointer;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cos-cn-emp{font-size:12px;color:var(--c3);padding:2px 4px}
.cos-cn-hv{display:flex;flex-direction:column;gap:4px;min-width:0}
.cos-cn-hvm{min-width:0;font-size:11.5px;line-height:16px;color:var(--c2);overflow-wrap:anywhere}
.cos-cn-hvl{display:flex;flex-direction:column;gap:3px;margin:0;padding:0;list-style:none}
.cos-cn-hvr{display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;line-height:18px}
.cos-cn-hvmr{font-size:11px;line-height:16px;color:var(--c3);font-variant-numeric:tabular-nums}
.cos-rc{box-sizing:border-box;display:flex;flex-direction:column;width:100%;margin:4px 0;border:.5px solid var(--b1);border-radius:var(--rm);background:var(--cf);color:var(--c1);overflow:hidden}
.cos-rc-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px 4px;font-size:11.5px;line-height:16px;color:var(--c3)}
.cos-rc-hl{display:inline-flex;align-items:center;gap:6px;font-weight:500;color:var(--c3)}
.cos-rc-hc{margin-inline-start:auto;font-variant-numeric:tabular-nums}
.cos-rc-ls{display:flex;flex-direction:column}
.cos-rc-row{display:flex;align-items:center;gap:6px;min-width:0;min-height:42px;padding:6px 10px;box-sizing:border-box;transition:background-color 120ms ease}
.cos-rc-row+.cos-rc-row{border-top:.5px solid var(--b1)}
.cos-rc-row.is-w{box-shadow:inset 2px 0 0 var(--wn)}
.cos-rc-row.is-e{box-shadow:inset 2px 0 0 var(--er)}
.cos-rc-main{display:flex;align-items:center;gap:10px;flex:1 1 auto;min-width:0;padding:2px 0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.cos-rc-main:disabled{cursor:default}
.cos-rc-ic{display:grid;place-items:center;flex:none;box-sizing:border-box;width:30px;height:30px;border-radius:var(--rs);background:var(--dsw-alias-card-tile-fill,var(--bg1));color:var(--c3)}
.cos-rc-bd{display:flex;flex-direction:column;gap:1px;flex:1 1 auto;min-width:0}
.cos-rc-t{font-size:13px;line-height:20px;font-weight:500;color:var(--c1)}
.cos-rc-s{display:flex;align-items:center;flex-wrap:wrap;gap:2px 5px;min-width:0;font-size:11.5px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--c3)}
.cos-rc-row.is-e .cos-rc-s{color:var(--er)}
.cos-rc-id{margin-inline-start:6px;color:var(--c3);font-weight:400;user-select:text}
.cos-rc-st{flex:1 1 9em;font-variant-numeric:tabular-nums}
.cos-rc-bd .cos-rc-st,.cos-rc-bd .cos-rc-t{white-space:normal;overflow-wrap:anywhere}
.cos-rc-tr{display:flex;align-items:center;gap:2px;flex:none}
.cos-rc-ob{flex:none}
.cos-rc-ib{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:var(--rx);background:transparent;color:var(--c3);cursor:pointer;flex:none;transition:background-color 120ms ease,color 120ms ease}
.cos-rc-ib:disabled{opacity:.45;cursor:default}
.cos-tv-s{display:flex;flex-direction:column;gap:8px;min-width:0}
.cos-tv-err{display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:var(--rx);background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--er);font-size:12px;line-height:17px}
.cos-tv-kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px;margin:0;align-items:baseline}
.cos-tv-k{font-size:11.5px;line-height:18px;font-weight:500;color:var(--c3);white-space:nowrap}
.cos-tv-v{margin:0;font-size:12.5px;line-height:18px;font-variant-numeric:tabular-nums;color:var(--c1);min-width:0;overflow-wrap:anywhere}
.cos-tv-v.is-m{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px}
.cos-tv-v.is-ml{white-space:pre-wrap;max-height:110px;overflow:auto;color:var(--c2)}
.cos-tv-v.is-e{color:var(--er)}
.cos-tv-vlk{display:inline-flex;align-items:center;gap:4px;padding:0;border:0;background:transparent;color:var(--pr);font:inherit;text-align:left;cursor:pointer;max-width:100%;overflow-wrap:anywhere}
.cos-tv-ev{display:flex;flex-direction:column;gap:4px;padding-top:6px}
.cos-tv-evl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3px}
.cos-tv-evi{display:flex;align-items:baseline;gap:8px;min-width:0;font-size:11.5px;line-height:16px}
.cos-tv-evt{flex:none;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-variant-numeric:tabular-nums;color:var(--c3)}
.cos-tv-evs{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--c2)}
.cos-tv-ft{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px}
.cos-rc-tm{display:inline-flex;align-items:center;min-width:0;padding:0 5px;height:16px;border-radius:999px;corner-shape:round;border:.5px solid var(--b2);background:var(--bg1);color:var(--c2);font-size:10.5px;font-weight:500;line-height:1;white-space:nowrap;flex:none;max-width:min(220px,100%);overflow:hidden;text-overflow:ellipsis}
.cos-rc-tm.is-fast{border-color:color-mix(in srgb,var(--pr) 36%,transparent);background:color-mix(in srgb,var(--pr) 10%,transparent);color:var(--pr)}
[data-event-notice][data-event-notice-kind^="chief-of-staff"]{container-type:inline-size}
@media (max-width:600px){[data-event-notice][data-event-notice-kind^="chief-of-staff"] button[aria-controls]>span[aria-hidden]:not(:first-child),[data-event-notice][data-event-notice-kind^="chief-of-staff"] button[aria-controls]>span[aria-hidden]:not(:first-child)+span{display:none}}
.cos-tv,.cos-tv-b,.cos-tv-c{display:flex;flex-direction:column;min-width:0}
.cos-tv-r{min-width:0}
.cos-tv-t,.cos-tv-sm{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.cos-tv-t{color:var(--c2)}
.cos-tv-sm{flex:1 1 auto}
.cos-tv-sm.is-e,.cos-tv-p.is-e{color:var(--er)}
.cos-tv-sp{flex:none;width:2px;height:2px;margin:0 8px;border-radius:1px;background:var(--dsw-alias-label-caption)}
.cos-tv-lk{gap:3px;height:22px;padding:0 6px;border:0;border-radius:var(--rx);background:transparent;color:var(--pr);font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none}
.cos-tv-b{gap:8px;margin:4px 0 4px 4px;padding:8px 10px;border-left:1px solid var(--b3);border-radius:0 var(--rs) var(--rs) 0;background:var(--bg1)}
.cos-tv-io{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:10px}
.cos-tv-c{gap:4px}
.cos-tv-l{font-size:11px;font-weight:500;color:var(--c3)}
.cos-tv-p{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);margin:0;max-height:180px;overflow:auto;font-size:11.5px;line-height:1.45;color:var(--c2);white-space:pre-wrap;word-break:break-word}
.cos-qr{display:flex;flex-direction:column;align-items:flex-start;gap:6px;max-width:100%;min-width:0;margin:2px 0}
.cos-qr-pill{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-width:0;min-height:26px;padding:3px 10px;border:.5px solid var(--b2);border-radius:999px;corner-shape:round;background:var(--bg1);color:var(--c3);font:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease,border-color 120ms ease}
.cos-qr-pill:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:1px;color:var(--c2)}
.cos-qr-dot{width:6px;height:6px;border-radius:999px;corner-shape:round;background:var(--cc);flex:none}
.cos-qr-lb{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--c2)}
.cos-qr-sep{flex:none;opacity:.6}
.cos-qr-act{flex:none;color:var(--c3);font-size:11.5px}
.cos-qr-ch{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--cc);transition:transform 140ms ease}
.cos-qr-ch.is-o{transform:rotate(90deg)}
.cos-qr-body{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;max-width:min(420px,100%);min-width:0;padding:6px 10px;border-left:1.5px solid var(--b3);border-radius:0 var(--rs) var(--rs) 0;background:var(--bg1);box-sizing:border-box}
.cos-qr-raw{margin:0;min-width:0;flex:1 1 auto;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:1.5;color:var(--c2);white-space:pre-wrap;overflow-wrap:anywhere}
.cos-qr-cp{flex:none;height:22px;padding:0 7px;border:.5px solid var(--b2);border-radius:var(--rx);background:transparent;color:var(--c3);font:inherit;font-size:11.5px;cursor:pointer}
@media (hover:hover){.cos-qr-pill:hover{background:var(--hv);border-color:var(--b3);color:var(--c2)}.cos-qr-cp:hover{background:var(--hv);color:var(--c1)}}
@media (max-width:480px){.cos-qr-pill{padding:4px 9px;font-size:11.5px}.cos-qr-body{width:100%}}
@media (pointer:coarse){.cos-qr-pill{min-height:32px}.cos-qr-cp{min-height:28px}}
.cos-rf{container-type:inline-size;box-sizing:border-box;display:flex;flex-direction:column;width:100%;max-width:100%;min-width:0;margin:8px 0 2px;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--bg1);color:var(--c1);overflow:hidden}
.cos-rf[data-status="failed"]{border-color:color-mix(in srgb,var(--er) 34%,var(--b2))}
.cos-rf[data-status="blocked"],.cos-rf[data-cos-receipt-fence="invalid"]{border-color:color-mix(in srgb,var(--wn) 36%,var(--b2))}
.cos-rf-stream{display:flex;align-items:center;gap:7px;min-height:32px;padding:5px 10px;font-size:12px;line-height:18px;color:var(--c3)}
.cos-rf-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-width:0;min-height:32px;padding:5px 10px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;box-sizing:border-box;transition:background-color 120ms ease}
.cos-rf-bar:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-2px}
.cos-rf-main{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;flex:1 1 auto;min-width:0}
.cos-rf-lead{display:inline-flex;align-items:center;gap:6px;flex:none;min-width:0}
.cos-rf-ic{display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;flex:none}
.cos-rf-ic.is-done{color:var(--ok)}
.cos-rf-ic.is-failed{color:var(--er)}
.cos-rf-ic.is-blocked,.cos-rf-ic.is-warn{color:var(--wn)}
.cos-rf-dot{width:7px;height:7px;border-radius:999px;corner-shape:round;flex:none}
.cos-rf-dot.is-done{background:var(--ok)}
.cos-rf-dot.is-review{background:var(--pr)}
.cos-rf-dot.is-blocked,.cos-rf-dot.is-partial,.cos-rf-dot.is-warn{background:var(--wn)}
.cos-rf-dot.is-failed{background:var(--er)}
.cos-rf-k{font-size:12px;line-height:18px;color:var(--c3);white-space:nowrap}
.cos-rf-sep{font-size:12px;color:var(--cc);flex:none}
.cos-rf-st{font-size:12.5px;line-height:18px;font-weight:500;color:var(--c1);white-space:nowrap}
.cos-rf-st.is-failed{color:var(--er)}
.cos-rf-st.is-blocked,.cos-rf-st.is-warn{color:var(--wn)}
.cos-rf-pills{display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0}
.cos-rf-pill{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;corner-shape:round;border:.5px solid var(--b1);background:var(--cf);color:var(--c2);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.cos-rf-pill.is-ok{border-color:color-mix(in srgb,var(--ok) 32%,transparent);background:color-mix(in srgb,var(--ok) 9%,transparent);color:var(--ok)}
.cos-rf-pill.is-er{border-color:color-mix(in srgb,var(--er) 36%,transparent);background:color-mix(in srgb,var(--er) 10%,transparent);color:var(--er)}
.cos-rf-pill.is-wn{border-color:color-mix(in srgb,var(--wn) 40%,transparent);background:color-mix(in srgb,var(--wn) 10%,transparent);color:var(--wn)}
.cos-rf-ch{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--c3);transition:transform 140ms ease}
.cos-rf-ch.is-o{transform:rotate(90deg)}
.cos-rf-body{display:flex;flex-direction:column;gap:9px;padding:10px 12px;border-top:.5px solid var(--b1);background:var(--cf);min-width:0}
.cos-rf-sum{margin:0;font-size:12.5px;line-height:1.55;color:var(--c1);overflow-wrap:anywhere}
.cos-rf-sec{display:flex;flex-direction:column;gap:5px;min-width:0}
.cos-rf-kv{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;min-width:0}
.cos-rf-lbl{display:inline-flex;align-items:center;gap:6px;font-size:11px;line-height:16px;font-weight:500;color:var(--c3);flex:none}
.cos-rf-cnt{font-variant-numeric:tabular-nums;color:var(--cc)}
.cos-rf-chks{display:flex;flex-direction:column;gap:4px;min-width:0}
.cos-rf-chk{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 7px;min-width:0;font-size:12px;line-height:18px}
.cos-rf-cst{display:inline-flex;align-items:center;justify-content:center;min-width:30px;height:17px;padding:0 5px;border-radius:var(--rx);font-size:10.5px;font-weight:600;line-height:1;flex:none}
.cos-rf-cst.is-pass{background:color-mix(in srgb,var(--ok) 13%,transparent);color:var(--ok)}
.cos-rf-cst.is-fail{background:color-mix(in srgb,var(--er) 13%,transparent);color:var(--er)}
.cos-rf-cst.is-skip{background:var(--hv);color:var(--c3)}
.cos-rf-cmd{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:1.45;color:var(--c1);overflow-wrap:anywhere}
.cos-rf-cdet{font-size:11.5px;line-height:1.45;color:var(--c3);overflow-wrap:anywhere}
.cos-rf-chips{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
.cos-rf-path,.cos-rf-ref,.cos-rf-sha{display:inline-flex;align-items:center;max-width:100%;padding:1px 6px;border-radius:var(--rx);border:.5px solid var(--b1);background:var(--bg1);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:18px;color:var(--c2);overflow-wrap:anywhere}
.cos-rf-ref{color:var(--pr);border-color:color-mix(in srgb,var(--pr) 28%,var(--b1))}
.cos-rf-sha{cursor:pointer;color:var(--c1);transition:background-color 120ms ease,border-color 120ms ease}
.cos-rf-sha:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:1px}
.cos-rf-txt{font-size:12px;line-height:1.5;color:var(--c2);overflow-wrap:anywhere}
.cos-rf-ul{margin:0;padding-left:16px;display:flex;flex-direction:column;gap:3px;font-size:12px;line-height:1.5;color:var(--c2)}
.cos-rf-ul li{overflow-wrap:anywhere}
.cos-rf-next{font-size:12px;line-height:18px}
.cos-rf-next.is-a{color:var(--pr);font-weight:500}
.cos-rf-next.is-m{color:var(--c3)}
.cos-rf-ft{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;padding-top:7px;border-top:.5px solid var(--b1)}
.cos-rf-inv-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.cos-rf-inv-h{font-size:12px;line-height:1.45;color:var(--c2)}
.cos-rf-act{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7px;border:.5px solid var(--b2);border-radius:var(--rx);background:transparent;color:var(--c3);font:inherit;font-size:11px;line-height:16px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}
.cos-rf-act:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:1px;color:var(--c1)}
.cos-rf-raw{margin:0;padding:8px 10px;max-height:220px;overflow:auto;border:.5px solid var(--b1);border-radius:var(--rx);background:var(--dsw-alias-markdown-code-block,var(--bg1));font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:1.5;color:var(--c2);white-space:pre-wrap;overflow-wrap:anywhere}
@media (hover:hover){button.cos-rf-bar:hover{background:var(--hv)}.cos-rf-act:hover,.cos-rf-sha:hover{background:var(--hv);color:var(--c1);border-color:var(--b3)}}
@container (max-width:460px){.cos-rf-bar{padding:6px 9px}.cos-rf-k,.cos-rf-sep{display:none}.cos-rf-body{padding:8px 10px}}
@media (max-width:600px){.cos-rf-bar{padding:6px 9px}.cos-rf-body{padding:8px 10px}}
@media (pointer:coarse){.cos-rf-bar{min-height:38px}.cos-rf-act{min-height:28px;padding:0 9px}.cos-rf-sha{min-height:26px}}
@media (prefers-reduced-motion:reduce){.cos-rf-bar,.cos-rf-ch,.cos-rf-act,.cos-rf-sha{transition:none}}
.cos-dc{container-type:inline-size;display:block;width:100%;min-width:0;box-sizing:border-box;margin:8px 0 0;border:.5px solid var(--b2);border-radius:var(--rs);background:var(--bg1);color:var(--c1);overflow:hidden;white-space:normal;word-break:normal;text-align:left}
.cos-dc[data-leading]{margin-top:0}
.cos-dc[data-grant="edit_commit_push"]{border-color:color-mix(in srgb,var(--wn) 36%,var(--b2))}
.cos-dc-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-width:0;min-height:32px;padding:5px 10px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;box-sizing:border-box;transition:background-color 120ms ease}
.cos-dc-bar:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:-2px}
.cos-dc-main{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;flex:1 1 auto;min-width:0}
.cos-dc-lead{display:inline-flex;align-items:center;gap:6px;flex:none;min-width:0}
.cos-dc-ic{display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;flex:none;color:var(--pr)}
.cos-dc-dot{width:7px;height:7px;border-radius:999px;corner-shape:round;flex:none;background:var(--pr)}
.cos-dc-k{font-size:12px;line-height:18px;color:var(--c3);white-space:nowrap}
.cos-dc-sep{font-size:12px;color:var(--cc);flex:none}
.cos-dc-st{font-size:12.5px;line-height:18px;font-weight:500;color:var(--c1);white-space:nowrap}
.cos-dc-pills{display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0}
.cos-dc-pill{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;corner-shape:round;border:.5px solid var(--b1);background:var(--cf);color:var(--c2);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.cos-dc-pill.is-pr{border-color:color-mix(in srgb,var(--pr) 34%,transparent);background:color-mix(in srgb,var(--pr) 9%,transparent);color:var(--pr)}
.cos-dc-pill.is-wn{border-color:color-mix(in srgb,var(--wn) 40%,transparent);background:color-mix(in srgb,var(--wn) 10%,transparent);color:var(--wn)}
.cos-dc-ch{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--c3);transition:transform 140ms ease}
.cos-dc-ch.is-o{transform:rotate(90deg)}
.cos-dc-body{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-top:.5px solid var(--b1);background:var(--cf);min-width:0}
.cos-dc-sec{display:flex;flex-direction:column;gap:5px;min-width:0}
.cos-dc-sec-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.cos-dc-kv{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;min-width:0}
.cos-dc-lbl{display:inline-flex;align-items:center;gap:6px;font-size:11px;line-height:16px;font-weight:500;color:var(--c3);flex:none}
.cos-dc-cnt{font-variant-numeric:tabular-nums;color:var(--cc)}
.cos-dc-meta{font-size:11.5px;line-height:18px;color:var(--c3);font-variant-numeric:tabular-nums}
.cos-dc-chips{display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-width:0}
.cos-dc-path,.cos-dc-ref,.cos-dc-code-btn,.cos-dc-link{display:inline-flex;align-items:center;max-width:100%;padding:1px 6px;border-radius:var(--rx);border:.5px solid var(--b1);background:var(--bg1);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:18px;color:var(--c2);overflow-wrap:anywhere}
.cos-dc-link{font-family:inherit;font-weight:500;color:var(--pr);border-color:color-mix(in srgb,var(--pr) 28%,var(--b1));cursor:pointer;transition:background-color 120ms ease,border-color 120ms ease}
.cos-dc-code-btn{cursor:pointer;color:var(--c1);transition:background-color 120ms ease,border-color 120ms ease}
.cos-dc-ref{color:var(--pr);border-color:color-mix(in srgb,var(--pr) 28%,var(--b1))}
.cos-dc-cap{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:var(--rx);border:.5px solid var(--b1);background:var(--bg1);color:var(--c2);font-size:11px;line-height:16px}
.cos-dc-txt{font-size:12px;line-height:1.5;color:var(--c2);overflow-wrap:anywhere}
.cos-dc-notes{display:flex;flex-direction:column;gap:3px;min-width:0}
.cos-dc-note{display:block;width:100%;padding:3px 7px;border:.5px solid var(--b1);border-radius:var(--rx);background:var(--bg1);color:var(--c2);font:inherit;font-size:11.5px;line-height:1.45;text-align:left;cursor:pointer;overflow-wrap:anywhere;box-sizing:border-box;transition:background-color 120ms ease,border-color 120ms ease,color 120ms ease}
.cos-dc-ft{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;padding-top:7px;border-top:.5px solid var(--b1)}
.cos-dc-act{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 7px;border:.5px solid var(--b2);border-radius:var(--rx);background:transparent;color:var(--c3);font:inherit;font-size:11px;line-height:16px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}
.cos-dc-act:focus-visible,.cos-dc-link:focus-visible,.cos-dc-code-btn:focus-visible,.cos-dc-note:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--rg);outline-offset:1px;color:var(--c1)}
.cos-dc-raw{display:block;margin:0;padding:8px 10px;max-height:220px;overflow:auto;border:.5px solid var(--b1);border-radius:var(--rx);background:var(--dsw-alias-markdown-code-block,var(--bg1));font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11.5px;line-height:1.5;color:var(--c2);white-space:pre-wrap;overflow-wrap:anywhere}
@media (hover:hover){button.cos-dc-bar:hover{background:var(--hv)}.cos-dc-act:hover,.cos-dc-code-btn:hover,.cos-dc-link:hover,.cos-dc-note:hover{background:var(--hv);color:var(--c1);border-color:var(--b3)}}
@container (max-width:380px){.cos-dc-bar{padding:6px 9px}.cos-dc-k,.cos-dc-sep{display:none}.cos-dc-body{padding:8px 10px}}
@media (max-width:600px){.cos-dc-bar{padding:6px 9px}.cos-dc-body{padding:8px 10px}}
@media (pointer:coarse){.cos-dc-bar{min-height:38px}.cos-dc-act{min-height:28px;padding:0 9px}.cos-dc-code-btn,.cos-dc-link{min-height:26px}}
@media (prefers-reduced-motion:reduce){.cos-dc-bar,.cos-dc-ch,.cos-dc-act,.cos-dc-code-btn,.cos-dc-link,.cos-dc-note{transition:none}}`,
      },
    },
  }),
})
