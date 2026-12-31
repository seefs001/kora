window.__ModuleLoader__.load({
  id: 'dsh-model-reference',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'model-reference'
    const SOURCE = 'model-reference'

    function tokenMatcher(query) {
      const parts = query.toLowerCase().split(/[\s/]+/u).filter(Boolean)
      return fields => {
        if (parts.length === 0) return true
        const keys = []
        for (const field of fields) {
          const s = String(field ?? '').toLowerCase()
          for (const m of s.matchAll(/(?:^|[\s\-/._])([^\s\-/._])/gu)) keys.push(s.slice(m.index + m[0].length - m[1].length))
        }
        return parts.every(p => keys.some(k => k.startsWith(p)))
      }
    }

    function match(groups, query) {
      const hits = tokenMatcher(query)
      const out = []
      for (const g of groups) for (const m of g.models) {
        if (hits([m.name, m.id, g.name, g.id])) out.push({ provider: g.id, providerName: g.name, model: m.id, name: m.name, reasoning: m.reasoning })
      }
      return out
    }

    function parseRef(ref) {
      const q = ref.indexOf('?')
      const route = q < 0 ? ref : ref.slice(0, q)
      const params = new URLSearchParams(q < 0 ? '' : ref.slice(q + 1))
      const i = route.indexOf('/')
      const rawTier = params.get('tier')
      const tier = rawTier === 'priority' || rawTier === 'ultrafast' ? rawTier : undefined
      return { provider: route.slice(0, i), model: route.slice(i + 1), effort: params.get('effort') ?? undefined, tier, fast: tier !== undefined }
    }

    function serialize(ref) {
      const r = parseRef(ref)
      const parts = [`provider=${r.provider}`, `model=${r.model}`]
      if (r.effort) parts.push(`reasoning_effort=${r.effort}`)
      if (r.tier) parts.push(`service_tier=${r.tier}`)
      return `#model(${parts.join(', ')})`
    }

    const SENT = /#model\(provider=([^,\s()]+), model=([^()\r\n]+?)(?:, reasoning_effort=([^,\s()]+))?(?:, service_tier=(priority|ultrafast))?\)/gu
    const sentRule = {
      id: 'model',
      order: 30,
      match(text, from) {
        SENT.lastIndex = from
        const m = SENT.exec(text)
        if (!m) return undefined
        const data = { provider: m[1], model: m[2], fast: m[4] !== undefined }
        if (m[3] !== undefined) data.effort = m[3]
        if (m[4] !== undefined) data.tier = m[4]
        return { id: 'model', start: m.index, end: m.index + m[0].length, data }
      },
    }

    function chipLabel(data, groups, t) {
      const group = groups?.find(g => g.id === data.provider)
      const baseModel = data.model.replace(/\[[^[\]]*\]$/u, '')
      const model = group?.models.find(m => m.id === data.model)
        ?? (baseModel !== data.model ? group?.models.find(m => m.id === baseModel) : undefined)
      const effortName = data.effort === undefined ? undefined : model?.reasoning?.efforts.find(e => e.id === data.effort)?.name ?? data.effort
      return formatModelLabels({
        ...data, name: model?.name, providerName: group?.name, effortName,
      }, modelNameCounts(groups), t).label
    }

    const prefs = {
      state: { efforts: {}, tiers: {}, fastProviders: [] },
      loadedAt: 0,
      listeners: new Set(),
      get: () => prefs.state,
      subscribe(fn) { prefs.listeners.add(fn); return () => prefs.listeners.delete(fn) },
      set(patch) { prefs.state = { ...prefs.state, ...patch }; prefs.listeners.forEach(fn => fn()) },
      async loadEfforts() {
        try {
          const r = await fetch('model-reference/state', { headers: { accept: 'application/json' } })
          if (r.ok) prefs.set({ efforts: (await r.json()).efforts ?? {} })
        } catch {}
        return prefs.state.efforts
      },
      async refresh() {
        const json = path => fetch(path, { headers: { accept: 'application/json' } }).then(r => r.ok ? r.json() : null).catch(() => null)
        const [, tierData] = await Promise.all([
          prefs.loadEfforts(),
          json('service-tier/state'),
        ])
        if (tierData) prefs.set({ tiers: tierData.tiers ?? {}, fastProviders: tierData.responsesProviders ?? [] })
        prefs.loadedAt = Date.now()
      },
    }

    function decorate(item, p, current) {
      const key = `${item.provider}/${item.model}`
      const efforts = item.reasoning?.efforts ?? []
      let effort = p.efforts[key]
      if (effort === undefined && current && current.provider === item.provider && current.model === item.model) effort = current.reasoningEffort
      if (effort === undefined) effort = item.reasoning?.defaultEffort
      if (effort !== undefined && efforts.length > 0 && !efforts.some(e => e.id === effort)) effort = item.reasoning?.defaultEffort
      const effortName = effort === undefined ? undefined : efforts.find(e => e.id === effort)?.name ?? effort
      const tier = p.fastProviders.includes(item.provider) ? p.tiers[key] : undefined
      const fast = tier === 'priority' || tier === 'ultrafast'
      const params = new URLSearchParams()
      if (effort !== undefined) params.set('effort', effort)
      if (fast) params.set('tier', tier)
      const qs = params.toString()
      return { ...item, effort, effortName, fast, tier: fast ? tier : undefined, ref: qs ? `${key}?${qs}` : key }
    }

    function restoreEffort(selection, state, efforts) {
      const current = state.current
      if (current?.provider === selection.provider && current.model === selection.model) return selection
      const model = state.groups.find(g => g.id === selection.provider)?.models.find(m => m.id === selection.model)
      const reasoning = model?.reasoning
      if (selection.reasoningEffort !== undefined && selection.reasoningEffort !== reasoning?.defaultEffort) return selection
      const effort = efforts[`${selection.provider}/${selection.model}`]
      if (!reasoning?.efforts.some(e => e.id === effort)) return selection
      return { ...selection, reasoningEffort: effort }
    }

    function isGenericModelName(name) {
      return /^(?:cli\s+)?default$/iu.test(String(name ?? '').trim())
    }

    function modelNameCounts(groups) {
      const counts = new Map()
      for (const group of groups ?? []) for (const model of group.models) {
        const key = (model.name?.trim() || model.id).toLowerCase()
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      return counts
    }

    function formatModelLabels(item, counts, t) {
      const model = item.name?.trim() || item.model
      const provider = item.providerName?.trim() || item.provider
      const qualify = !item.name || isGenericModelName(model) || counts.get(model.toLowerCase()) > 1
      const name = qualify ? `${model} (${provider})` : model
      const speed = item.tier === 'ultrafast' ? t('ultrafast') : item.tier === 'priority' ? t('fast') : ''
      const meta = [item.effortName, speed].filter(Boolean).join(' · ')
      return { name, desc: qualify ? '' : provider, meta, label: [`#${name}`, meta].filter(Boolean).join(' · ') }
    }

    const ModelGlyph = ({ size = 14 }) => h('svg', {
      viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      style: { display: 'block', margin: 'auto' },
    },
    h('path', { d: 'M8 1.9 13.3 5v6L8 14.1 2.7 11V5z' }),
    h('path', { d: 'M8 8 13.3 5M8 8v6.1M8 8 2.7 5' }))

    return {
      inject: ['slots', 'locale', 'modelDirectories', 'inputTriggers', 'sessions', 'uiConversation'],
      apply(ctx) {
        ctx.effect(() => {
          if (typeof ctx.modelDirectories?.registerSelectionHook !== 'function') return undefined
          return ctx.modelDirectories.registerSelectionHook(async (selection, { state }) => {
            const sameModel = state.current?.provider === selection.provider && state.current.model === selection.model
            const efforts = sameModel ? prefs.state.efforts : await prefs.loadEfforts()
            return restoreEffort(selection, state, efforts)
          })
        }, 'model-reference: restore model efforts')
        ctx.effect(() => ctx.locale.register(NS, 'en', { title: 'Reference a model', aria: 'Models', fast: 'Fast', ultrafast: 'Ultra-fast' }), 'model-reference: en')
        ctx.effect(() => ctx.locale.register(NS, 'zh', { title: '引用模型', aria: '模型', fast: '快速', ultrafast: '极速' }), 'model-reference: zh')
        const t = ctx.locale.bind(NS)

        const { ReferenceChip, IconSparkleRegular } = require('@deepseek-ai/dsh-client-ui-primitives')
        ctx.slots.inject('conversation.input.reference.icon', () => ctx.slots.register({
          name: 'conversation.input.reference.icon', key: SOURCE,
        }, function DraftModelReferenceIcon({ size, className }) {
          return IconSparkleRegular ? h(IconSparkleRegular, { size, className, 'aria-hidden': true }) : null
        }))
        ctx.effect(() => ctx.uiConversation.userText.register(sentRule), 'model-reference: userText rule')

        function SentModelReference({ node, raw, directory }) {
          React.useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot())
          const groups = React.useSyncExternalStore(
            fn => directory ? directory.store.subscribe(fn) : () => {},
            () => directory ? directory.store.getSnapshot().groups : undefined)
          React.useEffect(() => {
            const s = directory?.store.getSnapshot()
            if (s && s.groups.length === 0 && s.status !== 'loading') directory.load().catch(() => {})
          }, [directory])
          const label = chipLabel(node.data, groups, t)
          return h(ReferenceChip, { label, title: `${label}\n${raw}` })
        }

        ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
          name: 'conversation.user.text.node', key: 'model', priority: 100,
          inject: sessionId => {
            let directory = null
            try { directory = ctx.modelDirectories.directoryFor(sessionId) } catch {}
            return { directory }
          },
        }, SentModelReference))

        const directoryFor = sessionId => {
          try { return ctx.modelDirectories.directoryFor(sessionId) } catch { return null }
        }

        ctx.effect(() => ctx.inputTriggers.registerSource({
          trigger: '#',
          name: SOURCE,
          label: () => t('title'),
          order: 20,
          warm(session) {
            void prefs.refresh()
            const directory = directoryFor(session.sessionId)
            const snap = directory?.store.getSnapshot()
            if (snap && snap.groups.length === 0 && snap.status !== 'loading') directory.load().catch(() => {})
          },
          async candidates(session, { query }) {
            const directory = directoryFor(session.sessionId)
            if (!directory) return []
            const tasks = []
            if (Date.now() - prefs.loadedAt > 5000) tasks.push(prefs.refresh())
            let dir = directory.store.getSnapshot()
            if (dir.groups.length === 0) {
              tasks.push(directory.load().then(next => { dir = next }).catch(() => {}))
            }
            if (tasks.length > 0) await Promise.all(tasks)
            dir = directory.store.getSnapshot()
            if (!dir.groups.length) return []
            const p = prefs.get()
            const counts = modelNameCounts(dir.groups)
            return match(dir.groups, query).map(it => {
              const decorated = decorate(it, p, dir.current)
              const labels = formatModelLabels(decorated, counts, t)
              return {
                name: labels.name,
                label: labels.name,
                ...(labels.meta ? { hint: labels.meta } : {}),
                ...(labels.desc ? { description: labels.desc } : {}),
                icon: ModelGlyph,
                value: JSON.stringify({ ref: decorated.ref, label: labels.label }),
              }
            })
          },
          onPick({ candidate }) {
            if (!candidate?.value) return undefined
            try {
              const { ref, label } = JSON.parse(candidate.value)
              if (typeof ref !== 'string' || !ref) return undefined
              return { insert: { source: SOURCE, ref, label: label || serialize(ref), clipboardText: serialize(ref) } }
            } catch {
              return undefined
            }
          },
          codec: {
            clipboardText: ref => serialize(ref),
            serialize: ref => Promise.resolve(serialize(ref)),
          },
        }), 'model-reference: # trigger source')
      },
      _internal: { parseRef, serialize, sentRule, chipLabel, match, decorate, restoreEffort },
    }
  },
  meta: () => ({
    stylesheets: {
      'client.css': { text: () => `
[data-composer-card] [data-composer-chip="model-reference"]>span[title^="#"]>span[aria-hidden="true"]:first-child{display:none}
` },
    },
  }),
})
