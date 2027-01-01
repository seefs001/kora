window.__ModuleLoader__.load({
  id: 'dsh-prompt-optimizer',
  chunk: 'client.settings.js',
  factory(require) {
    const React = require('react')
    let prim = {}
    try { prim = require('@deepseek-ai/dsh-client-ui-primitives') ?? {} } catch {}
    const {
      Button,
      Input,
      Menu,
      Switch,
      IconChevronDownOutlineRegular,
      IconPlusOutlineRegular,
      IconTrashOutlineRegular,
      IconEditOutlineRegular,
    } = prim

    const h = React.createElement

    const dict = {
      en: {
        settingsDesc: 'Configure lightweight single-step prompt rewriting, model selection, and optional custom instruction presets.',
        defaultBehavior: 'Default behavior',
        defaultModeLabel: 'Default mode',
        defaultContextLabel: 'Include recent conversation context by default',
        defaultContextHint: 'Helps resolve references like “fix this bug” without writing anything to the main chat.',
        modelSection: 'Optimizer model',
        modelHint: 'Automatically uses the host auxiliary lightweight model (or active session model), or pick a dedicated model.',
        followSession: 'Auto (host auxiliary / active model)',
        searchModels: 'Filter models…',
        reasoningEffort: 'Reasoning effort',
        modelDefault: 'Model default',
        unavailable: '(unavailable)',
        customModes: 'Custom presets',
        customModesHint: 'Add optional custom rewrite instructions (never loads tools or injects slash skills).',
        newMode: 'New preset',
        editMode: 'Edit preset',
        modeName: 'Name',
        modeNamePlaceholder: 'e.g. Concise Bug Report / RFC Polish',
        modeDesc: 'Short description (optional)',
        modeDescPlaceholder: 'Shown in the mode menu',
        customInstruction: 'Rewrite instructions',
        customInstructionPlaceholder: 'Describe how the prompt should be rewritten',
        saveMode: 'Done',
        deleteMode: 'Delete',
        noCustomModes: 'No custom presets yet.',
        saveSettings: 'Save changes',
        saving: 'Saving…',
        saved: 'Settings saved',
        cancel: 'Cancel',
        loading: 'Loading…',
      },
      zh: {
        settingsDesc: '配置单步轻量提示词改写、专用模型与可选的自定义指令预设。',
        defaultBehavior: '默认行为',
        defaultModeLabel: '默认模式',
        defaultContextLabel: '默认参考最近几轮对话',
        defaultContextHint: '让“把这个 bug 修了”这类省略表达也能被准确理解，不污染主会话。',
        modelSection: '优化模型',
        modelHint: '默认优先复用宿主轻量辅助模型（不可用时回退当前会话模型），也可单独指定专用模型。',
        followSession: '自动（优先宿主辅助模型）',
        searchModels: '筛选模型…',
        reasoningEffort: '推理强度',
        modelDefault: '模型默认',
        unavailable: '（不可用）',
        customModes: '自定义预设',
        customModesHint: '可选填自定义改写指令（纯文本单步改写，不调用工具、不自动注入斜杠技能）。',
        newMode: '新建预设',
        editMode: '编辑预设',
        modeName: '名称',
        modeNamePlaceholder: '例如：精简缺陷描述 / 文档润色',
        modeDesc: '简短说明（可选）',
        modeDescPlaceholder: '显示在模式切换菜单中',
        customInstruction: '改写指令',
        customInstructionPlaceholder: '描述希望如何改写提示词',
        saveMode: '完成',
        deleteMode: '删除',
        noCustomModes: '暂无自定义预设。',
        saveSettings: '保存设置',
        saving: '保存中…',
        saved: '设置已保存',
        cancel: '取消',
        loading: '加载中…',
      },
    }

    function tr(lang, parentT, key, params) {
      const table = lang === 'zh' ? dict.zh : dict.en
      let text = table[key] ?? dict.en[key]
      if (text === undefined) return typeof parentT === 'function' ? parentT(key, params) : key
      if (params) {
        for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, String(v))
      }
      return text
    }

    let tmpModeCounter = 0
    function nextTmpModeId() {
      tmpModeCounter += 1
      return `mode-${Date.now().toString(36)}-${tmpModeCounter}`
    }

    function renderIcon(IconComp, size = 15, extra = {}) {
      return IconComp ? h(IconComp, { size, ...extra }) : null
    }

    function renderButton(props, ...children) {
      if (Button) return h(Button, props, ...children)
      const { variant: _variant, size: _size, icon, ...rest } = props
      return h('button', { type: 'button', ...rest }, icon || null, ...children)
    }

    function MenuSelect({ label, selectedId, items, onSelect, className = '', ariaLabel, disabled = false }) {
      const [open, setOpen] = React.useState(false)
      const anchorRef = React.useRef(null)
      return h(React.Fragment, null,
        renderButton({
          ref: anchorRef,
          variant: 'outline',
          size: 'sm',
          disabled,
          className: `po-menu-trigger${className ? ` ${className}` : ''}`,
          'aria-label': ariaLabel || label,
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          onClick: () => setOpen(v => !v),
        },
        h('span', { className: 'po-menu-trigger-text', title: typeof label === 'string' ? label : undefined }, label),
        renderIcon(IconChevronDownOutlineRegular, 12, { className: 'po-menu-trigger-chev' })),
        Menu
          ? h(Menu, {
            open: open && !disabled,
            portal: true,
            anchorRef,
            side: 'bottom',
            align: 'start',
            autoFocus: true,
            minWidthFromAnchor: true,
            selectedId,
            items,
            onSelect: id => {
              anchorRef.current?.focus?.({ preventScroll: true })
              setOpen(false)
              onSelect(id)
            },
            onClose: () => setOpen(false),
          })
          : null)
    }

    function createSettingsPanel() {
      return function SettingsPanel({
        sessionId,
        onSaved,
        store,
        callOp,
        useLocaleSnap,
        useStoreConfig,
        t: parentT,
        modeDisplayName,
        defaultModes,
        lang,
      }) {
        useLocaleSnap()
        const cfg = useStoreConfig()
        const t = (key, params) => tr(lang, parentT, key, params)
        const [draft, setDraft] = React.useState(null)
        const [filter, setFilter] = React.useState('')
        const [editingMode, setEditingMode] = React.useState(null)
        const [saving, setSaving] = React.useState(false)
        const [error, setError] = React.useState('')
        const [notice, setNotice] = React.useState('')
        const loadedRef = React.useRef(false)

        React.useEffect(() => {
          if (loadedRef.current) return
          loadedRef.current = true
          void store.loadConfig({ includeCatalog: true, sessionId })
        }, [sessionId, store])

        React.useEffect(() => {
          if (cfg.loaded && !draft) {
            setDraft({
              ...cfg.settings,
              customModes: (cfg.settings.customModes || []).map(m => ({ ...m })),
            })
          }
        }, [cfg.loaded, cfg.settings, draft])

        const form = draft || cfg.settings
        const allModes = [
          ...defaultModes,
          ...(form.customModes || []),
        ]
        const groups = cfg.groups || []
        const q = filter.trim().toLowerCase()
        const filteredGroups = React.useMemo(() => {
          if (!q) return groups
          return groups
            .map(g => ({
              ...g,
              models: (g.models || []).filter(m =>
                `${g.name || g.id} ${m.name || m.id}`.toLowerCase().includes(q),
              ),
            }))
            .filter(g => g.models.length > 0)
        }, [groups, q])

        const selectedModel = React.useMemo(() => {
          if (!form.provider || !form.model) return null
          return groups.find(g => g.id === form.provider)?.models?.find(m => m.id === form.model) || null
        }, [groups, form.provider, form.model])

        const efforts = selectedModel?.reasoning?.efforts || []
        const dirty = React.useMemo(() => {
          if (!draft) return false
          return JSON.stringify(draft) !== JSON.stringify(cfg.settings)
        }, [draft, cfg.settings])

        const patch = fn => {
          setDraft(prev => {
            const base = prev || { ...cfg.settings, customModes: (cfg.settings.customModes || []).map(m => ({ ...m })) }
            return typeof fn === 'function' ? fn(base) : { ...base, ...fn }
          })
          setError('')
          setNotice('')
        }

        const commitCustomMode = () => {
          if (!editingMode) return
          const name = editingMode.name.trim()
          const instruction = editingMode.instruction.trim()
          if (!name || !instruction) return
          patch(prev => {
            const list = [...(prev.customModes || [])]
            const item = {
              id: editingMode.id || nextTmpModeId(),
              builtin: false,
              name,
              description: editingMode.description.trim(),
              instruction,
            }
            const idx = list.findIndex(m => m.id === item.id)
            if (idx >= 0) list[idx] = item
            else list.push(item)
            return { ...prev, customModes: list }
          })
          setEditingMode(null)
        }

        const removeCustomMode = id => {
          patch(prev => {
            const list = (prev.customModes || []).filter(m => m.id !== id)
            const nextDefault = prev.defaultMode === id ? 'clear' : prev.defaultMode
            return { ...prev, defaultMode: nextDefault, customModes: list }
          })
        }

        const save = async () => {
          if (!draft || saving) return
          setSaving(true)
          setError('')
          setNotice('')
          try {
            const saved = await callOp({ action: 'save_settings', settings: draft })
            store.applySaved(saved)
            setDraft({
              ...saved.settings,
              customModes: (saved.settings.customModes || []).map(m => ({ ...m })),
            })
            setNotice(t('saved'))
            if (onSaved) onSaved()
          } catch (e) {
            setError(e?.message || String(e))
          } finally {
            setSaving(false)
          }
        }

        return h('div', { className: 'po-settings' },
          h('p', { className: 'po-set-desc' }, t('settingsDesc')),

          h('section', { className: 'po-set-card' },
            h('h4', { className: 'po-set-heading' }, t('defaultBehavior')),
            allModes.length > 1
              ? h('div', { className: 'po-set-row' },
                h('span', { className: 'po-set-label' }, t('defaultModeLabel')),
                h(MenuSelect, {
                  ariaLabel: t('defaultModeLabel'),
                  label: modeDisplayName(allModes.find(m => m.id === (form.defaultMode || 'clear')) || allModes[0], parentT),
                  selectedId: form.defaultMode || 'clear',
                  items: allModes.map(m => ({ id: m.id, label: modeDisplayName(m, parentT) })),
                  onSelect: id => patch({ defaultMode: id }),
                }))
              : null,
            h('div', { className: 'po-switch-row' },
              Switch
                ? h(Switch, {
                  checked: form.includeContext !== false,
                  label: t('defaultContextLabel'),
                  onChange: next => patch({ includeContext: Boolean(next) }),
                })
                : h('span', { className: 'po-check-title' }, t('defaultContextLabel')),
              h('p', { className: 'po-set-muted' }, t('defaultContextHint')))),

          h('section', { className: 'po-set-card' },
            h('h4', { className: 'po-set-heading' }, t('modelSection')),
            h('p', { className: 'po-set-muted' }, t('modelHint')),
            groups.length > 0
              ? h(React.Fragment, null,
                Input
                  ? h(Input, {
                    value: filter,
                    onChange: e => setFilter(e.target.value),
                    placeholder: t('searchModels'),
                    className: 'po-filter-input',
                  })
                  : h('input', {
                    type: 'search',
                    value: filter,
                    onChange: e => setFilter(e.target.value),
                    placeholder: t('searchModels'),
                    className: 'po-text-input',
                  }),
                h('div', { className: 'po-set-row' },
                  h(MenuSelect, {
                    className: 'po-menu-trigger-wide',
                    ariaLabel: t('modelSection'),
                    label: form.provider && form.model
                      ? (selectedModel ? `${selectedModel.name || selectedModel.id} (${form.provider})` : `${form.provider} / ${form.model} ${t('unavailable')}`)
                      : t('followSession'),
                    selectedId: form.provider && form.model ? JSON.stringify([form.provider, form.model]) : '__follow__',
                    items: [
                      { id: '__follow__', label: t('followSession') },
                      ...filteredGroups.flatMap(g => [
                        { type: 'label', id: `grp:${g.id}`, text: g.name || g.id },
                        ...(g.models || []).map(m => ({
                          id: JSON.stringify([g.id, m.id]),
                          label: m.name || m.id,
                        })),
                      ]),
                    ],
                    onSelect: id => {
                      if (id === '__follow__') {
                        patch({ provider: '', model: '', reasoningEffort: '' })
                        return
                      }
                      try {
                        const [provider, model] = JSON.parse(id)
                        patch({ provider: provider || '', model: model || '', reasoningEffort: '' })
                      } catch {}
                    },
                  })),
                efforts.length > 0
                  ? h('div', { className: 'po-set-row' },
                    h('span', { className: 'po-set-label' }, t('reasoningEffort')),
                    h(MenuSelect, {
                      ariaLabel: t('reasoningEffort'),
                      label: form.reasoningEffort
                        ? (efforts.find(e => e.id === form.reasoningEffort)?.label || form.reasoningEffort)
                        : t('modelDefault'),
                      selectedId: form.reasoningEffort || '__default__',
                      items: [
                        { id: '__default__', label: t('modelDefault') },
                        ...efforts.map(e => ({ id: e.id, label: e.label || e.id })),
                      ],
                      onSelect: id => patch({ reasoningEffort: id === '__default__' ? '' : id }),
                    }))
                  : null)
              : h('p', { className: 'po-set-muted' }, cfg.loading ? t('loading') : t('followSession'))),

          h('section', { className: 'po-set-card' },
            h('div', { className: 'po-set-head-bar' },
              h('div', null,
                h('h4', { className: 'po-set-heading' }, t('customModes')),
                h('p', { className: 'po-set-muted' }, t('customModesHint'))),
              renderButton({
                variant: 'outline',
                size: 'sm',
                className: 'po-nowrap-btn',
                icon: renderIcon(IconPlusOutlineRegular, 14),
                onClick: () => setEditingMode({ id: '', name: '', description: '', instruction: '' }),
              }, t('newMode'))),

            editingMode
              ? h('div', { className: 'po-mode-editor' },
                h('label', { className: 'po-field' },
                  h('span', { className: 'po-set-label' }, t('modeName')),
                  h('input', {
                    type: 'text',
                    className: 'po-text-input',
                    value: editingMode.name,
                    placeholder: t('modeNamePlaceholder'),
                    onChange: e => setEditingMode(v => ({ ...v, name: e.target.value })),
                  })),
                h('label', { className: 'po-field' },
                  h('span', { className: 'po-set-label' }, t('modeDesc')),
                  h('input', {
                    type: 'text',
                    className: 'po-text-input',
                    value: editingMode.description,
                    placeholder: t('modeDescPlaceholder'),
                    onChange: e => setEditingMode(v => ({ ...v, description: e.target.value })),
                  })),
                h('label', { className: 'po-field' },
                  h('span', { className: 'po-set-label' }, t('customInstruction')),
                  h('textarea', {
                    className: 'po-set-textarea',
                    rows: 3,
                    value: editingMode.instruction,
                    placeholder: t('customInstructionPlaceholder'),
                    onChange: e => setEditingMode(v => ({ ...v, instruction: e.target.value })),
                  })),
                h('div', { className: 'po-editor-actions' },
                  renderButton({ variant: 'ghost', size: 'sm', onClick: () => setEditingMode(null) }, t('cancel')),
                  renderButton({
                    variant: 'primary',
                    size: 'sm',
                    disabled: !editingMode.name.trim() || !editingMode.instruction.trim(),
                    onClick: commitCustomMode,
                  }, t('saveMode'))))
              : null,

            (form.customModes || []).length === 0
              ? h('p', { className: 'po-set-muted' }, t('noCustomModes'))
              : h('div', { className: 'po-mode-list' },
                (form.customModes || []).map(m => {
                  const descText = m.description || m.instruction || ''
                  return h('div', { key: m.id, className: 'po-mode-item' },
                    h('div', { className: 'po-mode-item-body' },
                      h('div', { className: 'po-mode-item-name' }, m.name),
                      h('div', { className: 'po-set-muted po-truncate', title: descText || undefined }, descText)),
                    h('div', { className: 'po-mode-item-ops' },
                      renderButton({
                        variant: 'ghost',
                        size: 'sm',
                        'aria-label': t('editMode'),
                        icon: renderIcon(IconEditOutlineRegular, 14),
                        onClick: () => setEditingMode({ id: m.id, name: m.name, description: m.description || '', instruction: m.instruction || '' }),
                      }),
                      renderButton({
                        variant: 'ghost',
                        size: 'sm',
                        'aria-label': t('deleteMode'),
                        icon: renderIcon(IconTrashOutlineRegular, 14),
                        onClick: () => removeCustomMode(m.id),
                      })))
                }))),

          error ? h('p', { className: 'po-error', role: 'alert' }, error) : null,
          notice ? h('p', { className: 'po-notice', role: 'status' }, notice) : null,
          h('div', { className: 'po-set-footer' },
            renderButton({
              variant: 'primary',
              size: 'sm',
              disabled: saving || !dirty,
              onClick: save,
            }, saving ? t('saving') : t('saveSettings'))))
      }
    }

    return { createSettingsPanel }
  },
  meta: () => ({
    stylesheets: {
      'client.settings.css': {
        text: () => `
.po-settings{display:flex;flex-direction:column;gap:14px;padding:2px 0}
.po-set-desc{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.po-set-card{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:var(--dsh-hairline-width,.5px) solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-card-fill))}
.po-set-heading{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.po-set-head-bar{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.po-nowrap-btn.po-nowrap-btn{flex:none;white-space:nowrap}
.po-set-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.po-set-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary)}
.po-set-muted{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-tertiary)}
.po-truncate{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po-menu-trigger.po-menu-trigger{display:inline-flex;align-items:center;justify-content:space-between;gap:8px;min-width:180px;max-width:100%;border:var(--dsh-hairline-width,.5px) solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-base)}
.po-menu-trigger-wide.po-menu-trigger-wide{width:100%}
.po-menu-trigger-text{min-width:0;flex:1 1 auto;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po-menu-trigger-chev{flex:none;opacity:.72}
.po-text-input,.po-set-textarea{box-sizing:border-box;border:var(--dsh-hairline-width,.5px) solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.po-text-input{width:100%;height:32px;padding:0 10px}
.po-set-textarea{width:100%;padding:8px 10px;line-height:1.5;resize:vertical}
.po-text-input:focus,.po-set-textarea:focus{border-color:var(--dsw-alias-brand-primary)}
.po-text-input:focus-visible,.po-set-textarea:focus-visible{border-color:var(--dsw-alias-brand-primary);outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px}
.po-switch-row{display:flex;flex-direction:column;gap:4px}
.po-check-title{font-size:13px;color:var(--dsw-alias-label-primary)}
.po-mode-editor{display:flex;flex-direction:column;gap:8px;padding:10px;border:var(--dsh-hairline-width,.5px) solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base)}
.po-field{display:flex;flex-direction:column;gap:4px}
.po-editor-actions,.po-set-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.po-mode-list{display:flex;flex-direction:column;gap:6px}
.po-mode-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:var(--dsh-hairline-width,.5px) solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base)}
.po-mode-item-body{min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:2px}
.po-mode-item-name{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}
.po-mode-item-ops{display:flex;align-items:center;gap:2px;flex:none}
@media (pointer:coarse){.po-text-input,.po-set-textarea{font-size:16px}}
`,
      },
    },
  }),
})
