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
let settingsRenderedCategory = ''
const settingsScrollPositions = {}
const searchProviderDrafts = { search: {}, fetch: {} }
let searchClearDraft = { search: false, fetch: false }
const providerDraftCache = new Map()
let providerDraftContextKey = ''
const envDraftCache = new Map()
let pendingProviderSaveKey = ''
let pendingEnvSaveKey = ''
let resumeProviderKey = ''
let resumeEnvKey = ''
let settingsSaveState = { page: '', state: 'idle', message: '' }
let settingsFeedbackObserver = null
let projectPolicyState = { key: '', data: null, loading: false, error: '', seq: 0, busy: false }
let projectPolicyFocus = ''
let projectMemoryController = null
let projectMemorySnapshot = null
function settingsFields(root = modal.querySelector('.settings-shell')) {
  const draft = {}
  if (!root) return draft
  for (const el of root.querySelectorAll('[name]')) {
    if (!el.name) continue
    draft[el.name] = el.type === 'checkbox' ? el.checked : el.value
  }
  return draft
}
function hasSettingsDraft(category) {
  if (settingsDraft[category]) return true
  if (category === 'search') return !!(searchClearDraft.search || searchClearDraft.fetch)
  if (category === 'media') return !!(mediaPresetDraft && mediaPresetDraft.__fields)
  if (category === 'models') return [...providerDraftCache.values()].some((entry) => entry.dirty)
  if (category === 'environments') return [...envDraftCache.values()].some((entry) => entry.dirty)
  return false
}
function updateSettingsSaveHint() {
  const hint = modal.querySelector('#settingsSaveHint')
  if (!hint || !settingsRenderedCategory) return
  const page = settingsRenderedCategory
  const dirty = hasSettingsDraft(page)
  const state = settingsSaveState.page === page ? settingsSaveState.state : 'idle'
  let text = '本页已保存'
  if (state === 'saving') text = '正在保存…'
  else if (state === 'error') text = '保存失败'
  else if (dirty) text = '有未保存更改'
  else if (state === 'saved' && settingsSaveState.message) text = '本页已保存 · ' + settingsSaveState.message
  hint.textContent = text
  hint.dataset.dirty = dirty ? 'true' : 'false'
  hint.dataset.state = state
  hint.title = state === 'error' ? settingsSaveState.message : ''
}
function clearSettingsFeedback() {
  const el = modal.querySelector('#problem')
  if (!el) return
  el.textContent = ''
  el.style.display = 'none'
  delete el.dataset.tone
  delete el.dataset.toneText
}
function showSettingsFeedback(message, tone = 'info') {
  const el = modal.querySelector('#problem')
  if (!el) return
  const text = String(message || '')
  el.textContent = text
  el.dataset.tone = tone
  el.dataset.toneText = text
  el.style.display = 'block'
}
function setSettingsSaveState(state, page = settingsRenderedCategory || settingsCategory, message = '') {
  settingsSaveState = { page: page || '', state, message: String(message || '') }
  if (state === 'error') showSettingsFeedback(message ? '保存失败：' + message : '保存失败', 'error')
  else if (state === 'saved' || state === 'saving') clearSettingsFeedback()
  updateSettingsSaveHint()
}
function clearStaleSuccessFeedback() {
  const el = modal.querySelector('#problem')
  if (!el) return
  const text = (el.textContent || '').trim()
  if (!text) return
  const success = el.dataset.tone === 'success' ||
    (!/(失败|错误|无效|无法|不能)/.test(text) && /(已保存|已应用|已更新|已恢复|已复制|已删除|已启用|已停用|已卸载|已回滚|已清理|已连接|成功)/.test(text))
  if (!success) return
  el.textContent = ''
  el.style.display = 'none'
  delete el.dataset.tone
  delete el.dataset.toneText
}
function observeSettingsFeedback() {
  if (settingsFeedbackObserver) {
    settingsFeedbackObserver.disconnect()
    settingsFeedbackObserver = null
  }
  const el = modal.querySelector('#problem')
  if (!el) return
  const classify = () => {
    const text = (el.textContent || '').trim()
    if (!text) {
      delete el.dataset.tone
      delete el.dataset.toneText
      return
    }
    if (el.dataset.toneText === text) return
    delete el.dataset.toneText
    if (/(失败|错误|无效|无法|不能|请先|请填写|请选择|不存在|超时|拒绝|异常|冲突|未找到|未授权|不可|没有|缺少)/.test(text)) el.dataset.tone = 'error'
    else if (/(已保存|已应用|已更新|已恢复|已复制|已删除|已启用|已停用|已卸载|已回滚|已清理|已连接|连接正常|连接可用|成功|可用|已请求|已向远端)/.test(text)) el.dataset.tone = 'success'
    else el.dataset.tone = 'info'
  }
  settingsFeedbackObserver = new MutationObserver(classify)
  settingsFeedbackObserver.observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['style'] })
  classify()
}
function captureSettingsForm() {
  clearStaleSuccessFeedback()
  const shell = modal.querySelector('.settings-shell')
  if (!shell || !settingsRenderedCategory) return
  const category = settingsRenderedCategory
  if (settingsEditingProvider) return captureProviderDraft()
  if (category === 'environments' && envEditing) return captureEnvDraft()
  if (category === 'media' && mediaPresetDraft) return captureMediaPresetDraft()
  const draft = settingsFields(shell)
  if (category === 'search') {
    captureSearchFields('search', searchSel.search)
    captureSearchFields('fetch', searchSel.fetch)
  }
  if (JSON.stringify(draft) === settingsInitial) delete settingsDraft[category]
  else settingsDraft[category] = draft
  updateSettingsSaveHint()
}
function scrubSensitiveDrafts() {
  if (settingsDraft.search) {
    for (const field of Object.keys(settingsDraft.search)) if (field.endsWith('Key')) delete settingsDraft.search[field]
  }
  for (const kind of ['search', 'fetch']) {
    for (const draft of Object.values(searchProviderDrafts[kind])) {
      for (const field of Object.keys(draft)) if (field.endsWith('Key')) delete draft[field]
    }
  }
  for (const entry of providerDraftCache.values()) if (entry.fields) delete entry.fields.providerKey
}
function rememberSettingsOnClose() {
  if (projectMemoryController) {
    const snap = projectMemoryController.state()
    projectMemorySnapshot = snap && (snap.editing || snap.preview) ? snap : null
    projectMemoryController.destroy()
    projectMemoryController = null
  }
  captureSettingsForm()
  scrubSensitiveDrafts()
  searchKeyClear = { search: false, fetch: false }
  searchClearDraft = { search: false, fetch: false }
  searchClearKeys = []
}
function restoreSettingsForm() {
  const category = settingsRenderedCategory || settingsCategory
  if (category === 'search') return restoreSearchDraft()
  const draft = settingsDraft[category]
  const form = modal.querySelector('.settings-shell')
  if (!draft || !form) return
  for (const el of form.querySelectorAll('[name]')) {
    if (!(el.name in draft)) continue
    if (el.type === 'checkbox') el.checked = !!draft[el.name]
    else el.value = draft[el.name]
  }
}
const settingsCategories = [
  ['general', '常规', 'settings-2'], ['appearance', '外观', 'palette'], ['models', '模型与供应商', 'cpu'],
  ['media', '媒体预设', 'image'], ['agent', 'Agent 预设', 'bot'], ['permissions', '权限与安全', 'shield-check'], ['search', '联网搜索', 'globe'],
  ['workspace', '工作区与 Git', 'folder-git'], ['project', '项目规则', 'file-text'], ['environments', '运行环境', 'server'],
  ['notifications', '通知', 'bell'], ['hooks', 'Hooks', 'webhook'],
  ['extensions', '插件管理', 'blocks'], ['tasks', '异步任务', 'list-todo'],
  ['data', '数据管理', 'hard-drive'], ['about', '关于 Wyrm', 'info'],
]
function settingsRow(label, control, hint = '') {
  return '<div class="setting-row"><div class="setting-label"><span>' + esc(label) + '</span>' + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div><div class="setting-control">' + control + '</div></div>'
}
function settingsSelect(name, value, options, autosave = '') {
  return '<select name="' + name + '"' + (autosave ? ' data-autosave="1" data-prev="' + esc(String(value)) + '"' : '') + '>' + options.map(([v, t]) => '<option value="' + esc(v) + '"' + (String(v) === String(value) ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select>'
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
  // 用户没有显式偏好时不写内联变量，让 style.css / 主题默认值生效。
  const setVar = (name, value) => {
    if (value === undefined || value === null || value === '') root.style.removeProperty(name)
    else root.style.setProperty(name, value)
  }
  const accent = typeof a.accent === 'string' ? a.accent.trim() : ''
  const scale = a.scale !== undefined && a.scale !== null && a.scale !== '' ? String(a.scale) : ''
  const contentWidth = Number.parseInt(a.contentWidth, 10)
  const codeSize = typeof a.codeSize === 'string' ? a.codeSize.trim() : ''
  setVar('--accent', accent)
  setVar('--ui-scale', scale)
  setVar('--content-width', Number.isFinite(contentWidth) ? contentWidth + 'px' : '')
  setVar('--code-size', codeSize)
}
function appearanceDefaults() {
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const accent = cs.getPropertyValue('--accent').trim()
  const width = Number.parseInt(cs.getPropertyValue('--content-width'), 10)
  const codeSize = cs.getPropertyValue('--code-size').trim()
  const scale = Number.parseFloat(cs.getPropertyValue('--ui-scale'))
  return {
    accent: /^#[0-9a-f]{3,8}$/i.test(accent) ? accent : (root.dataset.theme === 'dark' ? '#B6A6FF' : '#6046C9'),
    contentWidth: Number.isFinite(width) ? width : 800,
    codeSize: codeSize || '13px',
    scale: Number.isFinite(scale) ? scale : 1,
  }
}
function openSettingsPanel(category = 'general') {
  if (category === 'rules' || category === 'project-rules') category = 'project'
  settingsCategory = category
  settingsEditingProvider = null
  providerEditingModel = null
  providerModelEditorDirty = false
  envEditing = null
  resumeProviderKey = ''
  resumeEnvKey = ''
  settingsSaveState = { page: category, state: 'idle', message: '' }
  if (modal && !modal.dataset.settingsScrub) {
    modal.dataset.settingsScrub = '1'
    modal.addEventListener('close', scrubSensitiveDrafts)
  }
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
  if (projectMemoryController) {
    projectMemorySnapshot = projectMemoryController.state()
    projectMemoryController.destroy()
    projectMemoryController = null
  }
  const previousShell = modal.querySelector('.settings-shell')
  if (previousShell && settingsRenderedCategory) {
    const body = previousShell.querySelector('.settings-body')
    if (body) settingsScrollPositions[settingsRenderedCategory] = body.scrollTop
  }
  // 保存成功后清理已落库的编辑草稿；保存失败时编辑态仍在，不会误清。
  if (pendingProviderSaveKey && !settingsEditingProvider) {
    providerDraftCache.delete(pendingProviderSaveKey)
    if (providerDraftContextKey === pendingProviderSaveKey) providerDraftContextKey = ''
    pendingProviderSaveKey = ''
  }
  if (pendingEnvSaveKey && !envEditing) {
    envDraftCache.delete(pendingEnvSaveKey)
    pendingEnvSaveKey = ''
  }
  // 切页后回到模型/运行环境页时恢复正在编辑的子表单，而不是退回列表丢失现场。
  if (settingsCategory === 'models' && settingsEditingProvider === null && resumeProviderKey && providerDraftCache.has(resumeProviderKey)) {
    settingsEditingProvider = resumeProviderKey
    providerDraftContextKey = ''
  }
  if (settingsCategory === 'environments' && envEditing === null && resumeEnvKey && envDraftCache.has(resumeEnvKey)) {
    envEditing = structuredClone(envDraftCache.get(resumeEnvKey).data)
  }
  // 运行环境编辑草稿在切页后重新进入时恢复；取消/保存成功由对应动作清理。
  if (settingsCategory === 'environments' && envEditing) {
    const envKey = envEditing.id || '__new__'
    const cached = envDraftCache.get(envKey)
    if (cached) envEditing = structuredClone(cached.data)
  }
  const nav = settingsCategories.map(([key, label, ic]) => btn('settingsnav', icon(ic) + '<span>' + esc(label) + (hasSettingsDraft(key) ? '<span class="settings-draft-dot" aria-label="有未保存草稿"></span>' : '') + '</span>', key === settingsCategory ? 'active' : '', key)).join('')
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
        ? '<footer class="settings-footer"><span class="settings-save-hint" id="settingsSaveHint" role="status"></span><button class="primary" data-a="savesettings">保存本页</button></footer>'
        : '') +
    '</section></form>'
  settingsRenderedCategory = settingsCategory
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
  if (settingsEditingProvider) {
    restoreProviderFormDraft()
    restoreProviderEditorDraft()
  } else if (!envEditing) restoreSettingsForm()
  updateSettingsSaveHint()
  observeSettingsFeedback()
  if (settingsCategory === 'project') {
    const owner = projectPolicyOwner()
    const key = owner.key
    if (!projectPolicyRequest(owner)) {
      if (projectPolicyState.key !== key) projectPolicyState = { key, data: null, loading: false, error: '', seq: projectPolicyState.seq + 1, busy: false }
    } else if (projectPolicyState.key !== key) {
      queueMicrotask(() => {
        if (isProjectPolicyPage() && projectPolicyOwner().key === key) void loadProjectPolicy()
      })
    }
    if (projectPolicyFocus) {
      const selector = projectPolicyFocus === 'refresh' ? '[data-a="projectpolicyrefresh"]' : '[data-a="projectpolicytoggle"]'
      const target = modal.querySelector(selector)
      if (target && !target.disabled) {
        projectPolicyFocus = ''
        target.focus({ preventScroll: true })
      }
    }
    mountProjectMemorySection()
  }
  const body = modal.querySelector('.settings-body')
  if (body) body.scrollTop = settingsScrollPositions[settingsCategory] || 0
  const modeControl = modal.querySelector('select[name="mode"]')
  if (modeControl && settingsCategory === 'permissions') {
    modeControl.onchange = () => { modal.querySelector('.approval-options').hidden = modeControl.value === 'full' }
    modeControl.onchange()
  }
  if (settingsCategory === 'search') {
    for (const kind of ['search', 'fetch']) {
      const sel = modal.querySelector('[name="' + kind + 'Provider"]')
      if (sel) sel.onchange = () => {
        const previous = searchSel[kind]
        if (previous && previous !== sel.value) captureSearchFields(kind, previous)
        searchSel[kind] = sel.value
        const box = modal.querySelector('#' + kind + 'Fields')
        if (box) {
          box.innerHTML = searchFieldsHtml(kind)
          const saved = searchProviderDrafts[kind]?.[sel.value]
          if (saved) applySearchFields(kind, saved)
          localIcons(box)
        }
        captureSettingsForm()
      }
    }
  }
  draw()
  if (settingsCategory === 'environments' && envEditing && !envEditing.id) {
    const typeControl = modal.querySelector('select[name="envType"]')
    if (typeControl) typeControl.onchange = () => {
      // 切换类型前保留已填字段，避免重绘丢草稿。
      captureEnvDraft()
      envEditing.type = typeControl.value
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
function projectPolicyOwner() {
  const isDraft = typeof draft !== 'undefined' && !!draft
  if (isDraft) {
    const cwd = typeof draft.cwd === 'string' ? draft.cwd : ''
    const environmentId = draft.environment || 'local'
    return { id: '', draft: true, cwd, environmentId, key: cwd ? 'draft:' + environmentId + ':' + cwd : 'no-session' }
  }
  const sessionId = typeof id !== 'undefined' && id && id !== 'draft' ? String(id) : ''
  return { id: sessionId, draft: false, cwd: '', environmentId: '', key: sessionId || 'no-session' }
}
function projectPolicyRequest(owner) {
  if (owner.id) return { params: { id: owner.id }, sessionId: owner.id }
  if (owner.cwd) return { params: { cwd: owner.cwd, environmentId: owner.environmentId }, sessionId: null }
  return null
}
function publishProjectPolicy(policy, owner) {
  if (!policy || !owner?.id || typeof window === 'undefined' || typeof CustomEvent !== 'function') return
  try {
    window.dispatchEvent(new CustomEvent('wyrm:project-policy', { detail: {
      sessionId: owner.id,
      root: policy.root || '',
      environmentId: policy.environmentId || '',
      enabled: policy.enabled === true,
      supported: policy.supported !== false,
      reason: policy.reason || '',
    } }))
  } catch {}
}
function isProjectPolicyPage() {
  return !!(typeof modal !== 'undefined' && modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'project')
}
function projectPolicySourcesMap(sources) {
  if (!sources) return {}
  if (Array.isArray(sources)) {
    const map = {}
    for (const item of sources) {
      if (item && typeof item === 'object') {
        const key = item.field || item.key || item.name
        if (key) map[key] = item
      }
    }
    return map
  }
  return typeof sources === 'object' ? sources : {}
}
function projectPolicySourceText(source) {
  if (!source) return ''
  const labels = { project: '项目设置', 'project-local': '项目本地设置', session: '会话偏好', global: '全局设置（所有项目）', default: '默认值', unknown: '项目设置' }
  if (typeof source === 'string') return labels[source] || source
  if (typeof source === 'object') {
    const parts = []
    if (source.kind) parts.push(labels[source.kind] || String(source.kind))
    if (source.path) parts.push(String(source.path))
    if (!source.path && source.source) parts.push(labels[source.source] || String(source.source))
    if (!parts.length && source.field) parts.push(String(source.field))
    return parts.join(' · ')
  }
  return String(source)
}
function projectPolicyFileKind(kind) {
  const key = String(kind || '').toLowerCase()
  return ({ settings: '配置', rule: '规则', plugin: '插件指令', 'global-rule': '用户级规则' })[key] || (kind ? String(kind) : '规则')
}
function projectPolicyFileStatus(status) {
  const key = String(status || '').toLowerCase()
  if (['loaded', 'ok', 'read', 'used', 'included'].includes(key)) return { text: '已加载', tone: 'ok' }
  if (['duplicate'].includes(key)) return { text: '已去重', tone: 'gray' }
  if (['empty', 'skipped', 'ignored', 'missing', 'not-found', 'absent'].includes(key)) return { text: key === 'empty' ? '空文件' : key === 'missing' || key === 'not-found' || key === 'absent' ? '未找到' : '已跳过', tone: 'gray' }
  if (key === 'truncated') return { text: '已截断', tone: 'gray' }
  if (['blocked', 'rejected', 'error', 'failed', 'too-large', 'invalid'].includes(key)) return { text: key === 'too-large' ? '超出预算' : key === 'blocked' || key === 'rejected' ? '未读取' : key === 'invalid' ? '无效' : '失败', tone: 'error' }
  return { text: status ? String(status) : '未读取', tone: 'gray' }
}
function projectPolicyValueRows(policy) {
  const values = policy?.values && typeof policy.values === 'object' ? policy.values : {}
  const context = values.context && typeof values.context === 'object' ? values.context : {}
  const sources = projectPolicySourcesMap(policy?.sources)
  const sourceFor = (...keys) => {
    for (const key of keys) if (sources[key]) return projectPolicySourceText(sources[key])
    return ''
  }
  const outputStyle = values.outputStyle !== undefined ? values.outputStyle : values['outputStyle']
  const defaultThinking = values.defaultThinking !== undefined ? values.defaultThinking : values['defaultThinking']
  const maxChars = values.maxInstructionChars !== undefined
    ? values.maxInstructionChars
    : context.maxInstructionChars !== undefined
      ? context.maxInstructionChars
      : values['context.maxInstructionChars']
  return [
    { label: '输出风格', value: outputStyle == null || outputStyle === '' ? '默认（未设置）' : String(outputStyle), source: sourceFor('outputStyle') || '默认/全局设置' },
    { label: '默认推理力度', value: defaultThinking == null || defaultThinking === '' ? '跟随模型' : String(defaultThinking), source: sourceFor('defaultThinking') || '默认/全局设置' },
    { label: '规则预算上限', value: maxChars == null || maxChars === '' ? '16384 字符（默认）' : String(maxChars) + ' 字符', source: sourceFor('context.maxInstructionChars', 'maxInstructionChars') || '默认预算' },
  ]
}
function projectPolicyNotice(kind, title, text) {
  const glyph = kind === 'ok' ? 'circle-check' : kind === 'error' ? 'triangle-alert' : 'shield-check'
  return '<div class="project-policy-notice is-' + esc(kind) + '">' + icon(glyph) + '<div><b>' + esc(title) + '</b><p>' + esc(text) + '</p></div></div>'
}
function projectPolicyScopeHtml() {
  return '<div class="project-policy-scope"><b>授权范围与边界</b><ul>' +
    '<li>仅对当前会话所属环境与真实项目根生效；切换项目、环境或工作树后分别授权，不回落宿主机，不跨项目读取。</li>' +
    '<li>仅读取项目规则文件与白名单配置（输出风格、默认推理力度、规则预算）；规则会作为项目指令随下一轮模型请求发送，不提升系统或工具权限。</li>' +
    '<li>修改在下一轮生效，不改变正在运行的快照；停用后下一轮不再发送项目指令，既有历史不修改。</li>' +
    '<li>项目记忆同为人工审阅数据，仅当前环境与项目根生效；未授权、停用或删除后不注入，不自动提取、不写项目仓库。</li>' +
    '<li>规则与记忆原文不回显在上下文用量快照；仅显示文件路径、状态、字符数与预算。</li>' +
    '</ul></div>'
}
function projectMemoryActions(owner) {
  const request = projectPolicyRequest(owner)
  if (!request) return null
  const base = request.params
  const sessionId = request.sessionId
  return {
    list: async () => {
      const result = await api('project_memory_list', base, sessionId)
      const budget = result?.budget && typeof result.budget === 'object' ? result.budget : {}
      const memoryUsed = Math.max(0, Number(budget.memoryUsed) || 0)
      const remaining = Math.max(0, Number(budget.remaining) || 0)
      return { ...result, budget: { used: memoryUsed, max: memoryUsed + remaining } }
    },
    save: async (payload) => {
      const { memoryId, title, content, enabled } = payload || {}
      return api('project_memory_save', {
        ...base,
        ...(memoryId ? { memoryId } : {}),
        title,
        content,
        enabled: enabled === true,
      }, sessionId)
    },
    setEnabled: async (payload) => api('project_memory_set_enabled', {
      ...base, memoryId: payload?.memoryId, enabled: payload?.enabled === true,
    }, sessionId),
    remove: async (payload) => api('project_memory_delete', {
      ...base, memoryId: payload?.memoryId,
    }, sessionId),
  }
}
function mountProjectMemorySection() {
  const mount = modal.querySelector('#projectMemoryMount')
  if (!mount) return
  if (projectMemoryController) {
    projectMemorySnapshot = projectMemoryController.state()
    projectMemoryController.destroy()
    projectMemoryController = null
  }
  if (!window.ContextUI || typeof window.ContextUI.mountMemory !== 'function') {
    mount.innerHTML = '<p class="hint">项目记忆组件未加载。</p>'
    return
  }
  const owner = projectPolicyOwner()
  const policy = projectPolicyState.data || {}
  const supported = policy.supported !== false && !!projectPolicyRequest(owner)
  const reason = policy.reason || (supported ? '' : '当前环境或项目根暂不支持项目记忆。')
  const actions = supported ? projectMemoryActions(owner) : null
  const ownerKey = owner.key
  const initial = projectMemorySnapshot && projectMemorySnapshot.ownerKey === ownerKey
    ? { ...projectMemorySnapshot, supported, projectEnabled: policy.enabled === true, root: policy.root || '', reason }
    : null
  const controller = window.ContextUI.mountMemory(mount, {
    owner: { sessionId: owner.id || '', cwd: owner.cwd || '', environmentId: owner.environmentId || '' },
    actions: actions || {
      list: async () => ({ supported: false, reason, items: [], budget: { used: 0, max: 0 }, diagnostics: [] }),
      save: async () => { throw Error(reason || '项目记忆暂不可用') },
      setEnabled: async () => { throw Error(reason || '项目记忆暂不可用') },
      remove: async () => { throw Error(reason || '项目记忆暂不可用') },
    },
    ownerKey,
    supported,
    projectEnabled: policy.enabled === true,
    root: policy.root || '',
    reason,
    initialState: initial,
    onChange: (message) => {
      if (message) toast(message)
      try {
        window.dispatchEvent(new CustomEvent('wyrm:project-memory', { detail: {
          sessionId: owner.id || null,
          root: policy.root || '',
          environmentId: policy.environmentId || '',
        } }))
      } catch {}
    },
  })
  projectMemoryController = controller
  if (supported && !(initial && initial.loaded)) void controller.refresh()
  else if (!supported) controller.refresh()
}
function projectRulesHtml() {
  const owner = projectPolicyOwner()
  if (!owner.id && !owner.cwd) {
    return '<div class="project-policy">' +
      projectPolicyNotice('blocked', '项目规则暂不可用', '请先选择会话后再查看和授权项目规则。草稿或未选会话不会读取、修改或授权任何项目。') +
      projectPolicyScopeHtml() + '</div>'
  }
  const key = owner.key
  if (projectPolicyState.key !== key || (projectPolicyState.loading && !projectPolicyState.data)) {
    return '<div class="project-policy"><div class="project-policy-loading">' + icon('loader-circle', 'spinning') +
      '<span>' + (projectPolicyState.loading ? '正在读取项目规则与有效配置…' : '准备读取项目规则…') + '</span></div></div>'
  }
  if (projectPolicyState.error && !projectPolicyState.data) {
    const refresh = '<button type="button" class="btn outline tiny" data-a="projectpolicyrefresh" title="重试读取项目规则" aria-label="重试读取项目规则">' + icon('refresh-cw') + '重试</button>'
    return '<div class="project-policy">' +
      projectPolicyNotice('error', '读取项目规则失败', projectPolicyState.error) +
      '<div class="project-policy-actions">' + refresh + '</div>' + projectPolicyScopeHtml() + '</div>'
  }
  const policy = projectPolicyState.data
  if (!policy) {
    return '<div class="project-policy"><div class="project-policy-loading">' + icon('loader-circle', 'spinning') + '<span>正在读取项目规则与有效配置…</span></div></div>'
  }
  const supported = policy.supported !== false
  const enabled = policy.enabled === true
  const loading = projectPolicyState.loading || projectPolicyState.busy
  const envId = policy.environmentId || ''
  const envLabel = envId ? (typeof envName === 'function' ? envName(envId) : envId) : '当前环境'
  const root = policy.root ? String(policy.root) : ''
  const reason = policy.reason ? String(policy.reason) : ''
  const refresh = '<button type="button" class="btn outline tiny" data-a="projectpolicyrefresh" title="刷新项目规则" aria-label="刷新项目规则"' +
    (loading ? ' disabled' : '') + '>' + icon('refresh-cw') + (projectPolicyState.loading ? '刷新中…' : '刷新') + '</button>'
  const toggle = supported
    ? '<button type="button" class="btn ' + (enabled ? 'outline' : 'primary') + '" data-a="projectpolicytoggle" title="' +
      (enabled ? '停用项目规则' : '启用项目规则') + '" aria-label="' + (enabled ? '停用项目规则' : '启用项目规则') + '"' +
      (loading ? ' disabled' : '') + '>' + icon(enabled ? 'shield-off' : 'shield-check') +
      (projectPolicyState.busy ? '处理中…' : enabled ? '停用项目规则' : '启用项目规则') + '</button>'
    : ''
  const status = !supported
    ? '<span class="tag gray">暂不可用</span>'
    : enabled ? '<span class="tag ok">已启用</span>' : '<span class="tag gray">未启用</span>'
  const statusNote = !supported ? '' : enabled ? '下一轮模型请求生效' : '未授权，不读取规则文件'
  const memoryMount = '<div id="projectMemoryMount" data-project-memory-mount></div>'
  const head = '<div class="project-policy-head"><div class="grow"><div class="project-policy-title"><b>当前项目</b>' + status +
    (statusNote ? '<span class="project-policy-inline-note">' + esc(statusNote) + '</span>' : '') + '</div>' +
    '<small class="project-policy-meta">' + (root ? '<code>' + esc(root) + '</code>' : '未检测到项目根') +
    ' · ' + esc(envLabel) + '</small></div><div class="project-policy-head-actions">' + toggle + refresh + '</div></div>'
  const errorBanner = projectPolicyState.error ? projectPolicyNotice('error', '刷新失败', projectPolicyState.error) : ''
  if (!supported) {
    return '<div class="project-policy">' + head + errorBanner +
      projectPolicyNotice('blocked', '项目规则暂不可用', reason || '当前环境或项目根暂不支持项目规则。') +
      memoryMount + projectPolicyScopeHtml() + '</div>'
  }
  if (!enabled) {
    return '<div class="project-policy">' + head + errorBanner +
      projectPolicyNotice('blocked', '尚未授权读取项目规则', reason || '启用前不会读取规则文件或向模型发送项目指令；可先管理项目记忆。') +
      memoryMount + projectPolicyScopeHtml() + '</div>'
  }
  const valueRows = projectPolicyValueRows(policy)
  const configTable = '<section class="project-policy-section"><h4>生效配置</h4><div class="project-policy-table">' +
    valueRows.map((row) => '<div class="project-policy-row"><span class="project-policy-key">' + esc(row.label) + '</span>' +
      '<span class="project-policy-val">' + esc(row.value) + '</span><small class="project-policy-src" title="' + esc(row.source) + '">' + esc(row.source) + '</small></div>').join('') +
    '</div></section>'
  const files = Array.isArray(policy.files) ? policy.files : []
  const fileRows = files.map((file) => {
    const statusInfo = projectPolicyFileStatus(file?.status)
    const path = String(file?.path || '')
    const kind = String(file?.kind || '')
    const chars = Number(file?.chars) || 0
    return '<div class="project-policy-file"><span class="tag gray">' + esc(projectPolicyFileKind(kind)) + '</span>' +
      '<code class="grow" title="' + esc(path) + '">' + esc(path) + '</code>' +
      '<span class="tag ' + statusInfo.tone + '">' + esc(statusInfo.text) + '</span>' +
      '<small>' + chars + ' 字符</small></div>'
  }).join('')
  const filesSection = '<section class="project-policy-section"><h4>读取文件与来源</h4>' +
    (files.length ? '<div class="project-policy-files">' + fileRows + '</div>' : '<p class="hint">未发现可读取的项目规则文件。</p>') + '</section>'
  const budget = policy.budget && typeof policy.budget === 'object' ? policy.budget : {}
  const used = Math.max(0, Number(budget.used) || 0)
  const max = Math.max(0, Number(budget.max) || 0)
  const budgetSection = '<section class="project-policy-section"><h4>规则预算</h4>' +
    (max > 0
      ? '<div class="project-policy-budget"><progress class="project-policy-budget-bar" max="' + max + '" value="' + Math.min(used, max) + '" aria-label="项目规则预算"></progress>' +
        '<span>' + used + ' / ' + max + ' 字符</span></div>' +
        (used > max ? '<p class="hint">规则内容超出预算，超出部分不会被发送；可减少规则文件或提高预算上限。</p>' : '')
      : '<p class="hint">未提供预算信息。</p>') + '</section>'
  const diagnostics = Array.isArray(policy.diagnostics) ? policy.diagnostics : []
  const diagSection = '<section class="project-policy-section"><h4>诊断</h4>' +
    (diagnostics.length
      ? '<ul class="project-policy-diagnostics">' + diagnostics.map((item) => {
          const message = typeof item === 'string' ? item : String(item?.message || '')
          const path = typeof item === 'object' && item?.path ? String(item.path) : ''
          return '<li>' + (path ? '<code>' + esc(path) + '</code> ' : '') + esc(message) + '</li>'
        }).join('') + '</ul>'
      : '<p class="hint">无诊断。</p>') + '</section>'
  return '<div class="project-policy">' + head + errorBanner +
    configTable + filesSection + budgetSection + diagSection + memoryMount + projectPolicyScopeHtml() + '</div>'
}
async function loadProjectPolicy({ force = false } = {}) {
  const owner = projectPolicyOwner()
  const request = projectPolicyRequest(owner)
  const key = owner.key
  if (!request) {
    projectPolicyState = { key, data: null, loading: false, error: '', seq: projectPolicyState.seq + 1, busy: false }
    if (isProjectPolicyPage()) renderSettingsPanel()
    return
  }
  if (!force && projectPolicyState.key === key && (projectPolicyState.loading || projectPolicyState.data)) return
  const seq = projectPolicyState.seq + 1
  const sameKey = projectPolicyState.key === key
  projectPolicyState = { key, data: sameKey ? projectPolicyState.data : null, loading: true, error: '', seq, busy: false }
  if (isProjectPolicyPage()) renderSettingsPanel()
  try {
    const result = await api('project_policy_get', request.params, request.sessionId)
    if (seq !== projectPolicyState.seq) return
    projectPolicyState = { key, data: result || null, loading: false, error: '', seq, busy: false }
    publishProjectPolicy(result, owner)
    if (isProjectPolicyPage() && projectPolicyOwner().key === key) renderSettingsPanel()
  } catch (error) {
    if (seq !== projectPolicyState.seq) return
    const message = error?.message || String(error)
    projectPolicyState = { key, data: projectPolicyState.key === key ? projectPolicyState.data || null : null, loading: false, error: message, seq, busy: false }
    if (isProjectPolicyPage() && projectPolicyOwner().key === key) renderSettingsPanel()
  }
}
async function toggleProjectPolicy() {
  const owner = projectPolicyOwner()
  const request = projectPolicyRequest(owner)
  const policy = projectPolicyState.data
  if (!request || !policy || policy.supported === false || projectPolicyState.busy || projectPolicyState.loading) return
  const enabling = policy.enabled !== true
  const message = enabling
    ? '启用项目规则？\n\n启用后，Wyrm 仅读取当前项目根下的规则文件与白名单配置，并将其作为项目指令随下一轮模型请求发送。规则不会提升系统或工具权限；仅对当前环境与项目根生效；修改在下一轮生效；停用后下一轮不再发送。\n\n确认启用？'
    : '停用项目规则？\n\n停用后下一轮不再发送该项目规则；既有历史不会被修改。确认停用？'
  if (!confirm(message)) return
  const key = owner.key
  const seq = projectPolicyState.seq + 1
  projectPolicyState = { ...projectPolicyState, loading: false, error: '', seq, busy: true }
  projectPolicyFocus = 'toggle'
  if (isProjectPolicyPage()) renderSettingsPanel()
  try {
    const result = await api('project_policy_set', { ...request.params, root: policy.root || '', enabled: enabling }, request.sessionId)
    if (seq !== projectPolicyState.seq || !isProjectPolicyPage() || projectPolicyOwner().key !== key) return
    if (result && typeof result === 'object' && (Object.hasOwn(result, 'enabled') || Object.hasOwn(result, 'supported'))) {
      projectPolicyState = { key, data: result, loading: false, error: '', seq, busy: false }
      publishProjectPolicy(result, owner)
      if (isProjectPolicyPage()) renderSettingsPanel()
    } else {
      projectPolicyState = { ...projectPolicyState, busy: false }
      await loadProjectPolicy({ force: true })
    }
    toast(enabling ? '已启用项目规则' : '已停用项目规则')
  } catch (error) {
    if (seq !== projectPolicyState.seq || !isProjectPolicyPage() || projectPolicyOwner().key !== key) return
    projectPolicyState = { ...projectPolicyState, busy: false, error: error?.message || String(error) }
    if (isProjectPolicyPage()) renderSettingsPanel()
    toast('项目规则操作失败：' + (error?.message || String(error)))
  }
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
    const d = appearanceDefaults()
    return '<h3>外观</h3>' +
      settingsRow('主题', settingsSelect('theme', a.theme || 'system', [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']])) +
      settingsRow('强调色', '<input type="color" name="accent" value="' + (a.accent || d.accent) + '">') +
      settingsRow('界面缩放', '<input type="range" name="scale" min="0.85" max="1.2" step="0.05" value="' + (a.scale || d.scale) + '">') +
      settingsRow('对话内容宽度', '<input type="range" name="contentWidth" min="640" max="1100" step="20" value="' + (Number.parseInt(a.contentWidth, 10) || d.contentWidth) + '">') +
      settingsRow('代码字号', settingsSelect('codeSize', a.codeSize || d.codeSize, [['11px', '更小'], ['12px', '小'], ['13px', '标准'], ['14px', '大']])) +
      settingsRow('动画效果', '<input type="checkbox" name="animations" ' + (a.animations !== false ? 'checked' : '') + '>') +
      '<p class="hint">主题、强调色、缩放和代码字号在点击“保存本页”后立即应用；未保存前仅保留草稿。</p>'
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
  if (settingsCategory === 'project') return projectRulesHtml()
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
      (trashed.length ? '<div class="settings-danger-zone"><span class="hint">清空回收站会永久删除其中的会话及独占附件，无法撤销。</span>' +
        btn('emptytrash', icon('trash-2') + '清空回收站', 'outline tiny danger') + '</div>' : '') +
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
      ${managementMoreButton('agentpreset', p.id, '更多预设操作')}
    </div>
  </div>`).join('')
  return `<details class="provider-block agent-defaults"><summary><span class="grow"><b>默认行为</b><small>沿用现有设置</small></span></summary>
      ${settingsRow('默认输出风格', '<input name="outputStyle" value="' + esc(st.outputStyle || '') + '" placeholder="例如：简洁、先结论后证据">')}
      ${settingsRow('子代理并发上限', '<input type="number" name="concurrency" min="0" value="' + (st.concurrency || 0) + '">', '0 表示不限制')}
      ${settingsRow('子代理最大深度', '<input type="number" name="maxDepth" min="1" max="10" value="' + (st.maxDepth || 3) + '">')}
      ${settingsRow('工作流重试', '<input type="number" name="retry" min="0" max="5" value="' + (st.retry ?? 2) + '">')}
    </details>
    <div class="agent-preset-head"><h3>预设库 <span class="tag gray">${presets.length}</span></h3><div class="row">
      ${btn('agentpresetrestore', icon('history') + '恢复内置', 'outline tiny', '', '覆盖已修改的内置预设，保留自定义预设')}
      ${btn('agentpresetnew', icon('plus') + '添加预设', 'outline tiny settings-accent-action')}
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
        btn('presettest', '测试', 'outline tiny', p.id) + btn('presetedit', '编辑', 'outline tiny', p.id) + managementMoreButton('preset', p.id, '更多预设操作') + '</div>'
    }).join('') : '<div class="empty-state"><p>尚未配置媒体服务</p></div>')
}
function captureMediaPresetDraft() {
  if (!mediaPresetDraft) return
  const form = modal.querySelector('.settings-shell')
  if (!form) return
  const fields = {}
  for (const el of form.querySelectorAll('[name]')) {
    if (!el.name) continue
    fields[el.name] = el.type === 'checkbox' ? el.checked : el.value
  }
  mediaPresetDraft.__fields = fields
}
function mediaPresetForm() {
  const p = mediaPresetDraft
  const json = (value) => JSON.stringify(value || {}, null, 2)
  const fv = (name, fallback) => p.__fields && Object.hasOwn(p.__fields, name) ? p.__fields[name] : fallback
  return '<div class="row"><h3 class="grow">' + (p.__new ? '添加媒体预设' : '编辑媒体预设') + '</h3>' + btn('presetcancel', '返回', 'outline tiny') + '</div>' +
    '<div class="grid2"><label>预设 ID<input name="presetId" value="' + esc(fv('presetId', p.id || '')) + '"' + (p.__new ? '' : ' readonly') + ' placeholder="例如 openai-image"></label>' +
    '<label>类型' + settingsSelect('presetKind', fv('presetKind', p.kind || 'image'), [['image', '图片'], ['video', '视频'], ['tts', '语音合成'], ['asr', '语音识别']]) + '</label></div>' +
    '<div class="grid2"><label>Provider<input name="presetProvider" value="' + esc(fv('presetProvider', p.provider || '')) + '" placeholder="openai / custom"></label>' +
    '<label>协议' + settingsSelect('presetProtocol', fv('presetProtocol', p.protocol || 'openai'), [['openai', 'OpenAI 兼容'], ['http-json', 'HTTP JSON']]) + '</label></div>' +
    '<label>Base URL</label><input name="presetBaseUrl" value="' + esc(fv('presetBaseUrl', p.baseUrl || '')) + '" placeholder="https://api.example.com/v1">' +
    '<div class="grid2"><label>模型<input name="presetModel" value="' + esc(fv('presetModel', p.model || '')) + '" placeholder="留空使用用途默认模型"></label>' +
    '<label>凭据引用<input name="presetCredentialRef" value="' + esc(fv('presetCredentialRef', p.credentialRef || '')) + '" placeholder="provider:wyrm 或 env:MEDIA_API_KEY"></label></div>' +
    '<details class="advanced-settings"><summary>高级设置</summary>' +
    '<label>默认参数（JSON）</label><textarea name="presetDefaults" rows="3">' + esc(fv('presetDefaults', json(p.defaults))) + '</textarea>' +
    '<label>参数 Schema（JSON，可含 required/properties/default）</label><textarea name="presetParamSchema" rows="4">' + esc(fv('presetParamSchema', json(p.paramSchema))) + '</textarea>' +
    '<label>路径（JSON）</label><textarea name="presetPaths" rows="3" placeholder="{&quot;generate&quot;:&quot;/v1/images/generations&quot;}">' + esc(fv('presetPaths', json(p.paths))) + '</textarea>' +
    '<div class="grid2"><label>超时（ms）<input type="number" name="presetTimeout" min="1" max="600000" value="' + esc(fv('presetTimeout', p.timeoutMs || 30000)) + '"></label>' +
    '<label>费用上限<input type="number" name="presetCostLimit" min="0" step="0.01" value="' + esc(fv('presetCostLimit', p.costLimit ?? '')) + '" placeholder="未知"></label></div>' +
    '<p class="hint">正式模式缺少配置时会明确失败，不会自动模拟。仅开发调试可使用 WYRM_MEDIA_MOCK=1，或在单次节点 config 中显式设置 mode: "mock"。</p></details>' +
    '<div class="row" style="justify-content:flex-end;margin-top:14px">' + btn('presetsave', '保存预设', 'primary') + '</div>'
}
// ── 运行环境设置页 ────────────────────────────────────────────────────────
// 列表 / 添加 / 编辑 / 删除（会话保留）/ 检测连接 / 重连 / 更新 Bridge / 清理缓存。
// SSH 不存密码：认证复用系统 ~/.ssh/config 与密钥文件，界面不出现凭据明文。
function envFieldsFromData(e) {
  const c = e?.config || {}
  const type = e?.type || 'ssh'
  const fields = { envName: e?.name || '', envCwd: e?.defaultCwd || '' }
  if (e && !e.id) fields.envType = type
  if (type === 'ssh') {
    fields.envHost = c.host || ''
    fields.envPort = String(c.port || 22)
    fields.envUser = c.user || ''
    fields.envIdentity = c.identityFile || ''
  } else {
    fields.envDistro = c.distro || ''
  }
  return fields
}
function captureEnvDraft() {
  if (!envEditing) return
  const form = modal.querySelector('.settings-shell')
  if (!form) return
  const fields = {}
  for (const name of ['envName', 'envType', 'envHost', 'envPort', 'envUser', 'envIdentity', 'envDistro', 'envCwd']) {
    const el = form.querySelector('[name="' + name + '"]')
    if (el) fields[name] = el.value
  }
  if (!Object.keys(fields).length) return
  if (fields.envName != null) envEditing.name = fields.envName
  if (fields.envCwd != null) envEditing.defaultCwd = fields.envCwd
  if (fields.envType) envEditing.type = fields.envType
  const config = envEditing.config ||= {}
  if (fields.envHost != null) config.host = fields.envHost
  if (fields.envPort != null) config.port = Number(fields.envPort) || fields.envPort
  if (fields.envUser != null) config.user = fields.envUser
  if (fields.envIdentity != null) config.identityFile = fields.envIdentity
  if (fields.envDistro != null) config.distro = fields.envDistro
  const key = envEditing.id || '__new__'
  const existing = envDraftCache.get(key)
  const baselineFields = existing?.baselineFields ?? envFieldsFromData(envEditing)
  envDraftCache.set(key, {
    data: structuredClone(envEditing),
    fields,
    baselineFields,
    dirty: JSON.stringify(fields) !== JSON.stringify(baselineFields),
  })
}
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
  const envKey = e.id || '__new__'
  const cached = envDraftCache.get(envKey)
  if (!cached) {
    envDraftCache.set(envKey, { data: structuredClone(e), fields: null, baselineFields: envFieldsFromData(e), dirty: false })
  } else if (isNew && e.name && (data.environments || []).some((env) => {
    const ec = env.config || {}
    const dc = cached.data.config || {}
    return env.name === cached.data.name && (ec.host || '') === (dc.host || '') && (ec.distro || '') === (dc.distro || '')
  })) {
    // 新建环境已成功落库：清掉旧草稿，避免再次“添加”时回填上一次内容。
    envDraftCache.delete(envKey)
    envDraftCache.set(envKey, { data: structuredClone(e), fields: null, baselineFields: envFieldsFromData(e), dirty: false })
  }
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
  const draft = settingsDraft.search
  searchSel.search = draft?.searchProvider || sc.search?.provider || 'deepseek'
  searchSel.fetch = draft?.fetchProvider || sc.fetch?.provider || 'direct'
  searchKeyClear = { ...searchClearDraft }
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
function captureSearchFields(kind, provider) {
  if (!provider) return
  const box = modal.querySelector('#' + kind + 'Fields')
  if (!box) return
  const values = {}
  for (const el of box.querySelectorAll('[name]')) {
    if (!el.name) continue
    values[el.name] = el.type === 'checkbox' ? el.checked : el.value
  }
  searchProviderDrafts[kind][provider] = values
}
function applySearchFields(kind, values) {
  const box = modal.querySelector('#' + kind + 'Fields')
  if (!box || !values) return
  for (const el of box.querySelectorAll('[name]')) {
    if (!(el.name in values)) continue
    if (el.type === 'checkbox') el.checked = !!values[el.name]
    else el.value = values[el.name]
  }
}
function restoreSearchDraft() {
  const draft = settingsDraft.search
  const form = modal.querySelector('.settings-shell')
  if (!form) return
  if (draft) {
    for (const el of form.querySelectorAll('[name]')) {
      if (!(el.name in draft)) continue
      if (el.type === 'checkbox') el.checked = !!draft[el.name]
      else el.value = draft[el.name]
    }
  }
  const sp = form.querySelector('[name="searchProvider"]')?.value
  const fp = form.querySelector('[name="fetchProvider"]')?.value
  if (sp) searchSel.search = sp
  if (fp) searchSel.fetch = fp
  for (const kind of ['search', 'fetch']) {
    const prov = searchSel[kind]
    const saved = searchProviderDrafts[kind]?.[prov]
    if (saved) applySearchFields(kind, saved)
  }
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
      btn('editmodel', '详情', 'outline tiny', m.id) + managementMoreButton('model', m.id, '更多模型操作') + '</div>'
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
function providerDraftKey() {
  return settingsEditingProvider === '__new__' ? '__new__' : (settingsEditingProvider || '')
}
function captureProviderDraft() {
  const key = providerDraftKey()
  if (!key) return
  const form = modal.querySelector('.settings-shell')
  if (!form) return
  const fields = {}
  for (const name of ['providerName', 'providerApi', 'providerUrl', 'providerKey', 'providerId', 'providerHeaders']) {
    const el = form.querySelector('[name="' + name + '"]')
    if (el) fields[name] = el.value
  }
  const editor = modal.querySelector('#providerModelEditor')
  const editorFields = {}
  if (editor) {
    for (const el of editor.querySelectorAll('input[name],select[name],textarea[name]')) {
      if (!el.name) continue
      editorFields[el.name] = el.type === 'checkbox' ? el.checked : el.value
    }
  }
  const entry = providerDraftCache.get(key) || {}
  const baselineComparable = entry.baselineComparable || JSON.stringify({ fields, models: providerDraftModels, editorFields: null })
  const currentComparable = JSON.stringify({
    fields,
    models: providerDraftModels,
    editorFields: providerModelEditorDirty ? editorFields : null,
  })
  providerDraftCache.set(key, {
    ...entry,
    fields,
    models: structuredClone(providerDraftModels),
    query: providerModelQuery,
    editingModel: providerEditingModel,
    editorFields,
    editorDirty: providerModelEditorDirty,
    editorBaseline: providerModelEditorBaseline ? structuredClone(providerModelEditorBaseline) : null,
    clearKey: providerClearKey,
    draftId: providerDraftId,
    serverSnapshot: entry.serverSnapshot || '',
    baselineComparable,
    dirty: currentComparable !== baselineComparable,
  })
}
function restoreProviderFormDraft() {
  const key = providerDraftKey()
  const entry = key ? providerDraftCache.get(key) : null
  const form = modal.querySelector('.settings-shell')
  if (!entry?.fields || !form) return
  for (const [name, value] of Object.entries(entry.fields)) {
    const el = form.querySelector('[name="' + name + '"]')
    if (el) el.value = value
  }
}
function restoreProviderEditorDraft() {
  if (!providerEditingModel) return
  const key = providerDraftKey()
  const entry = key ? providerDraftCache.get(key) : null
  const editor = modal.querySelector('#providerModelEditor')
  if (!entry?.editorFields || !editor) return
  for (const [name, value] of Object.entries(entry.editorFields)) {
    const el = editor.querySelector('[name="' + name + '"]')
    if (!el) continue
    if (el.type === 'checkbox') el.checked = !!value
    else el.value = value
  }
}
function providerEditForm(id) {
  const isNew = !id || id === '__new__'
  const key = isNew ? '__new__' : id
  const p = (data.providers || []).find((x) => x.id === id) || { id: isNew ? '' : id, name: '', baseUrl: '', api: 'openai-completions', models: [] }
  if (isNew && !providerDraftId) providerDraftId = 'wyrm-' + Date.now().toString(36)
  const cached = providerDraftCache.get(key)
  if (providerDraftContextKey !== key || !cached) {
    if (cached) {
      providerDraftModels = structuredClone(cached.models || [])
      providerModelQuery = cached.query || ''
      providerEditingModel = cached.editingModel || null
      providerModelEditorDirty = !!cached.editorDirty
      providerModelEditorBaseline = cached.editorBaseline ? structuredClone(cached.editorBaseline) : null
      providerClearKey = !!cached.clearKey
      if (cached.draftId) providerDraftId = cached.draftId
    } else {
      providerDraftModels = (p.models || []).map((m) => ({ ...m }))
      providerModelQuery = ''
      providerEditingModel = null
      providerModelEditorDirty = false
      providerModelEditorBaseline = null
      providerClearKey = false
      const fields = {
        providerName: p.name || '',
        providerApi: p.api || 'openai-completions',
        providerUrl: p.baseUrl || '',
        providerKey: '',
        providerId: isNew ? providerDraftId : (p.id || ''),
        providerHeaders: '',
      }
      providerDraftCache.set(key, {
        fields,
        models: structuredClone(providerDraftModels),
        query: '',
        editingModel: null,
        editorFields: null,
        editorDirty: false,
        editorBaseline: null,
        clearKey: false,
        draftId: providerDraftId,
        serverSnapshot: JSON.stringify(p),
        baselineComparable: JSON.stringify({ fields, models: providerDraftModels, editorFields: null }),
        dirty: false,
      })
    }
    providerDraftContextKey = key
  }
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
const autosaveQueues = new WeakMap()
document.addEventListener('change', (event) => {
  const sel = event.target.closest('select[data-autosave]')
  if (!sel || !modal.open || settingsCategory !== 'models') return
  const next = sel.value
  const run = async () => {
    const rollback = sel.dataset.prev ?? ''
    try {
      const saved = await api('settings_update', { [sel.name]: next })
      sel.dataset.prev = next
      if (saved && typeof saved === 'object') data.settings = { ...(data.settings || {}), ...saved }
      if (modal.querySelector('select[name="' + CSS.escape(sel.name) + '"]') === sel) {
        settingsInitial = JSON.stringify(settingsFields())
        delete settingsDraft.models
        updateSettingsSaveHint()
      }
    } catch (error) {
      if (sel.value === next) {
        sel.value = rollback
        if (modal.querySelector('select[name="' + CSS.escape(sel.name) + '"]') === sel) captureSettingsForm()
      }
      toast('自动保存失败：' + error.message)
    }
  }
  const previous = autosaveQueues.get(sel) || Promise.resolve()
  const current = previous.catch(() => {}).then(run)
  autosaveQueues.set(sel, current)
  current.finally(() => { if (autosaveQueues.get(sel) === current) autosaveQueues.delete(sel) })
}, true)
document.addEventListener('input', (event) => {
  if (!modal.open || !modal.classList.contains('settings-modal')) return
  if (!event.target.closest('.settings-shell')) return
  captureSettingsForm()
}, true)
document.addEventListener('change', (event) => {
  if (!modal.open || !modal.classList.contains('settings-modal')) return
  if (!event.target.closest('.settings-shell')) return
  const searchProvider = event.target.closest('select[name="searchProvider"],select[name="fetchProvider"]')
  if (searchProvider) {
    const kind = searchProvider.name === 'searchProvider' ? 'search' : 'fetch'
    captureSearchFields(kind, searchSel[kind])
    return
  }
  captureSettingsForm()
}, true)
document.addEventListener('click', (event) => {
  if (!modal.open || !modal.classList.contains('settings-modal')) return
  const button = event.target.closest('[data-a]')
  if (!button) return
  const action = button.dataset.a
  if (action === 'savesettings' || action === 'savesearch') {
    captureSettingsForm()
  } else if (action === 'settingsnav') {
    captureSettingsForm()
    if (settingsEditingProvider) resumeProviderKey = providerDraftKey()
    if (envEditing) resumeEnvKey = envEditing.id || '__new__'
  } else if (action === 'agentpresetrestore') {
    const modified = (data.settings?.agentPresets || []).filter((p) => p.builtin && (Number(p.version) > 1 || Number(p.updatedAt) > 0))
    if (modified.length) {
      const names = modified.map((p) => p.name || p.id).join('、')
      if (!confirm('恢复内置预设将覆盖以下已修改的内置预设：' + names + '。自定义预设不会被删除，是否继续？')) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
  } else if (action === 'settingsback') {
    resumeProviderKey = ''
    if (settingsEditingProvider) {
      const key = providerDraftKey()
      providerDraftCache.delete(key)
      if (providerDraftContextKey === key) providerDraftContextKey = ''
    }
  } else if (action === 'envcancel') {
    resumeEnvKey = ''
    if (envEditing) envDraftCache.delete(envEditing.id || '__new__')
  } else if (action === 'closesettings') {
    resumeProviderKey = ''
    resumeEnvKey = ''
  } else if (action === 'deleteprovider') {
    if (button.dataset.v) providerDraftCache.delete(button.dataset.v)
  } else if (action === 'clearsearchkey') {
    if (button.dataset.v) searchClearDraft[button.dataset.v] = true
  } else if (action === 'saveprovider') {
    captureSettingsForm()
    resumeProviderKey = ''
    pendingProviderSaveKey = providerDraftKey()
  } else if (action === 'envsave') {
    captureSettingsForm()
    resumeEnvKey = ''
    pendingEnvSaveKey = envEditing?.id || '__new__'
  } else if (action === 'presetsave') {
    captureSettingsForm()
  }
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
document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-a="projectpolicyrefresh"],[data-a="projectpolicytoggle"]')
  if (!button || !modal.open || settingsCategory !== 'project') return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (button.dataset.a === 'projectpolicyrefresh') {
    if (projectPolicyState.loading || projectPolicyState.busy) return
    projectPolicyFocus = 'refresh'
    await loadProjectPolicy({ force: true })
  } else {
    await toggleProjectPolicy()
  }
}, true)
function clearSearchDraftState() {
  delete settingsDraft.search
  searchProviderDrafts.search = {}
  searchProviderDrafts.fetch = {}
  searchClearDraft = { search: false, fetch: false }
  searchKeyClear = { search: false, fetch: false }
}
function snapshotSettings() {
  const page = settingsRenderedCategory || settingsCategory
  const fields = settingsFields()
  if (page === 'search') fields.__searchClear = { ...searchClearDraft }
  return { page, fields }
}
function isSettingsPage(page) {
  return !!(modal.open && modal.classList.contains('settings-modal') && settingsCategory === page && settingsRenderedCategory === page)
}
function saveFieldsWithoutMeta(fields) {
  const { __searchClear, ...rest } = fields || {}
  return rest
}
function finishSettingsSave(savedPage, savedFields) {
  const savedClear = savedFields && Object.hasOwn(savedFields, '__searchClear')
    ? JSON.stringify(savedFields.__searchClear)
    : null
  const savedSnapshot = JSON.stringify(saveFieldsWithoutMeta(savedFields))
  const clearChanged = savedPage === 'search' && savedClear !== null && JSON.stringify(searchClearDraft) !== savedClear
  const shell = modal.querySelector('.settings-shell')
  const onSavedPage = settingsRenderedCategory === savedPage && !!shell
  if (onSavedPage) {
    const current = settingsFields(shell)
    if (JSON.stringify(current) !== savedSnapshot || clearChanged) {
      // 保存期间同一页又有新编辑：保留草稿，不让保存响应触发重绘覆盖。
      settingsDraft[savedPage] = current
      if (savedPage === 'search') {
        captureSearchFields('search', searchSel.search)
        captureSearchFields('fetch', searchSel.fetch)
      }
      settingsSaveState = { page: savedPage, state: 'saved', message: '' }
      updateSettingsSaveHint()
      return false
    }
    if (savedPage === 'search') clearSearchDraftState()
    else delete settingsDraft[savedPage]
    settingsSaveState = { page: savedPage, state: 'saved', message: '' }
    updateSettingsSaveHint()
    return true
  }
  // 已切页/关闭：只清除与提交快照相同的目标页草稿。保存期间目标页若有更新
  // （包括编辑后切走，或 A→B→A 后重新编辑），草稿与快照不同，必须保留。
  const draft = settingsDraft[savedPage]
  const draftSame = !draft || JSON.stringify(draft) === savedSnapshot
  if (draftSame && !clearChanged) {
    if (savedPage === 'search') clearSearchDraftState()
    else delete settingsDraft[savedPage]
  } else if (savedPage === 'search' && clearChanged && !draft) {
    settingsDraft.search = saveFieldsWithoutMeta(savedFields)
  }
  settingsSaveState = { page: savedPage, state: 'saved', message: '' }
  updateSettingsSaveHint()
  return false
}
function openProjectRules(context = {}) {
  const targetId = context && context.sessionId ? String(context.sessionId) : ''
  const currentId = typeof id !== 'undefined' && id && id !== 'draft' ? String(id) : ''
  if (typeof draft !== 'undefined' && draft) {
    toast('请先选择会话后再设置项目规则')
    return
  }
  if (targetId && currentId && targetId !== currentId) {
    toast('会话已切换，未打开项目规则')
    return
  }
  openSettingsPanel('project')
}
window.SettingsUI = {
  snapshot: snapshotSettings,
  fields: () => settingsFields(),
  finishSave: finishSettingsSave,
  isPage: isSettingsPage,
  hasDraft: hasSettingsDraft,
  setSaveState: setSettingsSaveState,
  clearFeedback: clearSettingsFeedback,
  openProjectRules,
}
window.ProjectRulesUI = {
  refresh: () => loadProjectPolicy({ force: true }),
  reload: () => loadProjectPolicy({ force: true }),
  toggle: toggleProjectPolicy,
  state: () => projectPolicyState,
  open: openProjectRules,
}
applyAppearance()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppearance)
