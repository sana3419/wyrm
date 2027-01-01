// Large settings surface. Native JS only; all controls call existing workbench
// APIs or persist real appearance preferences.
let settingsCategory = 'general'
let settingsEditingProvider = null
let providerDraftModels = []
let providerModelQuery = ''
let providerEditingModel = null
let providerDraftId = ''
let providerClearKey = false
let providerFetchSeq = 0
let searchClearKeys = []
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
  if (!modal.querySelector('.settings-shell') || !settingsCategory || settingsEditingProvider) return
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
  ['agent', 'Agent', 'bot'], ['permissions', '权限与安全', 'shield-check'], ['search', '联网搜索', 'globe'],
  ['workspace', '工作区与 Git', 'folder-git'],
  ['notifications', '通知', 'bell'], ['hooks', 'Hooks', 'webhook'], ['extensions', '扩展', 'puzzle'],
  ['data', '数据管理', 'database'], ['about', '关于 Wyrm', 'info'],
]
function settingsRow(label, control, hint = '') {
  return '<div class="setting-row"><div class="setting-label"><span>' + esc(label) + '</span>' + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div><div class="setting-control">' + control + '</div></div>'
}
function settingsSelect(name, value, options) {
  return '<select name="' + name + '">' + options.map(([v, t]) => '<option value="' + esc(v) + '"' + (String(v) === String(value) ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select>'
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
  const defaultPath = modal.querySelector('[data-a=settingsdefaultcwd]')
  if (defaultPath) defaultPath.title = defaultPath.textContent
  const actions = modal.querySelector('.provider-actions')
  if (actions) modal.querySelector('.settings-content').append(actions)
  settingsInitial = JSON.stringify(settingsFields())
  if (!settingsEditingProvider) restoreSettingsForm()
  const modeControl = modal.querySelector('select[name="mode"]')
  if (modeControl && settingsCategory === 'permissions') {
    modeControl.onchange = () => { modal.querySelector('.approval-options').hidden = modeControl.value === 'full' }
    modeControl.onchange()
  }
  for (const key of ['search', 'fetch']) {
    const source = modal.querySelector('[name="' + key + 'McpServer"]')
    if (!source) continue
    source.onchange = () => { modal.querySelector('[data-binding="' + key + '"]').hidden = !source.value }
    source.onchange()
  }
  const backendControl = modal.querySelector('select[name="searchBackend"]')
  if (backendControl && settingsCategory === 'search') {
    backendControl.onchange = () => {
      for (const el of modal.querySelectorAll('[data-search-backend]'))
        el.hidden = !el.dataset.searchBackend.split(' ').includes(backendControl.value)
    }
    backendControl.onchange()
  }
  draw()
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
    settingsRow('界面语言', settingsSelect('language', 'zh-CN', [['zh-CN', '简体中文']]), '当前版本仅提供简体中文') +
    settingsRow('启动行为', settingsSelect('startup', localStorage.wyrmStartup || 'restore', [['restore', '恢复上次会话'], ['draft', '新建空白会话']])) +
    settingsRow('默认工作目录', '<button class="outline" data-a="settingsdefaultcwd">' + esc(st.defaultCwd || data.projects[0]?.cwd || '未设置') + '</button>') +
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
    return '<div class="row"><h3 class="grow">模型与供应商</h3>' + btn('addprovider', icon('plus') + '添加供应商', 'primary') + '</div>' +
      settingsRow('默认模型', settingsSelect('defaultModel', st.defaultModel || '', [['', '未设置'], ...(data.models || []).map((m) => [m.key, m.label])])) +
      settingsRow('默认推理力度', settingsSelect('defaultThinking', st.defaultThinking || 'medium', defaultThinkingOptions())) +
      btn('savedefaultmodel', '保存默认模型', 'outline') +
      (data.providers || []).map((p) => '<div class="provider-row"><div class="grow"><b>' + esc(p.name) + '</b><small>' + esc(p.id) + ' · ' + esc(p.api) + ' · ' + p.models.length + ' 个模型</small></div>' +
        btn('refreshcaps', '刷新能力', 'outline tiny', p.id) + btn('editprovider', '编辑', 'outline tiny', p.id) + btn('deleteprovider', '删除', 'outline tiny danger', p.id) + '</div>').join('') +
      (!data.providers?.length ? '<p class="hint">尚未配置供应商。添加后可选择多个模型。</p>' : '')
  }
  if (settingsCategory === 'agent') return '<h3>Agent 默认行为</h3>' +
    settingsRow('默认输出风格', '<input name="outputStyle" value="' + esc(st.outputStyle || '') + '" placeholder="例如：简洁、先结论后证据">') +
    settingsRow('子代理并发上限', '<input type="number" name="concurrency" min="0" value="' + (st.concurrency || 0) + '">', '0 表示不限制') +
    settingsRow('子代理最大深度', '<input type="number" name="maxDepth" min="1" max="10" value="' + (st.maxDepth || 3) + '">') +
    settingsRow('工作流重试', '<input type="number" name="retry" min="0" max="5" value="' + (st.retry ?? 2) + '">')
  if (settingsCategory === 'permissions') return '<h3>权限与安全</h3>' +
    settingsRow('默认权限模式', settingsSelect('mode', cfg.mode, [['ask', '按需审批'], ['read', '只读'], ['plan', '先批准计划'], ['full', '完全访问']])) +
    '<div class="approval-options">' +
    settingsRow('文件写入审批', '<input type="checkbox" name="write" ' + (cfg.write ? 'checked' : '') + '>') +
    settingsRow('Shell 命令审批', '<input type="checkbox" name="shell" ' + (cfg.shell ? 'checked' : '') + '>') +
    settingsRow('联网工具免审批', '<input type="checkbox" name="web" ' + (cfg.web ? 'checked' : '') + '>') +
    settingsRow('允许列表', '<input name="allow" value="' + esc((cfg.allow || []).join(', ')) + '" placeholder="工具名，逗号分隔">') +
    settingsRow('禁止列表', '<input name="deny" value="' + esc((cfg.deny || []).join(', ')) + '" placeholder="工具名，逗号分隔">') +
    '</div><p class="hint">完全访问使用本机账户权限，可访问工作区外的文件，执行命令和联网时不再询问。审批和工具名单设置会保留，切换回其他模式后重新生效。</p>'
  if (settingsCategory === 'search') {
    const sc = data.search || {}
    const backends = sc.searchBackends || []
    const keyRow = (b) => '<div data-search-backend="' + b.id + '">' + settingsRow('API Key',
      '<div class="row"><input type="password" name="' + b.id + 'Key" placeholder="' + (sc.keys?.[b.id] ? '已配置，留空保留' : '未配置') + '" style="flex:1">' +
      (sc.keys?.[b.id] ? btn('clearsearchkey', '清除密钥', 'outline tiny danger', b.id) : '') + '</div>' +
      (searchClearKeys.includes(b.id) ? '<p class="hint">保存时将清除已存储的密钥。</p>' : '')) + '</div>'
    const bindingRow = (role, label, fallback) => {
      const current = data.researchTools?.[role]
      const sources = [['', '内置'], ...data.catalog.mcp.filter((item) => item.enabled).map((item) => [item.name, item.name])]
      if (current && !sources.some(([key]) => key === current.server)) sources.push([current.server, current.server + '（不可用）'])
      return settingsRow(label, settingsSelect(role + 'McpServer', current?.server || '', sources)) +
        '<div data-binding="' + role + '">' +
        settingsRow('工具名', '<input name="' + role + 'McpTool" value="' + esc(current?.tool || '') + '" placeholder="MCP 原始工具名">') +
        settingsRow('参数名', '<input name="' + role + 'McpArgument" value="' + esc(current?.argument || fallback) + '">') + '</div>'
    }
    return '<h3>联网搜索</h3><p class="hint">对话与深度研究共用以下工具。仅绑定可信的只读 MCP 工具，服务不可用时会提示错误。</p>' +
      bindingRow('search', '搜索工具', 'query') + bindingRow('fetch', '网页抓取', 'url') +
      btn('saveresearchtools', '保存工具选择', 'outline') +
      '<h3>内置搜索与抓取</h3><p class="hint">以下配置和测试仅用于内置工具。</p>' +
      settingsRow('搜索后端', settingsSelect('searchBackend', sc.searchBackend, backends.map((b) => [b.id, b.name]))) +
      backends.filter((b) => b.key).map(keyRow).join('') +
      '<div data-search-backend="searxng">' + settingsRow('实例地址', '<input name="searxngInstance" value="' + esc(sc.searxngInstance || '') + '" placeholder="http://127.0.0.1:8080">') + '</div>' +
      backends.filter((b) => b.hint).map((b) => '<div data-search-backend="' + b.id + '"><p class="hint">' + esc(b.hint) + '</p></div>').join('') +
      settingsRow('抓取后端', settingsSelect('fetchBackend', sc.fetchBackend, (sc.fetchBackends || []).map((b) => [b.id, b.name]))) +
      settingsRow('搜索结果附带正文', '<input type="checkbox" name="needContent" ' + (sc.needContent ? 'checked' : '') + '>', '仅 DeepSeek 后端生效，会增加用量') +
      '<details class="advanced-settings"><summary>高级设置</summary><label>web-research 模块路径</label><input name="searchModule" value="' + esc(sc.module || '') + '"></details>' +
      '<div class="row">' + btn('savesearch', '保存搜索设置', 'primary') + btn('testsearch', '测试搜索', 'outline') + btn('testfetch', '测试抓取', 'outline') + '</div>' +
      '<div id="searchTestResult" role="status"></div>'
  }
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
  if (settingsCategory === 'extensions') return '<h3>扩展</h3>' +
    data.extensions.map((e) => '<div class="provider-row"><div class="grow"><b>' + esc(e.id) + '</b><small>' + esc(e.error || (e.builtin ? '内置 · 不可停用' : e.kind)) + '</small></div>' + (e.builtin || e.error ? '' : btn('extensiontoggle', e.enabled === false ? '启用' : '停用', 'outline tiny', e.id)) + '</div>').join('') +
    '<p class="hint">Skills、MCP 和 Workflows 从左栏独立目录管理。联网搜索与网页抓取已内置，在「联网搜索」中配置。</p>'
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
  return '<div class="about"><img src="/brand/wyrm.svg" width="64" height="64"><h2>Wyrm</h2><p>v' + esc(data.version || '') + '</p><p>独立 Agent 工作台 · Node.js · SQLite · HTTP/SSE</p><p>Fork 自 Pi v1.12.0，保留 MIT 许可与上游署名。</p><p class="hint">诊断信息：' + esc(data.home) + '</p></div>'
}
function searchFormDraft() {
  const form = Object.fromEntries(new FormData(modal.querySelector('form')))
  return {
    searchBackend: form.searchBackend,
    fetchBackend: form.fetchBackend,
    module: form.searchModule,
    needContent: form.needContent === 'on',
    searxngInstance: form.searxngInstance,
    tavilyKey: form.tavilyKey,
    braveKey: form.braveKey,
    exaKey: form.exaKey,
    clearKeys: [...searchClearKeys],
  }
}
function providerModelRows() {
  const toolbar = '<div class="row model-list-tools"><input id="providerModelSearch" placeholder="搜索模型 ID 或名称" value="' + esc(providerModelQuery) + '"><small>' + providerDraftModels.length + ' 个模型</small></div>'
  if (!providerDraftModels.length) return '<p class="hint">获取模型列表，或在下方添加模型 ID。</p>'
  return toolbar + '<div id="providerModelList" class="model-picker-list">' + providerModelList() + '</div>' + '<div id="providerModelEditor">' + providerModelEditor() + '</div>'
}
function providerModelList() {
  const q = providerModelQuery.trim().toLowerCase()
  const list = providerDraftModels.filter((m) => !q || m.id.toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q))
  const rows = list.map((m) => '<div class="model-picker-row"><span class="grow"><b>' + esc(m.id) + '</b>' + (m.name && m.name !== m.id ? '<small>' + esc(m.name) + '</small>' : '') + '<small>' + esc([m.reasoning ? '推理' : '', m.contextWindow ? m.contextWindow + ' ctx' : '', m.maxTokens ? m.maxTokens + ' out' : ''].filter(Boolean).join(' · ')) + '</small></span>' +
    btn('editmodel', '详情', 'outline tiny', m.id) + btn('removemodel', '移除', 'outline tiny danger', m.id) + '</div>').join('')
  return rows || '<p class="hint">没有匹配的模型</p>'
}
function providerModelEditor() {
  const m = providerDraftModels.find((x) => x.id === providerEditingModel)
  if (!m) return ''
  const input = Array.isArray(m.input) ? m.input : ['text']
  return '<div class="model-editor"><h4>模型详情 · ' + esc(m.id) + '</h4>' +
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
applyAppearance()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppearance)
