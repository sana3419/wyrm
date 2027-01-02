// Large settings surface. Native JS only; all controls call existing workbench
// APIs or persist real appearance preferences.
let settingsCategory = 'general'
let settingsEditingProvider = null
let providerDraftModels = []
let providerModelQuery = ''
let providerEditingModel = null
let providerModelEditorDirty = false
let providerModelEditorBaseline = null // 编辑器最近一次渲染时的模型快照（判断用户改动基线）
let providerDraftId = ''
let providerClearKey = false
let providerFetchSeq = 0
let providerExpanded = null
let searchClearKeys = []
const MODEL_PURPOSES = [
  ['chat', '对话'], ['flow', 'Flow'], ['title', '标题'], ['summary', '摘要'],
  ['image', '图片'], ['video', '视频'], ['tts', '语音合成'], ['asr', '语音识别'],
]
let mediaPresetDraft = null
// Keep only edited pages, scoped to this window and never persisted to disk.
const settingsDraft = {}
let settingsInitial = ''
function settingsFields() {
  const draft = {}
  for (const el of modal.querySelectorAll('.settings-shell [name]')) {
    draft[el.name] = el.type === 'checkbox' ? el.checked : el.value
  }
  return draft
}
function captureSettingsForm() {
  if (!modal.querySelector('.settings-shell') || !settingsCategory || settingsEditingProvider || envEditing || settingsCategory === 'media') return
  const draft = settingsFields()
  if (JSON.stringify(draft) === settingsInitial) delete settingsDraft[settingsCategory]
  else settingsDraft[settingsCategory] = draft
}
function rememberSettingsOnClose() {
  captureSettingsForm()
  if (settingsDraft.search) {
    for (const field of Object.keys(settingsDraft.search)) if (field.endsWith('Key')) delete settingsDraft.search[field]
  }
  searchClearKeys = []
}
function restoreSettingsForm() {
  const draft = settingsDraft[settingsCategory]
  const form = modal.querySelector('form')
  if (!draft || !form) return
  for (const el of form.querySelectorAll('[name]')) {
    if (!(el.name in draft)) continue
    if (el.type === 'checkbox') el.checked = draft[el.name]
    else el.value = draft[el.name]
  }
}
const settingsCategories = [
  ['general', '常规', 'settings-2'], ['appearance', '外观', 'palette'], ['models', '模型与供应商', 'cpu'],
  ['media', '媒体预设', 'image'], ['agent', 'Agent 预设', 'bot'], ['permissions', '权限与安全', 'shield-check'], ['search', '联网搜索', 'globe'],
  ['workspace', '工作区与 Git', 'folder-git'], ['environments', '运行环境', 'server'],
  ['notifications', '通知', 'bell'], ['hooks', 'Hooks', 'webhook'],
  ['extensions', '插件管理', 'blocks'], ['tasks', '异步任务', 'list-clock'],
  ['data', '数据管理', 'database'], ['about', '关于 Wyrm', 'info'],
]
function settingsRow(label, control, hint = '') {
  return '<div class="setting-row"><div class="setting-label"><span>' + esc(label) + '</span>' + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div><div class="setting-control">' + control + '</div></div>'
}
function settingsSelect(name, value, options, autosave = '') {
  return '<select name="' + name + '"' + (autosave ? ' data-autosave="1"' : '') + '>' + options.map(([v, t]) => '<option value="' + esc(v) + '"' + (String(v) === String(value) ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select>'
}
function modelPurposeSelect(purpose, value) {
  const mediaKinds = ['image', 'video', 'tts', 'asr']
  const options = mediaKinds.includes(purpose)
    ? [['', '未设置'], ...(data.presets || []).filter((p) => p.kind === purpose).map((p) => ['preset:' + p.id, p.id + (p.provider ? ' · ' + p.provider : '')])]
    : [['', purpose === 'chat' ? '未设置' : '未设置（回退 chat）'], ...(data.models || []).map((m) => [m.key, m.label])]
  return settingsSelect('modelDefault_' + purpose, value, options).replace('<select ', '<select data-model-purpose="' + purpose + '" ')
}
function applyAppearance() {
  const a = JSON.parse(localStorage.wyrmAppearance || '{}')
  const root = document.documentElement
  root.dataset.theme = a.theme && a.theme !== 'system' ? a.theme : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  root.classList.toggle('reduce-motion', a.animations === false)
  if (a.animations !== false && document.querySelector('.swimming-wyrm')) resumeDragon()
  document.documentElement.style.setProperty('--accent', a.accent || '#6951df')
  document.documentElement.style.setProperty('--ui-scale', a.scale || '1')
  document.documentElement.style.setProperty('--content-width', (parseInt(a.contentWidth) || 860) + 'px')
  document.documentElement.style.setProperty('--code-size', a.codeSize || '12px')
}
function openSettingsPanel(category = 'general') {
  settingsCategory = category
  settingsEditingProvider = null
  providerEditingModel = null
  providerModelEditorDirty = false
  envEditing = null
  if (category === 'environments' && typeof refreshEnvironments === 'function')
    void refreshEnvironments().then(() => {
      if (modal.open && settingsCategory === 'environments' && !envEditing) renderSettingsPanel()
    })
  if (['extensions', 'tasks'].includes(category) && typeof ManagementUI !== 'undefined')
    void ManagementUI.load(category)
  renderSettingsPanel()
  if (!modal.open) modal.showModal()
  modal.querySelector('.settings-nav .active')?.focus({ preventScroll: true })
}
function renderSettingsPanel() {
  providerFetchSeq++
  const nav = settingsCategories.map(([key, label, ic]) => btn('settingsnav', icon(ic) + '<span>' + esc(label) + (settingsDraft[key] ? ' ·' : '') + '</span>', key === settingsCategory ? 'active' : '', key)).join('')
  modal.style.width = ''
  modal.classList.add('settings-modal')
  modal.dataset.section = settingsCategory
  callback = null
  modal.innerHTML =
    '<form class="settings-shell"><aside class="settings-nav">' +
      '<div class="brand">' + brand + '</div>' + nav +
    '</aside><section class="settings-content"><header><div><h2>' + esc(settingsCategories.find((c) => c[0] === settingsCategory)?.[1] || '设置') + '</h2></div>' +
      ib('closesettings', 'x', '关闭设置') +
    '</header><div class="settings-body">' + settingsCategoryContent() + '</div>' +
      '<div class="settings-feedback" id="problem" role="status"></div>' +
      (['general', 'appearance', 'agent', 'permissions', 'notifications', 'workspace', 'hooks'].includes(settingsCategory)
        ? '<footer class="settings-footer"><button class="primary" data-a="savesettings">保存本页</button></footer>'
        : '') +
    '</section></form>'
  const title = modal.querySelector('.settings-content h2').textContent
  const heading = modal.querySelector('.settings-body > h3:first-child')
  if (heading?.textContent === title) heading.remove()
  // 工具栏等嵌套位置的同名标题也去重（媒体预设/运行环境等）：保留按钮布局，用占位替换标题。
  for (const h of modal.querySelectorAll('.settings-body h3')) {
    if (h.textContent !== title) continue
    const spacer = document.createElement('span')
    spacer.className = 'grow'
    h.replaceWith(spacer)
  }
  const defaultPath = modal.querySelector('[data-a=settingsdefaultcwd]')
  if (defaultPath) defaultPath.title = defaultPath.textContent
  const actions = modal.querySelector('.provider-actions')
  if (actions) modal.querySelector('.settings-content').append(actions)
  settingsInitial = JSON.stringify(settingsFields())
  if (!settingsEditingProvider && !envEditing) restoreSettingsForm()
  const modeControl = modal.querySelector('select[name="mode"]')
  if (modeControl && settingsCategory === 'permissions') {
    modeControl.onchange = () => { modal.querySelector('.approval-options').hidden = modeControl.value === 'full' }
    modeControl.onchange()
  }
  if (settingsCategory === 'search') {
    for (const kind of ['search', 'fetch']) {
      const sel = modal.querySelector('[name="' + kind + 'Provider"]')
      if (sel) sel.onchange = () => {
        searchSel[kind] = sel.value
        const box = modal.querySelector('#' + kind + 'Fields')
        if (box) { box.innerHTML = searchFieldsHtml(kind); localIcons(box) }
      }
    }
  }
  draw()
  if (settingsCategory === 'environments' && envEditing && !envEditing.id) {
    const typeControl = modal.querySelector('select[name="envType"]')
    if (typeControl) typeControl.onchange = () => {
      // 切换类型前保留已填字段，避免重绘丢草稿。
      Object.assign(envEditing, { type: typeControl.value, name: modal.querySelector('[name=envName]')?.value || envEditing.name, defaultCwd: modal.querySelector('[name=envCwd]')?.value || envEditing.defaultCwd })
      renderSettingsPanel()
    }
  }
  modal.querySelector('.settings-nav .active')?.scrollIntoView({block:'nearest',inline:'nearest'})
}
// Default thinking options derive from the union of configured models' actual
// capabilities, not a fixed range; clamped per model at request time.
function defaultThinkingOptions() {
  const order = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const avail = new Set()
  for (const m of data.models || []) for (const e of m.efforts || []) avail.add(e)
  const opts = order.filter((l) => avail.has(l)).map((l) => [l, effortNames[l] || l])
  return opts.length ? opts : [['medium', effortNames.medium || 'Medium']]
}
function settingsCategoryContent() {
  const cfg = data.config, st = data.settings || {}
  if (settingsCategory === 'general') return '<h3>常规</h3>' +
    settingsRow('界面语言', '<span class="setting-static">简体中文</span>', '当前版本仅提供简体中文，多语言支持后再开放选择') +
    settingsRow('启动行为', settingsSelect('startup', localStorage.wyrmStartup || 'restore', [['restore', '恢复上次会话'], ['draft', '新建空白会话']])) +
    settingsRow('默认工作目录', '<button class="outline" data-a="settingsdefaultcwd">' + esc(st.defaultCwd || data.projects.find((p) => envIdOf(p) === 'local')?.cwd || '主目录（~）') + '</button>') +
    settingsRow('消息发送快捷键', settingsSelect('sendKey', localStorage.wyrmSendKey || 'enter', [['enter', 'Enter 发送 / Shift+Enter 换行'], ['ctrl-enter', 'Ctrl+Enter 发送']])) +
    settingsRow('自动生成会话标题', '<input type="checkbox" name="autoTitle" ' + (st.autoTitle !== false ? 'checked' : '') + '>') +
    '<p class="hint">保存后应用于本机。</p>'
  if (settingsCategory === 'appearance') {
    const a = JSON.parse(localStorage.wyrmAppearance || '{}')
    return '<h3>外观</h3>' +
      settingsRow('主题', settingsSelect('theme', a.theme || 'system', [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']])) +
      settingsRow('强调色', '<input type="color" name="accent" value="' + (a.accent || '#6951df') + '">') +
      settingsRow('界面缩放', '<input type="range" name="scale" min="0.85" max="1.2" step="0.05" value="' + (a.scale || 1) + '">') +
      settingsRow('对话内容宽度', '<input type="range" name="contentWidth" min="640" max="1100" step="20" value="' + parseInt(a.contentWidth || 860) + '">') +
      settingsRow('代码字号', settingsSelect('codeSize', a.codeSize || '12px', [['11px', '小'], ['12px', '标准'], ['13px', '大'], ['14px', '更大']])) +
      settingsRow('动画效果', '<input type="checkbox" name="animations" ' + (a.animations !== false ? 'checked' : '') + '>')
  }
  if (settingsCategory === 'models') {
    if (settingsEditingProvider) return providerEditForm(settingsEditingProvider)
    const defaults = st.modelDefaults || {}
    const otherPurposes = MODEL_PURPOSES.filter(([purpose]) => ['flow', 'title', 'summary'].includes(purpose))
    const mediaPurposes = MODEL_PURPOSES.filter(([purpose]) => ['image', 'video', 'tts', 'asr'].includes(purpose))
    return '<h3>用途默认模型</h3><p class="hint" title="详细规则：模型节点按「节点覆盖 → 用途默认 → chat 默认」解析；媒体用途从已配置的媒体预设中选择。">未指定模型时，使用对应的默认模型。</p>' +
      settingsRow('对话默认（chat）', modelPurposeSelect('chat', defaults.chat || st.defaultModel || '')) +
      settingsRow('默认推理力度', settingsSelect('defaultThinking', st.defaultThinking || 'medium', defaultThinkingOptions(), 'autosave')) +
      '<details class="settings-group"><summary>其他用途</summary>' +
      otherPurposes.map(([purpose, label]) => settingsRow(label + '默认（' + purpose + '）', modelPurposeSelect(purpose, defaults[purpose] || ''))).join('') + '</details>' +
      '<details class="settings-group"><summary>媒体用途</summary>' +
      mediaPurposes.map(([purpose, label]) => settingsRow(label + '默认（' + purpose + '）', modelPurposeSelect(purpose, defaults[purpose] || ''))).join('') + '</details>' +
      '<div class="row prov-head"><span class="grow">供应商</span>' + btn('addprovider', icon('plus') + '添加', 'outline tiny') + '</div>' +
      (data.providers || []).map((p) => {
        const identified = p.models.every((m) => m.contextWindow != null && m.maxTokens != null && Array.isArray(m.input))
        const changed = p.models.some((m) => m.mappingChanged)
        return '<details class="provider-block"' + (providerExpanded === p.id ? ' open' : '') + ' data-provider="' + esc(p.id) + '"><summary><span class="grow"><b>' + esc(p.name) + '</b><small>' + esc(p.api) + ' · ' + p.models.length + ' 个模型</small></span>' +
          ib('providermore', 'ellipsis', '更多操作', p.id) + '</summary>' +
          '<div class="prov-models">' + p.models.map((m) => '<div class="prov-model-row" data-a="editmodel" data-v="' + esc(m.id) + '" data-provider="' + esc(p.id) + '"><b>' + esc(m.id) + '</b><span class="grow ellipsis">' + esc(m.name && m.name !== m.id ? m.name : '') + '</span><small>' + (m.contextWindow ? Math.round(m.contextWindow / 1000) + 'K' : '○') + '</small>' + (Array.isArray(m.input) && m.input.includes('image') ? icon('image', 'mini-ico') : '') + (m.reasoning ? icon('brain', 'mini-ico') : '') + '</div>').join('') +
          '<p class="hint">' + (changed ? '⚠ 模型映射已变化，能力已重新识别' : identified ? '✓ 模型能力已自动识别' : '◐ 部分模型待识别') + '</p></div></details>'
      }).join('') +
      (!data.providers?.length ? '<p class="hint">尚未配置供应商。添加后可选择多个模型。</p>' : '')
  }
  if (settingsCategory === 'media') return mediaPresetsHtml()
  if (settingsCategory === 'agent') return agentPresetsHtml(st)
  if (settingsCategory === 'permissions') return '<h3>权限与安全</h3>' +
    settingsRow('默认权限模式', settingsSelect('mode', cfg.mode, [['ask', '按需审批'], ['read', '只读'], ['plan', '先批准计划'], ['full', '完全访问']])) +
    '<div class="approval-options">' +
    settingsRow('文件写入审批', '<input type="checkbox" name="write" ' + (cfg.write ? 'checked' : '') + '>') +
    settingsRow('Shell 命令审批', '<input type="checkbox" name="shell" ' + (cfg.shell ? 'checked' : '') + '>') +
    settingsRow('联网工具免审批', '<input type="checkbox" name="web" ' + (cfg.web ? 'checked' : '') + '>') +
    settingsRow('允许列表', '<input name="allow" value="' + esc((cfg.allow || []).join(', ')) + '" placeholder="工具名，逗号分隔">') +
    settingsRow('禁止列表', '<input name="deny" value="' + esc((cfg.deny || []).join(', ')) + '" placeholder="工具名，逗号分隔">') +
    '</div><p class="hint">完全访问使用本机账户权限，可访问工作区外的文件，执行命令和联网时不再询问。审批和工具名单设置会保留，切换回其他模式后重新生效。</p>'
  if (settingsCategory === 'search') return searchSettingsHtml()
  if (settingsCategory === 'environments') return environmentsSettingsHtml()
  if (settingsCategory === 'workspace') return '<h3>工作区与 Git</h3>' +
    settingsRow('默认使用 Worktree', '<input type="checkbox" name="defaultWorktree" ' + (st.defaultWorktree ? 'checked' : '') + '>') +
    settingsRow('Worktree 存储位置', '<div class="row"><input aria-label="相对仓库根目录" name="worktreeRoot" value="' + esc(st.worktreeRoot || '.wyrm/worktrees') + '">' + ib('worktreedir', 'folder-open', '选择仓库内的文件夹') + '</div>') +
    settingsRow('Git 分支前缀', '<input name="branchPrefix" value="' + esc(st.branchPrefix || 'wyrm') + '">') +
    settingsRow('保护分支', '<input name="protectedBranches" value="' + esc((st.protectedBranches || ['main', 'master']).join(', ')) + '">', '保护分支不会被 Wyrm 删除（清理 worktree 时保留分支）；切换与查看不受限制') +
    '<h3>最近工作区</h3>' + data.projects.map((p) => '<div class="provider-row"><div class="grow"><b>' + esc(p.name) + '</b><small>' + esc(p.cwd) + '</small></div>' + btn('copyworkspace', '复制路径', 'outline tiny', p.cwd) + '</div>').join('')
  if (settingsCategory === 'notifications') return '<h3>应用内通知</h3>' +
    settingsRow('任务完成', '<input type="checkbox" name="completion" ' + (st.notifications?.completion !== false ? 'checked' : '') + '>') +
    settingsRow('等待审批', '<input type="checkbox" name="approval" ' + (st.notifications?.approval !== false ? 'checked' : '') + '>') +
    settingsRow('任务失败', '<input type="checkbox" name="failure" ' + (st.notifications?.failure !== false ? 'checked' : '') + '>') +
    '<p class="hint">系统横幅、声音和任务栏提醒将在桌面宿主中提供。</p>'
  if (settingsCategory === 'hooks') return '<h3>Hooks</h3><p class="hint">处理器来自 extensions/ 中 kind: "hook" 的 subprocess 扩展。按事件填写扩展 ID。</p>' +
    '<label>pre_tool</label><textarea name="hook_pre_tool" rows="2">' + esc((data.hookSelection?.pre_tool || []).join('\n')) + '</textarea>' +
    '<label>post_tool</label><textarea name="hook_post_tool" rows="2">' + esc((data.hookSelection?.post_tool || []).join('\n')) + '</textarea>' +
    '<label>session_end</label><textarea name="hook_session_end" rows="2">' + esc((data.hookSelection?.session_end || []).join('\n')) + '</textarea>'
  if (settingsCategory === 'extensions') return ManagementUI.pluginsHtml()
  if (settingsCategory === 'tasks') return ManagementUI.tasksHtml()
  if (settingsCategory === 'data') {
    const trashed = data.sessions.filter((s) => s.deletedAt)
    const archived = data.sessions.filter((s) => s.archivedAt && !s.deletedAt)
    return '<h3>数据管理</h3>' +
      settingsRow('数据目录', '<code>' + esc(data.home) + '</code>') +
      settingsRow('会话数量', '<span>' + data.sessions.filter((s) => !s.deletedAt).length + '</span>') +
      settingsRow('运行记录', '<span>' + data.sessions.reduce((n, s) => n + (s.runs?.length || 0), 0) + '</span>') +
      '<h3>已归档</h3>' + (archived.map((s) => '<div class="provider-row"><div class="grow">' + esc(s.title) + '</div>' + btn('restoresession', '恢复', 'outline tiny', s.id) + '</div>').join('') || '<p class="hint">无</p>') +
      '<h3>回收站</h3>' + (trashed.map((s) => '<div class="provider-row"><div class="grow">' + esc(s.title) + '</div>' +
        btn('restoretrash', '恢复', 'outline tiny', s.id) + '</div>').join('') || '<p class="hint">无</p>') +
      (trashed.length ? btn('emptytrash', '清空回收站', 'outline tiny danger') : '') +
      '<h3>导出</h3>' + btn('backupconfig', '导出会话与设置（workspace.json）', 'outline') +
      '<p class="hint">仅导出 workspace.json（会话文本、工具输出与设置）；不含模型密钥、技能、工作流模板与底层会话文件，不是完整数据目录备份。</p>'
  }
  return '<div class="about"><img src="/brand/wyrm.svg" width="64" height="64"><h2>Wyrm</h2><p>v' + esc(data.version || '') + '</p>' +
    '<p class="about-author">作者 <a href="https://github.com/sana3419" target="_blank" rel="noopener noreferrer">sana3419</a></p>' +
    '<p>独立 Agent 工作台 · Node.js · SQLite · HTTP/SSE</p><p>Fork 自 Pi v1.12.0，保留 MIT 许可与上游署名。</p>' +
    wyrmUpdatePanelHtml() + '<p class="hint">诊断信息：' + esc(data.home) + '</p></div>'
}
// ── Agent 预设设置页 ────────────────────────────────────────────────
function agentPresetsHtml(st) {
  const presets = data.settings?.agentPresets || []
  const rows = presets.map((p) => `<div class="agent-preset-row">
    <div class="agent-preset-icon">${icon('bot')}</div>
    <div class="grow"><div><b>${esc(p.name)}</b> <small class="sub">${esc(p.id)}</small>${p.builtin ? ' <span class="tag gray">内置</span>' : ''}</div>
      <p class="hint">${esc(p.description || '')}</p>
      <div class="agent-preset-tags"><span class="tag">模型 · ${esc(p.model || '跟随会话')}</span><span class="tag gray">权限 · ${{ inherit: '跟随会话', read: '只读', ask: '询问', full: '完全访问' }[p.permission] || p.permission}</span><span class="tag ${p.enabled ? 'ok' : 'gray'}">${p.enabled ? '已启用' : '已停用'}</span></div>
    </div>
    <div class="agent-preset-ops">
      ${p.enabled ? btn('agentpresetuse', icon('play') + '使用', 'outline tiny', p.id) : ''}
      ${ib('agentpresetedit', 'pencil', '编辑预设', p.id, 'tiny')}
      ${ib('agentpresetduplicate', 'copy', '复制预设', p.id, 'tiny')}
      ${ib('agentpresetdelete', 'trash-2', '删除预设', p.id, 'tiny')}
      ${btn('agentpresettoggle', p.enabled ? '停用' : '启用', 'outline tiny', p.id)}
    </div>
  </div>`).join('')
  return `<details class="provider-block agent-defaults"><summary><span class="grow"><b>默认行为</b><small>沿用现有设置</small></span></summary>
      ${settingsRow('默认输出风格', '<input name="outputStyle" value="' + esc(st.outputStyle || '') + '" placeholder="例如：简洁、先结论后证据">')}
      ${settingsRow('子代理并发上限', '<input type="number" name="concurrency" min="0" value="' + (st.concurrency || 0) + '">', '0 表示不限制')}
      ${settingsRow('子代理最大深度', '<input type="number" name="maxDepth" min="1" max="10" value="' + (st.maxDepth || 3) + '">')}
      ${settingsRow('工作流重试', '<input type="number" name="retry" min="0" max="5" value="' + (st.retry ?? 2) + '">')}
    </details>
    <div class="agent-preset-head"><h3>预设库 <span class="tag gray">${presets.length}</span></h3><div class="row">
      ${btn('agentpresetrestore', icon('history') + '恢复内置', 'outline tiny')}
      ${btn('agentpresetnew', icon('plus') + '添加预设', 'primary tiny')}
    </div></div>
    <div class="agent-preset-list">${rows || '<div class="empty-state"><p>还没有 Agent 预设</p><small>添加预设，或恢复内置模板。</small></div>'}</div>`
}

// ── 媒体预设设置页 ────────────────────────────────────────────────────────
function mediaPresetsHtml() {
  if (mediaPresetDraft) return mediaPresetForm()
  const presets = data.presets || []
  return '<div class="row"><h3 class="grow">媒体预设</h3>' + btn('presetnew', icon('plus') + '添加预设', 'primary') + '</div>' +
    '<p class="hint">配置图片、视频或语音服务后，即可在聊天和工作流中使用。</p>' +
    (presets.length ? presets.map((p) => {
      const selected = data.settings?.modelDefaults?.[p.kind] || ''
      const effectiveModel = p.model || (selected.startsWith('preset:') ? '' : selected)
      const missing = [!p.baseUrl && '服务地址', !effectiveModel && '模型', !p.credentialRef && '凭据'].filter(Boolean)
      return '<div class="provider-row"><div class="grow"><b>' + esc(p.id) + '</b> <small>' + esc(p.kind) + ' · ' + (missing.length ? '待完善' : '已配置') + '</small>' +
        '<small>' + esc([p.provider, p.model].filter(Boolean).join(' · ') || '未指定供应商') + '</small></div>' +
        btn('presettest', '测试', 'outline tiny', p.id) + btn('presetedit', '编辑', 'outline tiny', p.id) + btn('presetdelete', '删除', 'outline tiny danger', p.id) + '</div>'
    }).join('') : '<div class="empty-state"><p>尚未配置媒体服务</p></div>')
}
function mediaPresetForm() {
  const p = mediaPresetDraft
  const json = (value) => JSON.stringify(value || {}, null, 2)
  return '<div class="row"><h3 class="grow">' + (p.__new ? '添加媒体预设' : '编辑媒体预设') + '</h3>' + btn('presetcancel', '返回', 'outline tiny') + '</div>' +
    '<div class="grid2"><label>预设 ID<input name="presetId" value="' + esc(p.id || '') + '"' + (p.__new ? '' : ' readonly') + ' placeholder="例如 openai-image"></label>' +
    '<label>类型' + settingsSelect('presetKind', p.kind || 'image', [['image', '图片'], ['video', '视频'], ['tts', '语音合成'], ['asr', '语音识别']]) + '</label></div>' +
    '<div class="grid2"><label>Provider<input name="presetProvider" value="' + esc(p.provider || '') + '" placeholder="openai / custom"></label>' +
    '<label>协议' + settingsSelect('presetProtocol', p.protocol || 'openai', [['openai', 'OpenAI 兼容'], ['http-json', 'HTTP JSON']]) + '</label></div>' +
    '<label>Base URL</label><input name="presetBaseUrl" value="' + esc(p.baseUrl || '') + '" placeholder="https://api.example.com/v1">' +
    '<div class="grid2"><label>模型<input name="presetModel" value="' + esc(p.model || '') + '" placeholder="留空使用用途默认模型"></label>' +
    '<label>凭据引用<input name="presetCredentialRef" value="' + esc(p.credentialRef || '') + '" placeholder="provider:wyrm 或 env:MEDIA_API_KEY"></label></div>' +
    '<details class="advanced-settings"><summary>高级设置</summary>' +
    '<label>默认参数（JSON）</label><textarea name="presetDefaults" rows="3">' + esc(json(p.defaults)) + '</textarea>' +
    '<label>参数 Schema（JSON，可含 required/properties/default）</label><textarea name="presetParamSchema" rows="4">' + esc(json(p.paramSchema)) + '</textarea>' +
    '<label>路径（JSON）</label><textarea name="presetPaths" rows="3" placeholder="{&quot;generate&quot;:&quot;/v1/images/generations&quot;}">' + esc(json(p.paths)) + '</textarea>' +
    '<div class="grid2"><label>超时（ms）<input type="number" name="presetTimeout" min="1" max="600000" value="' + esc(p.timeoutMs || 30000) + '"></label>' +
    '<label>费用上限<input type="number" name="presetCostLimit" min="0" step="0.01" value="' + esc(p.costLimit ?? '') + '" placeholder="未知"></label></div>' +
    '<p class="hint">正式模式缺少配置时会明确失败，不会自动模拟。仅开发调试可使用 WYRM_MEDIA_MOCK=1，或在单次节点 config 中显式设置 mode: "mock"。</p></details>' +
    '<div class="row" style="justify-content:flex-end;margin-top:14px">' + btn('presetsave', '保存预设', 'primary') + '</div>'
}
// ── 运行环境设置页 ────────────────────────────────────────────────────────
// 列表 / 添加 / 编辑 / 删除（会话保留）/ 检测连接 / 重连 / 更新 Bridge / 清理缓存。
// SSH 不存密码：认证复用系统 ~/.ssh/config 与密钥文件，界面不出现凭据明文。
function environmentsSettingsHtml() {
  if (envEditing) return environmentEditForm()
  const envs = data.environments || []
  const typeNames = { local: '本机', wsl: 'WSL', ssh: 'SSH' }
  return '<div class="row"><h3 class="grow">运行环境</h3>' +
    btn('envadd', icon('plus') + '添加远程机器', 'primary', 'ssh') +
    (envHostPlatform === 'windows' ? btn('envadd', icon('terminal') + '添加 WSL', 'outline', 'wsl') : '') + '</div>' +
    '<p class="hint">环境决定会话在何处执行命令与读写文件。删除环境只删连接配置，历史会话保留、离线可查看。</p>' +
    envs.map((e) => {
      const detail = [typeNames[e.type] || e.type, envConnectionNames[envStateOf(e.id)] || '已连接']
      if (e.type === 'ssh' && e.config?.host) detail.push((e.config.user ? e.config.user + '@' : '') + e.config.host + (e.config.port && e.config.port !== 22 ? ':' + e.config.port : ''))
      if (e.type === 'wsl' && e.config?.distro) detail.push(e.config.distro)
      if (e.bridge) detail.push('Bridge ' + e.bridge.version)
      if (e.info?.os) detail.push(e.info.os + '/' + e.info.arch + (e.info.hostname ? ' · ' + e.info.hostname : ''))
      if (e.defaultCwd) detail.push('默认目录 ' + e.defaultCwd)
      const state = envStateOf(e.id)
      return '<div class="provider-row env-row"><div class="grow">' +
        '<b>' + envDot(e.id) + icon(envIcon(e.type)) + ' ' + esc(e.name) + (e.builtin ? ' <small class="env-inline">内置</small>' : '') + '</b>' +
        '<small>' + esc(detail.join(' · ')) + '</small>' +
        (e.error ? '<small class="env-error">' + esc(e.error) + '</small>' : '') + '</div>' +
        (e.type !== 'local'
          ? (state === 'connected' ? '' : btn('envreconnect', icon('refresh-cw') + '连接', 'outline tiny', e.id)) +
            ib('envmore', 'ellipsis', '更多操作', e.id, 'tiny')
          : '') +
        '</div>'
    }).join('') +
    (!envs.length ? '<div class="empty-state"><p>暂无运行环境</p><small>添加远程机器后即可在这里管理。</small></div>' : '')
}
function environmentEditForm() {
  const isNew = !envEditing.id
  const e = envEditing
  const type = e.type || 'ssh'
  const c = e.config || {}
  const distroOptions = [['', '选择发行版'], ...(envDistros || []).map((d) => [d, d])]
  return '<div class="row"><h3 class="grow">' + (isNew ? '添加运行环境' : '编辑运行环境') + '</h3>' + btn('envcancel', '返回', 'outline tiny') + '</div>' +
    settingsRow('名称', '<input name="envName" required value="' + esc(e.name || '') + '" placeholder="例如：实验室服务器">') +
    settingsRow('类型', isNew
      ? settingsSelect('envType', type, [['ssh', '远程机器（SSH）'], ...(envHostPlatform === 'windows' ? [['wsl', 'WSL 发行版']] : [])])
      : '<span>' + esc({ ssh: '远程机器（SSH）', wsl: 'WSL 发行版' }[type] || type) + '</span>') +
    (type === 'ssh'
      ? settingsRow('主机', '<input name="envHost" value="' + esc(c.host || '') + '" placeholder="hostname 或 ~/.ssh/config 中的别名">') +
        settingsRow('端口', '<input type="number" name="envPort" min="1" max="65535" value="' + (c.port || 22) + '">') +
        settingsRow('用户名', '<input name="envUser" value="' + esc(c.user || '') + '" placeholder="留空使用 SSH 配置">') +
        settingsRow('私钥文件', '<input name="envIdentity" value="' + esc(c.identityFile || '') + '" placeholder="~/.ssh/id_ed25519（可选）">', '认证复用系统 SSH 配置与密钥；Wyrm 不存储密码')
      : settingsRow('发行版', (envDistros?.length
          ? settingsSelect('envDistro', c.distro || '', distroOptions)
          : '<input name="envDistro" value="' + esc(c.distro || '') + '" placeholder="例如：Ubuntu-24.04">'),
          envHostPlatform === 'windows' ? '仅 Windows Host 可用；列表来自 wsl --list' : '')) +
    settingsRow('默认目录', '<input name="envCwd" value="' + esc(e.defaultCwd || '') + '" placeholder="留空使用该环境 home">') +
    '<div class="row" style="justify-content:flex-end;margin-top:14px">' + btn('envsave', '保存环境', 'primary') + '</div>'
}
let searchSel = { search: null, fetch: null }
let searchKeyClear = { search: false, fetch: false }
function searchSettingsHtml() {
  const sc = data.search || {}
  searchSel.search = sc.search?.provider || 'deepseek'
  searchSel.fetch = sc.fetch?.provider || 'direct'
  searchKeyClear = { search: false, fetch: false }
  return '<h3>联网搜索</h3><p class="hint">为对话和深度研究配置联网搜索与网页内容获取服务。</p>' +
    searchModuleHtml('search') + searchModuleHtml('fetch') +
    '<div class="row" style="justify-content:flex-end;margin-top:14px">' + btn('savesearch', '保存设置', 'primary') + '</div>'
}
function searchModuleHtml(kind) {
  const sc = data.search || {}
  const providers = (kind === 'search' ? sc.searchProviders : sc.fetchProviders) || []
  const title = kind === 'search' ? '🔍 网页搜索' : '🌐 网页抓取'
  return '<div class="search-module"><h4>' + title + '</h4>' +
    settingsRow('服务提供商', settingsSelect(kind + 'Provider', searchSel[kind], providers.map((p) => [p.id, p.name]))) +
    '<div id="' + kind + 'Fields">' + searchFieldsHtml(kind) + '</div>' +
    '<div class="row" style="margin-top:8px">' + btn(kind === 'search' ? 'testsearch' : 'testfetch', kind === 'search' ? '测试搜索' : '测试抓取', 'outline tiny') + '</div>' +
    '<div id="' + kind + 'TestResult" role="status"></div></div>'
}
function searchFieldsHtml(kind) {
  const sc = data.search || {}
  const cfg = sc[kind] || {}
  const prov = searchSel[kind]
  const meta = ((kind === 'search' ? sc.searchProviders : sc.fetchProviders) || []).find((p) => p.id === prov) || { fields: [] }
  const keySlot = ({ deepseek: 'deepseek', tavily: 'tavily' })[prov] || (prov === 'custom' ? 'custom-' + kind : prov)
  const hasKey = sc.keys?.[keySlot]
  const rows = []
  for (const f of meta.fields) {
    if (f === 'apiKey') rows.push(settingsRow('API Key',
      '<div class="row"><input type="password" name="' + kind + 'ApiKey" autocomplete="off" placeholder="' + (hasKey ? '已配置，留空保留' : '输入 API Key') + '" style="flex:1">' +
      ib('searchkeyshow', 'eye', '显示/隐藏', kind, 'tiny') +
      (hasKey ? btn('clearsearchkey', '清除', 'outline tiny danger', kind) : '') + '</div>' +
      (searchKeyClear[kind] ? '<p class="hint">保存时将清除已存储密钥。</p>' : '')))
    else if (f === 'baseUrl') rows.push(settingsRow('API 地址', '<input name="' + kind + 'BaseUrl" value="' + esc(cfg.baseUrl || '') + '" placeholder="默认服务地址">'))
    else if (f === 'count') rows.push(settingsRow('搜索结果数量', '<input type="number" name="searchCount" min="1" max="20" value="' + (cfg.count || 6) + '">'))
    else if (f === 'needContent') rows.push(settingsRow('搜索结果附带正文', '<input type="checkbox" name="searchNeedContent" ' + (cfg.needContent ? 'checked' : '') + '>', '增加用量'))
    else if (f === 'instance') rows.push(settingsRow('实例地址', '<input name="searchInstance" value="' + esc(cfg.instance || '') + '" placeholder="http://127.0.0.1:8080">'))
    else if (f === 'maxChars') rows.push(settingsRow('最大正文长度', '<input type="number" name="fetchMaxChars" min="500" max="200000" value="' + (cfg.maxChars || 20000) + '">'))
    else if (f === 'timeout') rows.push(settingsRow('请求超时（秒）', '<input type="number" name="fetchTimeout" min="3" max="120" value="' + (cfg.timeout || 20) + '">'))
    else if (f === 'mcpServer') {
      const servers = [['', '选择 MCP 服务器'], ...(data.catalog?.mcp || []).filter((m) => m.enabled).map((m) => [m.name, m.name])]
      rows.push(settingsRow('MCP 服务器', settingsSelect(kind + 'McpServer', cfg.mcpServer || '', servers)))
    } else if (f === 'mcpTool') rows.push(settingsRow('工具名称', '<input name="' + kind + 'McpTool" value="' + esc(cfg.mcpTool || '') + '" placeholder="MCP 工具名">'))
    else if (f === 'auth') rows.push(settingsRow('认证方式', settingsSelect(kind + 'Auth', cfg.auth || 'bearer', [['bearer', 'Bearer Token'], ['header', '自定义请求头'], ['query', '查询参数']])))
    else if (f === 'advanced') rows.push('<details class="advanced-settings"><summary>高级（请求/响应映射）</summary>' +
      settingsRow('请求方法', settingsSelect(kind + 'CustomMethod', cfg.custom?.method || 'POST', [['POST', 'POST'], ['GET', 'GET']])) +
      settingsRow('参数名', '<input name="' + kind + 'CustomParam" value="' + esc(cfg.custom?.queryParam || (kind === 'search' ? 'query' : 'url')) + '">') +
      (kind === 'search'
        ? settingsRow('结果数组路径', '<input name="' + kind + 'CustomResults" value="' + esc(cfg.custom?.resultsPath || 'results') + '">') +
          settingsRow('标题字段', '<input name="' + kind + 'CustomTitle" value="' + esc(cfg.custom?.titleField || 'title') + '">') +
          settingsRow('URL 字段', '<input name="' + kind + 'CustomUrl" value="' + esc(cfg.custom?.urlField || 'url') + '">') +
          settingsRow('摘要字段', '<input name="' + kind + 'CustomSnippet" value="' + esc(cfg.custom?.snippetField || 'snippet') + '">')
        : settingsRow('正文字段', '<input name="' + kind + 'CustomContent" value="' + esc(cfg.custom?.contentField || 'content') + '">')) +
      '</details>')
  }
  return rows.join('')
}
function searchFormDraft() {
  const form = Object.fromEntries(new FormData(modal.querySelector('form')))
  const build = (kind) => {
    const prov = searchSel[kind]
    const o = { provider: prov }
    if (form[kind + 'ApiKey']) o.apiKey = form[kind + 'ApiKey']
    if (searchKeyClear[kind]) o.clearKey = true
    if (form[kind + 'BaseUrl'] != null) o.baseUrl = form[kind + 'BaseUrl']
    if (kind === 'search') { if (form.searchCount != null) o.count = Number(form.searchCount); o.needContent = form.searchNeedContent === 'on'; if (form.searchInstance != null) o.instance = form.searchInstance }
    if (kind === 'fetch') { if (form.fetchMaxChars != null) o.maxChars = Number(form.fetchMaxChars); if (form.fetchTimeout != null) o.timeout = Number(form.fetchTimeout) }
    if (form[kind + 'McpServer'] != null) o.mcpServer = form[kind + 'McpServer']
    if (form[kind + 'McpTool'] != null) o.mcpTool = form[kind + 'McpTool']
    if (form[kind + 'Auth'] != null) o.auth = form[kind + 'Auth']
    if (prov === 'custom') o.custom = {
      method: form[kind + 'CustomMethod'] || 'POST', queryParam: form[kind + 'CustomParam'] || '',
      resultsPath: form[kind + 'CustomResults'] || 'results', titleField: form[kind + 'CustomTitle'] || 'title',
      urlField: form[kind + 'CustomUrl'] || 'url', snippetField: form[kind + 'CustomSnippet'] || 'snippet',
      contentField: form[kind + 'CustomContent'] || 'content',
    }
    return o
  }
  return { search: build('search'), fetch: build('fetch') }
}
function providerModelRows() {
  const toolbar = '<div class="row model-list-tools"><input id="providerModelSearch" placeholder="搜索模型 ID 或名称" value="' + esc(providerModelQuery) + '"><small>' + providerDraftModels.length + ' 个模型</small></div>'
  if (!providerDraftModels.length) return '<p class="hint">获取模型列表，或在下方添加模型 ID。</p>'
  return toolbar + '<div id="providerModelList" class="model-picker-list">' + providerModelList() + '</div>' + '<div id="providerModelEditor">' + providerModelEditor() + '</div>'
}
function providerModelList() {
  const q = providerModelQuery.trim().toLowerCase()
  const list = providerDraftModels.filter((m) => !q || m.id.toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q))
  const srcName = { gateway: '网关', catalog: '内置库', library: '内置库', 'models.dev': 'models.dev', user: '手动' }
  const rows = list.map((m) => {
    const identified = m.contextWindow != null
    const srcs = [...new Set(Object.values(m.capabilitySources || {}).filter((x) => x !== 'user'))].map((x) => srcName[x] || x)
    const manual = Object.values(m.capabilitySources || {}).includes('user')
    return '<div class="model-picker-row"><span class="grow"><b>' + esc(m.id) + '</b>' + (m.name && m.name !== m.id ? '<small>' + esc(m.name) + '</small>' : '') +
      (identified ? '<span class="tag ok-tag">✓ 已识别</span>' : '<span class="tag">未确认</span>') +
      '<small>' + esc([srcs.join('/') || (identified ? '自动' : ''), m.contextWindow ? Math.round(m.contextWindow / 1000) + 'K ctx' : '', m.maxTokens ? Math.round(m.maxTokens / 1000) + 'K out' : '', manual ? '含手动覆盖' : ''].filter(Boolean).join(' · ')) + '</small></span>' +
      btn('editmodel', '详情', 'outline tiny', m.id) + btn('removemodel', '移除', 'outline tiny danger', m.id) + '</div>'
  }).join('')
  return rows || '<p class="hint">没有匹配的模型</p>'
}
// 统一渲染模型详情编辑器：重置未保存输入标记，输入即标脏（恢复自动识别不覆盖用户正在输入的内容）。
function snapshotEditorBaseline() {
  const m = providerDraftModels.find((x) => x.id === providerEditingModel)
  if (!m) return null
  return {
    name: m.name || '', contextWindow: m.contextWindow, maxTokens: m.maxTokens, reasoning: !!m.reasoning,
    input: Array.isArray(m.input) ? [...m.input] : ['text'],
    thinkingLevelMap: m.thinkingLevelMap ? { ...m.thinkingLevelMap } : undefined,
  }
}
function renderProviderModelEditor(editor) {
  if (!editor) return
  editor.innerHTML = providerModelEditor()
  providerModelEditorDirty = false
  providerModelEditorBaseline = snapshotEditorBaseline()
  editor.oninput = () => { providerModelEditorDirty = true }
}
// 模型区域（列表+编辑器）统一重绘：若编辑器里有未保存输入则按控件名保留并在重绘后恢复，
// 同时为新编辑器重新绑定脏标记监听。
// 模型控件在给定基线模型下的预期值（用于判断用户是否改动过该控件）。
function editorControlBaseline(baseline, el) {
  if (!baseline) return undefined
  const map = baseline.thinkingLevelMap || {}
  const effSupported = (level) => (map[level] === undefined ? !['xhigh', 'max'].includes(level) : map[level] !== null)
  const effVal = (level) => (typeof map[level] === 'string' ? map[level] : '')
  const inp = Array.isArray(baseline.input) ? baseline.input : ['text']
  switch (el.name) {
    case 'modelName': return baseline.name || ''
    case 'modelContext': return String(baseline.contextWindow || '')
    case 'modelMaxOutput': return String(baseline.maxTokens || '')
    case 'modelReasoning': return !!baseline.reasoning
    case 'modelInputText': return inp.includes('text')
    case 'modelInputImage': return inp.includes('image')
    case 'modelSampling': return ''
  }
  if (el.name.startsWith('effort_')) return effSupported(el.name.slice(7))
  if (el.name.startsWith('effortmap_')) return effVal(el.name.slice(10))
  return undefined
}
// 模型区域（列表+编辑器）统一重绘：
// - 编辑器有未保存输入时按控件名保留；传入 baseline 时只保留「相对基线已改动」的控件，
//   未改动的自动字段采用合并后的新值（后台映射刷新用）；
// - 保留 details 展开态与区域内的焦点/光标位置（编辑器输入框或模型搜索框等）。
function renderProviderModelArea(baseline = null) {
  const area = modal.querySelector('#providerModelArea')
  if (!area) return
  const oldEditor = area.querySelector('#providerModelEditor')
  const openDetails = [...area.querySelectorAll('details')].map((d) => d.open)
  let preserved = null
  let focusInfo = null
  {
    const active = document.activeElement
    // 焦点可能在任何被重建的区域控件里（编辑器输入框或模型搜索框 #providerModelSearch）。
    if (active && area.contains(active) && (active.name || active.id)) {
      focusInfo = { name: active.name || '', id: active.id || '', selStart: active.selectionStart, selEnd: active.selectionEnd }
    }
  }
  if (oldEditor && providerEditingModel && providerModelEditorDirty) {
    preserved = new Map()
    for (const el of oldEditor.querySelectorAll('input[name],select[name],textarea[name]')) {
      const saved = el.type === 'checkbox' ? { checked: el.checked } : { value: el.value, selStart: el.selectionStart, selEnd: el.selectionEnd }
      if (baseline) {
        const base = editorControlBaseline(baseline, el)
        const cur = 'checked' in saved ? saved.checked : saved.value
        if (base !== undefined && String(cur) === String(base)) continue // 未改动：让合并后的新值显示
      }
      preserved.set(el.name, saved)
    }
  }
  area.innerHTML = providerModelRows()
  ;[...area.querySelectorAll('details')].forEach((d, i) => { if (openDetails[i]) d.open = true })
  const editor = area.querySelector('#providerModelEditor')
  if (!editor) return
  if (preserved) {
    for (const el of editor.querySelectorAll('input[name],select[name],textarea[name]')) {
      const saved = preserved.get(el.name)
      if (!saved) continue
      if ('checked' in saved) el.checked = saved.checked
      else el.value = saved.value
    }
  }
  providerModelEditorDirty = !!preserved && preserved.size > 0
  providerModelEditorBaseline = snapshotEditorBaseline()
  editor.oninput = () => { providerModelEditorDirty = true }
  if (focusInfo) {
    const el = focusInfo.id
      ? area.querySelector('#' + CSS.escape(focusInfo.id))
      : area.querySelector('[name="' + CSS.escape(focusInfo.name) + '"]')
    if (el) {
      el.focus({ preventScroll: true })
      if (typeof el.setSelectionRange === 'function' && focusInfo.selStart != null) {
        try { el.setSelectionRange(focusInfo.selStart, focusInfo.selEnd) } catch {}
      }
    }
  }
}
function providerModelEditor() {
  const m = providerDraftModels.find((x) => x.id === providerEditingModel)
  if (!m) return ''
  const input = Array.isArray(m.input) ? m.input : ['text']
  return '<div class="model-editor"><h4>模型详情 · ' + esc(m.id) + '</h4>' +
    '<p class="hint">上游 ' + esc(m.upstreamModel || m.id) + ' · 供应商 ' + esc(m.provider || '未知') + ' · ' + esc(Object.entries(m.capabilitySources || {}).map(([k, v]) => k + ':' + v).join(' ') || '自动') + '</p>' +
    '<div class="row"><button class="outline tiny" data-a="restoreauto" data-provider="' + esc(settingsEditingProvider || '') + '">恢复自动识别</button></div>' +
    '<label>显示名称</label><input name="modelName" value="' + esc(m.name || '') + '">' +
    '<div class="grid2"><label>上下文窗口（tokens）<input type="number" name="modelContext" min="1" value="' + (m.contextWindow || '') + '"></label>' +
    '<label>最大输出（tokens）<input type="number" name="modelMaxOutput" min="1" value="' + (m.maxTokens || '') + '"></label></div>' +
    '<div class="row"><label><input type="checkbox" name="modelReasoning" ' + (m.reasoning ? 'checked' : '') + '> 支持推理</label>' +
    '<label><input type="checkbox" name="modelInputText" ' + (input.includes('text') ? 'checked' : '') + '> 文本输入</label>' +
    '<label><input type="checkbox" name="modelInputImage" ' + (input.includes('image') ? 'checked' : '') + '> 图片输入</label></div>' +
    '<details class="advanced-settings"><summary>思考档位（按模型能力）</summary><div class="effort-config">' +
      ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => {
        const map = m.thinkingLevelMap || {}
        const supported = map[level] === undefined ? !['xhigh', 'max'].includes(level) : map[level] !== null
        const val = typeof map[level] === 'string' ? map[level] : ''
        return '<div class="effort-row"><label><input type="checkbox" name="effort_' + level + '" ' + (supported ? 'checked' : '') + '> ' + (effortNames[level] || level) + '</label>' +
          '<input name="effortmap_' + level + '" value="' + esc(val) + '" placeholder="使用默认参数值"></div>'
      }).join('') +
      '<p class="hint">勾选模型支持的档位。参数值留空时使用档位原名。开启「支持推理」后生效。</p></div></details>' +
    '<details class="advanced-settings"><summary>高级设置</summary><label>采样参数（JSON，仅 OpenAI 兼容接口）</label><textarea name="modelSampling" rows="3" placeholder="{}">' + (m.hasSamplingParams ? '' : '') + '</textarea>' + (m.hasSamplingParams ? '<p class="hint">已配置采样参数；留空保留，输入 {} 可清除。</p>' : '') + '</details>' +
    '<div class="row"><button class="primary" data-a="savemodel">保存模型详情</button>' + btn('cancelmodel', '取消', 'outline tiny') + '</div></div>'
}
function providerEditForm(id) {
  const isNew = !id || id === '__new__'
  const p = (data.providers || []).find((x) => x.id === id) || { id: isNew ? '' : id, name: '', baseUrl: '', api: 'openai-completions', models: [] }
  if (isNew && !providerDraftId) providerDraftId = 'wyrm-' + Date.now().toString(36)
  providerDraftModels = (p.models || []).map((m) => ({ ...m }))
  providerModelQuery = ''
  providerEditingModel = null
  providerClearKey = false
  const protocols = data.providerProtocols || [{ id: 'openai-completions', name: 'OpenAI · Chat Completions' }]
  return '<div class="row"><h3 class="grow">' + (isNew ? '添加供应商' : '编辑供应商') + '</h3>' + btn('settingsback', '返回', 'outline tiny') + '</div>' +
    '<div class="grid2"><label>显示名称<input name="providerName" value="' + esc(p.name) + '"></label>' +
    '<label>接口协议' + settingsSelect('providerApi', p.api, protocols.map((x) => [x.id, x.name])) + '</label></div>' +
    '<label>Base URL</label><input name="providerUrl" value="' + esc(p.baseUrl) + '" placeholder="' + esc(protocols.find((x) => x.id === p.api)?.example || 'https://api.example.com/v1') + '">' +
    '<label>API Key</label><div class="row"><input type="password" name="providerKey" placeholder="' + (p.hasKey ? '留空保留原密钥' : '输入 API Key') + '" style="flex:1" >' +
    (p.hasKey ? btn('clearproviderkey', '清除密钥', 'outline tiny danger') : '') + '</div>' +
    (providerClearKey ? '<p class="hint">保存时将清除已存储的密钥。</p>' : '') +
    '<details class="advanced-settings"><summary>高级设置</summary><label>供应商 ID</label><input name="providerId" value="' + esc(isNew ? providerDraftId : p.id) + '" ' + (!isNew ? 'readonly' : '') + '>' +
    '<label>自定义请求头（JSON，留空保留；值不会回显）</label><textarea name="providerHeaders" rows="2" placeholder="{\"X-Custom\":\"value\"}"></textarea>' +
    (p.headerNames?.length ? '<p class="hint">已配置请求头：' + esc(p.headerNames.join(', ')) + '</p>' : '') + '</details>' +
    '<h3>模型列表</h3><div id="providerModelArea">' + providerModelRows() + '</div>' +
    '<div class="row"><input name="manualModel" placeholder="手动输入模型 ID"><button type="button" class="outline" data-a="addmanualmodel">添加</button></div>' +
    '<footer class="row settings-footer provider-actions">' + btn('fetchprovider', '获取模型列表', 'outline') + btn('testprovider', '测试连接', 'outline') + btn('saveprovider', '保存供应商', 'primary') + '</footer>'
}
async function reloadSettingsData() {
  await reloadState()
}
const modelDefaultQueue = new Map() // purpose → 串行链：同一 purpose 的提交按序执行，成功/失败不交错
document.addEventListener('change', (event) => {
  const select = event.target.closest('select[data-model-purpose]')
  if (!select || !modal.open || settingsCategory !== 'models') return
  event.preventDefault()
  event.stopImmediatePropagation()
  const purpose = select.dataset.modelPurpose, value = select.value
  // 只提交本次改动的单个 purpose：后端 normalizeModelDefaults 按 key 合并，
  // 避免把旧快照整包提交覆盖其他用途的并发修改。
  const run = async () => {
    try {
      const saved = await api('settings_update', { modelDefaults: { [purpose]: value } })
      // 只合并本次 purpose 的值：跨 purpose 响应乱序时旧快照不得覆盖其他用途的较新值。
      if (!data.settings.modelDefaults) data.settings.modelDefaults = {}
      data.settings.modelDefaults[purpose] = saved?.modelDefaults?.[purpose] ?? value
      if (purpose === 'chat') data.settings.defaultModel = data.settings.modelDefaults.chat
      // 后面还有同 purpose 的排队提交时不回写控件，避免把用户刚选的新值闪回旧值。
      if (modelDefaultQueue.get(purpose) === current) {
        const el = modal.querySelector('select[data-model-purpose="' + CSS.escape(purpose) + '"]')
        if (el) el.value = data.settings.modelDefaults[purpose]
      }
      settingsInitial = JSON.stringify(settingsFields())
    } catch (error) {
      // 同 purpose 已串行：回读服务端为准，避免把更早一次成功提交回滚成旧值。
      // 只合并本 purpose，且若后面还有排队提交则不回写控件（避免闪回旧值）。
      try {
        const fresh = (await (await fetch('/state')).json()).payload
        if (fresh?.settings?.modelDefaults) {
          if (!data.settings.modelDefaults) data.settings.modelDefaults = {}
          data.settings.modelDefaults[purpose] = fresh.settings.modelDefaults[purpose] || ''
        }
        if (purpose === 'chat' && fresh?.settings?.defaultModel != null) data.settings.defaultModel = fresh.settings.defaultModel
        if (modelDefaultQueue.get(purpose) === current) {
          const el = modal.querySelector('select[data-model-purpose="' + CSS.escape(purpose) + '"]')
          if (el) el.value = data.settings?.modelDefaults?.[purpose] || ''
        }
      } catch {}
      toast('用途默认模型保存失败：' + error.message)
    }
  }
  const prev = modelDefaultQueue.get(purpose) || Promise.resolve()
  const current = prev.then(run, run)
  modelDefaultQueue.set(purpose, current)
  current.finally(() => { if (modelDefaultQueue.get(purpose) === current) modelDefaultQueue.delete(purpose) })
}, true)
document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-a^="preset"]')
  if (!button || !modal.open || settingsCategory !== 'media') return
  event.preventDefault()
  event.stopImmediatePropagation()
  const action = button.dataset.a, id = button.dataset.v
  try {
    if (action === 'presetnew') mediaPresetDraft = { __new: true, kind: 'image', protocol: 'openai', timeoutMs: 30000 }
    else if (action === 'presetcancel') mediaPresetDraft = null
    else if (action === 'presetedit') mediaPresetDraft = { ...(data.presets || []).find((p) => p.id === id) }
    else if (action === 'presetdelete') {
      if (!confirm('删除媒体预设「' + id + '」？已引用它的节点将变为未配置。')) return
      await api('preset_delete', { id })
      await reloadSettingsData()
      toast('媒体预设已删除')
    } else if (action === 'presettest') {
      await api('preset_test', { id })
      toast('媒体预设测试成功')
    } else if (action === 'presetsave') {
      const form = Object.fromEntries(new FormData(modal.querySelector('form')))
      const parseObject = (name) => {
        const raw = String(form[name] || '').trim()
        if (!raw) return {}
        let value
        try { value = JSON.parse(raw) } catch { throw Error(name + ' 必须是有效 JSON') }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(name + ' 必须是 JSON 对象')
        return value
      }
      const preset = {
        id: String(form.presetId || '').trim(), kind: form.presetKind,
        provider: String(form.presetProvider || '').trim(), protocol: form.presetProtocol,
        baseUrl: String(form.presetBaseUrl || '').trim(), model: String(form.presetModel || '').trim(),
        credentialRef: String(form.presetCredentialRef || '').trim(),
        defaults: parseObject('presetDefaults'), paramSchema: parseObject('presetParamSchema'), paths: parseObject('presetPaths'),
        timeoutMs: Number(form.presetTimeout || 30000), costLimit: form.presetCostLimit === '' ? null : Number(form.presetCostLimit),
      }
      await api('preset_save', { preset })
      await reloadSettingsData()
      mediaPresetDraft = null
      toast('媒体预设已保存')
    }
    renderSettingsPanel()
  } catch (error) { toast(error.message || String(error)) }
}, true)
applyAppearance()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppearance)
