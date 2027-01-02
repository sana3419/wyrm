const $ = (s) => document.querySelector(s)
const layout = $('#layout'),
  feed = $('#feed'),
  input = $('#input'),
  modal = $('#modal')
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const logo = '<img class="logo" src="/brand/wyrm.svg" alt="Wyrm" width="28" height="28" />'
const WYRM_PATH = 'M3 20Q15 23 20 34L31 64 43 34Q45 29 50 29Q55 29 57 34L68 64 77 36 66 38 71 25 67 12 80 19 93 8 91 23 99 30 96 39 89 40 77 78Q75 86 67 86Q60 86 57 78L50 59 42 78Q39 86 31 86Q24 86 21 77L11 44Q6 28 3 20ZM77 25 88 26 83 33 78 31Z'
const brand =
  '<svg class="logo brand-wyrm" viewBox="0 0 100 100" width="32" height="32" role="img" aria-label="Wyrm"><path fill="#6951df" fill-rule="evenodd" d="' + WYRM_PATH + '"/></svg><span class="name">Wyrm</span>'
const icon = (name, cl = '') => '<i data-lucide="' + name + '" class="' + cl + '"></i>'
// Electron 托盘动作复用当前工作台入口，不另起窗口或页面。
window.wyrmTrayAction = (action) => {
  if (action === 'new') document.querySelector('[data-a="new"]')?.click()
  else if (action === 'settings') document.querySelector('[data-a="settings"]')?.click()
  else if (action === 'terminal') {
    document.querySelector('[data-a="panel"][data-v="terminal"]')?.click()
    setTimeout(() => { if (!terminalId) document.querySelector('[data-a="terminalnew"]')?.click() }, 180)
  }
}
const btn = (a, txt, cl = '', v = '', title = '') => {
  window.UIActionRegistry?.register(a, { source: 'helper', title })
  return '<button type="button" class="btn ' +
  cl +
  '" data-a="' +
  a +
  '" data-v="' +
  esc(v) +
  '" title="' +
  esc(title) +
  '"' +
  (title ? ' aria-label="' + esc(title) + '"' : '') +
  '>' +
  txt +
  '</button>'
}
const ib = (a, i, title, v = '', cl = '') => btn(a, icon(i), 'icon-btn icon ' + cl, v, title)
const MODEL_CAP_FIELDS = ['name', 'contextWindow', 'maxTokens', 'reasoning', 'input', 'thinkingLevelMap']
const nav = (a, i, txt, v = '', active = false) =>
  btn(a, icon(i) + esc(txt), 'nav ' + (active ? 'active' : ''), v)
const richCache = new Map()
const rich = (t) => {
  const key = t || ''
  const hit = richCache.get(key)
  if (hit !== undefined) return hit
  const html = DOMPurify.sanitize(marked.parse(key, { breaks: true }), {
    FORBID_TAGS: ['button', 'input', 'form', 'style', 'svg', 'img', 'iframe'],
    ALLOW_DATA_ATTR: false,
    FORBID_ATTR: ['id', 'style', 'class'],
  })
  if (richCache.size > 256) richCache.delete(richCache.keys().next().value)
  richCache.set(key, html)
  return html
}
// 助手 Markdown 的受控图片占位（A · output-ui.js）；净化配置仍与 rich() 一致，占位在净化后注入。
const assistantRich = (text) =>
  typeof window.OutputUI?.markdownHtml === 'function' ? window.OutputUI.markdownHtml(text) : rich(text)
const label = {
  pending: '等待',
  in_progress: '执行中',
  retrying: '重试中',
  waiting_approval: '等待审批',
  failed: '失败',
  completed: '已完成',
  skipped: '已跳过',
  cancelled: '已取消',
  interrupted: '已中断',
}
const symbol = {
  pending: 'circle',
  completed: 'check',
  in_progress: 'loader-circle',
  retrying: 'loader-circle',
  waiting_approval: 'shield-alert',
  skipped: 'minus-circle',
  cancelled: 'circle-slash',
  interrupted: 'circle-dashed',
  failed: 'circle-alert',
}
const commands = [
  ['/scan', '分析工作区'],
  ['/ls', '列出项目文件'],
  ['/read ', '读取文件'],
  ['/plan ', '创建计划，用分号分隔步骤'],
  ['/review', '启动子代理'],
  ['/search ', '检索工作流'],
  ['/run ', '按名称运行工作流'],
]
let data,
  s,
  id = localStorage.wyrmId || localStorage.lumaId,
  draft = null,
  creating = false,
  workflow = '',
  history = null,
  nodeId = '',
  online = true,
  timer,
  callback,
  mode = 'chat',
  sticky = true,
  query = '',
  hits = null,
  showArchived = false,
  searchHits = [],
  searchCursor = null,
  searchSeq = 0,
  panelMode = 'overview',
  panelMemory = new Map(),
  filePath = '',
  filePreview = null,
  previewData = null,
  fileItems = null,
  fileMoreBusy = false,
  searchMoreBusy = false,
  panelArtifacts = [],
  changeSelections = new Map(),
  terminalId = '',
  terminalBuffers = new Map(),
  detailLevel = 'standard',
  dismissedActions = new Set(),
  gitInfo = { current: '', local: [] },
  gitCwd = ''
function storedBranchFolds() {
  try {
    const keys = JSON.parse(localStorage.wyrmCollapsedBranches || '[]')
    if (Array.isArray(keys)) return keys.filter((key) => typeof key === 'string' && key.startsWith('branch:'))
  } catch {}
  return []
}
function saveBranchFolds() {
  localStorage.wyrmCollapsedBranches = JSON.stringify([...folded].filter((key) => key.startsWith('branch:')))
}
const folded = new Set(storedBranchFolds()),
  drafts = new Map()
function toast(t, duration = 3800) {
  const el = modal.open ? ($('#problem') || $('#toast')) : $('#toast')
  const other = modal.open ? $('#toast') : $('#problem')
  if (other) other.style.display = 'none'
  el.textContent = t
  el.style.display = 'block'
  clearTimeout(timer)
  timer = setTimeout(() => (el.style.display = 'none'), duration)
}
window.addEventListener('unhandledrejection', (e) => toast(e.reason.message || e.reason))
// The frontend is served straight from public/, the backend from dist/. Warn
// once when the running server is an older build missing actions we rely on.
const FRONTEND_VERSION = window.WYRM_APP_VERSION || ''
const REQUIRED_ACTIONS = [
  'context_usage', 'context_policy', 'create_and_run', 'mcp_delete', 'research_tools',
  'start_child', 'edit_message', 'fork_at', 'rewind', 'rewind_preview', 'clear_session', 'plan',
  'approve_plan', 'reject_plan', 'session_settings', 'list_peers', 'send_message', 'mail_seen',
  'mark_read', 'cancel_queued', 'export_session', 'search_sessions', 'terminal_open', 'git_changes',
  'attachment_add', 'attachment_list', 'attachment_read', 'attachment_remove',
  'agent_preset_list', 'agent_preset_save', 'agent_preset_delete', 'agent_preset_duplicate', 'agent_preset_restore_builtin',
  'plugin_list', 'plugin_install', 'plugin_enable', 'plugin_disable', 'plugin_rollback', 'plugin_uninstall',
  'task_list', 'task_get', 'task_poll', 'task_cancel', 'task_reconcile',
  'mcp_inspect', 'mcp_set_enabled', 'skill_delete',
  'flow_publish', 'flow_archive', 'flow_unarchive', 'flow_archive_list', 'flow_delete',
]
let compatWarned = false, recoveryShown = false, modelsRefreshSeq = 0, providersRefreshSeq = 0, snapshotSeq = 0, stateReloadSeq = 0
const restoreAutoSeq = new Map() // providerId/modelId → 最近一次恢复自动识别序号
// 已提交永久删除的会话 id：删除请求在途/刚完成时 SSE 可能先触发切走，禁止把其输入写回 drafts。
const purgedSessions = new Set()
let planEditDraft = null
function checkServerCompat(payload) {
  if (!payload) return
  if (!recoveryShown && payload.recoveryNotice) {
    recoveryShown = true
    toast(payload.recoveryNotice.text, 15000)
  }
  if (compatWarned) return
  // 记录宿主平台：Windows Host 的环境菜单需要自动发现 WSL 发行版。
  if (Array.isArray(payload.actions) && payload.actions.includes('environment_list') && !envHostPlatform)
    api('environment_list').then((r) => { envHostPlatform = r.hostPlatform }).catch(() => {})
  const missing = Array.isArray(payload.actions)
    ? REQUIRED_ACTIONS.filter((a) => !payload.actions.includes(a))
    : ['（服务未提供能力清单）']
  if (missing.length || (FRONTEND_VERSION && [payload.version, payload.build?.version].some((v) => v && v !== FRONTEND_VERSION))) {
    compatWarned = true
    toast('界面与后台服务版本不一致' + (missing.length ? '，缺少 ' + missing.join('、') : '（版本信息不一致）') +
      '。请在仓库执行 npm run build 并重启 Wyrm，否则部分按钮不可用。', 15000)
  }
}
// sessionId 显式指定目标会话：长任务（上传循环等）必须捕获发起时的会话，
// 不能在中途读全局 id——用户可能已切走。
async function api(action, extra = {}, sessionId = id) {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: sessionId, action, ...extra }),
  })
  const obj = await res.json()
  if (!res.ok) {
    const reason = obj.payload?.error || obj.error
    const error = Error(action === 'fork_at' && reason === '未知操作'
      ? '当前运行的服务版本较旧，重启 Wyrm 后即可使用消息回退和分支。' : reason || '操作失败')
    error.code = obj.payload?.code
    error.revision = obj.payload?.revision
    error.http = true // 服务端已明确响应（非网络/响应丢失）
    throw error
  }
  return obj.payload
}
// 全量状态重载：独立序号 stateReloadSeq（快照/mapping 刷新不影响它），较旧的 /state
// 响应不得覆盖较新的重载；若期间到达了快照（snapshotSeq 变化），重取确认，避免旧快照
// 覆盖刚保存的设置（如不广播快照的 preset_save）。
async function reloadState() {
  const seq = ++stateReloadSeq
  ++providersRefreshSeq
  ++modelsRefreshSeq
  let fresh = null
  for (let attempt = 0; attempt < 3; attempt++) {
    const snap = snapshotSeq
    fresh = (await (await fetch('/state')).json()).payload
    if (seq !== stateReloadSeq) return { payload: fresh, applied: false }
    if (snap === snapshotSeq) {
      data = fresh
      reconcilePendingRestoreSync()
      return { payload: fresh, applied: true }
    }
  }
  // 3 次重取期间仍持续有快照到达：保留已到达的快照数据，不用可能较旧的 /state 覆盖。
  return { payload: fresh, applied: false }
}
// 重载到真正落定为止：恢复报错、过期响应、保存失败回读共用同一重试语义。
async function reloadUntilApplied(max = 3) {
  for (let i = 0; i < max; i++) {
    const res = await reloadState().catch(() => null)
    if (!res) return false
    if (res.applied) return true
  }
  return false
}
// 把服务端最新模型自动字段并入供应商草稿：以草稿为底保留手动字段/samplingParams/清空字段，
// 只覆盖非手动字段的来源与值（保存失败回读与后台映射刷新共用）。
function mergeServerModelsIntoDraft(serverModels) {
  const serverById = new Map((serverModels || []).map((m) => [m.id, m]))
  providerDraftModels = providerDraftModels.map((m) => {
    const sm = serverById.get(m.id)
    if (!sm) return m
    const manual = new Set(m.manualFields || [])
    const merged = { ...m }
    // 非手动能力字段以服务端为准；但「获取模型列表」刚填入、尚未保存的草稿字段要保留，
    // 避免后台刷新/保存失败回读把它们清掉（_gatewayFilled 记录这类字段，保存前剥离）。
    const fetched = new Set(m._gatewayFilled || [])
    for (const k of MODEL_CAP_FIELDS) {
      if (manual.has(k)) continue
      if (sm[k] != null) { merged[k] = sm[k]; fetched.delete(k) }
      else if (fetched.has(k) && m[k] != null) merged[k] = m[k]
      else { delete merged[k]; fetched.delete(k) }
    }
    if (fetched.size) merged._gatewayFilled = [...fetched]
    else delete merged._gatewayFilled
    for (const [k, v] of Object.entries(sm)) {
      if (k === 'manualFields' || k === 'samplingParams' || MODEL_CAP_FIELDS.includes(k) || manual.has(k)) continue
      if (v != null) merged[k] = v
      else delete merged[k]
    }
    const src = { ...(sm.capabilitySources || {}) }
    for (const k of fetched) if (sm[k] == null && merged[k] != null) src[k] = m.capabilitySources?.[k] || 'gateway'
    for (const k of manual) {
      if (merged[k] != null && merged[k] !== '') src[k] = 'user'
      else delete src[k]
    }
    if (Object.keys(src).length) merged.capabilitySources = src
    else delete merged.capabilitySources
    if (m.manualFields !== undefined) merged.manualFields = m.manualFields
    if (m.samplingParams !== undefined) merged.samplingParams = m.samplingParams
    return merged
  })
}
// 快照到达时同步供应商编辑草稿（防止映射刷新的 /state 回调被后续快照的序号递增取消而草稿保留旧映射）。
let lastSnapshotProviderKey = ''
function syncProviderDraftFromSnapshot() {
  if (!(modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'models' && settingsEditingProvider)) {
    lastSnapshotProviderKey = ''
    return
  }
  const sp = (data.providers || []).find((x) => x.id === settingsEditingProvider)
  if (!sp) return
  const key = settingsEditingProvider + ':' + JSON.stringify(sp.models || [])
  if (key === lastSnapshotProviderKey) return
  lastSnapshotProviderKey = key
  const editingMid = providerEditingModel
  mergeServerModelsIntoDraft(sp.models || [])
  renderProviderModelArea(editingMid !== null && providerModelEditorDirty ? providerModelEditorBaseline : null)
}
// 恢复请求响应丢失但服务端可能仍在执行恢复：等下一次服务端快照/映射刷新到达后再权威同步草稿。
const pendingRestoreSync = new Map() // restoreKey → { pid, mid, rseq }
const PENDING_RESTORE_TTL_MS = 15000
function reconcilePendingRestoreSync() {
  if (!pendingRestoreSync.size) return
  const now = Date.now()
  for (const [key, item] of [...pendingRestoreSync]) {
    // 序号被更新（用户保存/新恢复）或超时（恢复本为空操作/请求未到达服务端）则放弃待同步，
    // 避免之后无关字段变化被误判为恢复已落库而权威覆盖草稿里的未保存编辑。
    if (restoreAutoSeq.get(key) !== item.rseq || now > item.expiresAt) { pendingRestoreSync.delete(key); continue }
    // 只有服务端该模型相对发起前确实发生变化（恢复已落库/被外部改动或删除）才权威同步；
    // 若快照早于恢复执行（状态仍等于发起前值），保留待同步继续等下一次快照/重载。
    const current = (data.providers || []).find((x) => x.id === item.pid)?.models?.find((m) => m.id === item.mid) ?? null
    if (JSON.stringify(current) === item.modelAtStart) continue
    syncProviderDraftAfterExternalChange(item.pid, item.mid, { authoritative: true })
    pendingRestoreSync.delete(key)
  }
}
// 外部变化（映射刷新/另一窗口/删除）后按当前 data.providers 同步供应商草稿与界面：
// 外部删除的模型从草稿移除（正在编辑则关闭编辑器），供应商被删则返回列表；其余模型合并最新自动字段。
function syncProviderDraftAfterExternalChange(pid, mid = null, { authoritative = false } = {}) {
  if (!(modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'models')) return
  if (settingsEditingProvider === pid) {
    const sp = (data.providers || []).find((x) => x.id === pid)
    if (sp) {
      if (mid && !(sp.models || []).some((m) => m.id === mid)) {
        const di = providerDraftModels.findIndex((m) => m.id === mid)
        if (di >= 0) providerDraftModels.splice(di, 1)
        if (providerEditingModel === mid) {
          providerEditingModel = null
          providerModelEditorDirty = false
        }
      }
      mergeServerModelsIntoDraft(sp.models || [])
      if (authoritative && mid) {
        // 恢复自动识别已清服务端手动覆盖：被恢复模型以服务端条目为准（保留草稿未提交的 samplingParams）。
        const sm = (sp.models || []).find((m) => m.id === mid)
        const di = providerDraftModels.findIndex((m) => m.id === mid)
        if (sm && di >= 0) {
          const prev = providerDraftModels[di]
          providerDraftModels[di] = { ...sm, ...(prev.samplingParams !== undefined ? { samplingParams: prev.samplingParams } : {}) }
        }
      }
      renderProviderModelArea(providerModelEditorDirty ? providerModelEditorBaseline : null)
    } else {
      settingsEditingProvider = null
      providerEditingModel = null
      providerModelEditorDirty = false
      renderSettingsPanel()
    }
  } else if (settingsEditingProvider === null && !envEditing) renderSettingsPanel()
}
function draw() {
  // 产物标题在窄列只显示省略号：补 title 便于悬停看全名（不改变布局）。
  for (const el of document.querySelectorAll('#feed .art > summary > .grow:not([title])')) el.title = el.textContent.trim()
  localIcons(document)
}
// ── Unified pane layout (A) ────────────────────────────────────────────────
// Left/right split panes: widths + collapsed state persist in localStorage.
// Right-pane maximize keeps the existing terminal/preview mechanism
// (terminalMax + #layout.terminal-max + applyTerminalMax in inspector-ui.js).
const PANE_LAYOUT_KEY = 'wyrmPaneLayout'
const PANE_LIMITS = { nav: { min: 196, max: 440, ratio: 0.36 }, inspect: { min: 280, max: 760, ratio: 0.5 } }
const PANE_CENTER_MIN = 360
let panePrefs = { nav: null, inspect: null }
const isMacPlatform = () => /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '')
const shortcutHint = (key, shift = false) =>
  (isMacPlatform() ? '⌘' + (shift ? '⇧' : '') : 'Ctrl+' + (shift ? 'Shift+' : '')) + key
const paneEl = (side) => (side === 'nav' ? $('#sidebar') : $('#inspector'))
const paneZoom = () => {
  const z = parseFloat(getComputedStyle(layout).zoom)
  return Number.isFinite(z) && z > 0 ? z : 1
}
function paneVisibleWidth(side) {
  const el = paneEl(side)
  if (!el || el.getBoundingClientRect().width < 1) return 0
  return Math.round(el.getBoundingClientRect().width / paneZoom())
}
function paneBounds(side) {
  const lim = PANE_LIMITS[side]
  const total = layout.clientWidth || Math.round(innerWidth / paneZoom())
  const other = paneVisibleWidth(side === 'nav' ? 'inspect' : 'nav')
  // 右栏最大化沿用 terminal-max「保留会话可见」语义：中栏可更窄，但左右之和不得溢出。
  const maximized = layout.classList.contains('terminal-max')
  const room = total - other - (maximized ? 240 : PANE_CENTER_MIN)
  const max = Math.max(lim.min, Math.min(lim.max, Math.round(total * lim.ratio), room))
  return { min: lim.min, max }
}
function clampPane(side, px) {
  const b = paneBounds(side)
  return Math.max(b.min, Math.min(b.max, Math.round(Number(px) || 0)))
}
function applyPaneWidths() {
  for (const [side, prop] of [['nav', '--nav-width'], ['inspect', '--inspect-width']]) {
    const pref = panePrefs[side]
    if (Number.isFinite(pref)) layout.style.setProperty(prop, clampPane(side, pref) + 'px')
    else layout.style.removeProperty(prop)
  }
}
function savePanePrefs() {
  try {
    localStorage[PANE_LAYOUT_KEY] = JSON.stringify({
      nav: Number.isFinite(panePrefs.nav) ? panePrefs.nav : null,
      inspect: Number.isFinite(panePrefs.inspect) ? panePrefs.inspect : null,
      leftOff: layout.classList.contains('leftOff'),
      rightOff: layout.classList.contains('rightOff'),
    })
  } catch {}
}
function setPaneWidth(side, px, { persist = true } = {}) {
  panePrefs[side] = clampPane(side, px)
  applyPaneWidths()
  if (persist) savePanePrefs()
}
function resetPaneWidth(side) {
  panePrefs[side] = null
  applyPaneWidths()
  savePanePrefs()
  toast((side === 'nav' ? '导航栏' : '检查器') + '宽度已恢复默认')
}
function revealRightPane() {
  layout.classList.remove('rightOff')
  if (innerWidth <= 920) layout.classList.add('showRight')
  savePanePrefs()
}
function paneBtn(a, glyph, title, v, cl, pressed) {
  window.UIActionRegistry?.register(a, { source: 'helper', title })
  return '<button type="button" class="btn icon-btn icon ' + cl + '" data-a="' + a + '" data-v="' + esc(v) +
    '" title="' + esc(title) + '" aria-label="' + esc(title) + '" aria-pressed="' + (pressed ? 'true' : 'false') + '">' + icon(glyph) + '</button>'
}
function paneTextBtn(a, glyph, label, v, cl, title, pressed) {
  window.UIActionRegistry?.register(a, { source: 'helper', title })
  return '<button type="button" class="btn ' + cl + '" data-a="' + a + '" data-v="' + esc(v) +
    '" title="' + esc(title) + '" aria-label="' + esc(title) + '" aria-pressed="' + (pressed ? 'true' : 'false') + '">' +
    icon(glyph) + '<span>' + esc(label) + '</span></button>'
}
function draftRightOpen() {
  return innerWidth <= 920
    ? layout.classList.contains('showRight')
    : layout.classList.contains('draftInspector') && !layout.classList.contains('rightOff')
}
function paneCollapsedForChrome(side) {
  const left = side === 'left'
  // 窄屏用抽屉（showLeft/showRight）表达开合，桌面用 leftOff/rightOff。
  if (innerWidth <= 920) return !layout.classList.contains(left ? 'showLeft' : 'showRight')
  return layout.classList.contains(left ? 'leftOff' : 'rightOff')
}
function paneToggleTitle(side) {
  const left = side === 'left'
  const off = paneCollapsedForChrome(side)
  return (off ? '显示' : '收起') + (left ? '导航' : '检查器') + ' (' + shortcutHint('B', !left) + ')'
}
function paneToggleButton(side, cl = '') {
  const left = side === 'left'
  return paneBtn(left ? 'left' : 'right', 'panel-' + side, paneToggleTitle(side), '',
    ('pane-toggle-btn ' + cl).trim(), !paneCollapsedForChrome(side))
}
function syncPaneChrome() {
  for (const el of document.querySelectorAll('#top [data-a="left"], #top [data-a="right"]')) {
    const side = el.dataset.a
    const isDraft = el.classList.contains('draft-right')
    const title = isDraft ? (draftRightOpen() ? '收起权限面板' : '打开右栏切换权限模式') : paneToggleTitle(side)
    const open = isDraft ? draftRightOpen() : !paneCollapsedForChrome(side)
    el.title = title
    el.setAttribute('aria-label', title)
    el.setAttribute('aria-pressed', String(open))
    if (isDraft) {
      el.classList.toggle('active', open)
      const text = el.querySelector('span')
      if (text) text.textContent = open ? '收起' : '权限'
    }
  }
  const brand = document.querySelector('#sidebar .brand [data-a="left"]')
  if (brand) {
    const title = '收起导航 (' + shortcutHint('B') + ')'
    brand.title = title
    brand.setAttribute('aria-label', title)
  }
  for (const [sel, hidden] of [
    ['#splitLeft', layout.classList.contains('leftOff')],
    ['#splitRight', layout.classList.contains('rightOff') || layout.classList.contains('terminal-max')],
  ]) {
    const el = $(sel)
    if (el) el.tabIndex = hidden ? -1 : 0
  }
}
function togglePane(side) {
  closeMenu()
  const left = side === 'left'
  if (side === 'right' && terminalMax) { terminalMax = false; applyTerminalMax() }
  if (innerWidth <= 920) {
    const cls = left ? 'showLeft' : 'showRight'
    const open = layout.classList.contains(cls)
    layout.classList.remove('showLeft', 'showRight')
    layout.classList.toggle(cls, !open)
  } else if (!left && draft && mode === 'chat') {
    const open = layout.classList.contains('draftInspector') && !layout.classList.contains('rightOff')
    layout.classList.toggle('draftInspector', !open)
    if (!open) layout.classList.remove('rightOff')
    savePanePrefs()
  } else {
    layout.classList.toggle(left ? 'leftOff' : 'rightOff')
    savePanePrefs()
    applyPaneWidths()
  }
  render()
}
function bindPaneSplitter(el, side) {
  if (!el) return
  let drag = null
  const width = () => paneVisibleWidth(side) || clampPane(side, side === 'nav' ? 240 : 380)
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || innerWidth <= 920) return
    e.preventDefault()
    drag = { id: e.pointerId, x: e.clientX, start: width() }
    try { el.setPointerCapture(e.pointerId) } catch {}
    el.classList.add('dragging')
    document.body.classList.add('pane-resizing')
  })
  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    const dx = (e.clientX - drag.x) / paneZoom()
    setPaneWidth(side, drag.start + (side === 'nav' ? dx : -dx), { persist: false })
  })
  const finish = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return
    drag = null
    el.classList.remove('dragging')
    document.body.classList.remove('pane-resizing')
    savePanePrefs()
  }
  el.addEventListener('pointerup', finish)
  el.addEventListener('pointercancel', finish)
  el.addEventListener('lostpointercapture', finish)
  el.addEventListener('dblclick', () => resetPaneWidth(side))
  el.addEventListener('keydown', (e) => {
    if (innerWidth <= 920 || e.isComposing) return
    const step = e.shiftKey ? 32 : 8
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const dir = e.key === 'ArrowRight' ? 1 : -1
      setPaneWidth(side, width() + (side === 'nav' ? dir : -dir) * step)
    } else if (e.key === 'Home') {
      e.preventDefault()
      setPaneWidth(side, paneBounds(side).min)
    } else if (e.key === 'End') {
      e.preventDefault()
      setPaneWidth(side, paneBounds(side).max)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      resetPaneWidth(side)
    }
  })
}
// ── 统一视觉缩放（A 公共方案，FV01）────────────────────────────────────────
// 缩放层（#layout 与 body 顶层浮层）共用 :root 的 --ui-scale；本模块维护有效宽度断点属性
// （data-ui-le* / data-ui-leh*），并给 JS 定位/拖拽提供 window.wyrmUiScale()：
// 视口像素 ÷ scale = 缩放层本地像素（缩放层内 style.left/top、拖拽位移都用本地像素）。
const UI_BREAKS = [
  ['le1120', 1120, 'w'], ['le980', 980, 'w'], ['le860', 860, 'w'], ['le760', 760, 'w'],
  ['le680', 680, 'w'], ['le650', 650, 'w'], ['le560', 560, 'w'], ['le540', 540, 'w'],
  ['leh720', 720, 'h'], ['leh530', 530, 'h'],
]
function uiScale() {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'))
  return Number.isFinite(v) && v > 0 ? v : 1
}
window.wyrmUiScale = uiScale
function updateUiMetrics() {
  const z = uiScale()
  const ew = innerWidth / z, eh = innerHeight / z
  const root = document.documentElement
  root.setAttribute('data-ui-eff-w', String(Math.round(ew)))
  root.setAttribute('data-ui-eff-h', String(Math.round(eh)))
  root.toggleAttribute('data-ui-scaled', Math.abs(z - 1) > 0.001)
  for (const [name, limit, axis] of UI_BREAKS) root.toggleAttribute('data-ui-' + name, (axis === 'w' ? ew : eh) <= limit)
}
function initPaneLayout() {
  try {
    const saved = JSON.parse(localStorage[PANE_LAYOUT_KEY] || '{}')
    if (saved && typeof saved === 'object') {
      if (Number.isFinite(saved.nav)) panePrefs.nav = saved.nav
      if (Number.isFinite(saved.inspect)) panePrefs.inspect = saved.inspect
      if (saved.leftOff === true) layout.classList.add('leftOff')
      if (saved.rightOff === true) layout.classList.add('rightOff')
    }
  } catch {}
  updateUiMetrics()
  applyPaneWidths()
  bindPaneSplitter($('#splitLeft'), 'nav')
  bindPaneSplitter($('#splitRight'), 'inspect')
  window.addEventListener('resize', () => { updateUiMetrics(); applyPaneWidths() })
  // 任何模块改动 #layout 类（最大化、收起、草稿/浏览切换）后同步按钮并重新夹紧宽度。
  new MutationObserver(() => { applyPaneWidths(); syncPaneChrome() }).observe(layout, { attributes: true, attributeFilter: ['class'] })
  // 外观设置改变 --ui-scale（applyAppearance 写/删 :root 内联 style）后刷新有效断点并重新夹紧宽度。
  new MutationObserver(() => { updateUiMetrics(); applyPaneWidths() }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  syncPaneChrome()
}
// ── Per-session view memory (A): switching must not lose reading/input state ─
const feedMemory = new Map() // sessionId → { scrollTop, near, open }
let feedRestore = null
const caretMemory = new Map() // sessionId → { value, start, end }
let historyReqSeq = 0 // Flow 运行历史/产物来源请求序号：切会话或新请求后旧响应作废
function captureFeedView() {
  if (!s || !feed || feed.hidden || !id || id === 'draft') return
  const open = [...feed.querySelectorAll('details[open][data-detail]')].map((x) => x.dataset.detail)
  const near = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 55
  feedMemory.delete(id)
  feedMemory.set(id, { scrollTop: feed.scrollTop, near, open })
  while (feedMemory.size > 100) {
    const first = feedMemory.keys().next().value
    if (first === id) break
    feedMemory.delete(first)
  }
}
function captureCaret() {
  if (!id || id === 'draft') return
  caretMemory.delete(id)
  caretMemory.set(id, { value: input.value, start: input.selectionStart, end: input.selectionEnd })
  while (caretMemory.size > 100) {
    const first = caretMemory.keys().next().value
    if (first === id) break
    caretMemory.delete(first)
  }
}
function restoreCaret() {
  const saved = caretMemory.get(id)
  if (!saved || saved.value !== input.value) return
  try { input.setSelectionRange(saved.start, saved.end) } catch {}
}
function fitInput() {
  input.style.height = 'auto'
  if (input.value) input.style.height = input.scrollHeight + 'px'
  else input.style.height = ''
}
function topFocusKey() {
  const el = document.activeElement
  if (!el || !el.closest || !el.closest('#top') || !el.dataset?.a) return null
  return el.dataset.a + '|' + (el.dataset.v || '')
}
function restoreTopFocus(key) {
  if (!key) return
  const cut = key.indexOf('|')
  const a = key.slice(0, cut), v = key.slice(cut + 1)
  const target = [...document.querySelectorAll('#top [data-a]')].find((el) => el.dataset.a === a && (el.dataset.v || '') === v)
  target?.focus({ preventScroll: true })
}
// ── 项目规则快捷入口与状态同步（底座 01）──────────────────────────────────
// 只针对当前会话所属项目；未选会话（草稿）不显示/不误操作其他项目。实际读取/授权由设置页（D）与后端完成。
let projectRulesQuickState = { owner: '', root: '', environmentId: '', enabled: null, supported: null, reason: '', at: 0, seq: 0, loading: false, missing: false }
function currentProjectTarget() {
  if (draft) return { sessionId: '', cwd: draft.cwd || '', environmentId: draft.environment || 'local' }
  if (!s) return null
  return { sessionId: id, cwd: s.cwd || '', environmentId: envIdOf(s) }
}
function projectRulesTitle(st = projectRulesQuickState, target = currentProjectTarget()) {
  if (!target || !target.sessionId) return '项目规则（选择会话后可用）'
  if (st.owner !== target.sessionId || st.supported === null) return '项目规则：读取中…'
  if (st.supported === false) return '项目规则：暂不可用' + (st.reason ? '（' + st.reason + '）' : '')
  if (st.enabled === true) return '项目规则：已启用（仅当前项目，下一轮生效）'
  if (st.enabled === false) return '项目规则：未启用（点击查看或启用）'
  return '项目规则'
}
function projectRulesEntryHtml() {
  if (draft || !s) return ''
  const target = currentProjectTarget()
  const st = projectRulesQuickState
  const known = target && st.owner === target.sessionId && st.supported !== null
  const on = known && st.supported !== false && st.enabled === true
  return ib('projectrules', on ? 'shield-check' : 'shield', projectRulesTitle(st, target), '', 'project-rules-btn' + (on ? ' on' : '') + (known && st.supported === false ? ' na' : ''))
}
function updateProjectRulesButton() {
  const b = document.querySelector('#top [data-a="projectrules"]')
  if (!b) return
  const target = currentProjectTarget()
  const st = projectRulesQuickState
  const known = target && target.sessionId && st.owner === target.sessionId && st.supported !== null
  const on = known && st.supported !== false && st.enabled === true
  const title = projectRulesTitle(st, target)
  b.title = title
  b.setAttribute('aria-label', title)
  b.classList.toggle('on', !!on)
  b.classList.toggle('na', !!(known && st.supported === false))
  const svg = b.querySelector('svg')
  const name = on ? 'shield-check' : 'shield'
  if (svg && !svg.classList.contains('lucide-' + name)) {
    b.innerHTML = icon(name)
    localIcons(b)
  }
}
async function refreshProjectPolicy(force = false) {
  const target = currentProjectTarget()
  if (!target || !target.sessionId) {
    projectRulesQuickState = { owner: '', root: '', environmentId: '', enabled: null, supported: null, reason: '', at: 0, seq: ++projectRulesQuickState.seq, loading: false }
    updateProjectRulesButton()
    return
  }
  const owner = target.sessionId
  const now = Date.now()
  const same = projectRulesQuickState.owner === owner
  const actions = Array.isArray(data?.actions) ? data.actions : []
  if (projectRulesQuickState.missing && actions.includes('project_policy_get')) force = true
  if (!force && same && (projectRulesQuickState.loading || (projectRulesQuickState.supported !== null && now - projectRulesQuickState.at < 5000))) return
  if (!force && same && projectRulesQuickState.supported === false && now - projectRulesQuickState.at < 10000) return
  if (!actions.includes('project_policy_get')) {
    projectRulesQuickState = { owner, root: '', environmentId: target.environmentId, enabled: null, supported: false, reason: '后端暂未提供项目规则接口', at: now, seq: ++projectRulesQuickState.seq, loading: false, missing: true }
    updateProjectRulesButton()
    return
  }
  const seq = ++projectRulesQuickState.seq
  projectRulesQuickState = { ...projectRulesQuickState, owner, environmentId: target.environmentId, loading: true }
  updateProjectRulesButton()
  try {
    const res = await api('project_policy_get', { id: owner }, owner)
    if (seq !== projectRulesQuickState.seq || id !== owner || draft) return
    projectRulesQuickState = {
      owner, root: res?.root || '', environmentId: res?.environmentId || target.environmentId,
      enabled: res?.enabled === true, supported: res?.supported !== false, reason: res?.reason || '',
      at: Date.now(), seq, loading: false, missing: false,
    }
  } catch (e) {
    if (seq !== projectRulesQuickState.seq || id !== owner || draft) return
    projectRulesQuickState = { owner, root: '', environmentId: target.environmentId, enabled: null, supported: false, reason: (e && e.message) || '', at: Date.now(), seq, loading: false, missing: false }
  }
  updateProjectRulesButton()
}
// 设置页（D）完成 project_policy_get/set 或刷新后广播；A 只更新当前项目的快捷入口状态。
window.addEventListener('wyrm:project-policy', (e) => {
  const d = e?.detail || {}
  const target = currentProjectTarget()
  if (!target || !target.sessionId || draft) return
  if (d.sessionId && d.sessionId !== target.sessionId) return
  projectRulesQuickState = {
    owner: target.sessionId, root: d.root ?? projectRulesQuickState.root, environmentId: d.environmentId ?? target.environmentId,
    enabled: typeof d.enabled === 'boolean' ? d.enabled : projectRulesQuickState.enabled,
    supported: d.supported === false ? false : (typeof d.supported === 'boolean' ? d.supported : true),
    reason: d.reason || '', at: Date.now(), seq: ++projectRulesQuickState.seq, loading: false,
  }
  updateProjectRulesButton()
  void refreshContext(id, true)
})
window.wyrmProjectRules = { state: () => ({ ...projectRulesQuickState }), refresh: (force = true) => refreshProjectPolicy(force) }
// 设置弹窗关闭后（如 D 的项目规则页启停/刷新）同步一次当前项目入口状态；D 若广播 wyrm:project-policy 也会即时更新。
if (typeof modal !== 'undefined' && modal && modal.addEventListener) {
  modal.addEventListener('close', () => {
    if (draft || !id) return
    // 设置页（D）刚可能启用/停用了当前项目规则：优先复用其已获取的状态，避免重复请求；否则再刷新。
    const st = window.ProjectRulesUI?.state?.()
    const policy = st && st.key === id ? st.data : null
    if (policy && typeof policy === 'object') {
      projectRulesQuickState = {
        owner: id, root: policy.root || '', environmentId: policy.environmentId || envIdOf(s), enabled: policy.enabled === true,
        supported: policy.supported !== false, reason: policy.reason || '', at: Date.now(), seq: ++projectRulesQuickState.seq, loading: false, missing: false,
      }
      updateProjectRulesButton()
      return
    }
    if (Array.isArray(data?.actions) && data.actions.includes('project_policy_get')) void refreshProjectPolicy(true)
  })
}
function topBarHtml() {
  const leftOff = layout.classList.contains('leftOff')
  const rightOff = layout.classList.contains('rightOff')
  // 桌面：开合入口在侧栏品牌行与检查器标签行；顶栏只在收起时补「显示」入口，避免堆按钮。
  const leftCtl = paneToggleButton('left', leftOff ? '' : 'mobileOnly')
  if (draft) {
    const open = draftRightOpen()
    return leftCtl + '<span class="grow"></span>' +
      paneTextBtn('right', 'panel-right', open ? '收起' : '权限', '', 'draft-right' + (open ? ' active' : ''),
        open ? '收起权限面板' : '打开右栏切换权限模式', open)
  }
  return leftCtl +
    (flowSession ? btn('flows', icon('arrow-left') + '工作流目录', 'outline tiny') : '') +
    '<span class="crumb">' + icon('folder') + esc(project(s.cwd).name) + envBadge(envIdOf(s)) + '<i>/</i></span>' +
    projectRulesEntryHtml() +
    (window.CommandPalette ? ib('cmdpalette', 'command', '命令面板（' + (window.CommandPalette.shortcutLabel?.() || 'Ctrl+Shift+P') + '）', '', 'cmd-btn') : '') +
    '<h1 class="ellipsis" title="' +
    esc(s.title) + '">' + esc(s.title) + '</h1><span class="grow"></span>' +
    (flowSession ? ib('chat', 'messages-square', '返回会话') : s.archivedAt ? '' : ib('fork', 'git-branch-plus', '创建分支')) +
    (s.archivedAt ? '' : btn('mailbox', icon('messages-square') + '<b class="mail-badge">' + (unreadMail(s) || '') + '</b>', 'icon mail-button', '', '会话消息')) +
    ib('more', 'ellipsis', '会话选项') +
    paneToggleButton('right', rightOff ? '' : 'mobileOnly')
}
function refreshExecBar() {
  if (mode === 'chat' && !draft) window.refreshInspectorExecBar?.()
}
// ── 统一编辑/保存协议（A）：保存回包只确认本次提交的快照 ─────────────────────
// 唯一实现在 settings-ui.js（D）：SettingsUI.snapshot() 取 {page, fields}，
// finishSave(page, fields) 只清除与本次快照相同的草稿并返回「仍停留同页且无新编辑」，
// isPage(page) 判断设置弹窗当前是否在该页。A 不再维护平行兜底或直接 delete settingsDraft。
function settingsSnapshot() {
  const snap = window.SettingsUI?.snapshot?.()
  return { page: snap?.page || settingsCategory, fields: snap?.fields || {} }
}
function sameViewContext(owner) {
  return owner.id === id && owner.mode === mode && owner.draft === !!draft && owner.flowSession === flowSession
}
// 设置页异步动作（预设/环境等）的晚到回包守卫：仍在该设置页且未被其他编辑态取代才重绘。
function settingsPageActive(page) {
  return !!(modal.open && modal.classList.contains('settings-modal') && settingsCategory === page &&
    (typeof settingsRenderedCategory === 'undefined' || settingsRenderedCategory === page))
}
function settingsViewOwner() {
  return { id, mode, draft: !!draft, flowSession }
}
// ── 运行环境 helpers ──────────────────────────────────────────────────────
// 工作区身份 = environmentId + path。同名路径在不同环境绝不合并。
const envIdOf = (x) => x?.environmentId || x?.environment || 'local'
window.wyrmFlowContext = () => id && s ? { sessionId: id, cwd: s.cwd, environmentId: envIdOf(s), model: s.model } : null
const workspaceKey = (envId, cwd) => (envId || 'local') + '::' + String(cwd || '')
const envOf = (envId) => (data?.environments || []).find((e) => e.id === (envId || 'local'))
const envName = (envId) => envOf(envId)?.name || (envId && envId !== 'local' ? '已移除的环境' : '本机')
const envIcon = (type) => ({ local: 'monitor', wsl: 'terminal', ssh: 'server' }[type] || 'server')
const envConnectionNames = { idle: '未连接', connecting: '连接中…', deploying: '部署 Bridge…', connected: '已连接', disconnected: '已断开', error: '连接失败' }
const envBusy = (envId) => ['connecting', 'deploying'].includes(envOf(envId)?.connection)
const envReady = (envId) => !envId || envId === 'local' || envOf(envId)?.connection === 'connected'
// 连接状态归一：本机（含 environments 尚未加载时的缺省）恒为 connected；
// 只有远端环境的 disconnected/error/idle 才显示未连接。
const envStateOf = (envId) => {
  if (!envId || envId === 'local') return 'connected'
  const e = envOf(envId)
  if (!e) return 'error'
  return e.type === 'local' ? 'connected' : (e.connection || 'idle')
}
const envDot = (envId) => {
  const state = envStateOf(envId)
  return '<b class="env-dot ' + esc(state) + '" title="' + esc(envConnectionNames[state] || state) + '"></b>'
}
// 非本机环境的轻量徽标；本机返回空串。
const envBadge = (envId) => {
  if (!envId || envId === 'local') return ''
  return '<span class="env-badge" title="运行环境：' + esc(envName(envId)) + '">' + esc(envName(envId)) + '</span>'
}
let envHostPlatform = '', envDistros = null, envDistrosSeq = 0, envEditing = null
function project(cwd, envId) {
  const env = envId || envIdOf(s)
  if (cwd && cwd === data.scratchCwd && env === 'local') return { name: '临时工作区', cwd, environmentId: 'local' }
  return data.projects.find((p) => p.cwd === cwd && envIdOf(p) === env) ||
    { name: String(cwd || '').split(/[\\/]/).filter(Boolean).pop() || '工作区', cwd, environmentId: env }
}
// 草稿字段是 environment（白名单约定）；创建动作传 environmentId。
const draftEnvId = () => (draft ? draft.environment : envIdOf(s)) || 'local'
function newDraft() {
  // 继承当前会话/草稿的运行环境，避免「远程会话新建草稿」落回本机却带远程目录。
  const inhEnv = (s ? (s.environmentId || s.environment) : null) || 'local'
  const env = inhEnv !== 'local' ? envOf(inhEnv) : null
  const localProject = data.projects.find((p) => envIdOf(p) === 'local')
  const cwd = inhEnv !== 'local'
    ? (s?.cwd || env?.defaultCwd || env?.info?.home || '~')
    : (data.settings?.defaultCwd || s?.cwd || localProject?.cwd || '')
  return {
    draftId: crypto.randomUUID(),
    environment: inhEnv,
    cwd,
    model: data.settings?.defaultModel || data.models[0]?.key || '',
    branch: '',
    independent: cwd !== data.scratchCwd && Boolean(data.settings?.defaultWorktree),
    text: '',
    attachments: [],
    messages: [],
    plan: [],
    children: [],
    runs: [],
    preferences: {},
    createdAt: Date.now(),
  }
}
function loadDraft() {
  try {
    const value = JSON.parse(localStorage.wyrmDraft || 'null')
    if (value?.draftId) {
      const d = { ...newDraft(), ...value, messages: [], plan: [], children: [], runs: [] }
      if (typeof attSanitizeDraft === 'function') attSanitizeDraft(d.attachments)
      return d
    }
  } catch {}
  return newDraft()
}
function saveDraft() {
  if (!draft) return true
  draft.text = input.value
  try { localStorage.wyrmDraft = JSON.stringify(draft); return true } catch { return false } // 超配额：调用方决定是否中止切换
}
// Unsent drafts are stashed for recovery so "new session" can always start blank
// without losing the previous draft's text.
function draftStash() {
  try { const v = JSON.parse(localStorage.wyrmDraftStash || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
function stashDraft(d) {
  if (!d?.text?.trim() && !d?.attachments?.length) return []
  const stash = draftStash().filter((x) => x.draftId !== d.draftId)
  const { draftId, text, cwd, environment, model, preferences, branch, createBranch, independent, attachments, createdAt } = d
  stash.unshift({ draftId, text, cwd, environment: environment || 'local', model, preferences, branch, createBranch, independent, attachments, createdAt: createdAt || Date.now() })
  const kept = stash.slice(0, 20), dropped = stash.slice(20)
  try { localStorage.wyrmDraftStash = JSON.stringify(kept) } catch { return null } // 写失败：调用方保留当前草稿
  return dropped
}
function resetDraftFolder(cwd, envId) {
  const envChanged = envId && envId !== draft.environment
  if (draft.cwd !== cwd || envChanged) {
    for (const key of ['permissionMode', 'write', 'shell', 'web']) delete draft.preferences[key]
  }
  if (envId) draft.environment = envId
  draft.cwd = cwd
  draft.branch = ''
  draft.createBranch = false
  draft.independent = cwd !== data.scratchCwd && Boolean(data.settings?.defaultWorktree)
  gitCwd = ''
  gitInfo = { current: '', local: [] }
  saveDraft()
}
function startDraft(cwd, fresh = false, envId = null, { keepBrowse = false } = {}) {
  window.FileMention?.reset?.()
  const preserveBrowse = keepBrowse && browsing()
  // 新建草稿前先暂存当前草稿（含仅附件草稿）：暂存写入失败（如配额不足）时在改动任何
  // 界面状态之前中止并保留当前草稿，避免丢失未发送内容。
  // 非新建（切回草稿）且当前草稿写不进 localStorage 时，在改动任何界面状态前中止。
  if (!fresh && draft && !saveDraft()) {
    toast('本地存储空间不足，未能保存当前草稿；已取消切换')
    return false
  }
  let droppedStash = []
  if (fresh) {
    const prev = draft || loadDraft()
    if (prev?.text?.trim() || prev?.attachments?.length) {
      const stashed = stashDraft(prev)
      if (stashed === null) {
        toast('本地存储空间不足，未能暂存当前草稿；已保留当前草稿')
        return false
      }
      droppedStash = stashed
    }
  }
  closeMenu()
  closeContextPopover()
  if (!draft && id) {
    panelMemory.set(id, panelMode)
    captureFeedView()
    captureCaret()
  }
  panelMode = 'overview'
  layout.classList.remove('draftInspector')
  if (terminalMax) { terminalMax = false; applyTerminalMax() }
  previewData = null
  window.PreviewWorkspace?.clear()
  window.ImageViewer?.close?.()
  feedRestore = null
  historyReqSeq++

  if (!draft) {
    if (purgedSessions.has(id)) purgedSessions.delete(id) // 永久删除的会话不写回 drafts
    else drafts.set(id, input.value)
  }
  saveDraft()
  // Explicit "new session" always starts blank; the previous unsent draft is
  // stashed for recovery. Startup/switch restore the saved draft instead.
  draft = fresh ? newDraft() : loadDraft()
  input.value = draft.text || ''
  fitInput()
  if (envId && envId !== draft.environment) {
    // 显式换环境：切到该环境的默认目录（或 home），并清掉环境相关缓存。
    // '~' 由后端按目标环境 home 解析（project / create_and_prompt 均支持）。
    resetDraftFolder(envId === 'local' ? (data.settings?.defaultCwd || data.projects.find((p) => envIdOf(p) === 'local')?.cwd || data.scratchCwd) : (envOf(envId)?.defaultCwd || envOf(envId)?.info?.home || '~'), envId)
    terminalBuffers.clear(); window.TerminalModule?.disposeAll()
    filePath = ''
    filePreview = null
    fileItems = null
    panelArtifacts = []
  }
  if (cwd && cwd !== draft.cwd) resetDraftFolder(cwd)
  saveDraft()
  // 暂存栈超过 20 条被挤掉的旧草稿：其附件若已无其他引用则释放（此时 localStorage 草稿已换新）。
  if (droppedStash.length && typeof attReleaseEntries === 'function')
    for (const d of droppedStash) if (d.attachments?.length) attReleaseEntries(d.attachments)
  id = 'draft'
  gitCwd = ''
  gitInfo = { current: '', local: [] }
  if (!preserveBrowse) {
    mode = 'chat'
    flowSession = false
    history = null
  }
  terminalId = ''
  filePath = ''
  filePreview = null
  fileItems = null
  panelArtifacts = []
  fitInput()
  suggest()
  closePanels()
  render()
  input.focus()
  return true
}
function current() {
  return history?.snapshot || data.workflows.find((w) => w.id === workflow) || data.workflows[0]
}
function closePanels() {
  layout.classList.remove('showLeft', 'showRight')
}
// 会话状态切换的唯一同步实现：输入草稿、面板/文件/终端/搜索缓存与 id 全部在此
// 一起换。switchTo 以及「归档后自动落到下一会话」都必须经它，禁止各处直接改 id/s。
// keepBrowse：归档回落发生在用户正浏览目录（搜索/技能/流程）时，不清浏览态与 mode。
function adoptSession(next, { keepBrowse = false } = {}) {
  closeMenu()
  closeContextPopover()
  window.FileMention?.reset?.()
  if (draft) {
    if (!saveDraft()) {
      // 本地存储已满：草稿快照写不进去，切换会丢失最新内容，因此中止切换并保留当前草稿。
      toast('本地存储空间不足，未能保存当前草稿；已取消切换')
      return false
    }
  } else if (purgedSessions.has(id)) purgedSessions.delete(id) // 永久删除的会话：丢弃其输入，不写回 drafts
  else drafts.set(id, input.value)
  draft = null
  if (drafts.size > 100) {
    // 不淘汰正在进入的目标会话或当前会话；drafts.set 不刷新旧键顺序，命中跳过时向后找次旧键。
    const oldest = [...drafts.keys()].find((k) => k !== next && k !== id)
    if (oldest !== undefined) {
      drafts.delete(oldest)
      const evictedEdit = revisions.get(oldest)
      if (evictedEdit) {
        // 被淘汰的会话若在编辑中：先移出编辑态，再恢复进入编辑前的待发送列表并释放预填列表。
        revisions.delete(oldest)
        const cur = attPending.get(oldest)
        if (evictedEdit.previousAttachments?.length) attPending.set(oldest, evictedEdit.previousAttachments)
        else attPending.delete(oldest)
        if (cur) {
          const keep = new Set((evictedEdit.previousAttachments || []).map((x) => x.uid))
          const original = new Set(data.sessions.find((x) => x.id === oldest)?.messages?.find((m) => m.id === evictedEdit.messageId)?.attachments || [])
          if (typeof attReleaseEntries === 'function') attReleaseEntries(cur.filter((x) => !keep.has(x.uid)), original)
        }
      }
    }
  }
  panelMemory.set(id, panelMode)
  capturePanelScroll()
  captureFeedView()
  captureCaret()
  if (panelMode === 'files') stashFileView(id)
  // 切会话不残留上一会话的预览/文件预览；目标会话自己的文件视图由下方 restoreFileView 恢复。
  previewData = null
  filePreview = null
  window.PreviewWorkspace?.clear()
  window.ImageViewer?.close?.()
  historyReqSeq++
  panelMode = panelMemory.get(next) || 'overview'
  const selected = data.sessions.find((item) => item.id === next)
  if (selected?.parent) {
    const root = rootOf(selected)
    if (folded.delete('branch:' + root)) saveBranchFolds()
    const main = data.sessions.find((item) => item.id === root)
    if (main) folded.delete(workspaceKey(envIdOf(main), main.worktree?.root || main.cwd))
  }
  if (!keepBrowse || !browsing()) {
    searchHits = []
    searchCursor = null
    query = ''
    hits = null
    history = null
    nodeId = ''
    workflow = ''
    mode = 'chat'
    flowSession = false
  }
  gitCwd = ''
  gitInfo = { current: '', local: [] }
  // 环境维度缓存：跨环境切换时文件/终端缓存必须失效。
  terminalBuffers.clear(); window.TerminalModule?.disposeAll()
  id = localStorage.wyrmId = next
  s = data.sessions.find((item) => item.id === id) || s
  refreshContext(next)
  terminalId = ''
  restoreFileView(next)
  // 视图已按目标会话恢复：把当前文件归属键记为已检查，避免随后的 inspector()
  // 因跨工作区切换（旧 inspectedScope 仍是上一会话）把刚恢复的列表清空。
  inspectedScope = fileViewScope()
  if (panelMode !== 'terminal' && terminalMax) { terminalMax = false; applyTerminalMax() }
  panelArtifacts = []
  const savedFeed = feedMemory.get(next)
  feedRestore = savedFeed || null
  sticky = !savedFeed
  input.value = drafts.get(id) || ''
  fitInput()
  restoreCaret()
  suggest()
  return true
}
async function switchTo(next, options) {
  planEditDraft = null
  if (terminalMax) { terminalMax = false; applyTerminalMax() }
  if (next === 'draft' || !next) return startDraft(undefined, false, null, options)
  if (!data.sessions.some((x) => x.id === next)) await reloadState()
  if (!adoptSession(next, options)) return
  modal.close()
  closePanels()
  render()
}
function sessionRow(x, family = null, nested = false) {
  const pending = data.pending.some((p) => p.session === x.id)
  const status = data.ui?.showStatus === false ? 'idle' : pending || x.planApproval?.state === 'awaiting' ? 'waiting' : data.busy.includes(x.id) ? 'running' : x.failed ? 'failed' : (x.readRevision || 0) < (x.resultRevision || 0) ? 'unread' : 'idle'
  const statusIcon = status === 'waiting' ? '<b class="dot attention"></b>' : unreadMail(x) || family?.unread ? '<b class="dot unread" title="有未读消息"></b>' : status === 'running' ? '<b class="dot"></b>' : status === 'failed' ? '<b class="dot error"></b>' : status === 'unread' ? '<b class="dot unread"></b>' : ''
  const meta = []
  if (data.ui?.showTime && x.activityAt) meta.push(new Date(x.activityAt).toLocaleDateString())
  if (data.ui?.showModel && x.model) meta.push(x.model.split('/').pop())
  if (data.ui?.showBranch && x.worktree?.branch) meta.push(x.worktree.branch)
  const main = btn(
    'switch',
    (x.parent && !nested ? icon('git-branch') : '') +
      '<span class="grow ellipsis">' + esc(x.title) + '</span>' +
      (nested ? '' : envBadge(envIdOf(x))) +
      statusIcon,
    'session ' + (x.id === id && mode === 'chat' ? 'selected' : ''),
    x.id,
    x.title,
  )
  const toggle = family ? '<button type="button" class="btn icon-btn icon family-toggle" data-a="fold" data-v="branch:' +
    esc(x.id) + '" aria-expanded="' + !family.closed + '" aria-label="' + (family.closed ? '展开分支' : '收起分支') + '">' +
    icon(family.closed ? 'chevron-right' : 'chevron-down') + '</button>' : ''
  return '<div class="session-row' + (family ? ' family-head' : '') + '" data-session-id="' + esc(x.id) +
    '" draggable="' + !nested + '">' + toggle + main + ib('sessionmenu', 'ellipsis', '会话操作', x.id, 'session-menu-btn') +
    (meta.length ? '<small class="session-meta">' + esc(meta.join(' · ')) + '</small>' : '') + '</div>'
}
function sessionGroup(title, list, row) {
  if (!list.length) return ''
  return (
    '<div class="sessionGroup"><div class="row sectionLabel"><span>' +
    esc(title) +
    '</span><small>' +
    list.length +
    '</small></div>' +
    list.map(row).join('') +
    '</div>'
  )
}
function sidebar() {
  renderSidebar()
}
// 严格解析命令边界传入的索引（dataset 字符串 / 数字）：仅非负整数（含 0）有效；null/空串/非数字一律 null。
function parseIndex(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? v : null
  if (typeof v !== 'string') return null
  const t = v.trim()
  return /^\d+$/.test(t) ? Number(t) : null
}
function diff(m, i, opts = {}) {
  let num = 0
  const ext = fileType(m.file)
  // 单次消息索引绑定动作（复制修改后片段 / 放大）：i 为有效整数索引（含 0）才渲染；
  // 净差异（R 的 TurnChanges 传入 null）没有消息索引，只保留按文件绑定的打开/评论；
  // 在放大弹窗内（noExpand）保留复制但不再嵌套「展开差异」。
  const byIndex = Number.isInteger(i) && i >= 0
  return (
    '<div class="diff"><div class="diffhead"><span class="filetype" data-ext="' +
    ext +
    '">' +
    ext.toUpperCase() +
    '</span><span class="fileName ellipsis grow">' +
    esc(m.file) +
    '</span><span class="ok change">+' +
    m.lines.filter((l) => l[0] === '+').length +
    '</span><span class="error change">−' +
    m.lines.filter((l) => l[0] === '-').length +
    '</span>' +
    (byIndex ? ib('copy', 'copy', '复制修改后片段', i, 'tiny') : '') +
    ib('openfile', 'file-code', '在文件面板打开', m.file, 'tiny') +
    ib('diffcomment', 'message-square', '将选中行插入评论草稿', m.file, 'tiny') +
    (byIndex && !opts.noExpand ? ib('expand', 'maximize-2', '展开差异', i, 'tiny') : '') +
    '</div><div class="code">' +
    m.lines
      .map(
        ([k, line]) =>
          '<div class="' +
          (k === '+' ? 'plus' : k === '-' ? 'minus' : '') +
          '"><b>' +
          (k === '-' ? num + 1 : ++num) +
          '</b><em>' +
          esc(k) +
          '</em><span>' +
          syntax(line, ext) +
          '</span></div>',
      )
      .join('') +
    '</div></div>'
  )
}
// English activity states for tool calls (Thinking/Reading/Writing/Running…).
const TOOL_STATE = {
  read: 'Reading', write: 'Writing', edit: 'Editing', bash: 'Running', grep: 'Searching',
  find: 'Finding', ls: 'Listing', search_workflows: 'Searching workflows', update_plan: 'Planning',
  review_workspace: 'Reviewing', save_workflow: 'Saving workflow', run_workflow: 'Running workflow',
  send_message: 'Messaging', read_messages: 'Reading mail', list_peers: 'Listing peers',
  create_branch: 'Branching', ext_web_search: 'Searching web', ext_web_fetch: 'Fetching web', child_log: 'Reading log',
}
const toolState = (t) => TOOL_STATE[t.name] || (t.name ? t.name[0].toUpperCase() + t.name.slice(1).replace(/_/g, ' ') : 'Working')
const baseName = (p) => String(p || '').split('/').filter(Boolean).pop() || ''
// Human-readable Chinese purpose: model-provided description, else a local summary.
function toolPurpose(t) {
  const d = String(t.args?.description || '').trim()
  if (d) return d
  const a = t.args || {}
  switch (t.name) {
    case 'read': return '读取 ' + (baseName(a.path) || '文件')
    case 'write': return '写入 ' + (baseName(a.path) || '文件')
    case 'edit': return '编辑 ' + (baseName(a.path) || '文件')
    case 'bash': return '执行 ' + String(a.command || '').trim().slice(0, 24)
    case 'grep': return '搜索 ' + String(a.pattern || '').slice(0, 24)
    case 'find': return '查找 ' + String(a.pattern || '').slice(0, 24)
    case 'ls': return '列出 ' + (baseName(a.path) || '目录')
    case 'search_workflows': return '检索工作流'
    case 'update_plan': return '更新计划'
    case 'review_workspace': return '审查工作区'
    case 'send_message': return '发送会话消息'
    case 'read_messages': return '读取会话消息'
    case 'list_peers': return '列出联系人'
    case 'create_branch': return '创建会话分支'
    case 'ext_web_search': return '联网搜索 ' + String(a.query || '').slice(0, 20)
    case 'ext_web_fetch': return '抓取网页'
    case 'run_workflow': return '运行工作流'
    case 'save_workflow': return '保存工作流'
    default: return toolState(t)
  }
}
// 消息所属轮次：优先 turnId；旧记录无 turnId 时按最近一条非 steering 用户消息归轮（不跨轮错配）。
function turnKeyAt(i) {
  for (let k = i; k >= 0; k--) {
    const x = s.messages[k]
    if (x.role === 'user' && !x.steering) return String(x.turnId || ('u:' + (x.id || k)))
  }
  return ''
}
function turnHasReplyAfter(i) {
  const key = turnKeyAt(i)
  for (let k = i + 1; k < s.messages.length; k++) {
    if (turnKeyAt(k) !== key) break
    const x = s.messages[k]
    if (x.role === 'assistant' || x.role === 'error') return true
  }
  return false
}
const isProse = (m) => !!m && ((m.role === 'assistant' && !!String(m.text || '').trim()) || m.role === 'error')
const isToolOnly = (m) => !!m && m.role === 'assistant' && !!m.tools?.length && !String(m.text || '').trim() && !m.artifact && !m.tests
// Tool groups are bounded by prose: a prose message owns its following tool-only
// messages until the next prose. The last group while running is the live one.
function activityLayout() {
  const groups = []
  let cur = null
  for (let i = 0; i < s.messages.length; i++) {
    const m = s.messages[i]
    if (m.role !== 'assistant' && m.role !== 'error') { cur = null; continue }
    const tk = turnKeyAt(i)
    if (isProse(m)) { cur = { start: i, turnId: tk, tools: [...(m.tools || [])] }; groups.push(cur) }
    else if (isToolOnly(m)) {
      if (cur && cur.turnId === tk) cur.tools.push(...m.tools)
      else { cur = { start: i, turnId: tk, tools: [...m.tools] }; groups.push(cur) }
    } else cur = null
  }
  const last = groups[groups.length - 1]
  const live = data.busy.includes(id) && last && last.tools.length ? last : null
  return { groups: groups.filter((g) => g.tools.length), live }
}
function turnStartTime(turnId) {
  let u = null
  for (let i = 0; i < s.messages.length; i++) {
    const m = s.messages[i]
    if (m.role === 'user' && !m.steering && turnKeyAt(i) === String(turnId)) { u = m; break }
  }
  if (!u) for (let i = s.messages.length - 1; i >= 0; i--) {
    const m = s.messages[i]
    if (m.role === 'user' && !m.steering) { u = m; break }
  }
  return u?.time || Date.now()
}
function groupElapsed(group) {
  const start = turnStartTime(group.turnId)
  const active = group.tools.findLast((t) => !t.done)
  const end = active ? Date.now() : (group.tools[group.tools.length - 1]?.finishedAt || Date.now())
  return Math.max(0, Math.round((end - start) / 1000))
}
function groupHead(group) {
  const active = group.tools.findLast((t) => !t.done)
  const purpose = toolPurpose(active || group.tools[0])
  if (active) return purpose + '  ' + groupElapsed(group) + 's'
  const fin = group.tools[group.tools.length - 1]?.finishedAt
  if (fin) return purpose + '  ' + Math.max(0, Math.round((fin - turnStartTime(group.turnId)) / 1000)) + 's'
  return purpose
}
function commandText(t) {
  if (t.name === 'bash') return String(t.args?.command || '')
  if (t.args?.path) return t.name + ' ' + t.args.path
  return JSON.stringify(t.args || {}, null, 2)
}
// Two-level collapsible activity group. Both levels default CLOSED; streaming
// never forces them open. Inner rows share one bordered container.
function calls(group, { live = false } = {}) {
  const tools = group.tools
  const active = tools.some((t) => !t.done)
  // 工具读取到的位图（read 工具文本注记含 Read image file <path> [image/…]）：按会话工作区相对路径
  // 生成受控图片占位，加载走 preview_file（环境+权限检查）；工作区外/远程只显示原因并保留文字。
  // 工具结果图片：只认后端结构化投影 t.images（{index,mimeType,size}），按 toolCallId/index 经
  // OutputUI → session_image(tool-result) 受控读取；不解析工具文字/路径，旧记录无 t.images 则不展示。
  const toolImage = (t, k) => {
    if (typeof window.OutputUI?.toolImagePlaceholder !== 'function' || !Array.isArray(t.images) || !t.images.length) return ''
    const imgs = t.images.filter((im) => im && /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i.test(String(im.mimeType || im.mime || '')))
    return imgs.map((im) => {
      const index = Number.isInteger(im.index) ? im.index : 0
      const label = (toolPurpose(t) || t.name || '工具') + (imgs.length > 1 ? ' · 图片 ' + (index + 1) : ' · 图片')
      return window.OutputUI.toolImagePlaceholder({
        key: 'tool:' + group.start + ':' + k + ':' + index,
        toolCallId: t.id, index, alt: label, name: label,
        mime: im.mimeType || im.mime, size: im.size,
      })
    }).join('')
  }
  const rows = tools.map((t, k) => {
    const cmd = commandText(t)
    const highlighted = t.name === 'bash' ? cmd.split('\n').map((l) => syntax(l, 'sh')).join('\n') : esc(cmd)
    return '<details data-detail="tool' + group.start + '-' + k + '" class="tool' + (t.error ? ' errored' : '') + '"><summary>' +
      '<span class="ellipsis grow">' + esc(toolPurpose(t)) + '</span>' +
      (t.error ? '<span class="tool-err">失败</span>' : '') +
      icon('chevron-right', 'arrow') +
      '</summary><div class="tool-body">' +
      '<pre class="cmd">' + highlighted + '</pre>' +
      (t.output ? '<pre class="output">' + esc(t.output) + '</pre>' : (t.done ? '' : '<p class="hint">执行中…</p>')) +
      toolImage(t, k) +
      (t.error ? '<p class="tool-error">执行失败' + (t.output ? '，见上方输出' : '') + '</p>' : '') +
      '</div></details>'
  }).join('')
  return '<details data-detail="tools' + group.start + '" class="tools' + (active ? ' active' : '') + (live ? ' live' : '') + '"><summary>' +
    '<span class="tools-head ellipsis">' + esc(groupHead(group)) + '</span>' +
    icon('chevron-right', 'arrow') +
    '</summary><div class="tool-list">' + rows + '</div></details>'
}

// ── 轮次视图（A）：同一用户请求/同一 turnId 汇成一条可展开过程摘要（图2）+ 最终回答 + R 的轮末文件汇总 ──
function diffCounts(lines) {
  const arr = Array.isArray(lines) ? lines : []
  let added = 0, removed = 0
  for (const l of arr) {
    if (l && l[0] === '+') added++
    else if (l && l[0] === '-') removed++
  }
  return { added, removed }
}
function turnRanges() {
  const list = []
  let cur = null
  for (let i = 0; i < s.messages.length; i++) {
    const m = s.messages[i]
    if (m.role === 'user' && !m.steering) {
      cur = { key: turnKeyAt(i), start: i, end: i, userIndex: i, userMsg: m, indices: [i] }
      list.push(cur)
    } else if (cur) {
      cur.indices.push(i)
      cur.end = i
    } else {
      cur = { key: turnKeyAt(i), start: i, end: i, userIndex: -1, userMsg: null, indices: [i] }
      list.push(cur)
    }
  }
  return list
}
function turnFinalIndex(turn) {
  let final = null
  for (const i of turn.indices) {
    const m = s.messages[i]
    if (m.role === 'error' || (m.role === 'assistant' && String(m.text || '').trim())) final = i
  }
  return final
}
function turnContext(turn) {
  const changes = turn.userMsg?.turnChanges && typeof turn.userMsg.turnChanges === 'object' ? turn.userMsg.turnChanges : null
  const diffByTool = new Map(), diffById = new Map(), opsByTool = new Map(), opsByDiffId = new Map()
  for (const op of changes?.ops || []) {
    if (!op) continue
    if (op.toolCallId) opsByTool.set(op.toolCallId, op)
    if (op.diffMessageId) opsByDiffId.set(op.diffMessageId, op)
  }
  for (const i of turn.indices) {
    const m = s.messages[i]
    if (m.role !== 'diff') continue
    const tc = m.toolCallId || m.toolCallID || opsByDiffId.get(m.id)?.toolCallId || ''
    const entry = { m, idx: i, toolCallId: tc }
    if (m.id) diffById.set(m.id, entry)
    if (tc) {
      if (!diffByTool.has(tc)) diffByTool.set(tc, [])
      diffByTool.get(tc).push(entry)
    }
  }
  const paths = []
  for (const i of turn.indices) {
    const m = s.messages[i]
    for (const t of m.tools || []) {
      const op = opsByTool.get(t.id)
      const diffs = diffByTool.get(t.id)
      const raw = op?.path || diffs?.[0]?.m?.path || diffs?.[0]?.m?.file || t.args?.path || ''
      const p = normRelPath(raw)
      if (p) paths.push(p)
    }
  }
  const fileLabels = uniqueFileLabels(paths)
  return { changes, diffByTool, diffById, opsByTool, opsByDiffId, labels: fileLabels }
}
// 单个工具行与单次 diff 的关联（只认 toolCallId / ops.diffMessageId，不比较路径字符串）。
function toolDiffInfo(t, ctx) {
  if (!t || !t.id) return null
  const diffs = ctx.diffByTool.get(t.id) || []
  const op = ctx.opsByTool.get(t.id) || null
  if (!diffs.length && !op) return null
  if (t.error) return { failed: true, diffs, op, added: null, removed: null, kind: op?.tool || (t.name === 'write' ? 'write' : 'edit'), path: op?.path || diffs[0]?.m.path || diffs[0]?.m.file || '', status: op?.status || 'unknown' }
  let added = op && Number.isFinite(op.added) ? op.added : null
  let removed = op && Number.isFinite(op.removed) ? op.removed : null
  if (added == null && removed == null && diffs.length) {
    const c = diffs.reduce((a, d) => { const x = diffCounts(d.m.lines); return { added: a.added + x.added, removed: a.removed + x.removed } }, { added: 0, removed: 0 })
    added = c.added
    removed = c.removed
  }
  const kind = op?.tool || (t.name === 'write' ? 'write' : 'edit')
  const path = op?.path || diffs[0]?.m.path || diffs[0]?.m.file || t.args?.path || ''
  return { failed: false, diffs, op, added, removed, kind, path, status: op?.status || 'changed' }
}
// 规范化相对路径（POSIX，去 ./ 前缀）与最短唯一尾路径（同名文件如三个 index.js → client/index.js 等）。
function normRelPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '')
}
function uniqueFileLabels(paths) {
  const list = [...new Set(paths.filter(Boolean))]
  const counts = new Map()
  for (const path of list) {
    const parts = path.split('/').filter(Boolean)
    for (let i = parts.length - 1; i >= 0; i--) {
      const suffix = parts.slice(i).join('/')
      counts.set(suffix, (counts.get(suffix) || 0) + 1)
    }
  }
  const labels = new Map()
  for (const path of list) {
    const parts = path.split('/').filter(Boolean)
    let label = path
    for (let i = parts.length - 1; i >= 0; i--) {
      const suffix = parts.slice(i).join('/')
      if (counts.get(suffix) === 1) { label = suffix; break }
    }
    labels.set(path, label)
  }
  return labels
}
function toolPathOf(t, ctx) {
  const op = ctx?.opsByTool?.get?.(t.id)
  const diffs = ctx?.diffByTool?.get?.(t.id)
  const raw = op?.path || diffs?.[0]?.m?.path || diffs?.[0]?.m?.file || t?.args?.path || ''
  return normRelPath(raw)
}
// 完成态摘要：按真实动作汇总（不拿第一项代表整组，不把任意命令当测试，不臆造成功/时间）。
// 小组保留文件名；多次同类型操作（>4 步且同类型多文件）合并为“修改 2 个文件、写入 3 个文件…”；
// 只描述操作，不把操作当净结果。
function processSummary(entries) {
  const toolEntries = entries.filter((e) => e.type === 'tool')
  const tools = toolEntries.map((e) => e.t)
  if (!tools.length) {
    const parts = []
    if (entries.some((e) => e.type === 'steer')) parts.push('插入指令')
    if (entries.some((e) => e.type === 'diff')) parts.push('修改了文件')
    if (entries.some((e) => e.type === 'prose')) parts.push('过程说明')
    return parts.join('、') || '过程'
  }
  // 同一轮内同名文件用最短唯一尾路径区分（client/index.js / server/index.js）。
  const labels = uniqueFileLabels(toolEntries.map((e) => e.path || normRelPath(e.t?.args?.path)).filter(Boolean))
  const labelOf = (p) => labels.get(p) || baseName(p) || '文件'
  const buckets = []
  const bucket = (key) => {
    let b = buckets.find((x) => x.key === key)
    if (!b) { b = { key, files: [], phrases: [] }; buckets.push(b) }
    return b
  }
  let commands = 0, failed = 0, pending = 0
  const isTestCmd = (cmd) => /\b(node\s+--test|npm\s+(run\s+)?test|pnpm\s+(run\s+)?test|yarn\s+test|pytest|vitest|jest)\b|\.test\.[cm]?[jt]sx?\b|validate\.test/i.test(String(cmd || ''))
  for (const e of toolEntries) {
    const t = e.t
    const name = t.name || ''
    const path = e.path || normRelPath(t.args?.path)
    if (t.error) {
      failed++
      // 失败的测试/命令仍如实归入动作（配合「N 项失败」后缀），不把失败工具当作成功修改文件。
      if (name === 'bash') {
        if (isTestCmd(t.args?.command)) {
          const b = bucket('测试')
          if (!b.phrases.includes('运行测试')) b.phrases.push('运行测试')
        } else commands++
      }
      continue
    }
    if (!t.done) { pending++; continue }
    if (name === 'read' || name === 'edit' || name === 'write') {
      const verb = name === 'read' ? '读取' : name === 'edit' ? '修改' : '写入'
      const b = bucket(verb)
      const key = path || '文件'
      if (!b.files.includes(key)) b.files.push(key)
    } else if (name === 'bash') {
      if (isTestCmd(t.args?.command)) {
        const b = bucket('测试')
        if (!b.phrases.includes('运行测试')) b.phrases.push('运行测试')
      } else commands++
    } else {
      const lbl = name === 'grep' ? '搜索' : name === 'find' ? '查找文件' : name === 'ls' ? '查看目录' : toolPurpose(t)
      const b = bucket('其他')
      if (!b.phrases.includes(lbl)) b.phrases.push(lbl)
    }
  }
  if (commands) {
    const b = bucket('命令')
    b.phrases.push(commands === 1 ? '执行了 1 条命令' : '执行了 ' + commands + ' 条命令')
  }
  const phrases = []
  for (const b of buckets) {
    if (b.key === '读取' || b.key === '修改' || b.key === '写入') {
      // 多步且同类型多文件：合并计数（不逐个枚举长文件名）；小组或单文件保留最短唯一路径。
      if (b.files.length > 1 && tools.length > 4) phrases.push(b.key + ' ' + b.files.length + ' 个文件')
      else for (const f of b.files) phrases.push(b.key + ' ' + labelOf(f))
    } else phrases.push(...b.phrases)
  }
  // 同一文件“读取 + 修改/写入”合并为“读取并修改 X”
  for (let i = 0; i < phrases.length; i++) {
    const m = /^读取 (.+)$/.exec(phrases[i])
    if (!m) continue
    for (const verb of ['修改', '写入']) {
      const j = phrases.indexOf(verb + ' ' + m[1])
      if (j > i) { phrases[i] = '读取并' + verb + ' ' + m[1]; phrases.splice(j, 1); break }
    }
  }
  let text = phrases.slice(0, 5).join('、')
  if (phrases.length > 5) text += ' 等'
  if (!text && failed) text = failed + ' 项操作失败'
  if (tools.length > 2) text += ' · ' + tools.length + ' 步'
  if (failed && text !== failed + ' 项操作失败') text += ' · ' + failed + ' 项失败'
  if (pending) text += ' · 未完成'
  return text || toolPurpose(tools[0])
}
// 收起态紧凑摘要（窄列优先保留结果/失败/步骤数）：只显示动作概括（如「读取、修改并运行测试」），
// 完整文件名/数量放在 title 与展开后的工具行里；失败/未完成后缀不被长文件名挤掉。
function processSummaryCompact(entries) {
  const tools = entries.filter((e) => e.type === 'tool').map((e) => e.t)
  if (!tools.length) {
    const parts = []
    if (entries.some((e) => e.type === 'steer')) parts.push('指令')
    if (entries.some((e) => e.type === 'diff')) parts.push('修改')
    if (entries.some((e) => e.type === 'prose')) parts.push('说明')
    return (parts.join('、') || '过程')
  }
  const verbs = []
  const push = (v) => { if (v && !verbs.includes(v)) verbs.push(v) }
  let failed = 0, pending = 0
  for (const t of tools) {
    // 失败/未完成工具仍计入动作概括（如「运行测试 · 1 项失败」），由后缀如实标明失败/未完成，不推断成功。
    if (t.error) failed++
    else if (!t.done) pending++
    const name = t.name || ''
    if (name === 'read') push('读取')
    else if (name === 'edit') push('修改')
    else if (name === 'write') push('写入')
    else if (name === 'bash') {
      const cmd = String(t.args?.command || '')
      if (/\b(node\s+--test|npm\s+(run\s+)?test|pnpm\s+(run\s+)?test|yarn\s+test|pytest|vitest|jest)\b|\.test\.[cm]?[jt]sx?\b|validate\.test/i.test(cmd)) push('运行测试')
      else push('执行命令')
    } else if (name === 'grep') push('搜索')
    else if (name === 'find') push('查找文件')
    else if (name === 'ls') push('查看目录')
    else push(toolPurpose(t).split(' ')[0] || '操作')
  }
  // 动作过多时优先保留结果性动作（运行测试 / 修改 / 写入 / 执行命令），最多 3 个并按原时序排列；其余以「等」概括。
  let shown = verbs
  let more = false
  if (shown.length > 3) {
    const PRIORITY = ['运行测试', '修改', '写入', '执行命令']
    const picked = PRIORITY.filter((v) => shown.includes(v)).slice(0, 3)
    for (const v of shown) {
      if (picked.length >= 3) break
      if (!picked.includes(v)) picked.push(v)
    }
    shown = shown.filter((v) => picked.includes(v))
    more = shown.length < verbs.length
  }
  let text
  if (shown.length <= 1) text = shown[0] || ''
  else if (shown.length === 2) text = shown[0] + '并' + shown[1]
  else text = shown.slice(0, -1).join('、') + '并' + shown[shown.length - 1]
  if (more) text += '等'
  if (!text && failed) text = failed + ' 项操作失败'
  if (tools.length > 2) text += ' · ' + tools.length + ' 步'
  if (failed && text !== failed + ' 项操作失败') text += ' · ' + failed + ' 项失败'
  if (pending) text += ' · 未完成'
  return text || '过程'
}
function toolImagesHtml(t, keyBase) {
  if (typeof window.OutputUI?.toolImagePlaceholder !== 'function' || !Array.isArray(t.images) || !t.images.length) return ''
  const imgs = t.images.filter((im) => im && /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i.test(String(im.mimeType || im.mime || '')))
  return imgs.map((im) => {
    const index = Number.isInteger(im.index) ? im.index : 0
    const label = (toolPurpose(t) || t.name || '工具') + (imgs.length > 1 ? ' · 图片 ' + (index + 1) : ' · 图片')
    return window.OutputUI.toolImagePlaceholder({ key: 'tool:' + keyBase + ':' + index, toolCallId: t.id, index, alt: label, name: label, mime: im.mimeType || im.mime, size: im.size })
  }).join('')
}
function toolRowHtml(t, i, k, ctx) {
  const info = toolDiffInfo(t, ctx)
  const failed = !!t.error || !!info?.failed
  const editLike = !failed && info && (info.kind === 'edit' || info.kind === 'write')
  // 同名文件用最短唯一尾路径区分（三个 index.js → client/index.js 等）；失败时仍可读具体文件。
  const path = normRelPath(info?.path || toolPathOf(t, ctx))
  const display = (ctx?.labels?.get(path) || baseName(path) || '文件')
  const fileVerb = editLike
    ? (info.kind === 'write' ? '已写入 ' : '已编辑 ')
    : t.name === 'read' ? '读取 ' : t.name === 'edit' ? '编辑 ' : t.name === 'write' ? '写入 ' : ''
  const title = fileVerb ? fileVerb + display : toolPurpose(t)
  // 契约：单次 op 的 added/removed 为 null（未知/二进制/超限）时不显示数字，不得写 0。
  const stat = editLike && Number.isFinite(info.added) && Number.isFinite(info.removed)
    ? '<span class="tool-stat"><span class="ok change">+' + info.added + '</span><span class="error change">−' + info.removed + '</span></span>'
    : ''
  const body = []
  if (info?.diffs?.length) {
    for (const d of info.diffs) body.push('<div class="tool-diff" data-message="' + d.idx + '">' + diff(d.m, d.idx) + (d.m.truncated ? '<p class="hint">差异已截断</p>' : '') + '</div>')
  }
  if (!info?.diffs?.length) {
    const cmd = commandText(t)
    const highlighted = t.name === 'bash' ? cmd.split('\n').map((l) => syntax(l, 'sh')).join('\n') : esc(cmd)
    body.push('<pre class="cmd">' + highlighted + '</pre>' + (t.output ? '<pre class="output">' + esc(t.output) + '</pre>' : (t.done ? '' : '<p class="hint">执行中…</p>')))
    if (editLike && info?.status === 'net-zero') body.push('<p class="hint">无内容变化（净零）</p>')
    body.push(toolImagesHtml(t, i + ':' + k))
  } else if (t.images?.length) {
    body.push(toolImagesHtml(t, i + ':' + k))
  }
  return '<details data-detail="tool-' + i + '-' + k + '" data-message="' + i + '" class="tool' + (failed ? ' errored' : '') + '"><summary>' +
    '<span class="ellipsis grow">' + esc(title) + '</span>' + stat +
    (failed ? '<span class="tool-err">失败</span>' : '') +
    icon('chevron-right', 'arrow') +
    '</summary><div class="tool-body">' + body.join('') +
    (failed ? '<p class="tool-error">执行失败' + (t.output ? '，见上方输出' : '') + '</p>' : '') +
    '</div></details>'
}
function processProseHtml(m, i) {
  const blocks = bashBlocks(m.text)
  // 面向用户的独立 artifact 不放进过程组（见 turnHtml 的 turn-artifact），这里只保留过程文字；
  // 带 artifact 的消息其 tests 也随 artifact 一起展示，避免重复。
  return '<div class="turn-prose" data-message="' + i + '">' +
    (m.role === 'error' ? '<div class="md error">' + rich(m.text) + '</div>' : '<div class="md">' + assistantRich(m.text) + '</div>') +
    (blocks.length ? '<div class="row run-blocks">' + blocks.map((command) => btn('runblock', icon('play') + '运行命令', 'outline tiny', JSON.stringify({ command, cwd: s.cwd }))).join('') + '</div>' : '') +
    (m.tests && !m.artifact ? '<div class="row test">' + icon('circle-check') + '全部 ' + m.tests + ' 项测试通过</div>' : '') +
    '</div>'
}
function steerHtml(m, i) {
  return '<div class="turn-prose turn-steer" data-message="' + i + '">' +
    (m.text ? '<div class="bubble">' + esc(m.text) + '</div>' : '') + messageAttachments(m) + '</div>'
}
function standaloneDiffHtml(m, i) {
  const c = diffCounts(m.lines)
  const ext = fileType(m.file || '')
  return '<details class="diff-fold" data-detail="diff-' + i + '" data-message="' + i + '"><summary>' +
    '<span class="filetype" data-ext="' + esc(ext) + '">' + esc(ext.toUpperCase()) + '</span>' +
    '<span class="fileName ellipsis grow">' + esc(m.file || '') + '</span>' +
    '<span class="ok change">+' + c.added + '</span><span class="error change">−' + c.removed + '</span>' +
    icon('chevron-right', 'arrow') +
    '</summary><div class="diff-fold-body">' + diff(m, i) + (m.truncated ? '<p class="hint">差异已截断</p>' : '') + '</div></details>'
}
function turnProcessEntries(turn, ctx, finalIndex) {
  const entries = []
  let k = 0
  for (const i of turn.indices) {
    const m = s.messages[i]
    if (m.role === 'plan') continue // 计划/审批卡保持可见，不藏进过程
    if (m.role === 'user') {
      if (m.steering) entries.push({ type: 'steer', m, i })
      continue
    }
    if (m.role === 'diff') {
      const tc = m.toolCallId || m.toolCallID || ctx.opsByDiffId.get(m.id)?.toolCallId || ''
      if (!tc || !ctx.diffByTool.has(tc)) entries.push({ type: 'diff', m, i })
      continue
    }
    if (m.role === 'assistant' || m.role === 'error') {
      const isFinal = i === finalIndex
      if (!isFinal && (String(m.text || '').trim() || m.tests)) entries.push({ type: 'prose', m, i })
      for (const t of m.tools || []) entries.push({ type: 'tool', t, i, k: k++, path: toolPathOf(t, ctx) })
    }
  }
  return entries
}
function turnProcessHtml(turn, ctx, entries) {
  const running = data.busy.includes(id) && entries.some((e) => e.type === 'tool' && e.t && !e.t.done)
  let summary, fullSummary
  if (running) {
    const tools = entries.filter((e) => e.type === 'tool').map((e) => e.t)
    const at = tools.findLast((t) => !t.done) || tools[0]
    summary = toolPurpose(at) + '  ' + Math.max(0, Math.round((Date.now() - turnStartTime(turn.key)) / 1000)) + 's'
    fullSummary = summary
  } else {
    // 收起态显示紧凑动作概括（失败/步骤不被长文件名截断）；完整内容在 title 与展开后的工具行中。
    summary = processSummaryCompact(entries)
    fullSummary = processSummary(entries)
  }
  const rows = entries.map((e) => {
    if (e.type === 'tool') return toolRowHtml(e.t, e.i, e.k, ctx)
    if (e.type === 'prose') return processProseHtml(e.m, e.i)
    if (e.type === 'diff') return standaloneDiffHtml(e.m, e.i)
    if (e.type === 'steer') return steerHtml(e.m, e.i)
    return ''
  }).join('')
  return '<details class="turn-process' + (running ? ' active' : '') + '" data-detail="turn-' + turn.start + '">' +
    '<summary><span class="tools-head ellipsis" title="' + esc(fullSummary) + '">' + esc(summary) + '</span>' + icon('chevron-right', 'arrow') + '</summary>' +
    '<div class="tool-list">' + rows + '</div></details>'
}
// 检查点面板 / 本轮文件审阅：复用 B 的 ReviewUI（独立模块），容器为现有 show 对话框。
function afterCheckpointRestore() {
  gitCwd = ''
  gitInfo = { current: '', local: [] }
  if (panelMode === 'files' && refreshFileScope()) void loadInspectorPanel()
  render()
  if (panelMode === 'changes') void loadInspectorPanel()
  if (id && !draft) void refreshContext(id, true)
}
function openCheckpointPanel({ start = null, review = false } = {}) {
  if (!s || draft) return toast('请先打开会话')
  if (typeof window.ReviewUI?.renderCheckpoints !== 'function') return toast('审阅与检查点模块未加载')
  const turns = typeof turnRanges === 'function' ? turnRanges() : []
  const turn = start != null ? turns.find((t) => t.start === start) : turns[turns.length - 1]
  const owner = id
  const ctx = {
    session: s,
    start: turn?.start ?? 0,
    end: turn?.end ?? Math.max(0, s.messages.length - 1),
    messageId: (turn?.userIndex >= 0 ? s.messages[turn.userIndex]?.id : '') || '',
    onRefresh: () => {},
    onRestored: () => afterCheckpointRestore(),
  }
  const reviewHtml = review && turn ? window.ReviewUI.renderTurnReview(s, ctx.start, ctx.end) : ''
  show('检查点 · ' + (s.title || ''), '<div id="reviewRoot" class="review-root">' + (reviewHtml || (review ? '<p class="hint">本轮没有可审阅的文件变更记录（仅覆盖有记录的 write/edit 改动）。</p>' : '')) + '<div class="rv-cp-loading"><p class="hint">正在读取检查点…</p></div></div>', null, null)
  // 复用现有 #modal：用语义类交给 B 的 review-ui.css 宽屏布局；关闭/切换时统一清理，不写死内联宽度。
  modal.classList.add('review-wide')
  modal.dataset.reviewMode = review ? 'review' : 'checkpoints'
  const root = modal.querySelector('#reviewRoot')
  if (!root) return
  // 审阅入口聚焦本轮审阅内容；检查点入口聚焦命名输入。
  requestAnimationFrame(() => {
    if (!modal.open || !root.isConnected) return
    const target = review
      ? (modal.querySelector('.rv-review .rv-file.active') || modal.querySelector('.rv-review .rv-mode.active') || modal.querySelector('.rv-review'))
      : modal.querySelector('[data-rv-cpname]')
    if (target?.focus) target.focus({ preventScroll: true })
  })
  window.ReviewUI.bind(root, ctx)
  void (async () => {
    let list = []
    let unavailable = ''
    try { list = await api('checkpoint_list', { id: owner }) } catch (e) { unavailable = (e && e.message) || '接口不可用' }
    if (!root.isConnected || id !== owner || draft) return
    const tmp = document.createElement('div')
    tmp.innerHTML = window.ReviewUI.renderCheckpoints(ctx.session, Array.isArray(list) ? list : [], unavailable ? { unavailable } : {})
    root.querySelector('.rv-cp-loading')?.replaceWith(tmp.firstElementChild)
    localIcons(root)
    // 检查点入口在列表渲染完成后聚焦命名输入（审阅入口已聚焦审阅区，不抢焦点）。
    if (!review && modal.open && root.isConnected) modal.querySelector('[data-rv-cpname]')?.focus({ preventScroll: true })
  })()
}
function turnFinalHtml(m, i, turn) {
  const blocks = bashBlocks(m.text)
  const busy = data.busy.includes(id)
  const changesHtml = typeof window.TurnChanges?.render === 'function' ? window.TurnChanges.render(s, turn.start, turn.end) || '' : ''
  const hasChanges = !!(turn.userMsg?.turnChanges && turn.userMsg.turnChanges.status && turn.userMsg.turnChanges.status !== 'none' && Array.isArray(turn.userMsg.turnChanges.files) && turn.userMsg.turnChanges.files.length)
  const controls = '<div class="controls">' + ib('copy', 'copy', '复制回复', i) +
    (m.id && !busy ? ib('forkturn', 'git-fork', '从此处创建分支', i) : '') +
    (hasChanges ? ib('turnreview', 'columns-2', '审阅本轮文件变更', turn.start, 'tiny') : '') +
    (!busy ? ib('checkpoints', 'bookmark', '检查点…', turn.start, 'tiny') : '') +
    (m.role === 'error' ? btn('modelsettings', '连接模型', 'link') : '') + '</div>'
  return '<div data-message="' + i + '" class="turn-final">' +
    '<div class="md ' + (m.role === 'error' ? 'error' : '') + '">' + (m.role === 'error' ? rich(m.text) : assistantRich(m.text)) + '</div>' +
    (blocks.length ? '<div class="row run-blocks">' + blocks.map((command) => btn('runblock', icon('play') + '运行命令', 'outline tiny', JSON.stringify({ command, cwd: s.cwd }))).join('') + '</div>' : '') +
    (m.tests ? '<div class="row test">' + icon('circle-check') + '全部 ' + m.tests + ' 项测试通过</div>' : '') +
    (m.artifact ? artifactCard(m.artifact, i) : '') +
    (changesHtml ? '<div class="turn-changes-slot" data-turn-changes="' + esc(turn.key) + '">' + changesHtml + '</div>' : '') +
    controls +
    turnActions(turn.userMsg || m, i) +
    '</div>'
}
function turnFallbackControls(turn) {
  const busy = data.busy.includes(id)
  let lastIdx = -1
  for (const i of turn.indices) {
    const m = s.messages[i]
    if (m.role === 'assistant' || m.role === 'error') lastIdx = i
  }
  if (lastIdx < 0) return ''
  const m = s.messages[lastIdx]
  return '<div class="controls">' + (m.id && !busy ? ib('forkturn', 'git-fork', '从此处创建分支', lastIdx) : '') +
    (!busy ? ib('checkpoints', 'bookmark', '检查点…', turn.start, 'tiny') : '') + '</div>' +
    turnActions(turn.userMsg || m, lastIdx)
}
function turnHtml(turn, live) {
  if (live) return turn.indices.map((i) => messageView(s.messages[i], i, turn.userMsg)).join('')
  const ctx = turnContext(turn)
  const finalIndex = turnFinalIndex(turn)
  const entries = turnProcessEntries(turn, ctx, finalIndex)
  const plans = turn.indices.filter((i) => s.messages[i].role === 'plan')
  const processHtml = entries.length ? turnProcessHtml(turn, ctx, entries) : ''
  const userHtml = turn.userIndex >= 0 ? '<div data-message="' + turn.userIndex + '" class="turn-user">' + userMessage(s.messages[turn.userIndex], turn.userIndex) + '</div>' : ''
  const plansHtml = plans.map((i) => '<div data-message="' + i + '">' + planCard(s.messages[i]) + '</div>').join('')
  // 面向用户的独立 artifact（含无正文的纯产物消息）默认在过程之外，按消息顺序只出现一次；
  // 保留 data-message 锚点与 artifactCard 操作，不复制过程正文；工具原始输出仍归工具行。
  const artifactIdx = turn.indices.filter((i) => i !== finalIndex && s.messages[i]?.role === 'assistant' && s.messages[i].artifact)
  const artifactsHtml = artifactIdx
    .map((i) => {
      const m = s.messages[i]
      return '<div data-message="' + i + '" class="turn-artifact">' + artifactCard(m.artifact, i) +
        (m.tests ? '<div class="row test">' + icon('circle-check') + '全部 ' + m.tests + ' 项测试通过</div>' : '') +
        '</div>'
    })
    .join('')
  const finalHtml = finalIndex != null ? turnFinalHtml(s.messages[finalIndex], finalIndex, turn) : ''
  // 无最终正文的轮次（仅工具/中断）也要把轮末文件汇总插在过程之后、controls 之前，每轮只调用一次。
  const fallbackChanges = finalIndex == null && typeof window.TurnChanges?.render === 'function' ? window.TurnChanges.render(s, turn.start, turn.end) || '' : ''
  const fallback = finalIndex == null
    ? (fallbackChanges ? '<div class="turn-changes-slot" data-turn-changes="' + esc(turn.key) + '">' + fallbackChanges + '</div>' : '') + turnFallbackControls(turn)
    : ''
  const who = (processHtml || finalHtml || artifactsHtml) && turn.userIndex >= 0 ? '<div class="who">' + logo + '</div>' : ''
  return '<section class="turn" data-turn="' + esc(turn.key) + '">' + userHtml + plansHtml + who + processHtml + artifactsHtml + finalHtml + fallback + '</section>'
}
function revealMessageEl(i) {
  const el = feed.querySelector('[data-message="' + i + '"]')
  if (!el) return null
  let p = el.parentElement
  while (p && p !== feed) {
    if (p.tagName === 'DETAILS' && !p.open) p.open = true
    p = p.parentElement
  }
  return el
}

let actLayout = { groups: [], live: null }
let lastLiveStart = -2, lastBusy = false, liveDirty = false
function refreshLayout() { actLayout = activityLayout() }
// The live activity group sits below the W dragon, above the input. When prose
// follows, it archives inline (same stable key preserves the user's expand state).
function renderLive() {
  const box = $('#live-group')
  if (!box) return
  const open = [...box.querySelectorAll('[open][data-detail]')].map((x) => x.dataset.detail)
  box.innerHTML = actLayout.live ? calls(actLayout.live, { live: true }) : ''
  for (const key of open) { const d = box.querySelector('[data-detail="' + key + '"]'); if (d) d.open = true }
  // 空闲且无实时工具组时隐藏 live-area（避免空容器占位）；运行中即使尚无工具也保留小龙区域。
  const area = box.parentElement
  if (area) area.hidden = !actLayout.live && !data.busy.includes(id)
  localIcons(box)
}
// Editing stays local until send. Keep any unfinished composer text for
// the original conversation, even if the user visits another session.
const revisions = new Map()
function editingTurn() {
  return mode === 'chat' && !draft ? revisions.get(id) : undefined
}
async function showRewind(message) {
  const owner = id
  const request = { id: owner, messageId: message.id }
  const preview = await api('rewind_preview', request)
  if (id !== owner || modal.open || data.busy.includes(owner)) return
  const files = preview.files
  const conflict = files.some((file) => file.conflict)
  const labels = { replace: '替换', restore: '恢复', delete: '删除' }
  const disabled = files.length ? '' : ' disabled'
  const list = files.map((file) => '<li>' + icon('file-code') +
    '<span class="grow">' + esc(file.path) +
    (file.conflict ? '<small>另有修改</small>' : '') + '</span><span class="rewind-action" data-kind="' +
    esc(file.action) + '">' + labels[file.action] + '</span></li>').join('')
  show('回退到这条消息之前？',
    '<div class="rewind-text">' + esc(message.text) + '</div>' +
    '<label for="restore-mode">回退范围</label><select id="restore-mode" name="mode">' +
    '<option value="both"' + disabled + '>代码和对话</option>' +
    '<option value="conversation"' + (conflict || !files.length ? ' selected' : '') + '>仅对话</option>' +
    '<option value="code"' + disabled + '>仅代码</option></select>' +
    (preview.reason ? '<p>' + esc(preview.reason) + '</p>' : '') +
    '<div class="rewind-files"><div class="rewind-count">将更改 ' + files.length + ' 个文件</div>' +
    '<ul>' + list + '</ul><p>仅恢复 Wyrm 编辑、写入工具记录的文件。列出的文件会被替换、恢复或删除，Git 提交和暂存区不变。</p>' +
    (conflict ? '<label class="confirm-overwrite"><input type="checkbox" name="overwrite">我确认覆盖标记为「另有修改」的文件</label>' : '') +
    '</div><p class="rewind-result"></p>', '回退', async (values) => {
      if (owner !== id || !modal.open || !form.isConnected) return false
      const scope = values.mode
      const overwrite = values.overwrite === 'on'
      if (scope !== 'conversation' && conflict && !overwrite) return false
      for (const button of form.querySelectorAll('button, select, input')) button.disabled = true
      try {
        const result = await api('rewind', { ...request, mode: scope, token: preview.token, overwrite, keepAttachments: typeof attPendingIds === 'function' ? attPendingIds() : [] })
        modal.close()
        if (scope !== 'code') {
          drafts.set(result.id, message.text)
          if (owner === id) {
            input.value = message.text
            fileItems = filePreview = null
            sticky = true
            render()
            input.oninput()
            input.focus()
            input.setSelectionRange(input.value.length, input.value.length)
          }
        } else if (owner === id) {
          fileItems = filePreview = null
          if (panelMode === 'changes' || panelMode === 'files') inspector()
        }
        toast(scope === 'conversation' ? '已在当前会话回退对话' :
          '已恢复 ' + result.files + ' 个文件' + (scope === 'code' ? '，对话未改变' : '，对话已回退'))
      } catch (error) {
        for (const button of form.querySelectorAll('button, select, input')) button.disabled = false
        update()
        toast(error.message)
      }
      return false
    })
  const form = modal.querySelector('form')
  const select = form.querySelector('#restore-mode')
  const consent = form.querySelector('[name="overwrite"]')
  const update = () => {
    const code = select.value !== 'conversation'
    form.querySelector('.rewind-files').hidden = !code
    form.querySelector('.rewind-result').textContent = select.value === 'code' ? '保留完整对话，不会重新发送消息。' :
      '当前会话将移除这条消息和后续对话，原文放回输入框。已有分支不受影响。'
    form.querySelector('.submit .primary').disabled = code && conflict && !consent?.checked
  }
  form.onchange = update
  update()
  select.focus()
}
function beginRevision(message) {
  if (data.busy.includes(id) || !message?.id || message.role !== 'user' || message.steering) return
  const previous = revisions.get(id)
  if (previous) return toast('请先取消当前编辑')
  // 附件随编辑一起管理：原消息附件预填为待发送芯片，可增删后重发。
  // 进入编辑前未发送的附件保留在 revisions 里，取消编辑时原样恢复（不丢附件）。
  const previousAttachments = attPending.get(id) || []
  attPending.set(id, (message.attachments || []).map((aid) => {
    const meta = attMetaCache.get(aid) || {}
    return { uid: crypto.randomUUID(), id: aid, name: meta.name || '附件', mimeType: meta.mimeType || '', size: meta.size || 0, source: meta.source || 'local', status: 'ready' }
  }))
  revisions.set(id, { messageId: message.id, previous: input.value, previousAttachments })
  input.value = message.text
  render()
  input.oninput()
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
}
function cancelRevision() {
  const edit = editingTurn()
  if (!edit || edit.sending) return
  revisions.delete(id)
  const currentList = attPending.get(id)
  // 取消编辑：恢复进入编辑前的待发送附件；编辑期间新加的未发送附件回收（原消息预填附件仍被
  // 历史消息引用，跳过）。
  const keep = edit.previousAttachments || []
  if (keep.length) attPending.set(id, keep)
  else attPending.delete(id)
  if (currentList) {
    const keepUids = new Set(keep.map((x) => x.uid))
    const original = new Set(s.messages.find((m) => m.id === edit.messageId)?.attachments || [])
    attReleaseEntries(currentList.filter((x) => !keepUids.has(x.uid)), original)
  }
  input.value = edit.previous
  render()
  input.oninput()
  input.focus()
}
function renderRevision() {
  const edit = editingTurn()
  const bar = $('#revision')
  bar.hidden = !edit
  if (!edit) { bar.replaceChildren(); return }
  const target = s.messages.find((m) => m.id === edit.messageId)
  bar.innerHTML = icon('pencil') + '<div class="grow"><b>正在编辑已发送的消息</b>' +
    '<small>发送后替换这条消息和后续对话。文件改动不会撤销。</small></div>' +
    btn('cancelrevision', '取消', 'outline tiny')
  if (!target) bar.querySelector('b').textContent = '原消息已移除，请取消编辑'
}
function userMessage(m, i) {
  const time = m.time ? new Date(m.time) : null
  const age = time ? Math.floor((Date.now() - time.getTime()) / 60000) : 0
  const stamp = time && Number.isFinite(age) ? '<time title="' + esc(time.toLocaleString()) + '">' +
    esc(age < 1 ? '刚刚' : age < 60 ? age + ' 分钟前' : time.toLocaleString('zh-CN', {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })) + '</time>' : ''
  const canChange = m.id && !m.steering && !data.busy.includes(id) && !editingTurn()
  // 同一轮的回复末尾已有「从此处创建分支」（语义相同）：有回复时用户消息不再重复放分支按钮；
  // 无回复/被中断等没有回复末尾入口的轮次仍保留用户消息上的分支入口。
  return (m.text ? '<div class="bubble">' + esc(m.text) + '</div>' : '') + messageAttachments(m) + '<div class="user-actions">' + stamp +
    (canChange ? (turnHasReplyAfter(i) ? '' : ib('forkturn', 'git-fork', '从本轮回复后创建分支', i)) +
      ib('rewind', 'rotate-ccw', '回退到发送这条消息之前', i) +
      ib('editturn', 'pencil', '编辑并重新发送', i) : '') +
    ib('copy', 'copy', '复制消息', i) + '</div>'
}
// 离线横幅：会话所属环境未连接时，历史仍可查看，可一键重连或切换环境。
function envOfflineBanner() {
  if (draft || !s) return ''
  const envId = envIdOf(s)
  if (envId === 'local') return ''
  const env = envOf(envId)
  const state = envStateOf(envId)
  if (state === 'connected' || state === 'connecting' || state === 'deploying') return ''
  return '<div class="env-banner" role="status">' + icon('wifi-off') +
    '<span class="grow">运行环境「' + esc(env?.name || '已移除的环境') + '」当前未连接，历史仍可查看。</span>' +
    (env ? btn('envreconnect', icon('refresh-cw') + '重连', 'outline tiny', envId) : '') +
    btn('environmentpick', icon('server') + '切换环境', 'outline tiny') +
    '</div>'
}
function thread() {
  if (draft) return ''
  const banner = envOfflineBanner()
  if (!s.messages.length)
    return (
      banner +
      '<div class="welcome">' +
      logo +
      '<h2>从哪里开始？</h2><p>' +
      esc(project(s.cwd).name) +
      ' · ' +
      (s.model ? '描述你要完成的任务' : '直接使用本地工具，或连接模型开始对话') +
      '</p><div class="row">' +
      btn('quick', icon('folder-search') + '分析项目', 'outline', '/scan') +
      btn('plan', icon('list-checks') + '制定计划', 'outline') +
      btn('flows', icon('workflow') + '运行工作流', 'outline') +
      '</div></div><div id="timeline">' +
      timeline() +
      '</div>'
    )
  refreshLayout()
  const busy = data.busy.includes(id)
  const turns = turnRanges()
  // 运行中的最后一轮沿用逐条消息渲染（实时工具组在底部 live-area 展示小龙与当前动作），
  // 轮结束后整轮归并为「过程摘要 + 最终回答 + 轮末文件汇总」，不重复。
  return banner + turns.map((t, idx) => turnHtml(t, busy && idx === turns.length - 1)).join('') +
    '<div id="timeline">' + timeline() + '</div>' +
    '<div id="live-area"' + (busy ? '' : ' hidden') + '><div id="live-group"></div></div>'
}
const currentRun = () => history || (s.lastRun?.workflowId === current()?.id ? s.lastRun : null)
const badgeOf = (c) =>
  c.runId
    ? '<span class="badge">' + esc(c.runId.slice(0, 8) + (c.nodeId ? '·' + c.nodeId : '')) + '</span>'
    : ''
function groupBy(list, key) {
  const m = new Map()
  for (const x of list) {
    const k = key(x)
    if (k == null) continue
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(x)
  }
  return m
}
// One pass over children builds every lookup the timeline and tree need;
// hundreds of accumulated subagents no longer cause O(n²) rescans per render.
function childIndexes() {
  const ids = new Set(s.children.map((c) => c.id))
  return {
    byParent: groupBy(
      s.children.filter((c) => ids.has(c.parentId)),
      (c) => c.parentId,
    ),
    byStep: groupBy(s.children, (c) => c.stepId),
    roots: s.children.filter((c) => !ids.has(c.parentId)),
  }
}
// Vertical stepper mirroring the inspector: plan steps in chat mode, DAG run
// nodes in workflow mode. Dots nest subagents, progress and artifacts.
function timeline() {
  const isFlow = mode === 'flows'
  const run = isFlow ? currentRun() : null
  const items = isFlow ? run?.nodes || current()?.nodes || [] : s.plan
  if (!items.length) return ''
  const idx = childIndexes()
  const runId = run?.id || s.lastRun?.id
  const done = items.filter((x) => x.status === 'completed').length
  // 非 Flow 计划：会话当前未运行时，历史遗留的 in_progress/retrying 只表示「上次记录」，
  // 不显示旋转图标或「执行中」语义（与右栏 R 的 historical 处理一致）。
  const live = isFlow || !!data.busy?.includes(id)
  const rows = items
    .map((item) => {
      const status = item.status || 'pending'
      const historical = !live && (status === 'in_progress' || status === 'retrying')
      const kids = isFlow
        ? idx.roots.filter((c) => c.runId === runId && c.nodeId === item.id)
        : idx.byStep.get(item.id) || []
      const dur =
        item.finishedAt && item.startedAt ? ((item.finishedAt - item.startedAt) / 1000).toFixed(1) + 's' : ''
      const prog = item.progress
      return (
        '<div class="tl-item ' +
        esc(historical ? 'historical' : status) +
        '" data-tl="' +
        esc(item.id) +
        '"><button type="button" class="tl-dot" data-a="' +
        (isFlow ? 'tlnode' : 'tlstep') +
        '" data-v="' +
        esc(item.id) +
        '" title="' +
        esc((historical ? '上次记录：' : '') + (label[status] || status) + ' · 点击在右栏定位') +
        '">' +
        icon(historical ? 'history' : symbol[status] || 'circle') +
        '</button><div class="tl-body"><div class="tl-title"><span class="ellipsis">' +
        esc(item.title || item.id) +
        '</span>' +
        (item.attempt > 1 ? '<span class="tag">第 ' + item.attempt + ' 次尝试</span>' : '') +
        (dur ? '<small>' + dur + '</small>' : '') +
        '</div>' +
        (prog
          ? '<div class="tl-progress">' +
            esc(prog.summary || '') +
            (prog.total ? ' · ' + (prog.done ?? 0) + '/' + prog.total : '') +
            '</div>'
          : '') +
        kids.map((c) => childDot(c, idx.byParent, live)).join('') +
        (isFlow && item.artifact ? artifactCard(item.artifact, 'tl-' + item.id) : '') +
        '</div></div>'
      )
    })
    .join('')
  return (
    '<details' + (isFlow || done < items.length ? ' open' : '') + ' class="timeline" data-detail="timeline"><summary>' +
    icon('list-tree') +
    (isFlow ? '执行时间线 · ' + esc(current()?.name || '') : '执行时间线') +
    '<span class="tag">' +
    done +
    ' / ' +
    items.length +
    '</span>' +
    icon('chevron-right', 'arrow') +
    '</summary><div class="tl-track">' +
    rows +
    '</div></details>'
  )
}
function childDot(c, byParent, live = true) {
  const descendants = byParent.get(c.id) || []
  const status = c.status || 'pending'
  const historical = !live && (status === 'in_progress' || status === 'retrying')
  return (
    '<div class="tl-child ' +
    esc(historical ? 'historical' : status) +
    '"><button type="button" class="tl-dotbtn" data-a="log" data-v="' +
    esc(c.id) +
    '">' +
    icon(historical ? 'history' : symbol[status] || 'bot') +
    '<span class="ellipsis">' +
    esc(childName(c)) +
    '</span>' +
    badgeOf(c) +
    '<small>' +
    esc((historical ? '上次记录：' : '') + (label[status] || status)) +
    '</small></button>' +
    descendants.map((x) => childDot(x, byParent, live)).join('') +
    '</div>'
  )
}
function refreshTimeline() {
  const box = browsing() ? $('#directoryTimeline') : $('#timeline')
  if (!box) return
  const open = box.querySelector('.timeline')?.open
  box.innerHTML =
    browsing() && (mode !== 'flows' || !currentRun() || !visibleItems().length) ? '' : timeline()
  const details = box.querySelector('.timeline')
  if (details && open != null) details.open = open
  localIcons(box)
}
function flash(el) {
  if (!el) return
  el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  el.classList.add('flash')
  setTimeout(() => el.classList.remove('flash'), 1400)
}
function chapters() {
  const result = []
  for (let i = 0; i < (s.messages || []).length; i++) {
    const m = s.messages[i]
    if (m.role !== 'user') continue
    result.push({ turnId: m.turnId || m.id, title: String(m.text || '').replace(/\s+/g, ' ').slice(0, 40), index: i })
  }
  return result
}
function chapterBar() {
  const list = chapters()
  if (list.length < 2) return ''
  return (
    '<div class="chapter-bar">' +
    icon('list-tree') +
    list
      .map((c, i) => btn('chapter', String(i + 1) + '. ' + c.title, 'chapter', c.turnId, c.title))
      .join('') +
    '<span class="grow"></span>' +
    btn('detail', ({ compact: '精简', standard: '标准', full: '完整' })[detailLevel], 'outline tiny') +
    '</div>'
  )
}
function turnActions(m, i) {
  const rawActions = Array.isArray(m.actions) ? m.actions : []
  if (!rawActions.length && dismissedActions.has(m.turnId)) return ''
  if (rawActions.length && dismissedActions.has(m.turnId)) return ''
  // 轮末已有文件汇总（turnChanges 会渲染）时，「查看变更」与汇总重复 → 去掉；
  // 仅在有实际可操作项或有意义用量（>0）时展示该栏；无动作且用量为 0/缺失时不出现独立空栏。
  const hasSummary = !!(m.turnChanges && m.turnChanges.status && m.turnChanges.status !== 'none')
  const actions = rawActions.filter((a) => !(hasSummary && a.action === 'panel' && a.value === 'changes' && /查看变更/.test(a.label || '')))
  const at = s.messages.indexOf(m)
  const usage = s.messages.slice(at >= 0 ? at : 0, Math.max(0, i) + 1).findLast((x) => x.usage)?.usage
  const tokens = usage?.totalTokens
  const hasUsage = Number.isFinite(tokens) // 含 0：有动作时准确显示 tokens 0
  const meaningfulUsage = hasUsage && tokens > 0
  if (!actions.length && !meaningfulUsage) return ''
  return (
    '<div class="turn-actions">' +
    actions.map((a) => btn(a.action, a.label, 'outline tiny', a.value || '')).join('') +
    (hasUsage ? '<small>tokens ' + tokens + '</small>' : '<small>用量未知</small>') +
    (actions.length ? ib('dismissactions', 'x', '关闭后续动作', m.turnId, 'tiny') : '') +
    '</div>'
  )
}
function messageView(m, i, turn) {
  const next = s.messages[i + 1]
  const end = !next || turnKeyAt(i + 1) !== turnKeyAt(i)
  return '<div data-message="' + i + '">' + messageBody(m, i) + (end ? turnActions(turn || m, i) : '') + '</div>'
}
const approvalLabel = { drafting: '草稿', awaiting: '待批准', approved: '已批准', closed: '已结束' }
function planCard(m) {
  return (
    '<div class="art plan-card"><summary>' +
    icon('list-checks') +
    '<span class="grow">执行计划 · ' +
    esc(approvalLabel[m.state] || m.state) +
    '</span></summary><ol>' +
    m.plan.map((step) => '<li>' + esc(step.title) + '</li>').join('') +
    '</ol>' +
    (m.state === 'awaiting' && m.approvalId === s.planApproval?.approvalId
      ? '<div class="row">' +
        btn('rejectplan', '拒绝', 'outline', m.approvalId) +
        btn('approveplan', '批准并执行', 'primary', m.approvalId) +
        '</div>'
      : '') +
    '</div>'
  )
}
function bashBlocks(text) {
  return [...String(text || '').matchAll(/```(?:bash|sh|shell)\n([\s\S]*?)```/g)].map((m) => m[1].trim())
}
function messageBody(m, i) {
  if (m.role === 'user') return userMessage(m, i)
  if (m.role === 'diff') return diff(m, i)
  if (m.role === 'plan') return planCard(m)
  const group = actLayout.groups.find((g) => g.start === i)
  const liveStart = actLayout.live?.start
  let prev = i - 1
  while (prev >= 0 && (s.messages[prev].steering || ['diff', 'plan'].includes(s.messages[prev].role))) prev--
  const start = prev < 0 || s.messages[prev].role === 'user'
  const end = !s.messages[i + 1] || turnKeyAt(i + 1) !== turnKeyAt(i)
  // 回复下方不再重复「从当前会话创建分支」（顶部已有整会话入口）：改为从此条回复处分叉。
  const controls = end
    ? '<div class="controls">' + ib('copy', 'copy', '复制回复', i) +
      (m.id && !data.busy.includes(id) ? ib('forkturn', 'git-fork', '从此处创建分支', i) : '') +
      (m.role === 'error' ? btn('modelsettings', '连接模型', 'link') : '') + '</div>'
    : ''
  if (isToolOnly(m)) {
    // Live group or merged continuation renders nothing inline; an archived
    // group renders once at its start message.
    if (!group || i === liveStart) return ''
    return (start ? '<div class="who">' + logo + '</div>' : '') + calls(group) + controls
  }
  const blocks = bashBlocks(m.text)
  return (
    (start ? '<div class="who">' + logo + '</div>' : '') +
    '<div class="md ' + (m.role === 'error' ? 'error' : '') + '">' + (m.role === 'error' ? rich(m.text) : assistantRich(m.text)) + '</div>' +
    (blocks.length
      ? '<div class="row run-blocks">' +
        blocks.map((command) => btn('runblock', icon('play') + '运行命令', 'outline tiny', JSON.stringify({ command, cwd: s.cwd }))).join('') +
        '</div>'
      : '') +
    (group && i !== liveStart ? calls(group) : '') +
    (m.tests ? '<div class="row test">' + icon('circle-check') + '全部 ' + m.tests + ' 项测试通过</div>' : '') +
    (m.artifact ? artifactCard(m.artifact, i) : '') +
    controls
  )
}
let inspectedScope
function fileScope() {
  return JSON.stringify([id, envIdOf(s), s?.cwd, s && sessionConfig().mode === 'full'])
}
function refreshFileScope() {
  // 归属键不含会话 id：同工作区会话切换时保留各自恢复的文件视图（与 stash/restore 一致）。
  const key = fileViewScope()
  if (key === inspectedScope) return false
  inspectedScope = key
  fileItems = filePreview = null
  if (previewData) {
    previewData = null
    if (terminalMax) { terminalMax = false; applyTerminalMax() }
  }
  filePath = ''
  return true
}
function inspector() {
  // 预览只由 wyrmClosePreview / 切会话关闭：切到其他标签页时保留 previewData，
  // 回到文件页可继续原来的预览（B22）。
  refreshFileScope()
  capturePanelScroll()
  const oldScroll = $('.dag-scroll')
  const pending = data.pending.find((x) => x.session === id)
  $('#inspector').innerHTML =
    mode === 'chat'
      ? (draft ? '' : inspectorNav()) +
        (draft
          ? '<div class="section ins-draft">' + insPermissionGroup() +
            '<p class="draft-permission-note">发送第一条消息后，这里会显示文件、变更、产物与终端。</p></div>'
          : panelMode === 'overview' ? '<div class="overview-scroll">' + overviewPanel() + '</div>' : '<div class="section panel-content"></div>')
      : '<div class="bar"><span class="grow">' +
        esc(mode === 'flows' ? '工作流详情' : mode === 'skills' ? '技能详情' : mode === 'search' ? '会话搜索' : '服务器详情') +
        '</span>' + ib('right', 'panel-right', '收起检查器') + '</div>' +
        (mode === 'skills' || mode === 'mcp' ? resourcePanel()
          : mode === 'search' ? '<div class="section"><h3>' + icon('search') + '本地会话搜索</h3><p class="hint">按标题、用户与助手正文做子串匹配；不检索工具参数或密钥。</p>' + btn('export', icon('download') + '导出当前会话', 'outline wide') + '</div>'
          : mode === 'flows' ? flowPanel() : '')
  if (mode === 'chat' || mode === 'flows') {
    const plan = s.plan || []
    const steps = [...$('#inspector').querySelectorAll('.step')]
    steps.forEach((el, i) => { if (plan[i]) el.dataset.step = plan[i].id })
  }
  const graph = $('.dag-scroll')
  if (graph && oldScroll) {
    graph.scrollLeft = oldScroll.scrollLeft
    graph.scrollTop = oldScroll.scrollTop
  }
  $('#approval').innerHTML = pending
    ? '<div class="approval">请求执行 ' +
      esc(pending.name) +
      '<p class="hint">运行环境：' + esc(envName(envIdOf(s))) + ' · 目标目录 ' + esc(s.cwd) + '</p>' +
      '<pre class="output">' +
      esc(pending.input) +
      '</pre><div class="row">' +
      btn('deny', '拒绝', 'outline', pending.id) +
      btn('allow', '仅允许一次', 'primary', pending.id) +
      '</div></div>'
    : ''
  bindInlinePlanEditor()
  localIcons($('#inspector'))
  localIcons($('#approval'))
  updateApprovalFloat()
  restorePanelScroll()
  if (!draft && mode === 'chat' && panelMode !== 'overview') void loadInspectorPanel()
}
async function loadInspectorPanel() {
  const box = $('#inspector .panel-content')
  if (!box) return
  box.classList.remove('preview-panel')
  if (panelMode === 'files' && previewData && window.PreviewWorkspace) {
    box.classList.add('preview-panel')
    box.innerHTML = window.PreviewWorkspace.renderHtml()
    window.PreviewWorkspace.bind(box)
    localIcons(box)
    restorePanelScroll()
    return
  }
  if (panelMode === 'changes') return loadChanges(box)
  box.innerHTML = '<p class="hint">加载中…</p>'
  try {
    if (panelMode === 'files') {
      if (filePreview) {
        box.innerHTML =
          '<div class="row">' + ib('fileback', 'arrow-left', '返回目录') + '<span class="ellipsis grow">' + esc(filePreview.path) + '</span>' + ib('downloadfile', 'download', '下载此文件', filePreview.path) + '</div>' +
          filePreviewHtml(filePreview) +
          (filePreview.truncated ? '<p class="hint">内容已截断</p>' : '') +
          ib('attachref', 'paperclip', '添加到对话（作为附件）', filePreview.path, 'outline wide')
      } else {
        if (!fileItems) {
          const scope = fileScope(), targetPath = filePath
          const result = await api('list_files', { relativePath: filePath })
          if (!box.isConnected || scope !== fileScope() || targetPath !== filePath) return
          fileItems = result
        }
        box.innerHTML = fileRows(fileItems.items, fileItems.nextCursor)
        // 拖拽上传：仅文件列表视图接受外部文件拖入。
        box.ondragover = (e) => {
          if (![...(e.dataTransfer?.types || [])].includes('Files')) return
          e.preventDefault()
          box.classList.add('drag-over')
        }
        box.ondragleave = (e) => {
          if (!box.contains(e.relatedTarget)) box.classList.remove('drag-over')
        }
        box.ondrop = (e) => {
          if (!e.dataTransfer?.files?.length) return
          e.preventDefault()
          box.classList.remove('drag-over')
          void uploadFiles(e.dataTransfer.files)
        }
      }
    } else if (panelMode === 'artifacts') {
      const result = await api('list_artifacts', {})
      if (!box.isConnected) return
      panelArtifacts = result.items
      renderArtifactsPanel(box, result.items)
    } else if (panelMode === 'terminal') {
      const tabs = (data.terminals || []).filter((t) => t.sessionId === id)
      if (!tabs.some((tab) => tab.terminalId === terminalId)) terminalId = tabs[0]?.terminalId || ''
      const active = tabs.find((t) => t.terminalId === terminalId)
      // 启动失败的终端条目不渲染 xterm 表面，也不读取缓冲（否则会弹「终端不存在或不属于当前会话」）。
      if (terminalId && !active?.failed && !terminalBuffers.has(terminalId)) void readTerminal(id, terminalId)
      window.TerminalModule?.disposeAll()
      box.innerHTML = terminalPanelHtml(tabs, active)
      applyTerminalMax()
      const surface = terminalId ? box.querySelector('[data-terminal="' + CSS.escape(terminalId) + '"]') : null
      if (surface) window.TerminalModule?.mount(terminalId, surface, id, terminalBuffers.get(terminalId)?.text || '')
    }
    localIcons(box)
    restorePanelScroll()
    // 离开文件列表视图时移除拖拽监听，避免影响其它面板。
    if (!(panelMode === 'files' && !filePreview)) {
      box.ondragover = box.ondragleave = box.ondrop = null
      box.classList.remove('drag-over')
    }
  } catch (e) {
    box.innerHTML = '<div class="ins-notice warn">' + icon('circle-alert') +
      '<div class="grow"><b>面板加载失败</b><p>' + esc(e.message) + '</p></div>' +
      ib('panelretry', 'rotate-cw', '重试', '', 'tiny') + '</div>'
    localIcons(box)
  }
}
function filePreviewHtml(preview) {
  if (preview.image) return '<div class="file-image-wrap"><img class="file-image" src="' + preview.image + '" alt="' + esc(preview.path) + '"></div><p class="hint">' + esc(preview.mime) + ' · ' + preview.size + ' bytes</p>'
  if (preview.previewData) {
    if (preview.mime === 'application/pdf') return pdfPreview(preview.previewData)
    if (preview.mime?.startsWith('audio/') || preview.mime?.startsWith('video/')) return mediaPreview(preview.previewData, preview.mime)
  }
  if (preview.binary) return '<p class="hint">二进制文件 · ' + esc(preview.mime) + ' · ' + preview.size + ' bytes</p>'
  return textPreview(preview.content || '', preview.mime, preview.path)
}
function previewParentPath(data) {
  const value = String(data?.path || '')
  const cut = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  if (cut === 0) return '/'
  if (cut === 2 && /^[A-Za-z]:/.test(value)) return value.slice(0, 3)
  return cut > 0 ? value.slice(0, cut) : '.'
}
window.wyrmShowPreview = (data) => {
  if (!data) return
  inspectedScope = fileViewScope()
  previewData = data
  if (data.path) filePreview = data
  panelMode = 'files'
  panelMemory.set(id, panelMode)
  terminalMax = true
  applyTerminalMax()
  inspector()
}
window.wyrmTogglePreviewMax = () => {
  terminalMax = !terminalMax
  applyTerminalMax()
  const button = document.querySelector('[data-pv-action="maximize"]')
  if (button) {
    button.innerHTML = icon(terminalMax ? 'minimize-2' : 'maximize-2')
    button.title = terminalMax ? '还原预览宽度' : '加宽预览'
    localIcons(button.parentElement)
  }
}
window.wyrmClosePreview = () => {
  window.ImageViewer?.close?.()
  window.PreviewWorkspace?.clear()
  if (previewData?.path) filePath = previewParentPath(previewData)
  fileItems = null
  previewData = null
  filePreview = null
  if (terminalMax) { terminalMax = false; applyTerminalMax() }
  inspector()
}
window.wyrmRefreshPreview = () => loadInspectorPanel()
window.wyrmPreviewMaximized = () => terminalMax
window.wyrmOpenFilePreview = async (relativePath) => {
  const owner = id, scope = fileScope()
  try {
    const preview = await api('preview_file', { relativePath }, owner)
    // 请求在途时切了会话/目录：旧响应不得把预览开进新会话。
    if (id !== owner || fileScope() !== scope) return
    filePreview = preview
    window.PreviewWorkspace?.open(preview)
  } catch (error) { toast('打开预览失败：' + error.message) }
}
window.wyrmPreviewArtifact = (artifact) => {
  if (!artifact) return
  const mime = artifactMime(artifact)
  const payload = { name: artifact.meta?.name || artifactName(artifact), mime, artifact }
  if (artifact.meta?.encoding === 'base64') {
    if (/^(text\/|application\/(json|javascript|xml|yaml|toml))/.test(mime)) {
      payload.content = artifact.content
      payload.encoding = 'base64'
      payload.binary = false
    } else {
      payload.previewData = 'data:' + mime + ';base64,' + artifact.content
      payload.binary = true
      if (mime.startsWith('image/')) payload.image = payload.previewData
    }
  } else {
    payload.content = artifactText(artifact)
    payload.binary = false
  }
  window.PreviewWorkspace?.open(payload)
}
function drawTerminal(key) {
  if (terminalId !== key) return
  window.TerminalModule?.reset(key, terminalBuffers.get(key)?.text || '')
}
async function readTerminal(owner, key) {
  const state = { text: '', sequence: 0, pending: [] }
  terminalBuffers.set(key, state)
  try {
    const r = await api('terminal_read', { id: owner, terminalId: key, lines: 500 })
    if (terminalBuffers.get(key) !== state) return
    // Replay only events newer than this exact history snapshot.
    state.text = (r.output + state.pending.filter((p) => p.sequence > r.sequence).map((p) => p.data).join('')).slice(-200000)
    state.sequence = Math.max(state.sequence, r.sequence || 0)
    delete state.pending
    drawTerminal(key)
  } catch (error) {
    if (terminalBuffers.get(key) !== state) return
    terminalBuffers.delete(key)
    if (id === owner && terminalId === key) toast(error.message)
  }
}
function terminalPatch(p) {
  const state = terminalBuffers.get(p.terminalId)
  if (!state) {
    // 缓冲尚未建立（如启动失败/立即退出提示先到）：转交 B 的终端提示缓存，避免丢弃。
    window.wyrmTerminalNotice?.(p)
    return
  }
  if (p.sequence && p.sequence <= state.sequence) return
  state.sequence = p.sequence || state.sequence
  state.pending?.push(p)
  state.text = (state.text + p.data).slice(-200000)
  window.TerminalModule?.write(p.terminalId, p.data)
}
// fileRows / fileCrumbs / fileIcon 已移至 inspector-ui.js（面包屑路径栏 + 悬停操作）。
// ── 文件下载 / 上传（download_file / upload_file，路径相对会话 cwd）──────────
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
function saveBase64File(result) {
  const bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([bytes], { type: result.mime || 'application/octet-stream' }))
  link.download = result.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 500)
}
const readBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(reader.error || Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
const confirmOverwrite = (path) =>
  new Promise((resolve) => {
    show('文件已存在', '<p>「' + esc(path) + '」已存在，覆盖它？</p>', '覆盖', () => {
      resolve(true)
    })
    // 取消 / 关闭对话框都视为不覆盖（modal.onsubmit 成功路径会先 resolve(true)）。
    modal.addEventListener('close', () => resolve(false), { once: true })
  })
async function uploadOne(file, dir, owner) {
  if (file.size > MAX_UPLOAD_BYTES) {
    toast('「' + file.name + '」超过 50MB 上限，已跳过')
    return false
  }
  const relativePath = dir ? dir.replace(/\/+$/, '') + '/' + file.name : file.name
  const data = await readBase64(file)
  try {
    await api('upload_file', { relativePath, data }, owner)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (!(await confirmOverwrite(relativePath))) {
      toast('已跳过「' + file.name + '」')
      return false
    }
    await api('upload_file', { relativePath, data, overwrite: true }, owner)
  }
  return true
}
async function uploadFiles(list) {
  const files = [...(list || [])]
  if (!files.length || !s) return
  // 捕获发起时的会话与目录：上传期间切换会话不得把文件写进别人的工作区。
  const owner = id
  const dir = fileItems?.directory ?? filePath ?? ''
  const scope = fileScope()
  let done = 0
  for (const file of files) {
    toast('正在上传「' + file.name + '」…', 60000)
    try {
      if (await uploadOne(file, dir, owner)) done++
    } catch (error) {
      toast('上传「' + file.name + '」失败：' + error.message)
    }
  }
  if (done) toast('已上传 ' + done + ' 个文件')
  // 只失效发起上传的会话的文件列表：中途切到别的会话时不能清掉对方正在看的列表，
  // 否则对方「加载更多」会把第一页丢掉。已暂存的旧会话视图也一并失效。
  if (owner === id) fileItems = null
  else {
    const stashed = panelViewMemory.get(owner)
    if (stashed) panelViewMemory.set(owner, { ...stashed, fileItems: null })
  }
  if (scope === fileScope() && panelMode === 'files' && !filePreview) await loadInspectorPanel()
}
function childName(child) {
  return child.name || (child.runId && child.role ? child.role : '子代理') + ' · ' + child.id.slice(0, 6)
}
function childInfo(child) {
  return (child.preset?.name ? '预设 · ' + child.preset.name + ' · ' : '') + (permissionNames[child.permission || 'read'] || '只读') + ' · ' + label[child.status]
}
function childTree() {
  const idx = childIndexes()
  const render = (c, depth) =>
    '<div class="childrow" style="--depth:' +
    depth +
    '">' +
    btn(
      'log',
      icon('bot') +
        '<span class="child-copy"><span class="ellipsis">' +
        esc(childName(c)) +
        '</span><small class="ellipsis">' +
        esc([label[c.status] || c.status, permissionNames[c.permission] || c.permission || '只读', insDuration(c)].filter(Boolean).join(' · ')) +
        '</small></span>' +
        badgeOf(c) +
        (c.usage?.totalTokens ? '<small class="usage">' + c.usage.totalTokens + ' tok</small>' : ''),
      'child ' + c.status,
      c.id,
      esc(c.title || ''),
    ) +
    (!s.parent && (!c.runId || data.busy.includes(c.id)) ? ib('mailbox', 'message-circle', '查看与' + childName(c) + '的消息', c.id, 'tiny ins-hover') : '') +
    (c.status === 'in_progress' ? ib('stop', 'square', '停止子代理', c.id, 'tiny ins-hover') : '') +
    '</div>' +
    (idx.byParent.get(c.id) || []).map((x) => render(x, depth + 1)).join('')
  // Group roots by run so months of history stay navigable.
  let html = ''
  for (const [rid, roots] of groupBy(idx.roots, (c) => c.runId || '')) {
    if (rid) {
      const meta = s.runs.find((r) => (r.id ?? r) === rid)
      const title = typeof meta === 'object' && meta.title ? meta.title : '运行 ' + rid.slice(0, 8)
      html +=
        '<div class="childgroup">' +
        icon('workflow') +
        '<span class="ellipsis grow">' +
        esc(title) +
        '</span><small>' +
        roots.length +
        '</small></div>'
    }
    html += roots.map((c) => render(c, 0)).join('')
  }
  return html
}
// ── Flow 运行历史（A）：以 flow_run_list 为权威，按当前工作流 + 当前会话筛选；状态与可恢复项对齐 B 的运行恢复 ──
const FLOW_RUN_STATUS = { waiting: '等待人工', ready: '待恢复', interrupted: '已中断', failed: '失败', rejected: '已拒绝', cancelled: '已取消', completed: '已完成', running: '运行中' }
const FLOW_RUN_RESUMABLE = new Set(['waiting', 'ready', 'interrupted', 'failed'])
let flowRunsState = { key: '', seq: 0, loading: false, runs: null, error: '', at: 0 }
const flowRunsKey = (w) => String(id || '') + '|' + String(w?.id || '')
function flowPanelActiveFor(w) {
  return (browsing() && mode === 'flows' && current()?.id === w.id) || (!browsing() && flowSession && current()?.id === w.id)
}
async function loadFlowRuns(w) {
  const key = flowRunsKey(w)
  const seq = ++flowRunsState.seq
  flowRunsState = { key, seq, loading: true, runs: flowRunsState.key === key ? flowRunsState.runs : null, error: '', at: flowRunsState.at }
  try {
    const list = await api('flow_run_list')
    if (seq !== flowRunsState.seq || flowRunsKey(current()) !== key) return // 过期回包不串页
    flowRunsState = { key, seq, loading: false, runs: Array.isArray(list) ? list : [], error: '', at: Date.now() }
  } catch (e) {
    if (seq !== flowRunsState.seq || flowRunsKey(current()) !== key) return
    flowRunsState = { key, seq, loading: false, runs: [], error: (e && e.message) || String(e), at: Date.now() }
  }
  if (flowPanelActiveFor(w)) {
    inspector()
    localIcons($('#inspector'))
  }
}
function ensureFlowRuns(w) {
  const key = flowRunsKey(w)
  const st = flowRunsState
  if (st.key === key && (st.loading || (st.runs && Date.now() - st.at < 3000))) return
  if (st.key === key && st.loading) return
  void loadFlowRuns(w)
}
function flowRunTime(ts) {
  return ts
    ? new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : ''
}
function flowHistoryHtml(w) {
  ensureFlowRuns(w)
  const key = flowRunsKey(w)
  const st = flowRunsState.key === key ? flowRunsState : null
  const flowRuns = (st?.runs || [])
    .filter((r) => r && r.runId && (r.workflowId || r.workflow?.id) === w.id && (r.sessionId ?? r.owner ?? null) === id)
    .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
  const flowRows = flowRuns
    .map((r) => {
      const status = String(r.status || '')
      const label = FLOW_RUN_STATUS[status] || status || '未知'
      const node = r.waiting?.nodeId || r.rejectedNode?.nodeId || ''
      const date = flowRunTime(r.updatedAt || r.createdAt)
      const canResume = FLOW_RUN_RESUMABLE.has(status)
      return (
        '<div class="run-row flow-run-row" data-run-status="' + esc(status) + '">' +
        '<button type="button" class="nav runlist flow-run-open' + (history?.id === r.runId ? ' active' : '') + '" data-a="flowrunopen" data-v="' +
        esc(r.runId) + '" data-wf="' + esc(w.id) + '" title="在画布中查看该运行详情（' + esc(r.runId) + '）">' +
        icon('file-clock') +
        '<span class="ellipsis grow">' + esc(label + (node ? ' · ' + node : '')) + '</span>' +
        (date ? '<small>' + esc(date) + '</small>' : '') +
        '</button>' +
        (canResume ? btn('flowresume', icon('play') + '继续运行', 'outline tiny', r.runId, '按该运行快照继续（跳过已完成节点）') : '') +
        '</div>'
      )
    })
    .join('')
  // 旧版工作流运行（uuid / 非 fr- 前缀）保留既有 history/resume 路径。
  const legacyRows = s.runs
    .map((x) => (typeof x === 'string' ? { id: x } : x))
    .filter((run) => run && run.id && !String(run.id).startsWith('fr-'))
    .map((run) => {
      const title = run.title || '运行 ' + run.id.slice(0, 8)
      const date = flowRunTime(run.time)
      return btn(
        'history',
        icon('file-clock') +
          '<span class="ellipsis grow">' +
          esc(title) +
          '</span>' +
          (date ? '<small>' + esc(date) + '</small>' : ''),
        'nav runlist ' + (run.id === history?.id ? 'active' : ''),
        run.id,
        title,
      )
    })
    .join('')
  const loadingHint = !st || (st.loading && !st.runs) ? '<p class="hint">正在读取运行记录…</p>' : ''
  const errorHint = st?.error ? '<p class="hint">读取运行记录失败：' + esc(st.error) + '</p>' : ''
  const empty = !loadingHint && !errorHint && !flowRows && !legacyRows ? '<p class="hint">当前会话还没有运行记录</p>' : ''
  return loadingHint + errorHint + empty + flowRows + legacyRows
}
// 与 B 的 flow-ui 画布对齐：{ recovery:true, runId } 直接只读查看该运行快照/产物；
// 继续运行走 { recovery:true } 的恢复列表并触发 B 的 fc-recover-run（复用 B 的 resumeRun 语义与拦截）。
async function openFlowRunInCanvas(workflowId, runId, { resume = false } = {}) {
  if (!workflowId || !runId) return
  if (typeof window.openFlowCanvas !== 'function') return toast('画布组件未加载')
  const target = data.workflows.find((x) => x.id === workflowId)
  const nameMismatch = () => {
    const dlg = document.querySelector('#flowx')
    if (!dlg?.open) return false
    const nameInput = dlg.querySelector('.fx-name')
    return !!(target && nameInput && nameInput.value && nameInput.value !== target.name)
  }
  if (resume) {
    await window.openFlowCanvas(workflowId, { recovery: true })
    if (nameMismatch()) return toast('当前画布有未保存更改或正在编辑其他工作流，请先保存或关闭后再继续该运行')
    const dlg = document.querySelector('#flowx')
    if (!dlg?.open) return
    let runBtn = null
    for (let i = 0; i < 60; i++) {
      runBtn = dlg.querySelector('.fx-recoverpop [data-run-id="' + CSS.escape(runId) + '"] [data-a="fc-recover-run"]')
      if (runBtn) break
      await new Promise((r) => setTimeout(r, 50))
    }
    if (!runBtn) return toast('该运行当前不可恢复')
    runBtn.click()
    return
  }
  await window.openFlowCanvas(workflowId, { recovery: true, runId })
  if (nameMismatch()) return toast('当前画布有未保存更改或正在编辑其他工作流，请先保存或关闭后再查看该运行')
  const dlg = document.querySelector('#flowx')
  if (!dlg?.open) return
  let shown = false
  for (let i = 0; i < 60; i++) {
    if (dlg.querySelector('.fx-histview:not([hidden])')) { shown = true; break }
    await new Promise((r) => setTimeout(r, 50))
  }
  if (!shown) toast('该运行不属于当前工作流或已不可用')
}
function flowPanel() {
  const w = current(),
    r = currentRun()
  if (!w || (browsing() && !visibleItems().length)) return '<div class="section hint">没有匹配的工作流</div>'
  const nodes = r?.nodes || w.nodes
  const selected = nodes.find((x) => x.id === nodeId)
  return (
    '<div class="section flow-detail"><h3>' +
    icon('workflow') +
    esc(w.name) +
    '<span class="grow"></span>' +
    ib('opencanvas', 'pen-line', '编辑工作流', w.id, 'flow-edit') +
    ib('flowmore', 'ellipsis', '更多操作', w.id, 'flow-more') +
    '</h3><p class="hint">' +
    esc(w.description) +
    '</p>' +
    topology(nodes, w.edges, nodeId) +
    (selected
      ? '<p class="node-info">' +
        esc(selected.title || selected.id) +
        ' · ' +
        esc(label[selected.status || 'pending']) +
        '</p>' +
        (selected.artifact
          ? artifactCard(selected.artifact, 'node')
          : '<pre class="output">' + esc(selected.output || JSON.stringify(selected, null, 2)) + '</pre>')
      : '') +
    '<div class="flow-buttons">' +
    btn('run', icon('play') + '运行工作流', 'primary wide') +
    (browsing()
      ? btn('flow-session', icon('messages-square') + '在会话中打开', 'outline wide flow-open')
      : btn('flows', icon('list') + '工作流目录', 'outline wide flow-open')) +
    (history && history.status !== 'completed'
      ? btn('resume', icon('rotate-cw') + '继续运行（从已完成节点续跑）', 'outline wide', history.id)
      : '') +
    '</div></div><div class="section"><h3>' +
    icon('history') +
    '运行历史</h3>' +
    flowHistoryHtml(w) +
    '</div>'
  )
}
const directories = {
  search: {
    title: '搜索会话',
    icon: 'search',
    add: '',
    action: '',
    search: '搜索会话标题、用户与助手消息',
    empty: '输入关键词搜索历史会话',
    hint: '本地子串检索，不发送到外部服务。',
  },
  skills: {
    title: '技能',
    icon: 'blocks',
    add: '添加技能',
    action: 'addskill',
    search: '搜索技能名称、描述或命令',
    empty: '还没有技能',
    hint: '添加常用指令，之后可以在会话中通过 /skill:名称 调用。',
  },
  mcp: {
    title: 'MCP 服务器',
    icon: 'plug-zap',
    add: '添加服务器',
    action: 'addmcp',
    search: '搜索服务器名称、协议或地址',
    empty: '还没有 MCP 服务器',
    hint: '添加可信的 MCP 服务，让模型在会话中调用它提供的工具。',
  },
  flows: {
    title: '工作流',
    icon: 'workflow',
    add: '新建工作流',
    action: 'flowedit',
    search: '搜索工作流名称、标签或节点',
    empty: '还没有工作流',
    hint: '创建一个可重复运行的工作流。',
  },
}
let flowSession = false
const browsing = () => mode !== 'chat' && !flowSession
const selection = { skills: '', mcp: '' }
const directory = $('#directory')
function catalogItems() {
  if (mode === 'search') return []
  if (mode === 'flows') return data.workflows
  const skills = mode === 'skills'
  if (data.catalog?.[mode])
    return data.catalog[mode].map((item) => {
      const command = '/skill:' + item.name
      const status = !item.enabled ? '已禁用' : item.transport ? '已注册' : '配置异常'
      return {
        ...item,
        id: item.name,
        description: skills
          ? item.description && item.description !== item.name
            ? item.description
            : command
          : [status, item.transport, item.origin].filter(Boolean).join(' · '),
      }
    })
  return (skills ? data.skills : data.servers).map((name) => ({
    id: name,
    name,
    description: skills ? '/skill:' + name : '已注册 · MCP 服务器',
  }))
}
function visibleItems() {
  if (mode === 'search') return searchHits
  if (mode === 'flows') return hits ?? data.workflows
  const q = query.trim().toLowerCase()
  return catalogItems().filter((x) =>
    (x.name + ' ' + x.description + (mode === 'skills' ? ' /skill:' + x.name : '')).toLowerCase().includes(q),
  )
}
function selectedResource() {
  const items = visibleItems()
  return items.find((x) => x.id === selection[mode]) || items[0]
}
function directoryRows() {
  const spec = directories[mode],
    items = visibleItems()
  if (mode === 'search') {
    if (!items.length) {
      return (
        '<div class="catalog-empty"><div class="catalog-symbol">' +
        icon(query.trim() ? 'search-x' : 'search') +
        '</div><h2>' +
        (query.trim() ? '没有匹配结果' : spec.empty) +
        '</h2><p>' +
        spec.hint +
        '</p></div>'
      )
    }
    return (
      '<div class="search-results">' +
      items
        .map(
          (item) =>
            '<button type="button" class="catalog-item" data-a="searchresult" data-v="' +
            esc(item.sessionId + ':' + item.messageId) +
            '"><span class="catalog-symbol">' +
            icon('message-square') +
            '</span><span class="catalog-text"><strong>' +
            esc(item.title) +
            '</strong><span>' +
            esc(item.snippet) +
            '</span><small>' +
            esc(item.project) +
            '</small></span>' +
            icon('chevron-right') +
            '</button>',
        )
        .join('') +
      (searchCursor ? btn('moresearch', '加载更多', 'outline wide') : '') +
      '</div>'
    )
  }
  if (!items.length) {
    const searching = !!query.trim()
    return (
      '<div class="catalog-empty"><div class="catalog-symbol">' +
      icon(searching ? 'search-x' : spec.icon) +
      '</div><h2>' +
      (searching ? '没有匹配结果' : spec.empty) +
      '</h2><p>' +
      (searching ? '换个关键词，或清空搜索查看全部。' : spec.hint) +
      '</p>' +
      (searching ? btn('clearquery', '清空搜索', 'outline') : '') +
      '</div>'
    )
  }
  const selected = mode === 'flows' ? current()?.id : selectedResource()?.id
  return items
    .map((item) => {
      const active = item.id === selected
      const tags = Array.isArray(item.tags)
        ? item.tags.map((tag) => '<span>' + esc(tag) + '</span>').join('')
        : ''
      const details =
        mode === 'flows'
          ? '<span class="catalog-tags"><small>' + item.nodes.length + ' 个节点</small>' + tags + '</span>'
          : ''
      return (
        '<button type="button" class="catalog-item" data-a="pick" data-v="' +
        esc(item.id) +
        '" aria-pressed="' +
        active +
        '">' +
        '<span class="catalog-symbol">' +
        icon(spec.icon) +
        '</span><span class="catalog-text"><strong>' +
        esc(item.name) +
        '</strong>' +
        (item.description ? '<span>' + esc(item.description) + '</span>' : '') +
        details +
        '</span>' +
        icon('chevron-right') +
        '</button>'
      )
    })
    .join('')
}
// 目录计数与当前可见结果同一数据源；搜索分页时显示“已显示 N+”（可继续加载更多），不臆造总数。
function directoryCount() {
  const items = visibleItems()
  const more = mode === 'search' && !!searchCursor
  return { total: items.length, more, label: items.length + (more ? '+' : '') }
}
function syncDirectoryCount() {
  const c = directoryCount()
  const tag = $('#top .tag')
  if (tag) {
    tag.textContent = c.label
    if (c.more) tag.title = '已显示 ' + c.total + ' 条，还有更多'
    else tag.removeAttribute('title')
  }
  layout.classList.toggle('emptyCatalog', !c.total)
  return c
}
function renderDirectory() {
  const spec = directories[mode]
  const count = directoryCount()
  const total = count.total
  const fresh = directory.dataset.mode !== mode || !directory.querySelector('#query')
  const leftOff = layout.classList.contains('leftOff')
  const rightOff = layout.classList.contains('rightOff')
  const focusKey = topFocusKey()
  $('#top').innerHTML =
    paneToggleButton('left', leftOff ? '' : 'mobileOnly') +
    ib('chat', 'arrow-left', '返回会话') +
    '<h1 class="ellipsis">' +
    spec.title +
    '</h1><span class="tag"' +
    (count.more ? ' title="已显示 ' + total + ' 条，还有更多"' : '') +
    '>' +
    esc(count.label) +
    '</span><span class="grow"></span>' +
    (spec.action ? btn(spec.action, icon('plus') + spec.add, 'primary catalog-add') : '') +
    (total ? paneToggleButton('right', rightOff ? '' : 'mobileOnly') : '')
  restoreTopFocus(focusKey)
  if (fresh) {
    directory.dataset.mode = mode
    directory.innerHTML =
      '<div class="catalog-body"><div class="catalog-tools"><label class="catalog-search">' +
      icon('search') +
      '<input id="query" type="search" autocomplete="off" aria-label="' +
      spec.search +
      '" placeholder="' +
      spec.search +
      '" value="' +
      esc(query) +
      '"></label>' +
      (mode === 'flows' ? btn('flowarchived', icon('history') + '已归档', 'outline catalog-archived', '', '已归档工作流') : '') +
      ib('catalog-refresh', 'refresh-cw', '刷新目录') +
      '</div><div id="matches" aria-live="polite"></div><div id="directoryTimeline"></div></div>'
    directory.scrollTop = 0
  }
  if ($('#query').value !== query) $('#query').value = query
  $('#matches').innerHTML = directoryRows()
  layout.classList.toggle('emptyCatalog', !total)
  refreshTimeline()
}
function resourcePanel() {
  const item = selectedResource()
  if (!item) return '<div class="section hint">没有可显示的条目</div>'
  const skill = mode === 'skills'
  const folder = item.filePath || data.home + (skill ? '/skills' : '/extensions')
  return (
    '<div class="section resource-panel"><h3>' +
    icon(directories[mode].icon) +
    esc(item.name) +
    '<span class="grow"></span>' +
    ib('resmore', 'ellipsis', '更多操作', item.name, 'res-more') +
    '</h3>' +
    (skill
      ? '<p class="hint">将技能命令插入当前会话，补充任务后发送。</p><pre class="output">' +
        esc('/skill:' + item.name) +
        '</pre>' +
        btn('use-skill', icon('message-square-plus') + '在会话中使用', 'primary wide', item.name)
      : '<p class="hint">' +
        esc(item.description) +
        '</p>' +
        (item.status ? '<p class="hint">连接状态 · ' + esc({ registered: '已注册', available: '可用', failed: '失败', connecting: '连接中' }[item.status] || item.status) + '</p>' : '') +
        btn('testmcp', icon('plug-zap') + '测试连接', 'primary wide', item.name) +
        (item.exposure
          ? '<p class="hint">工具加载方式 · ' +
            esc(
              { direct: '直接加载', deferred: '按需加载', codemode: '代码调用', hidden: '隐藏' }[
                item.exposure
              ] || item.exposure,
            ) +
            '</p>'
          : '') +
        '<p class="hint">注册信息不代表当前连接状态。</p>' +
        btn('chat', icon('messages-square') + '返回会话', 'outline wide')) +
    '</div><div class="section resource-panel"><h3>' +
    icon('folder') +
    (item.filePath ? '技能文件' : skill ? '技能目录' : '扩展目录') +
    '</h3>' +
    '<p class="hint">' +
    esc(folder) +
    '</p>' +
    btn('copy-directory', icon('copy') + '复制路径', 'outline', folder) +
    '</div>'
  )
}
function openDirectory(next) {
  mode = next
  flowSession = false
  history = null
  historyReqSeq++
  nodeId = ''
  query = ''
  hits = null
  searchHits = []
  searchCursor = null
  closePanels()
  layout.classList.remove('rightOff')
  savePanePrefs()
  directory.scrollTop = 0
  render()
}
function openFlowSession() {
  mode = 'flows'
  flowSession = true
  sticky = true
  closePanels()
  render()
}
async function filterDirectory(value) {
  const section = mode
  query = value
  if (section === 'flows') {
    const items = value.trim() ? await api('search', { query: value }) : null
    if (!browsing() || mode !== section || value !== query) return
    hits = items
    if (items?.length && !items.some((w) => w.id === current()?.id)) {
      workflow = items[0].id
      history = null
      nodeId = ''
    }
  } else if (section === 'search') {
    const seq = ++searchSeq
    if (!value.trim()) {
      searchHits = []
      searchCursor = null
    } else {
      const result = await api('search_sessions', { query: value, includeArchived: showArchived })
      if (seq !== searchSeq || mode !== 'search' || value !== query) return
      searchHits = result.items
      searchCursor = result.nextCursor
    }
  }
  $('#matches').innerHTML = directoryRows()
  syncDirectoryCount()
  inspector()
  refreshTimeline()
  draw()
}
function maybeMarkRead() {
  if (!data || !s || draft || browsing() || !document.hasFocus()) return
  const revision = s.resultRevision || 0
  if ((s.readRevision || 0) >= revision) return
  const seen = id
  requestAnimationFrame(() => {
    if (id === seen && !browsing() && document.hasFocus())
      api('mark_read', { id: seen, throughRevision: revision }).catch(() => {})
  })
}
window.addEventListener('focus', maybeMarkRead)
// 审批条在浏览/overlay/窄屏下可能不可见：用全局入口补足可见性，不改变聊天布局。
function updateApprovalFloat() {
  const box = $('#approvalFloat')
  if (!box || !data) return
  const pending = (data.pending || []).find((x) => x.session === id)
  const bar = $('#approval .approval')
  const barVisible = !!bar && bar.getClientRects().length > 0 && getComputedStyle(bar).visibility !== 'hidden'
  box.hidden = !pending || barVisible
  if (box.hidden) { box.innerHTML = ''; return }
  const input = String(pending.input || '')
  box.innerHTML = '<div class="grow"><b>等待审批 · ' + esc(pending.name) + '</b>' +
    '<p>' + esc(envName(envIdOf(s))) + ' · ' + esc(s.cwd) + '</p>' +
    '<pre>' + esc(input.length > 240 ? input.slice(0, 240) + '…' : input) + '</pre></div>' +
    btn('deny', '拒绝', 'outline', pending.id) + btn('allow', '仅允许一次', 'primary', pending.id)
  localIcons(box)
}
// Approval notifications: once per pending request, never for the session the
// user is already looking at (its approval card is on screen).
const notifiedApprovals = new Set()
function notifyApprovals() {
  if (!data || data.settings?.notifications?.approval === false) return
  const live = new Set()
  for (const a of data.pending || []) {
    live.add(a.id)
    if (!notifiedApprovals.has(a.id) && a.session !== id) {
      notifiedApprovals.add(a.id)
      const t = data.sessions.find((x) => x.id === a.session)
      toast('「' + (t?.title || '会话') + '」等待审批：' + a.name)
    }
  }
  for (const k of notifiedApprovals) if (!live.has(k)) notifiedApprovals.delete(k)
  updateApprovalFloat()
}
async function loadGitInfo(force = false) {
  if (!s || s.cwd === data.scratchCwd) return
  const envId = envIdOf(s)
  const key = workspaceKey(envId, s.cwd)
  if (!force && gitCwd === key) return
  // 环境未连接时不自动拉起连接（离线仍可看历史）；打开分支菜单/横幅重连会显式触发。
  if (!force && !envReady(envId)) return
  const cwd = s.cwd
  gitCwd = key
  gitInfo = { current: '', local: [] }
  try {
    const info = await api('git_branches', { cwd, environmentId: envId })
    if (gitCwd !== key || s?.cwd !== cwd || envIdOf(s) !== envId) return
    gitInfo = info
    if (draft && !info.current && !draft.branch) draft.independent = false
    if (!browsing()) renderWorkspace()
  } catch {
    // 读取失败（如服务刚启动/临时断开）不锁死：清掉键让后续 render 重试。
    if (gitCwd === key) gitCwd = ''
  }
}
// Branch display can go stale after terminal git ops or another session sharing
// the directory switches branches; refresh on focus and after terminal input.
window.addEventListener('focus', () => { if (data && s && !draft && !browsing()) loadGitInfo(true) })
const permissionNames = { ask: '询问', read: '只读', plan: '先批准计划', full: '完全访问' }
const permissionDescriptions = {
  ask: '按权限规则确认写入和命令执行。',
  read: '仅查看和分析，不修改项目文件。',
  plan: '先审阅计划，批准后再执行。',
  full: '使用本机账户权限，读写工作区外文件、执行命令和联网不再逐次询问。'
}
const effortNames = { off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' }
function modelChoice() {
  const model = data.models.find((m) => m.key === s.model)
  const levels = model?.efforts || []
  const preference = s.preferences?.thinkingLevel ?? (draft ? data.workspacePreferences?.[workspaceKey(draftEnvId(), s.cwd)]?.thinkingLevel : undefined)
  const effort = [preference, data.settings?.defaultThinking].find((level) => levels.includes(level))
  return { model, levels, effort }
}
// A late response must never repaint another conversation or another model.
let contextReading = null, contextRequest = null, contextPopover = null, contextObserver = null
const contextAnchor = () => $('#actions .context-btn')
function contextKey(item) {
  const model = data.models.find((m) => m.key === item.model)
  return JSON.stringify([item.id || item.draftId, item.model, model?.contextWindow, item.compactPercent,
    item.resultRevision, data.busy.includes(item.id) ? 'running' : item.messages?.length])
}
async function refreshContext(sid, force = false) {
  if (!sid || id !== sid || sid === 'draft') return
  const item = data.sessions.find((x) => x.id === sid)
  if (!item?.model) return
  const key = contextKey(item)
  if (contextRequest?.key === key || (!force && contextReading?.key === key)) return
  const request = contextRequest = { key }
  let usage
  try { usage = await api('context_usage', { id: sid }) }
  catch { usage = { error: true } }
  if (contextRequest !== request) return
  contextRequest = null
  if (sid !== id || !s || contextKey(s) !== key) return
  contextReading = { key, usage }
  const ring = contextAnchor()
  if (ring) { ring.innerHTML = contextRing(); localIcons(ring) }
  if (contextPopover) drawContextPopover()
}
function contextRing() {
  const u = !draft && contextReading?.key === contextKey(s) ? contextReading.usage : null
  if (u?.percent == null) return icon('circle-dashed')
  const percent = Math.round(u.percent)
  return '<span class="ctx-ring" style="--pct:' + Math.min(100, percent) + '" title="上下文已用 ' + percent + '%（估算）"></span>'
}
function closeContextPopover() {
  if (!contextPopover) return
  contextObserver?.disconnect()
  contextObserver = null
  contextAnchor()?.setAttribute('aria-expanded', 'false')
  animateOut(contextPopover)
  contextPopover = null
}
function placeContextPopover() {
  const panel = contextPopover
  if (!panel) return
  const anchor = contextAnchor()
  if (!anchor || !anchor.getClientRects().length || panel.dataset.owner !== id || browsing()) return closeContextPopover()
  anchor.setAttribute('aria-expanded', 'true')
  const z = uiScale()
  const r = anchor.getBoundingClientRect()
  // offsetWidth/Height 是缩放层本地像素；换算成视口像素后再定位，最后把 left/top 除回本地像素。
  const w = panel.offsetWidth * z, h = panel.offsetHeight * z
  const m = 8 * z, g = 16 * z
  const left = Math.max(m, Math.min(r.right - w, innerWidth - w - m))
  const top = r.top >= h + g ? r.top - h - m : Math.max(m, Math.min(r.bottom + m, innerHeight - h - m))
  panel.style.left = left / z + 'px'
  panel.style.top = top / z + 'px'
}
const contextLabels = {
  messages: '对话消息', results: '工具结果', summaries: '历史摘要',
  tools: '其他工具定义', mcp: 'MCP 工具定义', prompt: '系统提示词',
  skills: '技能说明', project: '项目上下文', buffer: '压缩预留', free: '可用空间',
}
function contextSize(n) {
  if (n < 1000) return String(n)
  const unit = n >= 1000000 ? 1000000 : 1000
  return Number((n / unit).toFixed(unit === 1000 ? 1 : 2)) + (unit === 1000 ? 'K' : 'M')
}
function drawContextPopover() {
  const panel = contextPopover
  if (!panel || panel.dataset.owner !== id) return closeContextPopover()
  const model = data.models.find((m) => m.key === s.model)
  const u = draft ? { contextWindow: model?.contextWindow } : contextReading?.key === contextKey(s) ? contextReading.usage : null
  const busy = data.busy.includes(id)
  const key = JSON.stringify([u, busy, draft?.draftId])
  if (panel.dataset.view === key) return placeContextPopover()
  panel.dataset.view = key
  const win = u?.contextWindow || 0
  const fmt = contextSize
  let html = '<div class="ctx-pop-head">上下文</div>'
  if (!u) html += '<p class="hint">正在读取用量…</p>'
  else if (u.error) html += '<p class="hint">暂时无法读取用量，请稍后重试。</p>'
  else if (!win) html += '<p class="hint">当前模型未提供上下文窗口。</p>'
  else if (draft) html += '<div class="ctx-pop-used">模型窗口<span>' + fmt(win) + '</span></div><p class="hint">发送第一条消息后可查看用量和设置自动压缩。</p>'
  else {
    const parts = (u.parts || []).filter((x) => Object.hasOwn(contextLabels, x.key))
    if (u.tokens != null) {
      const remaining = Math.max(0, win - u.tokens)
      const buffer = u.threshold == null ? 0 : Math.min(remaining, win - u.threshold)
      if (buffer) parts.push({ key: 'buffer', tokens: buffer })
      parts.push({ key: 'free', tokens: remaining - buffer })
      html += '<div class="ctx-pop-used"><strong>已用 ' + Math.round(u.percent) + '%</strong><span>' + fmt(u.tokens) + ' / ' + fmt(win) + '</span></div>' +
        '<div class="ctx-bar">' + parts.map((x) => '<i class="ctx-' + x.key + '" style="width:' + 100 * x.tokens / win + '%"></i>').join('') + '</div>'
    } else html += '<div class="ctx-pop-used">用量待统计<span>窗口 ' + fmt(win) + '</span></div>'
    const options = [null, 50, 70, 80, 85, 90, 95]
    if (u.compactPercent != null && !options.includes(u.compactPercent)) options.push(u.compactPercent)
    html += '<label class="ctx-policy">自动压缩阈值<select aria-label="当前会话自动压缩阈值"' + (busy ? ' disabled' : '') + '>' +
      options.map((n) => '<option value="' + (n ?? '') + '"' + (n === u.compactPercent ? ' selected' : '') + '>' +
        (n == null ? '默认' + (u.compactPercent == null ? ' · ' + (u.threshold == null ? '关闭' : fmt(u.threshold)) : '') :
          fmt(Math.floor(win * n / 100)) + ' · ' + n + '%') + '</option>').join('') + '</select></label>' +
      '<p class="hint">' + (busy ? '本轮结束后可调整阈值。' : '仅对当前会话生效，调低后会更早压缩旧消息。') + '</p>'
    if (parts.length) {
      html += '<div class="ctx-parts">' + parts.map((x) =>
        '<div><i class="ctx-' + x.key + '"></i><span>' + contextLabels[x.key] + '</span><span>' + fmt(x.tokens) +
        '</span><span>' + (x.tokens && x.tokens / win < 0.001 ? '&lt;0.1' : (100 * x.tokens / win).toFixed(1)) + '%</span></div>').join('') + '</div>' +
        '<p class="hint">' + (u.afterCompaction ? '压缩后按保留内容估算。' : u.measured ? '总量参考模型用量，分类按内容占比估算。' : '用量与分类均按本地内容估算。') + '</p>'
    }
    for (const category of ['mcp', 'skills', 'tools']) {
      const names = u.groups?.[category]
      if (names?.length) html += '<details class="ctx-names"><summary>' + contextLabels[category] +
        '<span>' + names.length + '</span></summary><ul>' + names.map((name) => '<li>' + esc(name) + '</li>').join('') + '</ul></details>'
    }
    if (!busy && u.tokens > 0 && s.messages.length) html += '<button type="button" class="outline wide" data-a="compactnow">' + icon('archive') + '立即压缩</button>'
  }
  if (u && !u.error && typeof window.ContextUI?.renderUsageDetails === 'function') {
    try { html += window.ContextUI.renderUsageDetails(u, { draft: !!draft, busy, model, session: s }) } catch {}
  }
  const refocus = panel.contains(document.activeElement)
  panel.innerHTML = html
  localIcons(panel)
  if (refocus) (panel.querySelector('select:not(:disabled)') || panel).focus({ preventScroll: true })
  placeContextPopover()
}
function openContextPopover(anchor) {
  if (contextPopover) return closeContextPopover()
  closeMenu()
  const panel = contextPopover = document.createElement('div')
  panel.className = 'ctx-popover'
  panel.dataset.owner = id
  panel.tabIndex = -1
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', '上下文用量')
  panel.onchange = async (e) => {
    if (!e.target.matches('.ctx-policy select')) return
    const owner = id, model = s.model
    const percent = e.target.value ? Number(e.target.value) : null
    e.target.disabled = true
    try {
      await api('context_policy', { id: owner, model, percent })
      if (id === owner && s.model === model) {
        s.compactPercent = percent
        await refreshContext(owner, true)
      }
    } catch (error) {
      toast(error.message)
      if (contextPopover === panel) { delete panel.dataset.view; drawContextPopover() }
    }
  }
  document.body.append(panel)
  contextObserver = new ResizeObserver(placeContextPopover)
  contextObserver.observe(panel)
  contextObserver.observe($('#actions'))
  drawContextPopover()
  if (!draft) void refreshContext(id, true)
  if (anchor.matches(':focus-visible')) panel.focus({ preventScroll: true })
}
window.addEventListener('resize', placeContextPopover)
document.addEventListener('pointerdown', (e) => {
  if (contextPopover && !contextPopover.contains(e.target) && !contextAnchor()?.contains(e.target)) closeContextPopover()
}, true)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && contextPopover) {
    e.preventDefault()
    e.stopPropagation()
    closeContextPopover()
    contextAnchor()?.focus({ preventScroll: true })
  }
}, true)
function modelControl() {
  const { model, levels, effort } = modelChoice()
  const label = model?.label || (s.model ? '模型已失效，请重选' : '未选择模型')
  return '<span class="ellipsis">' + esc(label) + '</span>' +
    (levels.length > 1 ? '<span class="effort-value">思考 · ' + esc(effortNames[effort] || effort || '默认') + '</span>' : '') +
    icon('chevron-down')
}
function refreshModelControl() {
  const control = $('#actions .model-btn')
  const ring = $('#actions .context-btn')
  if (s.model && control && !ring) control.insertAdjacentHTML('afterend', btn('context', contextRing(), 'toolbar-btn context-btn', '', '上下文用量'))
  else if (s.model && ring) ring.innerHTML = contextRing()
  else ring?.remove()
  localIcons($('#actions'))
  if (!control) return
  control.innerHTML = modelControl()
  localIcons(control)
}
function renderWorkspace() {
  const linkedBranch = s.worktree?.path === s.cwd ? s.worktree?.branch : ''
  const branch = draft?.branch || gitInfo.current || linkedBranch || (s.worktree?.path ? '返回独立工作目录' : '')
  const git = gitInfo.current || linkedBranch || draft?.branch || s.worktree?.path
  const envId = draftEnvId()
  const env = envOf(envId)
  $('#context').innerHTML =
    btn('workspacepick', icon('folder') + '<span class="ellipsis">' + esc(project(s.cwd, envId).name) + '</span>' + icon('chevron-down'), 'toolbar-btn', '', s.cwd) +
    btn('environmentpick', icon(envIcon(env?.type)) + '<span class="ellipsis">' + esc(env?.name || '本机') + '</span>' + envDot(envId) + icon('chevron-down'), 'toolbar-btn env-btn', '', '运行环境：' + (env?.name || '本机') + ' · ' + (envConnectionNames[envStateOf(envId)] || '已连接')) +
    (git ? btn('branchpick', icon('git-branch') + '<span class="ellipsis">' + esc((draft?.independent ? '独立 · ' : '') + branch) + '</span>' + icon('chevron-down'), 'toolbar-btn', '', branch) : '')
  localIcons($('#context'))
}
// ── 运行环境选择器 ────────────────────────────────────────────────────────
function environmentMenuItems() {
  const envs = data.environments || []
  const currentEnv = draftEnvId()
  const item = (e) => ({
    label: e.name,
    icon: envIcon(e.type),
    detail: (envConnectionNames[envStateOf(e.id)] || '已连接') + (e.bridge ? ' · Bridge ' + e.bridge.version : '') + (e.error ? ' · ' + e.error : ''),
    checked: e.id === currentEnv,
    action: 'chooseenvironment',
    value: e.id,
  })
  const local = envs.filter((e) => e.type === 'local')
  const wsl = envs.filter((e) => e.type === 'wsl')
  const ssh = envs.filter((e) => e.type === 'ssh')
  const otherChildren = [...wsl.map(item), ...ssh.map(item)]
  return [
    ...local.map(item),
    { label: '其他机器', icon: 'server', children: otherChildren.length ? otherChildren : [{ label: '暂无远程环境', icon: 'server', action: 'noop', idle: true }] },
    { divider: true },
    { label: '添加远程机器…', icon: 'plus', action: 'envadd', value: 'ssh' },
    ...(envHostPlatform === 'windows' ? [{ label: '添加 WSL 发行版…', icon: 'terminal', action: 'envadd', value: 'wsl' }] : []),
  ]
}
function openEnvironmentMenu(anchor) {
  const items = environmentMenuItems()
  if (envHostPlatform === 'windows' && envDistros?.length) {
    const known = new Set((data.environments || []).filter((e) => e.type === 'wsl').map((e) => e.config?.distro))
    const found = envDistros.filter((d) => !known.has(d)).map((d) => ({ label: d, icon: 'terminal', detail: '点击添加并连接', action: 'envquickwsl', value: d }))
    if (found.length) {
      const other = items.find((i) => i.label === '其他机器')
      if (other) {
        if (other.children?.[0]?.idle) other.children = []
        other.children = [...(other.children || []), { divider: true }, { label: '发现的 WSL 发行版', icon: 'terminal', action: 'noop' }, ...found]
      }
    }
  }
  openMenu(items, anchor, 'environment-menu')
  // Windows Host：打开菜单时自动发现 WSL 发行版（只请求一次，成功后并入菜单）。
  if (envHostPlatform === 'windows' && envDistros === null) {
    const seq = ++envDistrosSeq
    api('wsl_distros').then((r) => {
      envDistros = r.distros || []
      if (seq !== envDistrosSeq) return
      const root = activeMenu?.root
      if (root?.classList.contains('environment-menu')) {
        root.remove()
        openEnvironmentMenu(anchor)
      }
    }).catch(() => { envDistros = [] })
  }
}
// 已有会话换环境必须确认方式；草稿直接写入 draft.environment。
function chooseEnvironment(envId) {
  if (!envOf(envId)) return toast('运行环境不存在，请重新选择')
  if (draft) {
    if (draft.environment === envId) return
    const env = envOf(envId)
    const cwd = envId === 'local'
      ? (data.settings?.defaultCwd || data.projects.find((p) => envIdOf(p) === 'local')?.cwd || data.scratchCwd)
      : (env.defaultCwd || env.info?.home || '~')
    resetDraftFolder(cwd, envId)
    gitCwd = ''
    render()
    if (!envReady(envId)) toast('发送消息时将自动连接「' + env.name + '」')
    input.focus()
    return
  }
  if (envId === envIdOf(s)) return
  if (data.busy.includes(id) || data.queues?.find((q) => q.sessionId === id)?.count)
    return toast('运行中或有排队任务的会话不能切换运行环境')
  if (s.worktree) return toast('已关联独立工作目录的会话请先清理 worktree 再切换环境')
  const owner = id, env = envOf(envId)
  show('切换运行环境', '<p>将「' + esc(s.title) + '」从「' + esc(envName(envIdOf(s))) + '」切换到「' + esc(env.name) + '」。选择切换方式：</p>' +
    '<p class="hint">当前会话切换 / 创建分支要求目录 ' + esc(s.cwd) + ' 在目标环境中存在；「新会话」在该环境默认目录（或 home）开始空白对话。</p>', null, null)
  $('#modal form').insertAdjacentHTML('beforeend',
    '<div class="row submit env-switch-options">' +
    btn('envswitchmode', '当前会话切换', 'outline', JSON.stringify({ id: owner, envId, mode: 'current' })) +
    btn('envswitchmode', '创建分支', 'outline', JSON.stringify({ id: owner, envId, mode: 'branch' })) +
    btn('envswitchmode', '新会话', 'primary', JSON.stringify({ id: owner, envId, mode: 'new' })) +
    '</div>')
  draw()
}
async function refreshEnvironments() {
  try {
    const r = await api('environment_list')
    data.environments = r.environments
    envHostPlatform = r.hostPlatform
    return r
  } catch { return null }
}
function render() {
  if (!data) return
  checkServerCompat(data)
  cancelAnimationFrame(flushFrame)
  flushFrame = 0
  dirty.clear()
  s = draft || data.sessions.find((x) => x.id === id && !x.deletedAt) || data.sessions.find((x) => !x.deletedAt && !x.archivedAt) || null
  if (!s) {
    startDraft()
    return
  }
  if (!draft && s.archivedAt && !showArchived) {
    const next = sidebarSorted(data.sessions.filter((x) => !x.archivedAt && !x.deletedAt))[0]
    if (next) { if (!adoptSession(next.id, { keepBrowse: true })) return }
    else {
      startDraft(undefined, false, null, { keepBrowse: true })
      return
    }
  }
  id = draft ? 'draft' : s.id
  // Plan cards are backend-generated messages; the client never appends
  // synthetic records to the authoritative array (SSE indexes would drift).
  const busy = data.busy.includes(id)
  layout.classList.toggle('draft-view', !!draft && mode === 'chat')
  sidebar()
  directory.hidden = !browsing()
  feed.hidden = browsing()
  layout.classList.toggle('browsing', browsing())
  if (browsing()) {
    closeContextPopover()
    renderDirectory()
    inspector()
    draw()
    return
  }
  layout.classList.remove('emptyCatalog')
  const topFocus = topFocusKey()
  $('#top').innerHTML = topBarHtml()
  restoreTopFocus(topFocus)
  void refreshProjectPolicy()
  const restore = feedRestore
  feedRestore = null
  const open = restore ? restore.open : [...feed.querySelectorAll('details[open][data-detail]')].map((x) => x.dataset.detail)
  const offset = restore ? restore.scrollTop : feed.scrollTop,
    near = restore ? restore.near : feed.scrollHeight - feed.clientHeight - offset < 55
  $('#messages').innerHTML = thread()
  void window.OutputUI?.hydrate?.(feed, id)
  window.TurnChanges?.bind?.(feed)
  $('#chapters').innerHTML = draft ? '' : chapterBar()
  renderRevision()
  renderAttachments()
  attFetchMessageMeta()
  feed.dataset.detail = detailLevel
  updateActivity()
  renderLive()
  lastLiveStart = actLayout.live?.start ?? -1
  lastBusy = data.busy.includes(id)
  for (const key of open) {
    const el = feed.querySelector('[data-detail="' + key + '"]')
    if (el) el.open = true
  }
  if (restore) feed.scrollTop = restore.near ? feed.scrollHeight : Math.min(restore.scrollTop, feed.scrollHeight)
  else feed.scrollTop = sticky || near ? feed.scrollHeight : offset
  sticky = false
  inspector()
  $('#actions').innerHTML =
    ib('childpreset', 'bot', '委派子 Agent') + ib('plus', 'plus', '添加与快捷操作') + '<span class="grow"></span>' +
    btn('models', modelControl(), 'toolbar-btn model-btn', '', '选择模型与思考强度') +
    (s.model ? btn('context', contextRing(), 'toolbar-btn context-btn', '', '上下文用量') : '') +
    (busy
      ? btn('steer', '插入指令', 'outline') +
        (data.queues?.find((q) => q.sessionId === id)?.count
          ? btn('queue', icon('list-clock') + '队列 ' + data.queues.find((q) => q.sessionId === id).count, 'outline tiny')
          : '') +
        ib('stop', 'square', '停止运行')
      : btn('send', icon('arrow-up'), 'send primary', '', '发送'))
  if (!draft && (!busy || contextPopover)) void refreshContext(id)
  if (contextPopover) drawContextPopover()
  if (gitCwd !== workspaceKey(envIdOf(s), s.cwd)) gitInfo = { current: '', local: [] }
  renderWorkspace()
  window.RemoteUI?.sync?.()
  $('#send-hint').textContent = localStorage.wyrmSendKey === 'ctrl-enter' ? 'Ctrl + Enter 发送' : 'Enter 发送　Shift + Enter 换行'
  input.placeholder = busy
    ? '输入要插入的新指令…'
    : draft ? '描述你想完成的任务…' : mode === 'flows'
      ? '描述工作流，或输入 /run 工作流名称…'
      : '发送消息，输入 / 查看命令…'
  draw()
  loadGitInfo()
  maybeMarkRead()
}
// Keep one moving copy of the W. Move it into the reply as soon as its
// first text or tool appears, without restarting the wave on every delta.
const dragon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
dragon.setAttribute('viewBox', '0 0 100 100')
dragon.setAttribute('class', 'logo swimming-wyrm')
dragon.setAttribute('role', 'img')
dragon.setAttribute('aria-label', 'Wyrm')
const silhouette = WYRM_PATH
dragon.innerHTML = '<path fill="#6951df" fill-rule="evenodd" d="' + silhouette + '"/>'
const dragonBody = dragon.firstChild
const activity = document.createElement('div')
activity.id = 'activity'
activity.setAttribute('role', 'status')
const activityLabel = document.createElement('span')
activity.append(dragon, activityLabel)
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)')
// Keep the horns and eye rigid. The two bends and the tapered tail follow
// the head at progressively later phases.
const poses = Array.from({ length: 48 }, (_, frame) => {
  const t = frame * Math.PI / 24
  return silhouette.replace(/(\d+) (\d+)/g, (_, xs, ys) => {
    const x = Number(xs), y = Number(ys)
    const head = x >= 66 && y <= 40
    const u = head ? 0 : Math.max(0, (85 - x) / 82)
    const phase = t - u * 5.8
    const angle = head ? Math.sin(t + 0.8) * 0.12 : 0
    const dx = Math.cos(phase) * (2.6 + 3.2 * u) - (y - 28) * angle
    const dy = Math.sin(phase) * (9 + 6 * u) + (x - 82) * angle
    return (x + dx).toFixed(1) + ' ' + (y + dy).toFixed(1)
  })
})
// The reply indicator keeps its own swim animation; the persistent brand mark stays static.
let swimFrame = 0, swimPhase = 0, swimTime = 0, lastPose = -1, swimPeriod = 1730
function swim(now) {
  swimFrame = 0
  if (!dragon.isConnected || feed.hidden || document.hidden ||
      document.documentElement.classList.contains('reduce-motion') || dragon.dataset.phase === 'approval') {
    dragonBody.setAttribute('d', silhouette)
    lastPose = -1
    swimTime = 0
    return
  }
  // Ease the swim speed toward the phase target so thinking↔executing↔replying
  // transitions glide instead of snapping.
  const target = dragon.dataset.phase === 'executing' ? 1180 : 1730
  swimPeriod += (target - swimPeriod) * 0.08
  if (swimTime) swimPhase = (swimPhase + Math.min(now - swimTime, 80) / swimPeriod) % 1
  swimTime = now
  const pose = Math.floor(swimPhase * poses.length)
  if (pose !== lastPose) dragonBody.setAttribute('d', poses[pose])
  lastPose = pose
  swimFrame = requestAnimationFrame(swim)
}
function syncDragon(phase) {
  // The W dragon sits in the bottom live area, above the live activity group and
  // the input, shown only while running. Reply avatars stay static.
  const holder = phase !== 'idle' ? $('#live-area') : null
  if (holder && activity.parentElement !== holder) {
    activity.remove()
    holder.insertBefore(activity, holder.firstChild)
  } else if (!holder) {
    activity.remove()
  }
  dragon.dataset.phase = phase
  if (!swimFrame && holder) swimFrame = requestAnimationFrame(swim)
}
function resumeDragon() {
  if (dragon.isConnected && !swimFrame) swimFrame = requestAnimationFrame(swim)
}
motionPreference.addEventListener('change', resumeDragon)
document.addEventListener('visibilitychange', resumeDragon)
function updateActivity() {
  const busy = data.busy.includes(id)
  // Keep the activity mark mounted between token events so its animation can finish.
  const waiting = data.pending.some((request) => request.session === id)
  const executing = data.executing?.includes(id) || s.children.some((child) => data.busy.includes(child.id))
  const last = s.messages.at(-1)
  const replying = last?.role === 'assistant' && last.text
  const phase = !busy ? 'idle' : waiting ? 'approval' : executing ? 'executing' : replying ? 'replying' : 'thinking'
  activity.hidden = !busy
  syncDragon(phase)
  activity.dataset.phase = phase
  // The small status shows the current English activity (Reading/Writing/…),
  // updating as the running tool changes, not only on phase transitions.
  let activeTool = null
  if (phase === 'executing') {
    for (let k = s.messages.length - 1; k >= 0 && k > s.messages.length - 8; k--) {
      const t = (s.messages[k].tools || []).findLast((x) => !x.done)
      if (t) { activeTool = t; break }
    }
  }
  const arg = activeTool?.args?.path || activeTool?.args?.command || ''
  const label = {
    idle: '',
    approval: 'Awaiting approval',
    executing: activeTool ? toolState(activeTool) + (arg ? ' ' + String(arg).split('/').pop().slice(0, 28) : '') + '…' : 'Running…',
    thinking: 'Thinking…',
    replying: 'Replying…',
  }[phase]
  if (activity.dataset.label !== label) {
    activity.dataset.label = label
    if (phase === 'approval' || phase === 'idle') activityLabel.textContent = label
    else activityLabel.innerHTML = esc(label.replace(/…$/, '')) + '<span class="dots-anim" aria-hidden="true"></span>'
  }
}
// Tick the live activity group's elapsed seconds once a second while running.
setInterval(() => {
  if (!data?.busy?.includes(id) || !s || browsing()) return
  refreshLayout()
  const head = $('#live-group .tools-head')
  if (head && actLayout.live) head.textContent = groupHead(actLayout.live)
}, 1000)
const events = new EventSource('/events')
initPaneLayout()
attInit()
window.ReviewUI?.configure?.({ api })
// 审阅/检查点弹窗关闭时统一清理语义类与模式标记（避免污染后续 show() 对话框）。
modal.addEventListener('close', () => {
  modal.classList.remove('review-wide')
  delete modal.dataset.reviewMode
})
let flushFrame = 0
const dirty = new Map()
function flushDeltas() {
  flushFrame = 0
  const near = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 55
  refreshLayout()
  const liveStart = actLayout.live?.start ?? -1
  const busy = data.busy.includes(id)
  // Prose appearing after tools (or run start/stop) moves the live group into
  // history — a structural change handled by a full render that preserves
  // expand state and scroll. Otherwise update incrementally.
  if (liveStart !== lastLiveStart || busy !== lastBusy) {
    liveDirty = false
    render()
    return
  }
  for (const [i, change] of dirty) {
    const m = s.messages[i]
    if (!m) continue
    let box = feed.querySelector('[data-message="' + i + '"]')
    if (!box) {
      if (s.messages[i - 1]?.role !== 'user')
        feed.querySelector('[data-message="' + (i - 1) + '"] .controls')?.remove()
      const anchor = $('#timeline')
      if (anchor) {
        anchor.insertAdjacentHTML('beforebegin', messageView(m, i))
        box = anchor.previousElementSibling
      } else {
        $('#messages').insertAdjacentHTML('beforeend', messageView(m, i))
        box = $('#messages').lastElementChild
      }
      localIcons(box)
      box.classList.add('msg-enter')
    } else if (change.refresh) {
      const expanded = [...box.querySelectorAll('[open][data-detail]')].map((x) => x.dataset.detail)
      box.innerHTML = messageBody(m, i)
      for (const key of expanded) {
        const detail = box.querySelector('[data-detail="' + key + '"]')
        if (detail) detail.open = true
      }
      localIcons(box)
    } else {
      const md = box.querySelector('.md')
      if (!md) continue
      md.classList.add('streaming')
      md.innerHTML = m.role === 'error' ? rich(m.text) : assistantRich(m.text)
    }
  }
  dirty.clear()
  void window.OutputUI?.hydrate?.(feed, id)
  window.TurnChanges?.bind?.(feed)
  if (liveDirty) { renderLive(); liveDirty = false }
  updateActivity()
  if (near) feed.scrollTop = feed.scrollHeight
}
function localIcons(box) {
  for (const i of box.querySelectorAll('i[data-lucide]')) {
    const name = i.dataset.lucide.replace(/(^|-)([a-z0-9])/g, (_, dash, c) => c.toUpperCase())
    const spec = lucide.icons[name]
    if (!spec) continue
    const svg = lucide.createElement(spec)
    svg.setAttribute('class', i.className)
    svg.classList.add('lucide-' + i.dataset.lucide)
    i.replaceWith(svg)
  }
}
function queuePatch(index, delta, refresh = false) {
  const item = dirty.get(index) || { delta: '', refresh: false }
  item.refresh ||= refresh
  item.delta += delta
  dirty.set(index, item)
  flushFrame ||= requestAnimationFrame(flushDeltas)
}
function syncLog() {
  const pre = modal.querySelector('[data-log]')
  if (!pre || !modal.open) return
  const child = s.children.find((c) => c.id === pre.dataset.log)
  if (!child) return
  pre.textContent = child.log || '等待结果…'
  pre.previousElementSibling.textContent = childInfo(child)
  if (child.status !== 'in_progress') modal.querySelector('[data-a=stop]')?.remove()
}
function patch({ type, sessionId, payload: p }) {
  if (type === 'providers_updated' && p?.mappingChanged?.length) {
    const lines = p.mappingChanged.map((c) => (c.id || '') + ': ' + (c.from || '?') + ' → ' + (c.to || '?')).join('\n')
    // 有对话框打开时不抢占 modal（避免覆盖设置/确认框），改用长 toast 提示；
    // 通知框的「知道了」走回调关闭（callback 为 null 时提交不会关闭对话框）。
    if (modal.open) toast('模型映射已更新：' + lines.replace(/\n/g, '；'), 15000)
    else show('模型映射已更新', '<p>以下模型的上游映射发生变化，能力已重新识别：</p><pre class="output">' + esc(lines) + '</pre>', '知道了', () => {})
    const pseq = ++providersRefreshSeq, mseq = ++modelsRefreshSeq
    fetch('/state').then((r) => r.json()).then((j) => {
      if (pseq !== providersRefreshSeq || !j.payload?.providers) return
      data.providers = j.payload.providers
      if (mseq === modelsRefreshSeq) data.models = j.payload.models
      reconcilePendingRestoreSync()
      if (modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'models') {
        if (settingsEditingProvider === null && !providerEditingModel) renderSettingsPanel()
        else {
          // 正在编辑供应商：不整表单重绘，但把服务端新映射/自动能力并入草稿，
          // 避免稍后保存供应商时用草稿里的旧 upstreamModel/来源回退刚刷新的结果。
          const sp = (data.providers || []).find((x) => x.id === settingsEditingProvider)
          if (sp) {
            const editingMid = providerEditingModel
            // 基线取编辑器最近一次渲染时的快照（而非可能已被恢复自动识别合并过的草稿）。
            const baseline = providerModelEditorBaseline
            mergeServerModelsIntoDraft(sp.models || [])
            // 统一走区域重绘：列表行/提示/编辑器同步刷新，保留 details 展开与焦点；
            // 用户正在输入时按基线只保留已改动控件，未改动的自动字段采用服务端新值。
            renderProviderModelArea(editingMid !== null && providerModelEditorDirty ? baseline : null)
          }
        }
      }
    }).catch(() => {})
    return
  }
  const target = data?.sessions.find((x) => x.id === sessionId)
  // 环境连接/部署状态增量：无 sessionId，先于会话守卫处理。
  if (type === 'environments_updated') {
    const before = JSON.stringify(data.environments || [])
    data.environments = p.environments
    if (before === JSON.stringify(data.environments || [])) return
    if (!envEditing && settingsPageActive('environments')) renderSettingsPanel()
    if (!browsing()) render()
    else sidebar()
    return
  }
  // 项目规则授权变化（SSE，可无会话 id）：同步当前项目快捷入口；不改设置页（D 自己更新/刷新）。
  if (type === 'project_policy_updated') {
    const t = currentProjectTarget()
    if (!t || !t.sessionId || draft) return
    if (p?.sessionId && p.sessionId !== t.sessionId) return
    projectRulesQuickState = {
      owner: t.sessionId, root: p?.root ?? projectRulesQuickState.root, environmentId: p?.environmentId ?? t.environmentId,
      enabled: p?.enabled === true, supported: p?.supported !== false, reason: p?.reason || '',
      at: Date.now(), seq: ++projectRulesQuickState.seq, loading: false, missing: false,
    }
    updateProjectRulesButton()
    void refreshContext(id, true)
    return
  }
  // Global approval delta has no sessionId; handle before the per-session guard.
  if (type === 'approvals_updated') {
    const had = (data.pending || []).some((x) => x.session === id)
    data.pending = p.pending
    const has = p.pending.some((x) => x.session === id)
    notifyApprovals()
    // Refresh when the current session gains OR loses an approval, so the last
    // processed card never lingers in #approval.
    if (!browsing() && (had || has)) inspector()
    sidebar()
    refreshExecBar()
    return
  }
  // 项目记忆变化（可无会话 id）：刷新当前会话上下文用量/规则与记忆预算（D 的弹窗页面自行更新）。
  if (type === 'project_memory_updated') {
    if (!draft && id && (!sessionId || sessionId === id) && !browsing()) void refreshContext(id, true)
    return
  }
  // 手机远程分享状态（SSE 仅含 hasPending，不含配对码/令牌/待确认原文）：由 RemoteUI 重新拉取状态。
  if (type === 'remote_updated') {
    window.RemoteUI?.onServerUpdate?.(p)
    return
  }
  if (!target || target.deletedAt) return
  if (type === 'files_restored') {
    // 检查点/恢复后文件已变：刷新文件/变更视图与当前会话。
    if (target === s) {
      gitCwd = ''
      gitInfo = { current: '', local: [] }
      if (panelMode === 'files' && refreshFileScope()) void loadInspectorPanel()
      render()
      if (panelMode === 'changes') void loadInspectorPanel()
    }
    return
  }
  if (type === 'plan_updated' || type === 'workflow_updated') {
    const isFlow = type === 'workflow_updated'
    if (isFlow) {
      const run = target.lastRun
      if (!run || run.id !== p.runId) return
      run.status = p.status
      const updates = new Map(p.nodes.map((n) => [n.id, n]))
      run.nodes = run.nodes.map((n) => updates.get(n.id) || n)
    } else target.plan = p.plan
    if (p.revision != null) target.planRevision = p.revision
    if (target === s && (isFlow ? mode === 'flows' && !history : mode === 'chat' && panelMode === 'overview')) {
      inspector()
      localIcons($('#inspector'))
    }
    if (target === s) { refreshTimeline(); refreshExecBar() }
    return
  }
  if (type === 'terminal_output') {
    // 结构化终态（退出码/关闭/断线）转交 B 的 wyrmTerminalEnd；普通输出仍走 terminalPatch。
    if (p?.end) window.wyrmTerminalEnd?.(sessionId, p)
    terminalPatch(p)
    return
  }
  if (type === 'terminal_updated') {
    data.terminals = p.terminals
    for (const key of terminalBuffers.keys()) {
      if (!p.terminals.some((tab) => tab.terminalId === key)) {
        terminalBuffers.delete(key)
        window.TerminalModule?.dispose(key)
      }
    }
    if (target === s && panelMode === 'terminal' && !draft) void loadInspectorPanel()
    return
  }
  if (type === 'run_started' || type === 'run_finished') {
    data.busy = p.busy
    data.executing = p.executing
    target.failed = p.failed
    target.stopped = p.stopped
    if (p.title != null) target.title = p.title
    // Reconcile only this turn's messages (final state incl. results/errors),
    // never the whole history or other sessions.
    if (Array.isArray(p.messages)) {
      for (let i = 0; i < p.messages.length; i++) {
        const at = p.from + i, m = p.messages[i], ex = target.messages[at]
        if (ex?.id === m.id) Object.assign(ex, m)
        else if (!target.messages.some((x) => x.id === m.id)) target.messages[at] = m
      }
      target.messages.length = p.from + p.messages.length
    }
    flowRunsState.at = 0 // 运行开始/结束：下一次渲染重新拉取 Flow 运行历史
    if (target === s && !browsing()) render()
    else sidebar()
    if (type === 'run_finished' && target === s) refreshContext(id, true)
    if (target === s) refreshExecBar()
    return
  }
  if (type === 'plan_approval_updated') {
    const { cards, ...approval } = p
    target.planApproval = approval
    // Cards are authoritative backend messages; apply them by stable id/index.
    for (const { index, message: card } of cards || []) {
      const existing = target.messages[index]
      if (existing?.id === card.id) Object.assign(existing, card)
      else if (!target.messages.some((m) => m.id === card.id)) target.messages[index] = card
    }
    if (target === s) render()
    return
  }
  if (type === 'session_updated') {
    const priorRevision = target.resultRevision || 0
    const cwdChanged = Object.hasOwn(p, 'cwd') && p.cwd !== target.cwd
    const envChanged = Object.hasOwn(p, 'environmentId') && p.environmentId !== envIdOf(target)
    for (const key of ['compactPercent', 'pinnedAt', 'pinOrder', 'sectionId', 'archivedAt', 'activityAt', 'resultRevision', 'readRevision', 'preferences', 'title', 'model', 'cwd', 'environmentId', 'worktree', 'task', 'failed', 'stopped'])
      if (Object.hasOwn(p, key)) target[key] = p[key]
    if ((cwdChanged || envChanged) && target === s) {
      gitCwd = ''
      gitInfo = { current: '', local: [] }
      filePath = ''
      filePreview = null
      fileItems = null
      panelArtifacts = []
      if (envChanged) {
        // 终端属于原环境，切换后旧缓存与页签不再可用。
        terminalBuffers.clear(); window.TerminalModule?.disposeAll()
        terminalId = ''
        data.terminals = (data.terminals || []).filter((t) => t.sessionId !== target.id)
      }
    }
    if ((target.resultRevision || 0) > priorRevision && target !== s && !target.stopped) {
      // Failure and completion use their own switches; never report a failed
      // task as completed, and stay quiet for user-initiated stops.
      const key = target.failed ? 'failure' : 'completion'
      if (data.settings?.notifications?.[key] !== false)
        toast('「' + target.title + '」' + (target.failed ? '执行失败' : '有新结果'))
    }
    if (target === s) {
      if (p.preferences && Object.keys(p).length === 1 && mode === 'chat') {
        refreshModelControl()
        if (refreshFileScope() && panelMode === 'files') void loadInspectorPanel()
        const picker = $('#inspector .permission-picker')
        if (picker) {
          const full = sessionConfig().mode === 'full'
          picker.classList.toggle('full-access', full)
          picker.innerHTML = esc(permissionNames[sessionConfig().mode]) + icon('chevron-down')
          localIcons(picker)
        }
        refreshExecBar()
        return
      }
      if (Object.keys(p).every((key) => ['readRevision','pinnedAt','pinOrder','sectionId'].includes(key))) { sidebar(); return }
      if (target.archivedAt && !showArchived) {
        const next = sidebarSorted(data.sessions.filter((x) => !x.archivedAt && !x.deletedAt))[0]
        if (next && !adoptSession(next.id, { keepBrowse: true })) return
      }
      render()
      refreshExecBar()
    } else sidebar()
    return
  }
  if (type === 'queue_updated') {
    const queues = data.queues || []
    const i = queues.findIndex((q) => q.sessionId === sessionId)
    if (i >= 0) queues[i] = { sessionId, ...p }
    else queues.push({ sessionId, ...p })
    if (target === s) { render(); refreshExecBar() }
    return
  }
  if (type === 'subagent_delta') {
    const child = target.children.find((c) => c.id === p.id)
    if (!child) return
    const old = child.log
    child.log += p.delta
    const pre = modal.querySelector('[data-log]')
    if (target === s && modal.open && pre?.dataset.log === p.id) {
      const near = pre.scrollHeight - pre.clientHeight - pre.scrollTop < 30
      if (!old) pre.textContent = child.log
      else pre.firstChild.appendData(p.delta)
      if (near) pre.scrollTop = pre.scrollHeight
    }
    return
  }
  const item = (target.messages[p.index] ??= { role: 'assistant', text: '' })
  // 后端增量事件携带轮次身份（turnId / turnStartedAt / toolCallId）：写入前端增量消息，供轮次归并与计时。
  if (p.turnId && !item.turnId) item.turnId = p.turnId
  if (p.turnStartedAt && p.turnId) {
    const u = target.messages.find((x) => x.role === 'user' && x.turnId === p.turnId)
    if (u && !u.time) u.time = p.turnStartedAt
  }
  if (type === 'message_delta') item.text += p.delta
  else {
    if (p.toolCallId && p.tool && !p.tool.id) p.tool.id = p.toolCallId
    if (type === 'tool_started') p.tool.startedAt ||= Date.now()
    if (type === 'tool_finished') p.tool.finishedAt = Date.now()
    const tools = (item.tools ??= [])
    const old = tools.find((t) => t.id === p.tool.id)
    if (old) Object.assign(old, p.tool)
    else tools.push(p.tool)
    const active = new Set(data.executing)
    if (type === 'tool_started' || p.executing) active.add(sessionId)
    else active.delete(sessionId)
    data.executing = [...active]
    for (const [i, added] of (p.added || []).entries()) target.messages[p.start + i] = added
  }
  if (target !== s || browsing()) return
  if (type === 'message_delta') queuePatch(p.index, p.delta || '')
  else { liveDirty = true; flushFrame ||= requestAnimationFrame(flushDeltas) }
  for (const i of (p.added || []).keys()) queuePatch(p.start + i, '', true)
  if (type !== 'message_delta' || activity.dataset.phase === 'thinking') updateActivity()
}
let initialSnapshot = true
events.onmessage = (e) => {
  online = true
  const event = JSON.parse(e.data)
  if (event.type === 'mail_received' || event.type === 'mail_read') {
    patchMail(event)
    return
  }
  const firstSnapshot = initialSnapshot && event.type === 'snapshot'
  if (initialSnapshot && event.type === 'snapshot') {
    initialSnapshot = false
    if (localStorage.wyrmStartup === 'draft') {
      data = event.payload
      startDraft()
      if (typeof attSyncPending === 'function') attSyncPending()
      return
    }
  }
  if (
    [
      'message_delta',
      'subagent_delta',
      'tool_started',
      'tool_finished',
      'plan_updated',
      'workflow_updated',
      'queue_updated',
      'session_updated',
      'plan_approval_updated',
      'terminal_output',
      'terminal_updated',
      'run_started',
      'run_finished',
      'approvals_updated',
      'environments_updated',
      'providers_updated',
      'project_policy_updated',
      'project_memory_updated',
      'remote_updated',
      'files_restored',
    ].includes(event.type) &&
    !event.payload.sessions
  ) {
    patch(event)
    return
  }
  if (!Array.isArray(event.payload?.sessions)) return
  if (event.type === 'snapshot') {
    terminalBuffers.clear()
    window.TerminalModule?.disposeAll()
  }
  const previousId = id
  const currentChanged = event.sessionId === id
  modelsRefreshSeq++
  providersRefreshSeq++
  snapshotSeq++
  data = event.payload
  reconcilePendingRestoreSync()
  syncProviderDraftFromSnapshot()
  notifyApprovals()
  if (activeMailbox) void updateContacts(activeMailbox)
  if (!draft && previousId && !data.sessions.some((x) => x.id === previousId && !x.deletedAt && (showArchived || !x.archivedAt))) {
    const next = sidebarSorted(data.sessions.filter((x) => !x.archivedAt && !x.deletedAt))[0]
    // 正在浏览目录/搜索结果时，归档当前会话只换背后会话，不打断浏览态。
    void switchTo(next?.id, { keepBrowse: browsing() })
  } else if (event.sessionId && !currentChanged && !browsing() &&
    ['session_created', 'session_archived', 'session_deleted', 'session_purged', 'session_restored',
      'run_started', 'run_finished', 'subagent_started', 'subagent_finished'].includes(event.type)) {
    if (!draft) s = data.sessions.find((x) => x.id === id) || s
    sidebar()
  } else render()
  // 已从快照确认消失的永久删除会话：清理守卫条目（当前会话已在 adoptSession/startDraft 中消费）。
  for (const pid of [...purgedSessions]) if (!data.sessions.some((x) => x.id === pid)) purgedSessions.delete(pid)
  // 每次整包快照后重新登记待发送附件（服务重启/重连后 clientPending 为空时恢复保护）。
  if (typeof attSyncPending === 'function') attSyncPending()
  syncLog()
}
events.onerror = () => {
  online = false
  if (data) sidebar()
  draw()
}
function show(title, content, submit, handler) {
  closeMenu()
  modal.classList.remove('settings-modal', 'review-wide')
  delete modal.dataset.reviewMode
  modal.style.width = ''
  callback = handler
  modal.innerHTML =
    '<form><h2 class="row"><span class="grow">' +
    esc(title) +
    '</span>' +
    ib('close', 'x', '关闭') +
    '</h2><div class="dialog-body">' +
    content +
    '</div><p class="error" id="problem"></p>' +
    (submit
      ? '<div class="row submit">' +
        btn('close', '取消', 'outline') +
        '<button class="primary">' +
        submit +
        '</button></div>'
      : '') +
    '</form>'
  if (!modal.open) modal.showModal()
  draw()
  modal.querySelector('input:not([type=checkbox]),textarea')?.focus()
}
modal.onsubmit = async (e) => {
  e.preventDefault()
  if (!callback) return
  if (e.target.dataset.submitting) return
  e.target.dataset.submitting = '1'
  let done
  try { done = await callback(Object.fromEntries(new FormData(e.target))) }
  catch (error) {
    const problem = e.target.querySelector('#problem')
    if (modal.open && problem?.isConnected) problem.textContent = error.message
    else toast(error.message)
    return
  }
  finally { delete e.target.dataset.submitting }
  if (done !== false) modal.close()
}
const field = (name, title, value = '', placeholder = '', type = 'text') =>
  '<label>' +
  esc(title) +
  '</label><input required name="' +
  name +
  '" value="' +
  esc(value) +
  '" type="' +
  type +
  '" placeholder="' +
  esc(placeholder) +
  '">'
function confirmWorktreeCleanup() {
  const owner = id, expectedPath = s.worktree?.path
  if (!expectedPath || expectedPath !== s.cwd) return toast('请先返回该独立工作目录')
  show('清理独立工作目录？', '<pre class="output">' + esc(expectedPath) +
    '</pre><p>将移除该工作目录，并尝试删除已合并的非保护分支。会话将返回原仓库。</p>', '清理', async () => {
    await api('cleanup_worktree', { id: owner, expectedPath })
    toast('已清理独立工作目录')
  })
}
function sessionConfig() {
  const p = draft ? { ...data.workspacePreferences?.[workspaceKey(draftEnvId(), s.cwd)], ...draft.preferences } : s.preferences || {}
  const pick = (key, fallback) => (Object.hasOwn(p, key) && p[key] != null ? p[key] : fallback)
  return {
    mode: pick('permissionMode', data.config.mode),
    write: pick('write', data.config.write),
    shell: pick('shell', data.config.shell),
    web: pick('web', data.config.web),
  }
}
function startInlinePlanEdit() {
  planEditDraft = {
    sessionId: id,
    revision: s.planRevision || 0,
    steps: s.plan.length ? structuredClone(s.plan) : [{ id: crypto.randomUUID(), title: '', status: 'pending' }],
  }
  inspector()
  requestAnimationFrame(() => $('#plan-inline-editor [data-plan-title]')?.focus())
}
function settings(tab) {
  openSettingsPanel(({ settings: 'general', session: 'general', plugins: 'extensions' })[tab] || tab)
}
function suggest() {
  if (window.FileMention?.update?.()) return
  const list = input.value.startsWith('/') ? commands.filter(([c]) => c.trim().startsWith(input.value)) : []
  $('#suggest').innerHTML = list
    .map(([c, title]) => btn('insert', '<b>' + c + '</b>' + title, 'nav', c))
    .join('')
  localIcons($('#suggest'))
}
async function send(text, action = 'prompt') {
  if (!text.trim()) {
    input.focus()
    return
  }
  const edit = editingTurn()
  if (edit) {
    if (edit.sending) return
    if (action !== 'prompt' || data.busy.includes(id)) return toast('请等待当前任务结束后再重新发送')
    if (input.value !== text) return toast('请先完成或取消当前编辑')
    const attachments = attReadyIds()
    if (!attachments) return
    const source = id
    edit.sending = true
    try {
      await api('edit_message', { messageId: edit.messageId, text, attachments, keepAttachments: typeof attPendingIdsExceptLists === 'function' ? attPendingIdsExceptLists([attPending.get(source), edit.previousAttachments]) : [] })
      const prevAtts = edit.previousAttachments
      revisions.delete(source)
      attClearSent(source)
      // 编辑已发送：进入编辑前的未发送附件不再保留，释放其存储引用。
      if (prevAtts?.length) attReleaseEntries(prevAtts)
      if (id !== source) {
        if (drafts.get(source) === text) drafts.set(source, edit.previous)
        return
      }
      if (input.value === text) input.value = edit.previous
      drafts.set(source, input.value)
      sticky = true
      render()
      input.oninput()
      input.focus()
    } finally {
      edit.sending = false
    }
    return
  }
  if (draft) {
    if (creating) return
    const attachments = attReadyIds()
    if (!attachments) return
    const submitted = draft
    creating = true
    saveDraft()
    try {
      const result = await api('create_and_prompt', { ...draft, attachments, environmentId: draft.environment || 'local', text: text.trim() })
      const stored = localStorage.wyrmDraft
      if (stored && JSON.parse(stored).draftId === submitted.draftId) localStorage.removeItem('wyrmDraft')
      if (draft !== submitted) return
      if (!data.sessions.some((x) => x.id === result.id)) await reloadState()
      if (draft !== submitted) return
      // 草稿已提交为会话：清空 draft 后经统一 adoptSession 切到新会话，
      // 面板/文件/终端缓存与 id 一起换，不再手改 id。
      const typedNow = input.value
      draft = null
      adoptSession(result.id)
      drafts.delete('draft')
      if (typeof attSyncPending === 'function') attSyncPending()
      // 等待期间用户可能续打了新内容：adoptSession 会按新会话草稿覆盖输入框，这里恢复。
      if (typedNow === text) {
        input.value = ''
        input.style.height = ''
        suggest()
      } else {
        input.value = typedNow
        input.oninput() // 重算高度并刷新补全
      }
      render()
      input.focus()
      return
    } finally {
      creating = false
    }
  }
  sticky = true
  const sentFrom = id
  let attachments = []
  if (action !== 'steer') {
    attachments = attReadyIds()
    if (!attachments) return
  } else if (attList().length) {
    toast('运行中插入的指令暂不支持附件，附件保留待本轮结束后发送')
  }
  await api(action, attachments.length ? { text, attachments } : { text })
  if (attachments.length) attClearSent(sentFrom)
  // 发送在途时用户可能已切到其他会话：切走时输入文本已存入 drafts，这里一并清掉，
  // 避免切回后把已发送的内容又当成未发送草稿。
  if (drafts.get(sentFrom) === text) drafts.set(sentFrom, '')
  if (sentFrom !== id || input.value !== text) return
  input.value = ''
  fitInput()
  suggest()
  input.focus()
}
input.oninput = () => {
  if (draft) saveDraft()
  fitInput()
  suggest()
}
input.onkeydown = (e) => {
  if (window.FileMention?.onKeyDown?.(e)) return
  const sendKey = localStorage.wyrmSendKey || 'enter'
  const shouldSend = sendKey === 'ctrl-enter'
    ? e.key === 'Enter' && (e.ctrlKey || e.metaKey)
    : e.key === 'Enter' && !e.shiftKey && !e.isComposing
  if (shouldSend && !e.isComposing && !activeMenu) {
    e.preventDefault()
    send(input.value, data.busy.includes(id) ? 'steer' : 'prompt')
  }
  if (e.key === 'Escape' && !e.isComposing && !activeMenu) {
    if ($('#suggest').childElementCount) $('#suggest').innerHTML = ''
    else cancelRevision()
  }
}
document.onkeydown = (e) => {
  const mod = e.ctrlKey || e.metaKey
  const key = String(e.key || '').toLowerCase()
  if (mod && key === 'k' && !modal.open) {
    e.preventDefault()
    if (data) startDraft(undefined, true)
    return
  }
  if (e.isComposing) return
  // 命令面板：Ctrl/⌘+Shift+P（不占用既有 Ctrl+K、输入法与普通编辑快捷键；设置弹窗内不抢占）。
  if (mod && e.shiftKey && !e.altKey && key === 'p' && !modal.open) {
    e.preventDefault()
    window.CommandPalette?.toggle?.()
    return
  }
  // 焦点在可编辑控件时让给原生行为（输入法/撤销/文本快捷键），不改写用户输入。
  const editable = e.target?.closest?.('input, textarea, select, [contenteditable="true"]')
  if (mod && !e.altKey && !e.shiftKey && key === 'b' && !modal.open && !editable) {
    e.preventDefault()
    if (data) togglePane('left')
    return
  }
  if (mod && !e.altKey && e.shiftKey && key === 'b' && !modal.open && !editable) {
    e.preventDefault()
    if (data) togglePane('right')
    return
  }
  if (e.key === 'Escape' && !modal.open && !activeMenu &&
      (layout.classList.contains('showLeft') || layout.classList.contains('showRight'))) {
    closePanels()
  }
}
document.oninput = (e) => {
  if (settingsEditingProvider && ['providerApi', 'providerUrl', 'providerHeaders', 'providerKey', 'providerId'].includes(e.target.name)) {
    providerFetchSeq++
    if (e.target.name === 'providerKey' && e.target.value) {
      providerClearKey = false
      modal.querySelector('#keyClearHint')?.remove()
    }
  }
  if (e.target.id === 'providerModelSearch') {
    providerModelQuery = e.target.value
    modal.querySelector('#providerModelList').innerHTML = providerModelList()
    return
  }
  if (e.target.id === 'query') filterDirectory(e.target.value)
}
$('#shade').onclick = closePanels
// 设置页普通偏好自动保存（select[data-autosave]）由 settings-ui.js（D）独占处理；
// 此处只保留供应商块展开记忆，不再保留旧的重复提交路径。
document.addEventListener('change', (e) => {
  const det = e.target.closest('details.provider-block')
  if (det) providerExpanded = det.open ? det.dataset.provider : null
})
// 永久删除/清空回收站共用的客户端附件清理：先移除编辑态，再释放待发送与编辑前暂存。
function releasePurgedSessionAttachments(ids) {
  for (const sid of ids) {
    const edit = revisions.get(sid)
    revisions.delete(sid)
    const pending = attPending.get(sid)
    attPending.delete(sid)
    if (pending) attReleaseEntries(pending)
    if (edit?.previousAttachments?.length) attReleaseEntries(edit.previousAttachments)
  }
}
function openChildDialog(presetId = '') {
  const mode = sessionConfig().mode
  const locked = !s.model || mode === 'read' || (mode === 'plan' && s.planApproval?.state !== 'approved')
  const presets = (data.settings?.agentPresets || []).filter((p) => p.enabled)
  const selected = presets.find((p) => p.id === presetId)
  const submit = async (p) => {
    if (!draft) return api('start_child', p)
    const created = await api('new', {
      cwd: draft.cwd,
      environmentId: draft.environment || 'local',
      model: draft.model,
      preferences: draft.preferences,
    })
    const sessionId = typeof created === 'string' ? created : created.id
    await api('start_child', { ...p }, sessionId)
    switchTo(sessionId)
    return { id: sessionId }
  }
  show(
    '启动子代理',
    '<label for="child-preset">Agent 预设</label><select id="child-preset" name="presetId"><option value="">无预设（旧行为）</option>' +
      presets.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('') + '</select>' +
    '<label for="child-name">名称</label><input id="child-name" name="name" maxlength="32" placeholder="留空自动编号">' +
    (s.model ? '<label for="child-task">任务</label><textarea required id="child-task" name="task" maxlength="32000" placeholder="描述要交给这个子代理的任务"></textarea>'
      : '<p>本地工具模式会扫描项目目录并统计文件类型。</p>') +
    '<label for="child-permission">权限</label><select id="child-permission" name="permission">' +
    (locked ? '' : '<option value="inherit">跟随会话 · ' + (mode === 'full' ? '完全访问' : '询问') + '</option>') +
    '<option value="read">只读</option>' + (mode === 'full' ? '<option value="ask">询问</option>' : '') +
    '</select>' + (locked && s.model ? '<small>当前会话仅允许只读任务。</small>' : ''),
    '启动',
    submit,
  )
  const select = modal.querySelector('[name="presetId"]')
  const nameInput = modal.querySelector('[name="name"]')
  const permission = modal.querySelector('[name="permission"]')
  const task = modal.querySelector('[name="task"]')
  let nameTouched = false
  nameInput.oninput = () => { nameTouched = true }
  const applyPreset = (force = false) => {
    const preset = presets.find((p) => p.id === select.value)
    if (!preset) {
      if (!nameTouched || force) nameInput.value = ''
      if (task) task.placeholder = '描述要交给这个子代理的任务'
      return
    }
    if (!nameTouched || force) nameInput.value = preset.name
    if (task) task.placeholder = preset.description || '描述要交给这个预设 Agent 的任务'
    if (!locked && preset.permission !== 'inherit') permission.value = preset.permission === 'full' && mode !== 'full' ? 'ask' : preset.permission
  }
  select.value = selected?.id || ''
  applyPreset(true)
  select.onchange = () => applyPreset(true)
}
window.wyrmUseAgentPreset = (id) => {
  if (modal.open && modal.classList.contains('settings-modal')) modal.close()
  openChildDialog(id)
}

document.onclick = async (e) => {
  const b = e.target.closest('[data-a]') ||
    e.target.closest('#sidebar .session-row')?.querySelector('[data-a="switch"]')
  if (!b || !s) return
  e.preventDefault()
  const { a, v } = b.dataset
  if (b.closest('.ctx-menu')) closeMenu()
  const m = s.messages[Number(v)]
  switch (a) {
    case 'left':
    case 'right':
      togglePane(a)
      break
    case 'switch':
      switchTo(v)
      break
    case 'fold':
      folded.has(v) ? folded.delete(v) : folded.add(v)
      if (v.startsWith('branch:')) saveBranchFolds()
      sidebar()
      draw()
      break
    case 'close':
      modal.close()
      break
    case 'terminalnew': {
      const owner = id
      const terminal = await api('terminal_open', {})
      if (id !== owner) break
      terminalId = terminal.terminalId
      if (!data.terminals.some((tab) => tab.terminalId === terminalId)) data.terminals.push({ ...terminal, sessionId: owner })
      await loadInspectorPanel()
      break
    }
    case 'terminalselect':
      terminalId = v
      if (!terminalBuffers.has(v)) void readTerminal(id, v)
      await loadInspectorPanel()
      break
    case 'terminalclose':
      await api('terminal_close', { terminalId: v })
      if (terminalId === v) terminalId = ''
      terminalBuffers.delete(v)
      window.TerminalModule?.dispose(v)
      await loadInspectorPanel()
      break
    case 'terminalclear':
      window.TerminalModule?.clear(terminalId)
      if (terminalBuffers.has(terminalId)) terminalBuffers.get(terminalId).text = ''
      break
    case 'runblock': {
      const { command } = JSON.parse(v)
      // Lock the target terminal at confirmation time so a tab switch while the
      // dialog is open cannot redirect the command to a different terminal.
      const owner = id
      const terminal = data.terminals?.find((t) => t.terminalId === terminalId && t.sessionId === owner)
      const live = terminal && await api('terminal_read', { id: owner, terminalId: terminal.terminalId, lines: 1 })
      if (id !== owner) break
      const lockedId = live?.currentCwd ? terminal.terminalId : null
      const cwd = live?.currentCwd || s.cwd
      const note = lockedId ? '将发送至当前终端，请确认它正在等待命令。' : '将新建终端，在此工作目录中运行。'
      show('运行命令', '<p>目标目录</p><pre class="output">' + esc(cwd) + '</pre><p class="hint">' + esc(note) +
        '</p><p>完整命令</p><pre class="output">' + esc(command) + '</pre>', '运行', async () => {
        if (owner !== id) throw Error('会话已切换，请重新确认')
        const target = lockedId || (await api('terminal_open', { id: owner, expectedCwd: cwd })).terminalId
        await api('terminal_input', { id: owner, terminalId: target, expectedCwd: lockedId ? cwd : undefined, data: command + '\n' })
        if (id !== owner) return
        terminalId = target
        panelMode = 'terminal'
        inspector()
        setTimeout(() => loadGitInfo(true), 400)
      })
      break
    }
    case 'createworktree':
      await api('create_worktree', {})
      modal.close()
      toast('已创建独立工作目录')
      render()
      break
    case 'cleanupworktree':
      confirmWorktreeCleanup()
      break
    case 'new':
      startDraft(undefined, true)
      break
    case 'restoredraft': {
      const prevStash = draftStash()
      const targetIndex = prevStash.findIndex((x) => x.draftId === v)
      const d = prevStash[targetIndex]
      if (!d) return toast('草稿已不存在')
      // 先把目标草稿移出暂存栈，再压入当前草稿：避免栈满 20 条时把要恢复的这条挤出并被释放附件。
      // startDraft 若抛异常则按原位置把目标放回暂存栈，超 20 条挤出的旧草稿释放其附件。
      localStorage.wyrmDraftStash = JSON.stringify(prevStash.filter((x) => x.draftId !== v))
      let started = false
      try { started = startDraft(undefined, true) } catch (error) {
        try {
          const restored = draftStash().filter((x) => x.draftId !== v)
          // startDraft 若已把当前草稿压入栈首（unshift），原位置整体后移一位。
          const shift = restored.length > prevStash.length - 1 ? 1 : 0
          restored.splice(Math.min(targetIndex + shift, restored.length), 0, d)
          // 超 20 条时只淘汰最旧的非目标条目，绝不把用户要恢复的目标挤出并释放。
          const dropped = []
          for (let i = restored.length - 1; i >= 0 && restored.length > 20; i--) {
            if (restored[i].draftId === v) continue
            dropped.push(restored.splice(i, 1)[0])
          }
          localStorage.wyrmDraftStash = JSON.stringify(restored)
          if (dropped.length && typeof attReleaseEntries === 'function')
            for (const x of dropped) if (x.attachments?.length) attReleaseEntries(x.attachments)
        } catch {}
        throw error
      }
      if (!started) {
        // 当前草稿未能暂存（配额不足）：把目标放回暂存栈并中止恢复，当前草稿保持原样。
        try { localStorage.wyrmDraftStash = JSON.stringify([d, ...draftStash().filter((x) => x.draftId !== v)].slice(0, 20)) } catch {}
        return
      }
      draft = { ...newDraft(), branch: '', createBranch: false, independent: false, ...d,
        preferences: { ...(d.preferences || {}) }, draftId: crypto.randomUUID() }
      if (typeof attSanitizeDraft === 'function') attSanitizeDraft(draft.attachments)
      gitCwd = ''
      input.value = d.text
      saveDraft()
      render()
      input.oninput()
      input.focus()
      break
    }
    case 'fork':
      openMenu(branchChoices(id), b, 'branch-picker')
      break
    case 'project':
      openLocalFolder(undefined, 'project')
      break
    case 'panel':
    case 'changes':
    case 'artifacts': {
      const next = a === 'panel' ? v : a
      if (a === 'panel') revealRightPane()
      capturePanelScroll()
      if (panelMode === 'files') stashFileView(id)
      panelMemory.set(id, next)
      panelMode = next
      if (next === 'files') restoreFileView(id)
      // 离开文件页保留 previewData/filePreview（文件列表已由 stashFileView 保存），
      // 预览存在时保留扩展宽度；只有切到非终端且无预览时才退出 terminal-max（B22）。
      if (next !== 'terminal' && !previewData && terminalMax) { terminalMax = false; applyTerminalMax() }
      inspector()
      break
    }
    case 'artifactopen':
      revealRightPane()
      openInspectorArtifact(v)
      break
    case 'changedeep': {
      let target = {}
      try { target = JSON.parse(v) } catch {}
      revealRightPane()
      openInspectorChange(target.scope, target.file)
      break
    }
    case 'overviewretry':
      retryOverviewSummary()
      break
    case 'panelretry':
      await loadInspectorPanel()
      break
    case 'filecrumb':
      filePath = v
      filePreview = null
      fileItems = null
      await loadInspectorPanel()
      break
    case 'openfile':
    case 'fileopen': {
      refreshFileScope()
      const scope = fileScope()
      filePath = v
      filePreview = fileItems = null
      try {
        const preview = await api('preview_file', { relativePath: v })
        if (scope !== fileScope() || filePath !== v) return
        filePreview = preview
        window.PreviewWorkspace?.open(preview)
      } catch {
        if (scope !== fileScope() || filePath !== v) return
        const result = await api('list_files', { relativePath: v })
        if (scope !== fileScope() || filePath !== v) return
        fileItems = result
      }
      if (a === 'openfile') { panelMode = 'files'; panelMemory.set(id, panelMode); inspector() }
      else await loadInspectorPanel()
      break
    }
    case 'fileback':
      if (filePreview) {
        filePreview = null
        filePath = filePath.split('/').slice(0, -1).join('/') || (filePath.startsWith('/') ? '/' : '')
      } else filePath = fileItems?.parent ?? ''
      fileItems = null
      await loadInspectorPanel()
      break
    case 'filemore': {
      // 防抖锁：连点「加载更多」只发一次；按名称去重，游标漂移也不重复列出。
      if (fileMoreBusy) break
      const scope = fileScope(), targetPath = filePath
      fileMoreBusy = true
      try {
        const result = await api('list_files', { relativePath: filePath, cursor: v })
        if (scope !== fileScope() || targetPath !== filePath) break
        const prev = fileItems?.items || []
        const seen = new Set(prev.map((x) => x.name))
        fileItems = { ...result, items: [...prev, ...(result.items || []).filter((x) => !seen.has(x.name))] }
        await loadInspectorPanel()
      } finally { fileMoreBusy = false }
      break
    }
    case 'downloadfile': {
      toast('正在准备下载…', 60000)
      const result = await api('download_file', { relativePath: v })
      saveBase64File(result)
      toast('已开始下载「' + result.name + '」')
      break
    }
    case 'uploadfile': {
      const picker = $('#fileUploadInput')
      if (!picker) break
      picker.onchange = () => {
        const files = picker.files
        picker.value = ''
        void uploadFiles(files)
      }
      picker.click()
      break
    }
    case 'attachref':
      // 文件管理器「添加到对话」：读工作区文件内容创建附件引用（source: workspace）。
      await attAddWorkspaceFile(v, filePreview)
      input.focus()
      break
    case 'attpick':
      attPickFiles()
      break
    case 'attremove':
      attRemove(v)
      break
    case 'attretry':
      await attRetry(v)
      break
    case 'attexpand':
      attExpanded = !attExpanded
      renderAttachments()
      break
    case 'attpreview':
      await attPreview(v)
      break
    case 'attdownload':
      await attDownload(v)
      break
    case 'outimgopen':
      await window.OutputUI?.openImage?.(v)
      break
    case 'imageattach':
      await window.OutputUI?.addImage?.(v)
      break
    case 'imagecopy':
      await window.OutputUI?.copyImage?.(v)
      break
    case 'artifactpreview': {
      const art =
        typeof v === 'string' && v.startsWith('art:')
          ? panelArtifacts[Number(v.slice(4))]
          : v === 'node'
            ? (history || s.lastRun)?.nodes.find((n) => n.id === nodeId)?.artifact
            : typeof v === 'string' && v.startsWith('tl-')
              ? (currentRun() || s.lastRun)?.nodes.find((n) => n.id === v.slice(3))?.artifact
              : m.artifact
      window.wyrmPreviewArtifact?.(art)
      break
    }
    case 'attachart': {
      const art =
        typeof v === 'string' && v.startsWith('art:')
          ? panelArtifacts[Number(v.slice(4))]
          : v === 'node'
            ? (history || s.lastRun)?.nodes.find((n) => n.id === nodeId)?.artifact
            : typeof v === 'string' && v.startsWith('tl-')
              ? (currentRun() || s.lastRun)?.nodes.find((n) => n.id === v.slice(3))?.artifact
              : m.artifact
      if (!art) throw Error('产物不可用')
      await attAddArtifact(art)
      toast('产物已加入待发送附件')
      break
    }
    case 'diffcomment': {
      const sel = window.getSelection()
      const selected = sel?.toString() || ''
      if (!selected) return toast('请先在 Diff 中选中要评论的行')
      // Scope the capture to this diff so selections elsewhere are not pulled in.
      const diffEl = b.closest('.diff, .change-patch')
      if (!diffEl || !sel.rangeCount || !diffEl.contains(sel.getRangeAt(0).commonAncestorContainer))
        return toast('请在该 Diff 内选中要评论的行')
      input.value += (input.value ? '\n' : '') + '// ' + v + '\n' + selected
      input.focus()
      break
    }
    case 'chapter': {
      const index = chapters().find((c) => c.turnId === v)?.index
      if (index != null) flash(revealMessageEl(index))
      break
    }
    case 'detail': {
      detailLevel = detailLevel === 'compact' ? 'standard' : detailLevel === 'standard' ? 'full' : 'compact'
      render()
      break
    }
    case 'dismissactions':
      dismissedActions.add(v)
      render()
      break
    case 'compact':
      await api('compact')
      await refreshContext(id)
      toast('已压缩上下文，计划与审批状态保留')
      render()
      break
    case 'mailbox':
      await openMailbox(v)
      break
    case 'sessionmenu':
      sessionMenu(v, b)
      window.RemoteUI?.augmentSessionMenu?.(v)
      break
    case 'remoteshare':
      closeMenu()
      window.RemoteUI?.openDialog?.(v)
      break
    case 'remoteopen':
      closeMenu()
      window.RemoteUI?.openDialog?.(v || undefined)
      break
    case 'remotestart':
      await window.RemoteUI?.start?.(v || undefined)
      break
    case 'remotestop':
      await window.RemoteUI?.stop?.(v || undefined)
      break
    case 'remotecopy':
      await window.RemoteUI?.copyCode?.()
      break
    case 'remoteaccept':
      await window.RemoteUI?.decide?.(v, true)
      break
    case 'remotereject':
      await window.RemoteUI?.decide?.(v, false)
      break
    case 'remoterefresh':
      await window.RemoteUI?.refresh?.()
      break
    case 'renamesession':
      renameSessionDialog(v)
      break
    case 'pinsession': {
      const target = targetSession(b.dataset.target || v)
      await api('pin', { value: !target.pinnedAt, id: target.id })
      closeMenu()
      render()
      break
    }
    case 'movetosection': {
      const target = targetSession(b.dataset.target || v)
      await api('move_session', { sectionId: v || null, id: target.id })
      closeMenu()
      render()
      break
    }
    case 'forksession': {
      const target = targetSession(b.dataset.target || v)
      await switchTo(await api('fork', { id: target.id, mode: v }))
      closeMenu()
      // 快捷分支共享源目录：源会话有 Agent 运行时提示冲突风险。
      if (data.busy.includes(target.id)) toast('分支与源会话共享目录，源会话仍在运行；同时写入可能冲突，可在会话菜单用「高级创建」改为独立 Worktree', 6500)
      break
    }
    case 'advbranch': {
      const target = targetSession(b.dataset.target || v)
      closeMenu()
      // Git 信息可能尚未加载（新会话/刚切目录）：先取一次再开对话框。
      if (envIdOf(target) === envIdOf(s) && target.cwd === s.cwd) await loadGitInfo()
      branchAdvancedDialog(target.id)
      break
    }
    case 'opencanvas':
      openFlowCanvas(v || undefined)
      break
    case 'stopbranch':
      await api('stop_branch', { sessionId: v })
      toast('已停止分支任务')
      render()
      break
    case 'branchoutcome': {
      const mainId = s.parent ? rootOf(s) : s.id
      let d
      try { d = await api('branch_diff', { id: s.id, sessionId: v }) }
      catch (error) {
        show('分支成果', '<p class="error">读取分支成果失败：' + esc(error.message) + '</p><p class="hint">未将其视为“没有变更”。请检查运行环境连接后重试。</p>', '关闭', null)
        break
      }
      const files = d?.files || []
      show('分支成果 · ' + esc((data.sessions.find((x) => x.id === v) || {}).title || v),
        '<p class="hint">目标主工作区：' + esc((data.sessions.find((x) => x.id === mainId) || {}).cwd || '') + '</p>' +
        (files.length
          ? '<p>修改 ' + files.length + ' 个文件 · +' + (d.added || 0) + ' −' + (d.removed || 0) + '</p><pre class="output">' + esc(files.join('\n')) + '</pre>'
          : '<p class="hint">没有需要应用的变更。</p>') +
        '<div class="row submit">' + btn('checkconflicts', '检查冲突', 'outline', v) +
        (files.length ? btn('applybranch', '应用到主工作区', 'primary', v) : '') +
        btn('cleanupbranch', '清理工作目录', 'outline danger', v) + '</div>', null, null)
      break
    }
    case 'checkconflicts': {
      const mainId = s.parent ? rootOf(s) : s.id
      const r = await api('check_conflicts', { id: s.id, sessionId: v, targetSessionId: mainId })
      toast(r.clean ? '无冲突，可安全应用' : '存在冲突：' + (r.error || '请查看差异'))
      break
    }
    case 'applybranch': {
      const mainId = s.parent ? rootOf(s) : s.id
      try {
        const r = await api('apply_branch', { id: s.id, sessionId: v, targetSessionId: mainId })
        toast(r.empty ? '没有需要应用的变更' : '已应用 ' + (r.files || []).length + ' 个文件')
      } catch (e) {
        if (e.code === 'CONFLICT') {
          show('存在冲突', '<p>目标工作区有冲突，未应用。双方成果已保留。</p><p class="hint">' + esc(e.message) + '</p>', '确认覆盖应用', async () => {
            await api('apply_branch', { id: s.id, sessionId: v, targetSessionId: mainId, overwrite: true })
            toast('已覆盖应用')
          })
        } else toast('应用失败：' + e.message)
      }
      modal.close()
      render()
      break
    }
    case 'cleanupbranch': {
      show('清理工作目录', '<p>将移除该分支的独立 Worktree 与分支记录。不会删除主工作区文件。</p>', '清理', async () => {
        await api('cleanup_worktree', { id: v, expectedPath: (data.sessions.find((x) => x.id === v) || {}).worktree?.path })
        toast('已清理工作目录')
        render()
      })
      break
    }
    case 'mcpquicktest': {
      toast('正在测试「' + v + '」…')
      try {
        const result = await api('test_mcp', { name: v })
        toast(result.state === 'available' ? '「' + v + '」可用 · ' + result.toolCount + ' 个工具' : '「' + v + '」连接失败：' + result.error)
      } catch (e) { toast(e.message) }
      render()
      break
    }
    case 'mcpdetail':
      selection.mcp = v
      query = ''
      openDirectory('mcp')
      break
    case 'terminalmax':
      terminalMax = !terminalMax
      applyTerminalMax()
      await loadInspectorPanel()
      break
    case 'terminalretry': {
      const key = v || terminalId
      // 终端进程已退出/断线：原 id 不可复活，直接开新终端进入当前目录。
      const alive = (data.terminals || []).some((t) => t.terminalId === key && t.sessionId === id)
      if (alive) {
        terminalBuffers.delete(key)
        void readTerminal(id, key)
      } else {
        const owner = id
        const terminal = await api('terminal_open', {})
        if (id !== owner) break
        terminalId = terminal.terminalId
        if (!data.terminals.some((tab) => tab.terminalId === terminalId)) data.terminals.push({ ...terminal, sessionId: owner })
        toast('原终端已结束，已新建终端')
      }
      await loadInspectorPanel()
      break
    }
    case 'artsource': {
      const art = panelArtifacts[Number(v.slice(4))]
      if (!art) throw Error('产物不可用')
      if (art.runId) {
        const owner = id, seq = ++historyReqSeq
        let result
        try {
          result = await api('history', { run: art.runId }, owner)
        } catch (error) {
          if (id === owner && seq === historyReqSeq) toast(error.message)
          break
        }
        if (id !== owner || seq !== historyReqSeq) break
        history = result
        workflow = history.workflowId
        nodeId = art.nodeId || ''
        openFlowSession()
      } else {
        const i = s.messages.findIndex((m) => m.artifact?.id === art.id)
        const el = i >= 0 ? revealMessageEl(i) : null
        if (el) { revealRightPane(); flash(el); el.scrollIntoView({ block: 'center', behavior: 'smooth' }) }
        else toast('来源消息已不在当前记录中')
      }
      break
    }
    case 'copysessionid':
      await navigator.clipboard.writeText(v)
      closeMenu()
      toast('已复制会话 ID')
      break
    case 'exportsession': {
      const result = await api('export_session', { format: 'markdown', id: v })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([result.content], { type: result.mimeType }))
      link.download = result.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 500)
      closeMenu()
      break
    }
    case 'clearsession':
      show('清空对话', '<p>将清空「' + esc(targetSession(v).title) + '」的消息、计划和审批记录。此操作不可撤销。</p>', '清空', async () => {
        const clearedEdit = revisions.get(v)
        // 前端其他位置（输入框/草稿/暂存/编辑暂存）仍持有的附件告知后端保留；编辑预填列表中
        // 即将被前端释放的附件不作为保留项。
        let keepAttachments = typeof attPendingIds === 'function' ? attPendingIds() : []
        if (clearedEdit) {
          const keepSet = new Set((clearedEdit.previousAttachments || []).map((x) => x.id).filter(Boolean))
          // 仅当该 id 不在恢复列表、也不在其他待发送位置（草稿/暂存/其他会话）时才剔除。
          const otherRefs = new Set(typeof attPendingIdsExceptList === 'function' ? attPendingIdsExceptList(attPending.get(v)) : [])
          const drop = new Set((attPending.get(v) || []).map((x) => x.id).filter((id) => id && !keepSet.has(id) && !otherRefs.has(id)))
          keepAttachments = keepAttachments.filter((id) => !drop.has(id))
        }
        await api('clear_session', { id: v, keepAttachments })
        if (id === v && clearedEdit) { input.value = clearedEdit.previous; fitInput() }
        revisions.delete(v)
        drafts.delete(v)
        // 仅编辑中清空才需要处理预填列表：恢复进入编辑前的待发送附件并释放预填列表。
        // 非编辑态的输入框待发送附件（attPending）保留，清空对话不影响尚未发送的附件。
        if (clearedEdit) {
          const clearedPending = attPending.get(v)
          if (clearedEdit.previousAttachments?.length) attPending.set(v, clearedEdit.previousAttachments)
          else attPending.delete(v)
          if (clearedPending) attReleaseEntries(clearedPending)
        }
        closeMenu()
        render()
      })
      break
    case 'archivesession': {
      const target = targetSession(v)
      const archive = !target.archivedAt
      await api('archive', { value: archive, id: v })
      if (archive && showArchived && id === v) {
        const next = sidebarSorted(data.sessions.filter((x) => x.id !== v && !x.deletedAt && !x.archivedAt))[0]
        await switchTo(next?.id)
      }
      break
    }
    case 'trashsession':
      await api('trash_session', { id: v })
      toast('已移入回收站，可在设置的「数据管理」中恢复')
      break
    case 'restoretrash':
      await api('restore_session', { id: v })
      await reloadState()
      if (modal.open && settingsCategory === 'data') renderSettingsPanel()
      toast('已恢复会话')
      break
    case 'emptytrash':
      show('永久清空回收站？', '<p>将永久删除回收站中的会话及独占记录。保留在外的分支将成为独立主会话。此操作无法撤销。</p>', '永久清空', async () => {
        const trashed = data.sessions.filter((x) => x.deletedAt).map((x) => x.id)
        for (const tid of trashed) purgedSessions.add(tid)
        const keepAttachments = typeof attPendingIdsExcluding === 'function' ? attPendingIdsExcluding(trashed) : []
        try { await api('empty_trash', { permanent: true, keepAttachments }) } catch (error) {
          for (const tid of trashed) purgedSessions.delete(tid)
          throw error
        }
        releasePurgedSessionAttachments(trashed)
        toast('回收站已清空')
      })
      break
    case 'deletesession': {
      const target = targetSession(v)
      const branches = target.parent ? [] : data.sessions.filter((x) => x.id !== target.id && rootOf(x) === target.id)
      show('永久删除会话？', '<p>「' + esc(target.title) + '」及其独占记录将被永久删除，项目文件不受影响。</p>' +
        (branches.length
          ? '<p>该主会话还有 ' + branches.length + ' 个会话分支（含回收站中的分支，' +
            esc(branches.slice(0, 5).map((x) => x.title).join('、')) + (branches.length > 5 ? ' 等' : '') + '）。</p>' +
            '<label for="branch-fate">分支处理</label><select id="branch-fate" name="branchHandling">' +
            '<option value="promote">将分支提升为独立主会话（保留）</option>' +
            '<option value="delete">一并永久删除这些分支</option></select>'
          : ''), '永久删除', async (values) => {
        // 一并删除分支时，被连带删除的分支会话也要清理待发送/编辑暂存的附件。
        const purged = [v, ...(values.branchHandling === 'delete' ? data.sessions.filter((x) => x.id !== v && rootOf(x) === v).map((x) => x.id) : [])]
        for (const pid of purged) purgedSessions.add(pid)
        const keepAttachments = typeof attPendingIdsExcluding === 'function' ? attPendingIdsExcluding(purged) : []
        try { await api('purge_session', { id: v, permanent: true, branchHandling: values.branchHandling || 'promote', keepAttachments }) } catch (error) {
          for (const pid of purged) purgedSessions.delete(pid)
          throw error
        }
        for (const pid of purged) drafts.delete(pid)
        releasePurgedSessionAttachments(purged)
        panelMemory.delete(v)
        changeSelections.delete(v)
        panelViewMemory.delete(v)
        for (const key of panelScrollMemory.keys()) if (key.startsWith(v + '::')) panelScrollMemory.delete(key)
      })
      break
    }
    case 'more':
      sessionMenu(id, b)
      window.RemoteUI?.augmentSessionMenu?.(id)
      break
    case 'sidebaroptions':
      openMenu([
        { label: '新建分区…', icon: 'folder-plus', action: 'addsection' },
        ...(data.sections || []).filter((sec) => sec.hidden).map((sec) => ({label: '显示「' + sec.name + '」', icon: 'eye', action: 'sectionunhide', value: sec.id})),
        { divider: true },
        { label: '分组方式', icon: 'folder-tree', action: 'noop', children: [
          { label: '按工作区', action: 'setgroup', value: 'workspace', checked: data.ui?.groupBy === 'workspace' }, { label: '按运行环境', action: 'setgroup', value: 'environment', checked: data.ui?.groupBy === 'environment' },
          { label: '按日期', action: 'setgroup', value: 'date', checked: data.ui?.groupBy === 'date' },
          { label: '按状态', action: 'setgroup', value: 'status', checked: data.ui?.groupBy === 'status' }, { label: '不分组', action: 'setgroup', value: 'none', checked: data.ui?.groupBy === 'none' },
        ] },
        { label: '排序方式', icon: 'sort-asc', action: 'noop', children: [
          { label: '最近活动', action: 'setsort', value: 'activity', checked: data.ui?.sortBy === 'activity' }, { label: '创建时间', action: 'setsort', value: 'created', checked: data.ui?.sortBy === 'created' }, { label: '名称', action: 'setsort', value: 'name', checked: data.ui?.sortBy === 'name' },
        ] },
        { divider: true },
        { label: '显示时间', icon: 'clock', action: 'toggleui', value: 'showTime', checked: !!data.ui?.showTime },
        { label: '显示模型', icon: 'cpu', action: 'toggleui', value: 'showModel', checked: !!data.ui?.showModel },
        { label: '显示分支', icon: 'git-branch', action: 'toggleui', value: 'showBranch', checked: !!data.ui?.showBranch },
        { label: '显示状态', icon: 'activity', action: 'toggleui', value: 'showStatus', checked: !!data.ui?.showStatus },
        { label: '显示空工作区', icon: 'folder', action: 'toggleui', value: 'showEmpty', checked: !!data.ui?.showEmpty },
      ], b)
      break
    case 'setgroup':
    case 'setsort':
      await api('ui_settings', { [['workspace', 'environment', 'date', 'status', 'none'].includes(v) ? 'groupBy' : 'sortBy']: v })
      closeMenu()
      render()
      break
    case 'toggleui':
      await api('ui_settings', { [v]: !data.ui?.[v] })
      closeMenu()
      render()
      break
    case 'addsection':
      show('新建分区', field('name', '分区名称', '', '例如：长期任务'), '创建', async (p) => {
        await api('section_create', p)
        render()
      })
      break
    case 'sectionmenu':
      openMenu([
        { label: '重命名分区', icon: 'pencil', action: 'sectionrename', value: v },
        { label: '折叠/展开', icon: 'chevron-down', action: 'sectioncollapse', value: v },
        { label: '隐藏分区', icon: 'eye-off', action: 'sectionhide', value: v },
        { label: '删除分区', icon: 'trash-2', action: 'sectiondelete', value: v, danger: true },
      ], b)
      break
    case 'sectionunhide':
      await api('section_update', { id: v, hidden: false })
      break
    case 'sectionrename': {
      const sec = data.sections.find((x) => x.id === v)
      show('重命名分区', field('name', '分区名称', sec.name), '保存', async (p) => {
        await api('section_update', { id: v, ...p })
        closeMenu()
        render()
      })
      break
    }
    case 'sectioncollapse':
      await api('section_update', { id: v, collapsed: !data.sections.find((x) => x.id === v).collapsed })
      closeMenu()
      render()
      break
    case 'sectionhide':
      await api('section_update', { id: v, hidden: true })
      closeMenu()
      render()
      break
    case 'sectiondelete':
      show('删除分区', '<p>只解除组织关系，不会删除分区内的会话。</p>', '删除分区', async () => {
        await api('section_delete', { id: v })
        closeMenu()
        render()
      })
      break
    case 'workspacemenu': {
      const sep = v.indexOf('::')
      const wCwd = sep > 0 ? v.slice(sep + 2) : v
      openMenu([
        { label: '在此工作区新建会话', icon: 'plus', action: 'newinworkspace', value: v },
        { label: '重命名显示名称', icon: 'pencil', action: 'renameworkspace', value: v },
        { label: '复制路径', icon: 'copy', action: 'copyworkspace', value: wCwd },
        { label: '在终端面板中打开', icon: 'terminal', action: 'terminalworkspace', value: v },
        { divider: true },
        { label: '从侧栏移除', icon: 'x', action: 'removeworkspace', value: v, danger: true },
      ], b)
      break
    }
    case 'newinworkspace': {
      const sep = v.indexOf('::')
      if (sep > 0) startDraft(v.slice(sep + 2), true, v.slice(0, sep))
      else startDraft(v, true, 'local')
      break
    }
    case 'renameworkspace': {
      const sep = v.indexOf('::')
      const wEnv = sep > 0 ? v.slice(0, sep) : 'local'
      const wCwd2 = sep > 0 ? v.slice(sep + 2) : v
      show('重命名工作区', field('name', '显示名称', project(wCwd2, wEnv).name), '保存', async (p) => {
        await api('project_rename', { cwd: wCwd2, environmentId: wEnv, ...p })
        closeMenu()
        render()
      })
      break
    }
    case 'copyworkspace':
      await navigator.clipboard.writeText(v)
      closeMenu()
      toast('已复制工作区路径')
      break
    case 'terminalworkspace': {
      // 工作区身份 = 环境 + 路径：WSL 与 SSH 中相同路径不能混用当前会话的终端。
      const sep = v.indexOf('::')
      const wEnv = sep > 0 ? v.slice(0, sep) : 'local'
      const wCwd3 = sep > 0 ? v.slice(sep + 2) : v
      if (!draft && s.cwd === wCwd3 && envIdOf(s) === wEnv) {
        panelMode = 'terminal'
        inspector()
      } else toast('请先在该工作区打开或创建一个会话')
      closeMenu()
      break
    }
    case 'removeworkspace': {
      const sep = v.indexOf('::')
      const wEnv = sep > 0 ? v.slice(0, sep) : 'local'
      const wCwd2 = sep > 0 ? v.slice(sep + 2) : v
      show('从侧栏移除工作区', '<p>不会删除真实目录或其中的文件。</p>', '移除', async () => {
        await api('project_remove', { cwd: wCwd2, environmentId: wEnv })
        closeMenu()
        render()
      })
      break
    }
    case 'archived':
      showArchived = !showArchived
      render()
      break
    case 'pin':
      await api('pin', { value: !s.pinnedAt })
      modal.close()
      render()
      break
    case 'restoresession':
      await api('archive', { id: v, value: false })
      await reloadState()
      renderSettingsPanel()
      render()
      break
    case 'worktreedir': {
      const info = await api('git_branches', { cwd: s.cwd, environmentId: envIdOf(s) })
      if (!info.root) return toast('请在 Git 项目中选择 Worktree 目录')
      openLocalFolder(info.root, 'worktree')
      break
    }
    case 'archive':
      await api('archive', { value: !s.archivedAt })
      modal.close()
      if (s.archivedAt) {
        const next = sidebarSorted(data.sessions.filter((x) => !x.archivedAt && !x.deletedAt))[0]
        if (next) await switchTo(next.id)
        else render()
      } else render()
      break
    case 'rename':
      show('重命名会话', field('title', '会话标题', s.title), '保存', (p) => api('rename', p))
      break
    case 'send':
    case 'steer':
      await send(input.value, a === 'send' ? 'prompt' : 'steer')
      break
    case 'stop':
      if (v) {
        await api('stop', { child: v })
      } else if (data.queues?.find((q) => q.sessionId === id)?.count) {
        show(
          '停止运行',
          '<p>当前会话还有排队任务。选择仅停止当前，或同时清空队列。</p>',
          null,
          null,
        )
        $('#modal form').insertAdjacentHTML(
          'beforeend',
          '<div class="row submit">' +
            btn('stopscope', '停止当前', 'outline') +
            btn('stopclear', '停止并清空队列', 'primary') +
            '</div>',
        )
        draw()
        break
      } else {
        await api('stop', { scope: 'current' })
      }
      modal.close()
      refreshExecBar()
      break
    case 'stopscope':
      await api('stop', { scope: 'current' })
      modal.close()
      refreshExecBar()
      break
    case 'stopclear':
      await api('stop', { scope: 'session' })
      modal.close()
      refreshExecBar()
      break
    case 'queue': {
      const q = data.queues?.find((x) => x.sessionId === id)
      show(
        '运行队列',
        q?.items?.length
          ? q.items
              .map(
                (item) =>
                  '<div class="row">' +
                  icon('workflow') +
                  '<span class="ellipsis grow">' +
                  esc(item.workflowId) +
                  '</span><small>第 ' +
                  item.position +
                  ' 位</small>' +
                  ib('cancelqueued', 'x', '取消排队', item.queueId, 'tiny') +
                  '</div>',
              )
              .join('')
          : '<p>当前没有排队任务。</p>',
      )
      break
    }
    case 'cancelqueued':
      await api('cancel_queued', { queueId: v })
      modal.close()
      toast('已取消排队任务')
      break
    case 'searchresult': {
      const [sessionId, messageId] = v.split(':')
      if (!data.sessions.some((x) => x.id === sessionId && !x.deletedAt)) return toast('会话不存在或已移除')
      await switchTo(sessionId)
      const index = s.messages.findIndex((m) => m.id === messageId)
      if (index >= 0) {
        const el = revealMessageEl(index)
        if (el) {
          el.scrollIntoView({ block: 'center', behavior: 'smooth' })
          el.classList.add('flash')
          setTimeout(() => el.classList.remove('flash'), 1600)
        }
      }
      break
    }
    case 'moresearch': {
      if (searchMoreBusy) break
      const seq = searchSeq, q = query, cursor = searchCursor
      searchMoreBusy = true
      try {
        const result = await api('search_sessions', { query: q, cursor, includeArchived: showArchived })
        if (seq !== searchSeq || q !== query || mode !== 'search') break
        const seen = new Set(searchHits.map((x) => x.sessionId + ':' + x.messageId))
        searchHits.push(...(result.items || []).filter((x) => !seen.has(x.sessionId + ':' + x.messageId)))
        searchCursor = result.nextCursor
        $('#matches').innerHTML = directoryRows()
        syncDirectoryCount()
        draw()
      } finally { searchMoreBusy = false }
      break
    }
    case 'export':
      show(
        '导出当前会话',
        '<label>格式</label><select name="format"><option value="markdown">Markdown</option><option value="jsonl">JSONL</option></select>' +
          '<label><input type="checkbox" name="includeTools"> 包含工具详情（可能含敏感信息）</label>',
        '导出',
        async (p) => {
          const result = await api('export_session', p)
          const link = document.createElement('a')
          link.href = URL.createObjectURL(new Blob([result.content], { type: result.mimeType }))
          link.download = result.filename
          link.click()
          setTimeout(() => URL.revokeObjectURL(link.href), 500)
          toast('已导出 ' + result.filename)
        },
      )
      break
    case 'approveplan':
      await api('approve_plan', { approvalId: v, revision: s.planApproval?.revision })
      modal.close()
      render()
      refreshExecBar()
      break
    case 'rejectplan':
      await api('reject_plan', { approvalId: v })
      modal.close()
      render()
      refreshExecBar()
      break
    case 'allow':
    case 'deny':
      await api('allow', { token: v, allow: a === 'allow' })
      refreshExecBar()
      break
    case 'plan':
      startInlinePlanEdit()
      break
    case 'plancancelinline':
      planEditDraft = null
      inspector()
      break
    case 'plansaveinline': {
      const draft = planEditDraft
      if (!draft || draft.sessionId !== id) break
      const steps = draft.steps.map((step) => ({ id: step.id, title: String(step.title || '').trim(), status: step.status || 'pending' }))
      if (steps.some((step) => !step.title)) return toast('请填写步骤标题，或移除空白步骤')
      try {
        await api('plan', { id, steps, expectedRevision: draft.revision })
      } catch (error) {
        if (error.code === 'PLAN_CONFLICT' || error.revision != null) return toast('执行计划已更新，请取消后重新打开，以免覆盖新进度')
        throw error
      }
      planEditDraft = null
      inspector()
      toast('执行计划已保存')
      break
    }
    case 'step': {
      const steps = structuredClone(s.plan)
      steps[v].status = steps[v].status === 'completed' ? 'pending' : 'completed'
      await api('plan', { steps, expectedRevision: s.planRevision || 0 })
      flash(feed.querySelector('[data-tl="' + CSS.escape(steps[v].id) + '"]'))
      break
    }
    case 'tlstep': {
      const el = $('#inspector').querySelector('[data-step="' + CSS.escape(v) + '"]')
      flash(el)
      break
    }
    case 'tlnode':
      revealRightPane()
      nodeId = nodeId === v ? '' : v
      inspector()
      draw()
      break
    case 'agentpresetnew':
      window.AgentPresetsUI?.openEditor()
      break
    case 'agentpresetedit': {
      const preset = (data.settings?.agentPresets || []).find((p) => p.id === v)
      window.AgentPresetsUI?.openEditor(preset)
      break
    }
    case 'agentpresetduplicate': {
      const page = settingsCategory
      await api('agent_preset_duplicate', { id: v })
      await reloadSettingsData()
      // 晚到回包：仅仍停留在「Agent 预设」页且未打开预设编辑器时重绘列表。
      if (settingsPageActive(page) && page === 'agent' && !document.getElementById('agentPresetDialog')?.open) renderSettingsPanel()
      toast('预设已复制')
      break
    }
    case 'agentpresetdelete': {
      if (!confirm('删除预设「' + ((data.settings?.agentPresets || []).find((p) => p.id === v)?.name || v) + '」？')) break
      const page = settingsCategory
      await api('agent_preset_delete', { id: v })
      await reloadSettingsData()
      if (settingsPageActive(page) && page === 'agent' && !document.getElementById('agentPresetDialog')?.open) renderSettingsPanel()
      toast('预设已删除')
      break
    }
    case 'agentpresettoggle': {
      const preset = (data.settings?.agentPresets || []).find((p) => p.id === v)
      if (!preset) break
      const page = settingsCategory
      await api('agent_preset_save', { preset: { ...preset, enabled: !preset.enabled } })
      await reloadSettingsData()
      if (settingsPageActive(page) && page === 'agent' && !document.getElementById('agentPresetDialog')?.open) renderSettingsPanel()
      break
    }
    case 'agentpresetrestore': {
      const page = settingsCategory
      await api('agent_preset_restore_builtin')
      await reloadSettingsData()
      if (settingsPageActive(page) && page === 'agent' && !document.getElementById('agentPresetDialog')?.open) renderSettingsPanel()
      toast('已恢复内置预设')
      break
    }
    case 'agentpresetuse':
      window.wyrmUseAgentPreset?.(v)
      break
    case 'childpreset': {
      const presets = (data.settings?.agentPresets || []).filter((p) => p.enabled)
      if (!presets.length) return toast('请先在设置 → Agent 预设中添加预设')
      openMenu(presets.map((p) => ({ label: p.name, icon: 'bot', action: 'agentpresetuse', value: p.id })), b)
      break
    }
    case 'review':
      openChildDialog()
      break
    case 'log': {
      const c = s.children.find((x) => x.id === v)
      const dur = insDuration(c)
      show(
        childName(c),
        '<p>' + esc(c.title) + '</p><p class="hint">' + esc(childInfo(c)) +
          (dur ? ' · 运行 ' + esc(dur) : '') + (c.runId ? ' · 运行 ' + esc(c.runId.slice(0, 8)) : '') +
          '</p><pre class="output" data-log="' +
          esc(c.id) +
          '">' +
          esc(c.log || '等待结果…') +
          '</pre>' +
          (c.runId ? btn('fulllog', '加载完整日志', 'outline', v) : '') +
          (c.status === 'in_progress' ? btn('stop', '停止子代理', 'outline', v) : ''),
      )
      break
    }
    case 'fulllog': {
      const res = await api('child_log', { child: v })
      const pre = modal.querySelector('[data-log="' + CSS.escape(v) + '"]')
      if (pre) pre.textContent = res.log || '（空）'
      toast(res.full ? '已加载完整日志' : '完整日志暂不可用')
      break
    }
    case 'forkturn': {
      const source = id
      const next = await api('fork_at', { messageId: m.id, position: 'after' })
      if (source === id) await switchTo(next)
      break
    }
    case 'rewind':
      await showRewind(m)
      break
    case 'editturn':
      beginRevision(m)
      break
    case 'cancelrevision':
      cancelRevision()
      break
    case 'copy': {
      const text = m.lines
        ? m.lines
            .filter((l) => l[0] !== '-')
            .map((l) => l[1])
            .join('\n')
        : m.text
      await navigator.clipboard.writeText(text)
      toast('已复制')
      break
    }
    case 'expand': {
      // dataset 的 v 是字符串：严格转换有效数字索引（0 有效，null/空串/非数字 → null 省略索引绑定动作）；
      // 弹窗内保留复制/打开/评论，不再嵌套「展开差异」；净差异复制由 R 单独提供。
      const idx = parseIndex(v)
      show(m.file, diff(m, idx, { noExpand: true }))
      modal.style.width = 'min(840px, calc(var(--ui-vw) * 0.94))'
      break
    }
    case 'copyuri':
    case 'download':
    case 'exportreport': {
      const art =
        typeof v === 'string' && v.startsWith('art:')
          ? panelArtifacts[Number(v.slice(4))]
          : v === 'node'
            ? (history || s.lastRun)?.nodes.find((n) => n.id === nodeId)?.artifact
            : typeof v === 'string' && v.startsWith('tl-')
              ? (currentRun() || s.lastRun)?.nodes.find((n) => n.id === v.slice(3))?.artifact
              : m.artifact
      if (!art) throw Error('产物不可用')
      if (a === 'exportreport') {
        const report = JSON.parse(typeof art.content === 'string' ? art.content : JSON.stringify(art.content))
        const sources = report.sources || []
        const md =
          (report.markdown || '') +
          '\n\n## 来源\n\n' +
          sources
            .map(
              (src, i) =>
                i +
                1 +
                '. [' +
                (src.title || src.url) +
                '](' +
                src.url +
                ')' +
                (src.verified === true ? ' ✓已核验' : src.verified === false ? ' ⚠存疑' : '') +
                (src.snippet ? ' — ' + src.snippet : ''),
            )
            .join('\n')
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
        link.download = (art.meta?.name || '研究报告.md').replace(/\.md$/, '') + '-含来源.md'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 500)
        toast('已导出报告与来源')
        break
      }
      if (art.content == null && art.uri) {
        await navigator.clipboard.writeText(art.uri)
        toast('已复制文件引用')
        break
      }
      const link = document.createElement('a')
      link.href = URL.createObjectURL(artifactBlob(art))
      link.download = artifactName(art)
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 500)
      break
    }
    // 'artifacts' 动作现在直达检查器产物页（见 case 'panel' 合并分支）。
    case 'workspacepick':
      folderPicker(b)
      break
    case 'environmentpick': {
      const anchor = $('#context [data-a=environmentpick]') || b
      openEnvironmentMenu(anchor)
      break
    }
    case 'chooseenvironment':
      chooseEnvironment(v)
      break
    case 'envswitchmode': {
      const spec = JSON.parse(v)
      const target = envOf(spec.envId)
      const cwd = spec.mode === 'new' ? (target?.defaultCwd || target?.info?.home || '~') : undefined
      const result = await api('session_environment', { id: spec.id, environmentId: spec.envId, mode: spec.mode, ...(cwd ? { cwd } : {}) })
      modal.close()
      if (result.id !== id) await switchTo(result.id)
      else render()
      toast(spec.mode === 'new' ? '已在新环境创建会话' : spec.mode === 'branch' ? '已创建切换环境的分支' : '已切换运行环境')
      break
    }
    case 'envmanage':
      closeMenu()
      openSettingsPanel('environments')
      break
    case 'envmore': {
      const env = envOf(v)
      if (!env) break
      openMenu([
        { label: '编辑', icon: 'pencil', action: 'envedit', value: v },
        { label: '测试连接', icon: 'activity', action: 'envtest', value: v },
        { label: '重新连接', icon: 'refresh-cw', action: 'envreconnect', value: v },
        { divider: true },
        { label: '更新 Bridge', icon: 'download', action: 'envredeploy', value: v },
        { label: '清理缓存', icon: 'trash-2', action: 'envclearbridge', value: v },
        ...(env.builtin ? [] : [{ divider: true }, { label: '移除环境', icon: 'trash-2', action: 'envdelete', value: v }]),
      ], b, 'environment-menu')
      break
    }
    case 'envreconnect': {
      if (envBusy(v)) return toast('正在连接，请稍候…')
      toast('正在连接「' + envName(v) + '」…')
      try {
        await api('environment_reconnect', { id: v })
        toast('「' + envName(v) + '」已连接')
      } catch (e) { toast(e.message) }
      await refreshEnvironments()
      if (!browsing()) render()
      if (!envEditing && settingsPageActive('environments')) renderSettingsPanel()
      break
    }
    case 'scratchchat':
      if (draft) { resetDraftFolder(data.scratchCwd, 'local'); render() }
      else startDraft(data.scratchCwd, false, 'local')
      input.focus()
      break
    case 'openlocalfolder':
      if (v.startsWith('/') || v.startsWith('~') || /^[A-Za-z]:[\\/]/.test(v)) openLocalFolder(v)
      else openLocalFolder(undefined, 'switch', v)
      break
    case 'choosecwd': {
      let envId = draftEnvId(), cwd = v
      if (v.startsWith('ws:') || v.includes('::')) {
        const w = v.startsWith('ws:') ? (data.workspaces || []).find((x) => x.id === v.slice(3)) : null
        const sep = v.indexOf('::')
        if (w) { envId = w.environmentId || 'local'; cwd = w.path }
        else if (sep > 0) { envId = v.slice(0, sep); cwd = v.slice(sep + 2) }
      }
      if (draft) { resetDraftFolder(cwd, envId); render() }
      else if (envId !== envIdOf(s)) await api('session_environment', { id, environmentId: envId, mode: 'current', cwd })
      else await api('session_cwd', { cwd })
      closeMenu()
      break
    }
    case 'copycwd':
      await navigator.clipboard.writeText(s.cwd)
      closeMenu()
      toast('已复制工作目录')
      break
    case 'branchpick': {
      const owner = id, cwd = s.cwd, envId = draftEnvId()
      await loadGitInfo(true)
      const anchor = $('#context [data-a=branchpick]')
      if (owner !== id || s.cwd !== cwd || draftEnvId() !== envId || !anchor || modal.open || browsing()) break
      openMenu([
        { label: '当前分支：' + (gitInfo.current || (s.worktree?.path === s.cwd && s.worktree?.branch) || '未知'), icon: 'git-branch', action: 'noop' },
        { divider: true },
        ...gitInfo.local.map((b) => ({ label: b, icon: 'git-branch', checked: b === (draft?.branch || gitInfo.current), action: 'checkoutbranch', value: b })),
        { label: '创建新分支…', icon: 'plus', action: 'createbranch' },
        s.worktree && s.worktree.path !== s.cwd
          ? { label: '返回独立工作目录', icon: 'folder', action: 'choosecwd', value: s.worktree.path }
          : { label: s.worktree ? '清理独立工作目录' : '使用独立工作目录', icon: 'workflow', action: 'toggleworktree', checked: !!(s.worktree || draft?.independent) },
      ], anchor)
      break
    }
    case 'checkoutbranch':
      if (draft) { draft.branch = v; draft.createBranch = false; draft.independent = false; saveDraft(); render() }
      else { await api('git_checkout', { name: v }); gitCwd = ''; closeMenu(); render() }
      break
    case 'createbranch':
      show('创建 Git 分支', field('name', '分支名', draft?.branch || '', 'wyrm/my-task'), '创建', async (p) => {
        if (draft) { draft.branch = p.name; draft.createBranch = true; saveDraft(); render() }
        else { await api('git_create_branch', { name: p.name, environmentId: envIdOf(s) }); gitCwd = ''; render() }
      })
      break
    case 'toggleworktree':
      if (draft) { draft.independent = !draft.independent; if (!draft.createBranch) draft.branch = ''; saveDraft(); render() }
      else if (s.worktree) confirmWorktreeCleanup()
      else { await api('create_worktree'); closeMenu(); render() }
      break
    case 'permissionpick': {
      if (data.busy.includes(id)) return toast('任务结束后可以更改权限模式')
      openMenu(['ask', 'read', 'plan', 'full'].map((key) => ({
        label: permissionNames[key], detail: permissionDescriptions[key],
        icon: { ask: 'shield-check', read: 'eye', plan: 'list-checks', full: 'shield-off' }[key],
        action: 'setpermission', value: key, checked: sessionConfig().mode === key,
      })), b, 'permission-menu')
      break
    }
    case 'setpermission':
      if (draft) { draft.preferences.permissionMode = v; saveDraft(); inspector() }
      else await api('session_settings', { patch: { permissionMode: v } })
      break
    case 'context': {
      openContextPopover(b)
      break
    }
    case 'compactnow': {
      if (draft || data.busy.includes(id)) return toast('请等待当前任务完成')
      const owner = id
      closeContextPopover()
      await api('compact', { id: owner })
      if (id === owner) toast('已压缩上下文')
      break
    }
    case 'models': {
      const { levels, effort } = modelChoice()
      openMenu([
        ...data.models.map((m) => ({ label: m.label, detail: m.description !== m.label ? m.description : '',
          checked: m.key === s.model, action: 'model', value: m.key })),
        ...(levels.length > 1 ? [{ label: '推理力度', icon: 'brain', hint: effortNames[effort] || effort || '默认',
          children: levels.map((value) => ({ label: effortNames[value] || value, checked: value === effort, action: 'seteffort', value })) }] : []),
        // 未配置模型时直接进入已有的模型管理，而不是只给一句提示。
        ...(!data.models.length ? [{ label: '前往设置添加模型', detail: '打开「模型与供应商」', icon: 'settings-2', action: 'modelsettings' }] : []),
      ], b, 'model-menu')
      break
    }
    case 'modelsettings':
      closeMenu()
      openSettingsPanel('models')
      break
    case 'model': {
      if (!draft && data.busy.includes(id) && s.model !== v) return toast('本轮结束后可切换模型')
      const owner = id
      const levels = data.models.find((m) => m.key === v)?.efforts || []
      if (draft) {
        draft.model = v
        if (!levels.includes(draft.preferences.thinkingLevel)) delete draft.preferences.thinkingLevel
        saveDraft()
        refreshModelControl()
      } else if (s.model !== v) await api('model', { key: v })
      if (owner === id) input.focus({ preventScroll: true })
      break
    }
    case 'seteffort': {
      const owner = id, model = s.model
      if (!modelChoice().levels.includes(v)) throw Error('当前模型不支持这个思考强度')
      if (draft) {
        draft.preferences.thinkingLevel = v
        saveDraft()
      } else {
        await api('session_settings', { patch: { thinkingLevel: v }, model })
        if (owner !== id || s.model !== model) break
        ;(s.preferences ??= {}).thinkingLevel = v
        if (data.busy.includes(id)) toast('思考强度将在下一轮生效')
      }
      refreshModelControl()
      input.focus({ preventScroll: true })
      break
    }
    case 'envadd':
      closeMenu()
      openSettingsPanel('environments')
      envEditing = { type: v === 'wsl' ? 'wsl' : 'ssh' }
      if (v === 'wsl' && envDistros === null) {
        api('wsl_distros').then((r) => { envDistros = r.distros || [] }).catch(() => { envDistros = [] })
          .finally(() => { if (modal.open && settingsCategory === 'environments' && envEditing?.type === 'wsl') renderSettingsPanel() })
      }
      renderSettingsPanel()
      break
    case 'envedit':
      envEditing = structuredClone((data.environments || []).find((e) => e.id === v) || null)
      renderSettingsPanel()
      break
    case 'envcancel':
      envEditing = null
      renderSettingsPanel()
      break
    case 'envsave': {
      const form = Object.fromEntries(new FormData(modal.querySelector('form')))
      const type = form.envType || envEditing?.type || 'ssh'
      const name = String(form.envName || '').trim()
      if (!name) return toast('请填写环境名称')
      const config = type === 'ssh'
        ? { host: String(form.envHost || '').trim(), port: Number(form.envPort) || 22, user: String(form.envUser || '').trim() || undefined, identityFile: String(form.envIdentity || '').trim() || undefined }
        : { distro: String(form.envDistro || '').trim() }
      if (type === 'ssh' && !config.host) return toast('请填写 SSH 主机地址')
      if (type === 'wsl' && !config.distro) return toast('请填写或选择 WSL 发行版')
      // 捕获发起编辑的实体与页面：晚到回包不得关闭/重绘用户新打开的其他环境编辑或别的设置页。
      const editingId = envEditing?.id || null
      const owner = settingsViewOwner()
      const saved = await api('environment_save', { id: editingId, type, name, config, defaultCwd: String(form.envCwd || '').trim() || undefined })
      if ((envEditing?.id || null) === editingId) envEditing = null
      await refreshEnvironments()
      if (envEditing === null && settingsPageActive('environments')) renderSettingsPanel()
      if (sameViewContext(owner)) render()
      toast('运行环境「' + saved.name + '」已保存')
      break
    }
    case 'envquickwsl': {
      const saved = await api('environment_save', { id: null, type: 'wsl', name: v, config: { distro: v } })
      await refreshEnvironments()
      chooseEnvironment(saved.id)
      break
    }
    case 'envdelete': {
      const env = envOf(v)
      show('删除运行环境', '<p>将删除「' + esc(env?.name || v) + '」的连接配置。该环境的会话与历史记录会保留，离线仍可查看、搜索和管理。</p>', '删除', async () => {
        const owner = settingsViewOwner()
        await api('environment_delete', { id: v })
        await refreshEnvironments()
        if (!envEditing && settingsPageActive('environments')) renderSettingsPanel()
        if (sameViewContext(owner)) render()
        toast('环境配置已删除，会话保留')
      })
      break
    }
    case 'envtest': {
      if (envBusy(v)) return toast('正在连接，请稍候…')
      toast('正在检测「' + envName(v) + '」…')
      try {
        const r = await api('environment_test', { id: v })
        toast('「' + envName(v) + '」连接正常' + (r.bridge ? ' · Bridge ' + r.bridge.version : '') + (r.info?.hostname ? ' · ' + r.info.hostname : ''))
      } catch (e) { toast(e.message) }
      await refreshEnvironments()
      if (!envEditing && settingsPageActive('environments')) renderSettingsPanel()
      if (!browsing()) render()
      break
    }
    case 'envredeploy': {
      if (envBusy(v)) return toast('正在连接，请稍候…')
      toast('正在重新部署「' + envName(v) + '」的 Bridge…')
      try {
        const r = await api('environment_redeploy', { id: v })
        toast('Bridge 已更新' + (r.bridge ? ' · ' + r.bridge.version : ''))
      } catch (e) { toast(e.message) }
      await refreshEnvironments()
      if (!envEditing && settingsPageActive('environments')) renderSettingsPanel()
      break
    }
    case 'envclearbridge':
      show('清理 Bridge 缓存', '<p>将清除「' + esc(envName(v)) + '」远端的 Bridge 缓存文件，下次连接时自动重新部署。不影响该环境的项目文件。</p>', '清理', async () => {
        await api('environment_clear_bridge', { id: v })
        await refreshEnvironments()
        if (!envEditing && settingsPageActive('environments')) renderSettingsPanel()
        toast('已清理远端 Bridge 缓存')
      })
      break
    case 'settingsnav':
      captureSettingsForm()
      settingsCategory = v
      settingsEditingProvider = null
      providerEditingModel = null
      providerModelEditorDirty = false
      envEditing = null
      if (v === 'environments') void refreshEnvironments().then(() => {
        if (!envEditing && settingsPageActive('environments')) renderSettingsPanel()
      })
      if (['extensions', 'tasks'].includes(v)) void ManagementUI.load(v)
      renderSettingsPanel()
      break
    case 'checkupdate':
      void WyrmUpdate.check()
      break
    case 'downloadupdate':
      void WyrmUpdate.download()
      break
    case 'installupdate':
      void WyrmUpdate.install()
      break
    case 'openupdaterelease':
      WyrmUpdate.openRelease()
      break
    case 'closesettings':
      rememberSettingsOnClose()
      modal.close()
      break
    case 'settingsback':
      settingsEditingProvider = null
      providerEditingModel = null
      providerModelEditorDirty = false
      envEditing = null
      renderSettingsPanel()
      break
    case 'savesettings': {
      // 契约（D）：首个 await 前取快照；reloadState 后由 SettingsUI.finishSave 结束本次快照；
      // 仅应用成功且 canRender && isPage 时重绘设置页；不直接操作 settingsDraft。
      const saved = settingsSnapshot()
      const savedPage = saved.page
      const owner = settingsViewOwner()
      const form = Object.fromEntries(new FormData(modal.querySelector('form')))
      // 保存状态走 D 的唯一语义：saving → （finishSave 内置 saved）/ error；成功不写 #problem。
      window.SettingsUI?.setSaveState?.('saving', saved.page)
      try {
        if (savedPage === 'general') {
          await api('settings_update', { autoTitle: form.autoTitle === 'on' })
          // 接口成功后再写本地偏好：失败不留下半生效状态（A-F16）。
          localStorage.wyrmStartup = form.startup
          localStorage.wyrmSendKey = form.sendKey
        } else if (savedPage === 'appearance') {
          localStorage.wyrmAppearance = JSON.stringify({ theme: form.theme, accent: form.accent, scale: form.scale, contentWidth: form.contentWidth, codeSize: form.codeSize, animations: form.animations === 'on' })
          applyAppearance()
          updateUiMetrics()
          applyPaneWidths()
        } else if (savedPage === 'agent') {
          await api('settings_update', { outputStyle: form.outputStyle, concurrency: Number(form.concurrency), maxDepth: Number(form.maxDepth), retry: Number(form.retry) })
        } else if (savedPage === 'permissions') {
          await api('settings_update', { mode: form.mode, write: form.write === 'on', shell: form.shell === 'on', web: form.web === 'on', allow: String(form.allow || '').split(',').map((x) => x.trim()).filter(Boolean), deny: String(form.deny || '').split(',').map((x) => x.trim()).filter(Boolean) })
        } else if (savedPage === 'notifications') {
          await api('settings_update', { notifications: { completion: form.completion === 'on', approval: form.approval === 'on', failure: form.failure === 'on' } })
        } else if (savedPage === 'workspace') {
          await api('settings_update', { defaultWorktree: form.defaultWorktree === 'on', worktreeRoot: form.worktreeRoot, branchPrefix: form.branchPrefix, protectedBranches: String(form.protectedBranches || '').split(',').map((x) => x.trim()).filter(Boolean) })
        } else if (savedPage === 'hooks') {
          const config = {}
          for (const event of ['pre_tool', 'post_tool', 'session_end']) config[event] = String(form['hook_' + event] || '').split('\n').map((x) => x.trim()).filter(Boolean)
          await api('hooks', { config: JSON.stringify(config) })
        }
      } catch (error) {
        // 保存失败：页脚「保存失败」+ #problem 错误色（D 语义），表单内容与草稿保留。
        window.SettingsUI?.setSaveState?.('error', saved.page, error.message || String(error))
        break
      }
      // reloadState 返回 { payload, applied }：applied=true 表示本次响应已应用到 data；
      // applied=false 表示期间已有更新快照/重载（data 更新或随后刷新），此时不重绘设置页。
      let applied = false, reloadOk = false
      try {
        const result = await reloadState()
        applied = result?.applied === true
        reloadOk = true
      } catch (error) {
        window.SettingsUI?.setSaveState?.('idle', saved.page)
        toast('设置已保存，但刷新状态失败：' + error.message)
      }
      // 刷新成功即结束本次快照（applied=false 表示数据已被更新快照取代，仍清/留草稿但不重绘）；
      // 仅 fetch 抛错时跳过 finishSave、保留表单草稿（D 契约）。finishSave 只把已保存页置为
      // saved 状态；若用户已切页，当前页按自己的草稿状态显示，不显示过期成功。
      const canRender = reloadOk ? !!window.SettingsUI?.finishSave?.(saved.page, saved.fields) : false
      const current = applied && canRender && window.SettingsUI?.isPage?.(saved.page)
      // 外观页保存后立即应用：成功态带细节「本页已保存 · 外观已应用」（仅仍在本页且无新编辑时）。
      if (current && savedPage === 'appearance') window.SettingsUI?.setSaveState?.('saved', saved.page, '外观已应用')
      if (current) renderSettingsPanel()
      if (sameViewContext(owner)) render()
      break
    }
    case 'settingsdefaultcwd': {
      // 设置页的「默认工作目录」明确标注应用于本机：固定在本机环境选择，不受当前远程会话影响。
      const initial = data.settings?.defaultCwd || data.projects.find((p) => envIdOf(p) === 'local')?.cwd || '~'
      openLocalFolder(initial, 'default', '', 'local')
      break
    }
    case 'addprovider':
      providerDraftId = ''
      settingsEditingProvider = '__new__'
      renderSettingsPanel()
      break
    case 'editprovider':
      settingsEditingProvider = v
      renderSettingsPanel()
      break
    case 'deleteprovider':
      show('删除供应商', '<p>将删除该供应商及其模型配置。历史会话仍保留，但需要重新选择模型。</p>', '删除', async () => {
        await api('provider_delete', { id: v })
        await reloadState()
        renderSettingsPanel()
      })
      break
    case 'editmodel': {
      const provId = b.dataset.provider
      if (provId && !settingsEditingProvider) {
        const p = (data.providers || []).find((x) => x.id === provId)
        if (p) {
          settingsEditingProvider = provId
          providerDraftModels = p.models.map((m) => ({ ...m }))
          renderSettingsPanel()
          // providerEditForm 会重置 providerEditingModel，渲染后重新打开该模型编辑器。
          providerEditingModel = v
          const editor = modal.querySelector('#providerModelEditor')
          if (editor) {
            renderProviderModelEditor(editor)
            editor.scrollIntoView({ block: 'nearest' })
          }
        }
        break
      }
      providerEditingModel = v
      renderProviderModelEditor(modal.querySelector('#providerModelEditor'))
      modal.querySelector('#providerModelEditor').scrollIntoView({ block: 'nearest' })
      break
    }
    case 'providermore': {
      const pid = v
      openMenu([
        { label: '编辑供应商', icon: 'pencil', action: 'editprovider', value: pid },
        { label: '测试连接', icon: 'plug', action: 'testprovider', value: pid },
        { label: '重新检测模型能力', icon: 'refresh-cw', action: 'refreshcaps', value: pid },
        { divider: true },
        { label: '删除供应商', icon: 'trash-2', action: 'deleteprovider', value: pid, danger: true },
      ], b)
      break
    }
    case 'restoreauto': {
      const pid = b.dataset.provider || settingsEditingProvider
      const mid = providerEditingModel
      if (!pid || !mid) break
      // 用后端返回的最新供应商视图重填草稿：旧 data.providers 里的能力值已过期，
      // 用它重填会把刚恢复的能力又显示回错误值。
      // 按「供应商/模型」序号：同一模型的连续恢复只采纳最后一次发起的响应；不同模型互不丢弃。
      // （本操作会触发整包快照，不能用 providersRefreshSeq，否则自身响应会被误判过期。）
      const restoreKey = pid + '/' + mid
      const rseq = (restoreAutoSeq.get(restoreKey) || 0) + 1
      restoreAutoSeq.set(restoreKey, rseq)
      pendingRestoreSync.delete(restoreKey)
      const modelAtStart = JSON.stringify((data.providers || []).find((x) => x.id === pid)?.models?.find((m) => m.id === mid) ?? null)
      let updated
      try {
        updated = await api('model_restore_auto', { providerId: pid, modelId: mid })
      } catch (error) {
        // 已有更新的同模型恢复请求：旧请求的失败/清理不得干扰新请求。
        if (restoreAutoSeq.get(restoreKey) !== rseq) break
        // 供应商/模型可能已被外部删除，或服务端已生效但响应丢失：重读权威状态并清理草稿/界面。
        const applied = await reloadUntilApplied()
        refreshModelControl()
        const seqOk = restoreAutoSeq.get(restoreKey) === rseq
        const pendingItem = { pid, mid, rseq, modelAtStart, expiresAt: Date.now() + PENDING_RESTORE_TTL_MS }
        if (applied) {
          // 报错时服务端未必执行了恢复：若服务端该模型状态与发起前不同（说明恢复实际已生效/被外部改动）
          // 且序号仍最新，则以服务端为准同步；否则保留草稿里的未保存编辑，仅做外部删除清理与自动字段合并。
          const afterJson = JSON.stringify((data.providers || []).find((x) => x.id === pid)?.models?.find((m) => m.id === mid) ?? null)
          const serverChanged = afterJson !== modelAtStart
          syncProviderDraftAfterExternalChange(pid, mid, { authoritative: serverChanged && seqOk })
          // 响应丢失但服务端恢复可能仍在排队执行：服务端状态暂未变化时登记待同步，
          // 等下一次服务端快照/映射刷新到达后再权威合并草稿（期间用户若保存详情则序号失效自动放弃）。
          // 仅网络/响应丢失类错误（非服务端明确拒绝）才登记待同步，避免校验错误后覆盖草稿未保存字段。
          if (!serverChanged && seqOk && !error?.http) pendingRestoreSync.set(restoreKey, pendingItem)
        } else if (seqOk && !error?.http) {
          // 重读也未落定（网络持续失败）：仍登记待同步，等后续成功的 reloadState/快照到达再对账。
          pendingRestoreSync.set(restoreKey, pendingItem)
        }
        toast('恢复自动识别失败：' + (error.message || error))
        break
      }
      const freshModel = updated?.models?.find((m) => m.id === mid)
      // 外部更新判定：当前 data.providers 中该模型既不是发起前值（否则是自身 SSE 快照尚未到达的滞后），
      // 也不是本次响应值（否则自身快照已到），说明期间发生了外部映射刷新/另一窗口更新/删除，视为过期。
      const currentModel = (data.providers || []).find((x) => x.id === pid)?.models?.find((m) => m.id === mid)
      const curJson = JSON.stringify(currentModel ?? null)
      const freshJson = JSON.stringify(freshModel ?? null)
      const externalChanged = curJson !== modelAtStart && curJson !== freshJson
      const seqCurrent = restoreAutoSeq.get(restoreKey) === rseq
      if (!seqCurrent || externalChanged) {
        // 只有 reloadState 真正落定（applied=true，data 已是最新权威状态）才合并草稿；
        // 被并发重载取代时重试几次，仍不落定或网络失败则不改动草稿，避免用旧 data 覆盖。
        const applied = await reloadUntilApplied()
        refreshModelControl()
        // 重载完成后再确认序号仍是最新（重载期间可能有人保存模型详情/发起新恢复）：
        // 仍最新且因外部数据变化而重读时，被恢复模型以服务端为准清除草稿旧手动覆盖；
        // 若已被更新的同模型请求/保存取代，则保留草稿里的较新编辑。
        if (applied) syncProviderDraftAfterExternalChange(pid, mid, { authoritative: externalChanged && seqCurrent && restoreAutoSeq.get(restoreKey) === rseq })
        break
      }
      const idx = (data.providers || []).findIndex((x) => x.id === pid)
      if (freshModel && idx >= 0) {
        const dp = data.providers[idx]
        dp.models = (dp.models || []).map((m) => (m.id === mid ? { ...freshModel } : m))
      }
      // 扁平模型列表（模型选择器用的能力字段）同步刷新，但不重绘设置面板以免关掉编辑区。
      // 带序号：连续恢复/保存时旧响应不得覆盖较新的 data.models。
      const seq = ++modelsRefreshSeq
      fetch('/state').then((r) => r.json()).then((j) => {
        if (seq !== modelsRefreshSeq || !j.payload?.models) return
        data.models = j.payload.models
        refreshModelControl()
      }).catch(() => {})
      // 等待期间关闭设置/返回列表/切换供应商：只更新 data.providers 与模型列表，不回写草稿或重绘。
      if (modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'models' && settingsEditingProvider === pid) {
        const di = providerDraftModels.findIndex((m) => m.id === mid)
        // 只合并被恢复的模型且仅当它仍在草稿列表（等待期间被移除的不复活）；
        // 其他模型的草稿编辑与编辑表单输入不受影响。
        if (freshModel && di >= 0) {
          // 服务端视图只带 hasSamplingParams、不带 samplingParams：保留草稿里未提交的采样参数修改
          // （hasSamplingParams 仅作界面提示保留在草稿，保存供应商载荷时剥离）。
          const prev = providerDraftModels[di]
          providerDraftModels[di] = { ...freshModel, ...(prev.samplingParams !== undefined ? { samplingParams: prev.samplingParams } : {}) }
        }
        // 统一走区域重绘：行标签/提示同步刷新并保留 details/焦点；用户有未保存输入时
        // 按编辑器最近渲染基线只保留已改动控件，其余自动字段采用恢复后的新值。
        renderProviderModelArea(providerModelEditorDirty ? providerModelEditorBaseline : null)
        toast('已恢复自动识别')
      } else if (modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'models' && settingsEditingProvider === null && !envEditing) {
        // 等待期间已返回供应商列表：重绘列表以显示恢复后的能力与来源标记。
        renderSettingsPanel()
        toast('已恢复自动识别')
      }
      break
    }
    case 'cancelmodel':
      // 取消编辑不使在途恢复失效：服务端恢复已生效，响应到达后仍会合并草稿与 data.providers；
      // 编辑器重绘由 providerModelEditorDirty 守卫，不会清掉之后重新打开的新输入。
      providerEditingModel = null
      providerModelEditorDirty = false
      modal.querySelector('#providerModelEditor').innerHTML = ''
      // 行列表按草稿重绘，带回编辑期间合并进来的恢复结果。
      renderProviderModelArea()
      break
    case 'savemodel': {
      const model = providerDraftModels.find((m) => m.id === providerEditingModel)
      if (!model) return
      // 用户刚保存的模型详情优先于在途的恢复自动识别响应（否则响应会用旧恢复值覆盖刚保存的草稿）。
      if (settingsEditingProvider && providerEditingModel) {
        const rk = settingsEditingProvider + '/' + providerEditingModel
        restoreAutoSeq.set(rk, (restoreAutoSeq.get(rk) || 0) + 1)
      }
      const before = { ...model }
      const input = []
      if (modal.querySelector('[name=modelInputText]').checked) input.push('text')
      if (modal.querySelector('[name=modelInputImage]').checked) input.push('image')
      const sampling = modal.querySelector('[name=modelSampling]').value.trim()
      const effortMap = {}
      let effortCustomized = false
      for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
        const cb = modal.querySelector('[name=effort_' + level + ']')
        if (!cb) continue
        const val = modal.querySelector('[name=effortmap_' + level + ']').value.trim()
        const defSupported = !['xhigh', 'max'].includes(level)
        if (cb.checked) {
          if (val) { effortMap[level] = val; effortCustomized = true }
          else if (!defSupported) { effortMap[level] = level; effortCustomized = true }
        } else { effortMap[level] = null; effortCustomized = true }
      }
      Object.assign(model, {
        name: modal.querySelector('[name=modelName]').value.trim(),
        // 清空数值字段用 null 而非 undefined：undefined 会被 JSON 丢弃导致后端保留旧值。
        contextWindow: Number(modal.querySelector('[name=modelContext]').value) || null,
        maxTokens: Number(modal.querySelector('[name=modelMaxOutput]').value) || null,
        reasoning: modal.querySelector('[name=modelReasoning]').checked,
        input: input.length ? input : ['text'],
        thinkingLevelMap: effortCustomized ? effortMap : undefined,
        ...(sampling ? { samplingParams: sampling } : {}),
      })
      // 仅把用户实际改动的能力字段标记为手动覆盖，其余仍自动刷新。
      const changedFields = MODEL_CAP_FIELDS.filter((f) => JSON.stringify(model[f]) !== JSON.stringify(before[f]))
      model.manualFields = [...new Set([...(model.manualFields || []), ...changedFields])]
      providerEditingModel = null
      providerModelEditorDirty = false
      renderProviderModelArea()
      toast('模型详情已更新，保存供应商后生效')
      break
    }
    case 'clearproviderkey':
      providerFetchSeq++
      providerClearKey = true
      modal.querySelector('[name=providerKey]').value = ''
      if (!modal.querySelector('#keyClearHint'))
        modal.querySelector('[name=providerKey]').closest('.row').insertAdjacentHTML('afterend', '<p class="hint" id="keyClearHint">保存时将清除已存储的密钥。</p>')
      break
    case 'removemodel':
      providerDraftModels = providerDraftModels.filter((m) => m.id !== v)
      if (providerEditingModel === v) providerEditingModel = null
      renderProviderModelArea()
      break
    case 'addmanualmodel': {
      const input = modal.querySelector('[name=manualModel]')
      const id = String(input?.value || '').trim()
      if (!id) return toast('请输入模型 ID')
      if (!providerDraftModels.some((m) => m.id === id)) providerDraftModels.push({ id })
      providerModelQuery = ''
      input.value = ''
      renderProviderModelArea()
      break
    }
    case 'saveprovider': {
      if (providerEditingModel) {
        modal.querySelector('#providerModelEditor')?.scrollIntoView({ block: 'nearest' })
        return toast('请先保存或取消正在编辑的模型详情')
      }
      const form = Object.fromEntries(new FormData(modal.querySelector('form')))
      const id = form.providerId || ('wyrm-' + Date.now())
      const editingId = settingsEditingProvider
      const draftSnapshot = JSON.stringify(providerDraftModels)
      // 保存请求发出前就让在途的恢复自动识别响应失效：否则响应可能在保存等待期内合并草稿/弹提示，
      // 但保存载荷是恢复前快照，随后服务端旧能力会覆盖恢复结果。
      const bumped = providerDraftModels.map((m) => [id + '/' + m.id, restoreAutoSeq.get(id + '/' + m.id) || 0])
      for (const [k, prev] of bumped) restoreAutoSeq.set(k, prev + 1)
      try {
        await api('provider_save', {
          id,
          create: settingsEditingProvider === '__new__',
          name: form.providerName || id,
          baseUrl: form.providerUrl,
          api: form.providerApi,
          key: form.providerKey,
          clearKey: providerClearKey,
          headers: form.providerHeaders || undefined,
          models: providerDraftModels.map(({ _gatewayFilled, hasSamplingParams, ...m }) => ({ ...m, selected: undefined })),
        })
      } catch (error) {
        // 保存失败：回滚序号并以服务端为准回读该供应商模型（含保存期间已完成的恢复），
        // 避免陈旧草稿在下一次保存时覆盖服务端已恢复的能力。
        for (const [k, prev] of bumped) if (restoreAutoSeq.get(k) === prev + 1) restoreAutoSeq.set(k, prev)
        try {
          // 遵守 reloadState 的序号保护：只有真正落定（applied=true，data 已是最新权威状态）才合并草稿；
          // 被较新的重载/快照取代时重试几次，仍不落定则不改动草稿，避免用旧 payload 覆盖新映射。
          const applied = await reloadUntilApplied()
          if (applied && settingsEditingProvider === id) {
            const sp = (data.providers || []).find((x) => x.id === id)
            if (sp) {
              // 保留用户未保存的表单/草稿输入：只把服务端最新「自动识别字段」并入草稿，
              // 用户手动改过的字段（manualFields）与手动新增/移除的模型保持不动，
              // 避免保存失败后陈旧草稿在下一次重试时覆盖服务端已恢复的能力。
              mergeServerModelsIntoDraft(sp.models || [])
              renderProviderModelArea()
            }
          } else if (applied && settingsEditingProvider === null && modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'models' && !envEditing) {
            // 保存等待期间用户已返回供应商列表：重绘列表以展示服务端最新状态。
            // （新建供应商 '__new__' 或切到其他供应商时不重绘，避免清掉未保存的表单/草稿。）
            renderSettingsPanel()
          }
        } catch {}
        throw error
      }
      await reloadState()
      // 仅在用户仍停留在本次保存的上下文（同一供应商表单，或已回到供应商列表）时更新界面；
      // 保存等待期间切去编辑另一供应商时不覆盖其草稿；modal 不是设置面板（确认框等）时不覆盖。
      let savedWithPendingEdits = false
      if (settingsEditingProvider === editingId) {
        const draftChanged = JSON.stringify(providerDraftModels) !== draftSnapshot
        if (providerEditingModel !== null || draftChanged) {
          // 保存等待期间用户打开了模型编辑器或修改了模型草稿：保留输入与编辑态，
          // 仅把服务端新状态并入草稿；新建供应商已落库，编辑上下文切到真实 id。
          if (settingsEditingProvider === '__new__') {
            settingsEditingProvider = id
            providerDraftId = ''
          }
          const sp = (data.providers || []).find((x) => x.id === id)
          if (sp) {
            mergeServerModelsIntoDraft(sp.models || [])
            renderProviderModelArea(providerModelEditorDirty ? providerModelEditorBaseline : null)
          }
          savedWithPendingEdits = true
        } else {
          settingsEditingProvider = null
          providerModelEditorDirty = false
          providerModelEditorBaseline = null
          if (modal.open && modal.classList.contains('settings-modal')) renderSettingsPanel()
        }
      } else if (settingsEditingProvider === null && modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'models' && !envEditing) {
        renderSettingsPanel()
      }
      toast(savedWithPendingEdits ? '供应商已保存；保存期间的模型改动尚未提交，请再次保存供应商' : '供应商已保存')
      break
    }
    case 'fetchprovider': {
      const form = Object.fromEntries(new FormData(modal.querySelector('form')))
      const saved = settingsEditingProvider !== '__new__' && (data.providers || []).find((p) => p.id === settingsEditingProvider)
      // Guard against a slow old request overwriting results after the user
      // switched provider/editing target.
      const seq = ++providerFetchSeq
      const editing = settingsEditingProvider
      const list = await api('provider_models', {
        ...(saved ? { id: saved.id } : { id: null }),
        baseUrl: form.providerUrl,
        api: form.providerApi,
        key: form.providerKey,
        headers: form.providerHeaders || undefined,
      })
      if (seq !== providerFetchSeq || settingsEditingProvider !== editing || !modal.open) return
      const known = new Map(providerDraftModels.map((m) => [m.id, m]))
      // Discovery now returns capability objects; auto-fill missing fields while
      // preserving any user-set values (user override > upstream > library).
      // 从网关补入/填充的字段标记 capabilitySources='gateway'（否则保存时会被当成 legacy 冻结）。
      for (const d of list) {
        const id = typeof d === 'string' ? d : d.id
        const meta = typeof d === 'object' && d ? d : {}
        const fields = {}
        for (const f of [...MODEL_CAP_FIELDS, 'provider', 'upstreamModel']) if (meta[f] != null) fields[f] = meta[f]
        if (fields.contextWindow == null && meta.supports1m) fields.contextWindow = 1000000
        const ex = known.get(id)
        if (!ex) {
          const m = { id, ...fields, capabilitySources: {}, _gatewayFilled: [] }
          for (const f of MODEL_CAP_FIELDS) if (fields[f] != null) { m.capabilitySources[f] = 'gateway'; m._gatewayFilled.push(f) }
          providerDraftModels.push(m)
          known.set(id, m)
        } else {
          ex.capabilitySources ??= {}
          ex._gatewayFilled ??= []
          for (const f of MODEL_CAP_FIELDS) {
            if (ex[f] == null && fields[f] != null) {
              ex[f] = fields[f]
              ex.capabilitySources[f] = 'gateway'
              if (!ex._gatewayFilled.includes(f)) ex._gatewayFilled.push(f)
            }
          }
          if (fields.provider != null) ex.provider = fields.provider
          if (fields.upstreamModel != null) ex.upstreamModel = fields.upstreamModel
        }
      }
      renderProviderModelArea()
      toast('获取到 ' + list.length + ' 个模型，能力已自动填充')
      break
    }
    case 'refreshcaps': {
      toast('正在从上游刷新模型能力…')
      await api('provider_refresh_capabilities', { id: v })
      await reloadState()
      renderSettingsPanel()
      render()
      toast('模型能力已按上游声明更新')
      break
    }
    case 'testprovider': {
      const formEl = modal.querySelector('form')
      const form = formEl ? Object.fromEntries(new FormData(formEl)) : {}
      const pid = v || settingsEditingProvider
      const saved = (data.providers || []).find((p) => p.id === pid)
      const model = providerDraftModels[0]?.id || saved?.models?.[0]?.id || ''
      const result = await api('provider_test', {
        id: saved?.id || null,
        baseUrl: form.providerUrl || saved?.baseUrl,
        api: form.providerApi || saved?.api,
        key: form.providerKey || undefined,
        headers: form.providerHeaders || undefined,
        model,
      })
      toast('连接成功 · ' + result.model + ' · ' + result.latencyMs + 'ms')
      break
    }
    case 'savesearch': {
      const saved = settingsSnapshot()
      const owner = settingsViewOwner()
      window.SettingsUI?.setSaveState?.('saving', saved.page)
      try {
        await api('search_settings', searchFormDraft())
      } catch (error) {
        window.SettingsUI?.setSaveState?.('error', saved.page, error.message || String(error))
        break
      }
      searchKeyClear = { search: false, fetch: false }
      let applied = false, reloadOk = false
      try {
        const result = await reloadState()
        applied = result?.applied === true
        reloadOk = true
      } catch (error) {
        window.SettingsUI?.setSaveState?.('idle', saved.page)
        toast('搜索设置已保存，但刷新状态失败：' + error.message)
      }
      const canRender = reloadOk ? !!window.SettingsUI?.finishSave?.(saved.page, saved.fields) : false
      const current = applied && canRender && window.SettingsUI?.isPage?.(saved.page)
      if (current) renderSettingsPanel()
      if (sameViewContext(owner)) render()
      break
    }
    case 'clearsearchkey': {
      searchKeyClear[v] = true
      const box = modal.querySelector('#' + v + 'Fields')
      if (box) { box.innerHTML = searchFieldsHtml(v); localIcons(box) }
      break
    }
    case 'searchkeyshow': {
      const input = modal.querySelector('[name="' + v + 'ApiKey"]')
      if (input) input.type = input.type === 'password' ? 'text' : 'password'
      break
    }
    case 'testsearch':
    case 'testfetch': {
      const mode = a === 'testfetch' ? 'fetch' : 'search'
      const box = modal.querySelector('#' + mode + 'TestResult')
      box.innerHTML = '<p class="hint">测试中…</p>'
      try {
        const r = await api('search_test', { ...searchFormDraft(), mode, query: 'Wyrm agent', url: 'https://example.com' })
        box.innerHTML = '<p class="hint ok">✓ ' + (mode === 'fetch'
          ? '抓取成功 · ' + esc(r.title || r.provider) + ' · ' + r.chars + ' 字符'
          : '搜索成功 · ' + esc(r.provider) + ' · ' + r.count + ' 条结果') + ' · ' + r.latencyMs + 'ms</p>'
      } catch (e) {
        box.innerHTML = '<p class="hint error">✗ ' + esc(e.message) + '</p>'
      }
      break
    }
    case 'backupconfig': {
      const result = await api('backup_config')
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([result.content], { type: result.mimeType }))
      link.download = result.filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 500)
      break
    }
    case 'modelsettings':
      openSettingsPanel('models')
      break
    case 'cmdpalette':
      window.CommandPalette?.open?.()
      break
    case 'checkpoints':
      openCheckpointPanel({ start: Number(v) || 0 })
      break
    case 'turnreview':
      openCheckpointPanel({ start: Number(v) || 0, review: true })
      break
    case 'projectrules': {
      const target = currentProjectTarget()
      if (!target || !target.sessionId) return toast('请先选择会话后再设置项目规则')
      if (typeof window.SettingsUI?.openProjectRules === 'function') {
        window.SettingsUI.openProjectRules({ sessionId: target.sessionId, cwd: target.cwd, environmentId: target.environmentId })
        break
      }
      // D 的设置页：openSettingsPanel('rules') 归一为「项目规则」页（settings-ui.js），使用当前会话/项目上下文。
      if (typeof openSettingsPanel === 'function') {
        openSettingsPanel('rules')
        break
      }
      toast('项目规则页面尚未就绪')
      break
    }
    case 'settings':
    case 'session':
    case 'permissions':
    case 'hooks':
    case 'plugins':
      settings(a)
      break
    case 'plugininstall':
      ManagementUI.installPlugin()
      break
    case 'pluginrefresh':
      await ManagementUI.refreshPlugins()
      renderSettingsPanel()
      break
    case 'pluginenable':
    case 'plugindisable':
      await api(a === 'pluginenable' ? 'plugin_enable' : 'plugin_disable', { id: v })
      await ManagementUI.refreshPlugins()
      renderSettingsPanel()
      break
    case 'pluginrollback':
      show('回滚插件？', '<p>将恢复到上一次安装前的版本。</p>', '回滚', async () => {
        await api('plugin_rollback', { id: v })
        await ManagementUI.refreshPlugins()
        renderSettingsPanel()
        toast('插件已回滚')
      })
      break
    case 'pluginuninstall':
      show('卸载插件？', '<p>将移除「' + esc(v) + '」及其回滚备份，此操作不可撤销。</p>', '卸载', async () => {
        await api('plugin_uninstall', { id: v, keepConfig: true })
        await ManagementUI.refreshPlugins()
        renderSettingsPanel()
        toast('插件已卸载')
      })
      break
    case 'taskrefresh':
      await ManagementUI.refreshTasks()
      renderSettingsPanel()
      break
    case 'taskfilter':
      managementTaskFilter = v
      renderSettingsPanel()
      break
    case 'taskdetail':
      ManagementUI.taskDetail(v)
      break
    case 'taskpoll':
      await api('task_poll', { id: v })
      await ManagementUI.refreshTasks()
      renderSettingsPanel()
      break
    case 'taskreconcile':
      await api('task_reconcile', { id: v })
      await ManagementUI.refreshTasks()
      renderSettingsPanel()
      toast('已向远端对账，未重复提交任务')
      break
    case 'taskcancel':
      show('取消异步任务？', '<p>只有远端确认取消后，任务才会标记为已取消。</p>', '取消任务', async () => {
        await api('task_cancel', { id: v })
        await ManagementUI.refreshTasks()
        renderSettingsPanel()
        toast('已请求取消任务')
      })
      break
    case 'refresh':
      await api('refresh')
      settings('plugins')
      break
    case 'skills':
    case 'mcp':
    case 'search':
    case 'flows':
      openDirectory(a)
      break
    case 'catalog-refresh': {
      const section = mode
      await api('refresh', { section })
      if (browsing() && mode === section) {
        await filterDirectory(query)
        toast('目录已刷新')
      }
      break
    }
    case 'clearquery':
      $('#query').value = ''
      await filterDirectory('')
      $('#query')?.focus()
      break
    case 'copy-directory':
      await navigator.clipboard.writeText(v)
      toast('已复制路径')
      break
    case 'use-skill':
      mode = 'chat'
      closePanels()
      render()
      input.value = '/skill:' + v + ' ' + input.value
      input.oninput()
      input.focus()
      break
    case 'addskill':
    case 'addmcp': {
      const skill = a === 'addskill'
      const section = mode
      show(
        skill ? '添加技能' : '添加 MCP 服务器',
        skill
          ? field('name', '技能名称', '', 'code-review') +
              '<label>技能指令</label><textarea name="body" required rows="6" placeholder="写下需要重复使用的指令…"></textarea>'
          : field('name', '服务名称', '', 'docs') +
              '<label>传输方式</label><select name="transport"><option value="http">Streamable HTTP</option><option value="stdio">stdio</option></select>' +
              '<div data-transport="http">' + field('url', 'HTTP 服务地址', '', 'http://localhost:3001/mcp', 'url') + '</div>' +
              '<div data-transport="stdio" hidden>' + field('command', '启动命令', '', 'python3') +
              '<label>启动参数（每行一个）</label><textarea name="args" rows="3" placeholder="server.py&#10;--port&#10;3001"></textarea></div>' +
              '<label>工具加载方式</label><select name="exposure"><option value="direct">直接加载</option><option value="deferred">按需加载</option><option value="codemode">代码调用</option><option value="hidden">隐藏</option></select>',
        '添加',
        async (p) => {
          if (!skill) p.args = String(p.args || '').split('\n').map((x) => x.trim()).filter(Boolean)
          await api(skill ? 'skill' : 'mcp', p)
          selection[section] = p.name
          query = ''
          render()
        },
      )
      if (!skill) {
        const transport = modal.querySelector('[name=transport]')
        const syncFields = () => {
          modal.querySelectorAll('[data-transport]').forEach((section) => {
            section.hidden = section.dataset.transport !== transport.value
            section.querySelectorAll('input,textarea').forEach((el) => { el.disabled = section.hidden })
          })
        }
        transport.onchange = syncFields
        syncFields()
      }
      break
    }
    case 'resmore': {
      // 技能/MCP 详情的低频管理动作收进「更多」；菜单项按打开时的条目名绑定，确认/原动作不变。
      const item = visibleItems().find((x) => x.id === v)
      if (!item) return toast('条目不存在或已移除')
      if (mode === 'skills')
        openMenu([
          { label: '编辑技能', icon: 'pencil', action: 'editskill', value: item.name },
          { divider: true },
          { label: '移除技能…', icon: 'trash-2', action: 'deleteskill', value: item.name, danger: true },
        ], b, 'res-menu')
      else
        openMenu([
          { label: '编辑配置', icon: 'pencil', action: 'editmcp', value: item.name },
          { label: item.enabled ? '停用服务' : '启用服务', icon: item.enabled ? 'power-off' : 'power', action: 'togglemcp', value: item.name },
          { divider: true },
          { label: '移除服务器…', icon: 'trash-2', action: 'deletemcp', value: item.name, danger: true },
        ], b, 'res-menu')
      break
    }
    case 'editskill': {
      const file = await api('read_skill', { name: v })
      show(
        '编辑技能 · ' + v,
        '<p>只编辑正文；frontmatter 原样保留。外部修改会触发版本冲突。</p><textarea name="body" rows="14" required>' +
          esc(file.body) +
          '</textarea>',
        '保存',
        async (p) => {
          try {
            await api('save_skill', { name: v, body: p.body, expectedVersion: file.version })
            render()
          } catch (e) {
            if (e.code === 'SKILL_CONFLICT') {
              $('#problem').textContent = e.message
              return false
            }
            throw e
          }
        },
      )
      break
    }
    case 'deleteskill':
      show('移除技能？', '<p>将删除「' + esc(v) + '」的技能目录，此操作不可撤销。</p>', '移除技能', async () => {
        await api('skill_delete', { name: v })
        selection.skills = ''
        render()
        toast('技能已移除')
      })
      break
    case 'editmcp':
      ManagementUI.editMcp(v)
      break
    case 'togglemcp': {
      const item = (data.catalog?.mcp || []).find((server) => server.name === v)
      await api('mcp_set_enabled', { name: v, enabled: !item?.enabled })
      render()
      toast(item?.enabled ? 'MCP 服务已停用' : 'MCP 服务已启用')
      break
    }
    case 'testmcp': {
      toast('正在测试 MCP 连接…')
      const result = await api('test_mcp', { name: v })
      toast(result.state === 'available' ? '连接可用 · ' + result.toolCount + ' 个工具' : '连接失败：' + result.error)
      render()
      break
    }
    case 'deletemcp':
      show('移除 MCP 服务器？', '<p>将注销「' + esc(v) + '」的工具。脚本与数据保留，原配置在同目录重命名为 manifest.removed-…json，可手动恢复。</p>', '移除', async () => {
        await api('mcp_delete', { name: v })
        selection.mcp = ''
        render()
        toast('已移除 MCP 服务器，原文件已保留')
      })
      break
    case 'plus':
      openMenu([
        { label: '添加附件…', icon: 'paperclip', action: 'attpick' },
        { label: '读取工作区文件', icon: 'file-text', action: 'insert', value: '/read ' },
        { label: '分析项目', icon: 'folder-search', action: 'insert', value: '/scan' },
        { divider: true },
        { label: '快捷命令', icon: 'square-slash', action: 'commands' },
        ...(draftStash().length ? [{ divider: true }, { label: '恢复未发送草稿', icon: 'history', children: draftStash().map((d) => ({ label: (d.text?.trim() ? d.text : '（仅附件）').replace(/\s+/g, ' ').slice(0, 40), detail: new Date(d.createdAt).toLocaleDateString(), action: 'restoredraft', value: d.draftId })) }] : []),
      ], b)
      break
    case 'commands':
    case 'insert':
      modal.close()
      closePanels()
      const insertion = a === 'commands' ? '/' : v
      if (a === 'insert' && input.value.startsWith('/') && !input.value.includes(' ')) input.value = insertion
      else input.setRangeText(insertion, input.selectionStart, input.selectionEnd, 'end')
      input.oninput()
      input.focus()
      suggest()
      break
    case 'quick':
      await send(v)
      break
    case 'chat':
      mode = 'chat'
      flowSession = false
      history = null
      historyReqSeq++
      closePanels()
      render()
      break
    case 'flow-session':
      openFlowSession()
      break
    case 'pick':
      if (mode === 'flows') {
        workflow = v
        history = null
        nodeId = ''
      } else selection[mode] = v
      revealRightPane()
      render()
      $('#inspector').scrollTop = 0
      break
    case 'node':
      nodeId = nodeId === v ? '' : v
      inspector()
      draw()
      if (nodeId && innerWidth > 920)
        flash((browsing() ? directory : feed).querySelector('[data-tl="' + CSS.escape(nodeId) + '"]'))
      break
    case 'flowrunopen':
      await openFlowRunInCanvas(b.dataset.wf || workflow, v, { resume: false })
      break
    case 'flowresume':
      await openFlowRunInCanvas(b.dataset.wf || workflow, v, { resume: true })
      break
    case 'history': {
      const owner = id, seq = ++historyReqSeq
      let result
      try { result = await api('history', { run: v }, owner) }
      catch (error) { if (id === owner && seq === historyReqSeq) toast(error.message); break }
      // 请求在途时切了会话或发起了更新的历史请求：旧响应作废，不污染当前视图。
      if (id !== owner || seq !== historyReqSeq) break
      history = result
      workflow = history.workflowId
      nodeId = ''
      openFlowSession()
      break
    }
    case 'resume': {
      const previous = history, owner = id
      history = null
      historyReqSeq++
      workflow = previous?.workflowId || workflow
      nodeId = ''
      openFlowSession()
      try { await api('resume', { run: v, id: owner }) }
      catch (error) {
        if (id === owner && !history && s.lastRun?.id !== v) { history = previous; render() }
        throw error
      }
      if (id === owner) render()
    }
      break
    case 'run': {
      const w = current()
      // 新版 Flow 与旧版工作流共用同一目录：按类型路由执行器（与后端 isFlowWorkflow 同一判别）。
      // Flow 进画布执行器（带环境选择与审批交互），旧版走原执行器；用户无需感知两套执行器。
      if (w && (w.schema === 'wyrm-flow-v1' || (Array.isArray(w.nodes) && w.nodes.some((n) => n && (Object.hasOwn(n, 'params') || n.body || n.branches))))) {
        closeMenu()
        await openFlowCanvas(w.id, { run: true })
        break
      }
      const inputs = Array.isArray(w.inputs) ? w.inputs : []
      show(
        '运行 ' + w.name,
        '<p>使用当前工作区，执行时保存独立快照。</p>' +
          inputs
            .map(
              (f) =>
                '<label>' +
                esc(f.label || f.key) +
                '</label><input name="param:' +
                esc(f.key) +
                '" type="' +
                (f.type === 'number' ? 'number' : 'text') +
                '"' +
                (f.required ? ' required' : '') +
                ' placeholder="' +
                esc(f.placeholder || '') +
                '">',
            )
            .join('') +
          '<label>文件名过滤（可选）</label><input name="filter" placeholder="例如 .js">',
        '运行',
        async (p) => {
          const selected = w.id
          const params = {}
          for (const [k, v] of Object.entries(p))
            if (k.startsWith('param:') && String(v).trim()) {
              const key = k.slice(6)
              const el = modal.querySelector('[name="param:' + CSS.escape(key) + '"]')
              // Preserve numeric params as numbers; nodes expect typed values.
              params[key] = el?.type === 'number' ? Number(v) : String(v).trim()
            }
          const owner = id, pending = draft
          const runOptions = { workflow: selected, filter: p.filter, params }
          let res
          if (pending) {
            if (creating) return false
            creating = true
            saveDraft()
            try {
              res = await api('create_and_run', { ...pending, environmentId: pending.environment || 'local', ...runOptions })
              if (draft !== pending) return
              if (pending.text) drafts.set(res.id, pending.text)
              if (JSON.parse(localStorage.wyrmDraft || 'null')?.draftId === pending.draftId) localStorage.removeItem('wyrmDraft')
              draft = null
              await switchTo(res.id)
            } finally { creating = false }
          } else {
            res = await api('run', { id: owner, ...runOptions, background: true })
            if (id !== owner) return
          }
          history = null
          nodeId = ''
          workflow = selected
          openFlowSession()
          if (res?.queued) toast('已排队，前面还有 ' + (res.queued - 1) + ' 个任务')
        },
      )
      break
    }
    case 'flowmore': {
      // 低频管理动作收进「更多」；菜单项按打开时的实体 ID 绑定，避免切换选中后误作用。
      const target = data.workflows.find((x) => x.id === v)
      if (!target) return toast('工作流不存在或已移除')
      openMenu([
        { label: '派生工作流', icon: 'copy-plus', action: 'derive', value: target.id },
        { label: '发布为工具', icon: 'plug-zap', action: 'flowpublish', value: target.id },
        { label: '归档', icon: 'archive', action: 'flowarchive', value: target.id },
        { divider: true },
        { label: '删除工作流…', icon: 'trash-2', action: 'flowdelete', value: target.id, danger: true },
      ], b, 'flow-menu')
      break
    }
    case 'flowpublish':
      await api('flow_publish', { id: v })
      toast('工作流已发布为可调用工具')
      break
    case 'flowarchive':
      show('归档工作流？', '<p>归档后将不在当前工作流目录显示，可随时从「已归档」恢复。</p>', '归档', async () => {
        await api('flow_archive', { id: v })
        if (workflow === v) {
          workflow = ''
          history = null
        }
        render()
        toast('工作流已归档')
      })
      break
    case 'flowarchived':
      ManagementUI.workflowArchive()
      break
    case 'flowrestore':
      await api('flow_unarchive', { id: v })
      modal.close()
      workflow = v
      render()
      toast('工作流已恢复')
      break
    case 'flowdelete': {
      const target = data.workflows.find((x) => x.id === v)
      show('删除工作流？', '<p>将删除「' + esc(target?.name || v) + '」及其发布工具。运行记录保留，但此操作不可撤销。</p>', '删除工作流', async () => {
        await api('flow_delete', { id: v })
        if (workflow === v) {
          workflow = ''
          history = null
        }
        render()
        toast('工作流已删除')
      })
      break
    }
    case 'flowedit':
      openFlowCanvas()
      break
    case 'derive': {
      const source = (v && data.workflows.find((x) => x.id === v)) || current()
      if (!source) return toast('请先选择要派生的工作流')
      const name = (source.name || source.id) + ' 副本'
      try {
        // 契约定版：派生只走服务端 flow_derive（存储层原子创建新 ID 与独立版本链）；
        // 服务端报错时不得回退为客户端二次写入。
        const saved = await api('flow_derive', { sourceWorkflowId: source.id, name })
        const newId = saved?.id
        if (!newId) throw Error('服务端未返回副本 ID')
        history = null
        historyReqSeq++
        hits = null
        query = ''
        workflow = newId
        nodeId = ''
        await openFlowCanvas(newId)
        render()
        toast('已派生为「' + (saved.name || name) + '」')
      } catch (error) { toast('派生工作流失败：' + error.message) }
      break
    }
  }
}
modal.oncancel = (event) => {
  if (modal.classList.contains('settings-modal')) rememberSettingsOnClose()
  if (modal.querySelector('form[data-submitting] #restore-mode')) event.preventDefault()
}
modal.onclose = () => {
  activeMailbox = null
  modal.style.width = ''
  modal.classList.remove('settings-modal')
}
