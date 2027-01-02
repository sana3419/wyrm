// ── 会话检查器（右栏）─────────────────────────────────────────────────────
// 纯浏览器 JS，无构建。本文件在 app.js 之前加载，函数只在运行期被调用，
// 可安全引用 app.js 的全局（api/show/render/input/draft/id/esc/icon/btn/ib…）。
// 视觉规范：分组靠留白 + 细分隔线；统一图标尺寸/字体层级；普通操作悬停显示。
let panelScrollMemory = new Map() // sessionId::panel → 滚动位置（切页/切会话保持）
const panelViewMemory = new Map() // sessionId → { filePath, filePreview, fileItems }（文件页浏览位置）
let overviewSummary = null, overviewSummaryKey = '', overviewSummaryOwner = ''
let overviewSummaryState = 'idle', overviewSummaryError = ''
let terminalMax = false
const inspectorPanelKey = () => id + '::' + panelMode

let renderedPanelKey = ''
// 切页/重绘保持滚动位置：重绘前 capture，重绘后 restore。
// 捕获必须记在「当前 DOM 所属的页面」名下：inspector() 重绘时 panelMode 已经切到新页，
// 若用 inspectorPanelKey() 会把旧页滚动写进新页并覆盖其记忆。
// 预览面板的滚动由 PreviewWorkspace 按文件独立记忆，这里不采集也不覆盖文件页位置。
function capturePanelScroll() {
  if (mode !== 'chat') return
  if ($('#inspector .panel-content.preview-panel')) return
  const box = $('#inspector .panel-content') || $('#inspector .overview-scroll')
  if (box) panelScrollMemory.set(renderedPanelKey || inspectorPanelKey(), box.scrollTop)
}
function restorePanelScroll() {
  const key = inspectorPanelKey()
  renderedPanelKey = key
  if ($('#inspector .panel-content.preview-panel')) return
  const box = $('#inspector .panel-content') || $('#inspector .overview-scroll')
  const top = panelScrollMemory.get(key)
  if (box && top) box.scrollTop = top
}
// 文件页浏览位置随会话保存（panelMemory 同款语义）；scope 变化即失效。
// 文件视图归属按「环境+目录+权限模式」判定（不含会话 id）：同一工作区的不同会话
// 各自恢复自己的浏览位置；换环境/换目录则不复用。
function fileViewScope() {
  return JSON.stringify([envIdOf(s), s?.cwd, s && sessionConfig().mode === 'full'])
}
function stashFileView(owner) {
  if (!owner || owner === 'draft') return
  panelViewMemory.set(owner, { filePath, filePreview, fileItems, scope: fileViewScope() })
}
function restoreFileView(owner) {
  const view = panelViewMemory.get(owner)
  const usable = view && view.scope === fileViewScope()
  filePath = usable ? view.filePath : ''
  filePreview = usable ? view.filePreview : null
  fileItems = usable ? view.fileItems : null
}

// ── 导航行：常驻紧凑执行上下文 + 五页 + 收起按钮 ───────────────────────────
// 执行上下文条在所有页面都可见（状态 / 计划进度 / Agent / 耗时 / 停止），
// 运行状态只有这一份逻辑（insRunState），概览不再重复渲染「运行状态」分区。
function insRunState() {
  const busy = data.busy.includes(s.id)
  const pending = (data.pending || []).find((x) => x.session === s.id)
  const planAwaiting = s.planApproval?.state === 'awaiting'
  const hasPlan = !!(s.plan || []).length
  let state
  if (pending) state = { key: 'approval', label: '等待工具审批', glyph: 'shield-alert' }
  else if (planAwaiting) state = { key: 'plan', label: '等待计划批准', glyph: 'shield-alert' }
  else if (busy) state = { key: 'running', label: '运行中', glyph: 'loader-circle' }
  else if (s.failed) state = { key: 'failed', label: '上次运行失败', glyph: 'circle-alert' }
  else if (s.stopped) state = { key: 'cancelled', label: '上次运行已停止', glyph: 'circle-slash' }
  else if (!(s.messages || []).length && !hasPlan) state = { key: 'idle', label: '尚未开始', glyph: 'circle' }
  else state = { key: 'idle', label: '空闲', glyph: 'circle-check' }
  const dot = { running: 'connecting', approval: 'error', plan: 'error', failed: 'error', cancelled: 'idle', idle: 'idle' }[state.key] || 'idle'
  return { busy, pending, planAwaiting, state, dot }
}
// 计划进度：与 insPlanGroup 同源（s.plan / s.planApproval），只保留一行摘要。
function insExecPlanChip() {
  const plan = s.plan || []
  if (!plan.length) return null
  const done = plan.filter((p) => p.status === 'completed').length
  const failed = plan.some((p) => p.status === 'failed')
  const awaiting = s.planApproval?.state === 'awaiting'
  const current = plan.find((p) => p.status === 'in_progress' || p.status === 'retrying')
  if (!awaiting && !failed && done === plan.length)
    return { text: '计划 ' + plan.length + '/' + plan.length, title: '执行计划已完成（点击查看）', cls: 'done' }
  const live = insRunState().state.key === 'running'
  const index = plan.indexOf(current) + 1
  const text = awaiting ? '计划待批准'
    : current ? (live ? '第 ' : '上次：第 ') + index + '/' + plan.length + ' 步 · ' + current.title
    : done + '/' + plan.length + ' 步' + (failed ? ' · 有失败步骤' : '')
  return { text, title: text + '（点击查看执行计划）', cls: awaiting || failed ? 'warn' : live ? 'active' : '' }
}
function insAgentCounts() {
  const children = s.children || []
  const root = s.parent ? rootOf(s) : s.id
  const branches = data.sessions.filter((x) => x.parent && !x.deletedAt && !x.archivedAt && x.id !== s.id && rootOf(x) === root)
  return {
    total: children.length + branches.length,
    running: children.filter((c) => c.status === 'in_progress').length + branches.filter((x) => data.busy.includes(x.id)).length,
  }
}
// 计时只用后端真实开始时间（s.task.startedAt）：缺失时显示「耗时未知」，
// 不在前端凭空计数；运行中只按真实 startedAt 每秒刷新显示。
function insExecClock() {
  const busy = !!data?.busy?.includes(s?.id)
  if (s.task?.startedAt) return s.task
  return busy ? { unknown: true } : null
}
function insExecBar() {
  const { busy, pending, state, dot } = insRunState()
  const plan = insExecPlanChip()
  const agents = insAgentCounts()
  const clock = insExecClock()
  const dur = clock ? (clock.unknown ? '耗时未知' : insDuration(clock)) : ''
  const durTitle = clock?.unknown ? '后端未提供任务开始时间，无法计算耗时' : (clock ? '本次运行耗时（后端开始时间）' : '')
  const warn = ['approval', 'plan', 'failed'].includes(state.key)
  const label = state.key === 'approval' && pending?.name ? '等待审批 · ' + pending.name : state.label
  const title = state.key === 'approval'
    ? '等待工具审批：' + (pending?.name || '工具调用') + '。请在消息输入区选择“仅允许一次”或“拒绝”。'
    : state.key === 'plan' ? '等待计划批准：在「执行计划」区批准或拒绝。'
    : state.key === 'failed' ? '上次运行失败：点击定位错误消息。'
    : state.label + '（点击回到执行概览）'
  let html = '<div class="ins-exec ins-run-state ' + state.key + (warn ? ' warn' : '') + '" data-ins-exec>' +
    '<button type="button" class="ins-exec-main" data-ins-jump="' + (state.key === 'failed' ? 'error' : 'overview') +
    '" title="' + esc(title) + '" aria-label="' + esc(title) + '">' +
    '<span class="env-dot ' + dot + '" aria-hidden="true"></span><b class="ellipsis">' + esc(label) + '</b></button>'
  if (plan) html += '<button type="button" class="ins-exec-chip ins-exec-plan ' + plan.cls + '" data-ins-jump="plan" title="' +
    esc(plan.title) + '">' + icon('list-checks') + '<span class="ellipsis">' + esc(state.key === 'plan' ? '查看计划' : plan.text) + '</span></button>'
  if (agents.total) html += '<button type="button" class="ins-exec-chip ins-exec-agents' + (agents.running ? ' active' : '') +
    '" data-ins-jump="agent" title="' + (agents.running ? agents.running + ' 个 Agent 运行中' : '查看 Agent') + '">' +
    icon('bot') + '<span>' + (agents.running ? agents.running + ' 运行中' : agents.total + ' Agents') + '</span></button>'
  html += '<span class="grow"></span>' +
    (dur ? '<small class="ins-exec-dur' + (clock?.unknown ? ' unknown' : '') + '" data-ins-dur title="' + esc(durTitle) + '">' + esc(dur) + '</small>' : '') +
    (busy ? ib('stop', 'square', '停止当前运行', '', 'tiny ins-exec-stop') : '') +
    '</div>'
  syncExecTicker()
  return html
}
// 运行中且后端给出了 startedAt 时，每秒刷新耗时文本（只改文本节点，不重绘整栏）。
let execTicker = 0
function syncExecTicker() {
  const tick = !!data?.busy?.includes(s?.id) && !!s?.task?.startedAt
  if (tick && !execTicker) execTicker = setInterval(tickExecDuration, 1000)
  else if (!tick && execTicker) { clearInterval(execTicker); execTicker = 0 }
}
function tickExecDuration() {
  if (!data?.busy?.includes(s?.id) || !s?.task?.startedAt) { clearInterval(execTicker); execTicker = 0; return }
  const el = document.querySelector('#inspector [data-ins-dur]')
  if (!el) return
  el.textContent = insDuration(s.task)
}
// 变更计数：只在摘要已加载且范围已知时显示；未知不写 0，并注明范围（本次运行 / 工作区未提交）。
function insChangesBadge() {
  if (overviewSummaryOwner !== id || overviewSummaryState !== 'ready' || !overviewSummary) return null
  if (overviewSummaryKey !== insChangesSummaryKey()) return null
  const count = overviewSummary.files || 0
  if (!count) return null
  const scope = overviewSummary.scope === 'session' ? 'Worktree 成果（相对会话起点）' : '工作区未提交（含非本次运行改动）'
  return { count, title: scope + '：' + count + ' 个文件' }
}
// 标签上的计数徽标：变更（摘要已加载时）与产物（同源 overviewArtifacts）。
function updateNavBadges() {
  const root = $('#inspector')
  if (!root) return
  const set = (key, count, title = '') => {
    const tab = root.querySelector('.inspector-tab[data-v="' + key + '"]')
    if (!tab) return
    let badge = tab.querySelector('.ins-tab-count')
    if (!count) { badge?.remove(); tab.removeAttribute('title'); return }
    if (!badge) { badge = document.createElement('span'); badge.className = 'ins-tab-count'; tab.appendChild(badge) }
    badge.textContent = count > 99 ? '99+' : String(count)
    if (title) { badge.title = title; tab.title = title }
  }
  const changes = insChangesBadge()
  set('changes', changes?.count || 0, changes?.title || '')
  set('artifacts', overviewArtifacts().length)
}
function inspectorNav() {
  const tabs = [['overview', '执行'], ['files', '文件'], ['changes', '变更'], ['artifacts', '产物'], ['terminal', '终端']]
  const changes = insChangesBadge()
  const counts = { changes: changes?.count || 0, artifacts: overviewArtifacts().length }
  const titles = { changes: changes?.title || '' }
  return '<div class="ins-top">' + insExecBar() +
    '<nav class="inspector-nav" role="tablist" aria-label="会话检查器">' +
    tabs.map(([key, title]) =>
      '<button type="button" role="tab" aria-selected="' + (panelMode === key) + '" class="inspector-tab' +
      (panelMode === key ? ' active' : '') + '" data-a="panel" data-v="' + key + '"' +
      (titles[key] ? ' title="' + esc(titles[key]) + '"' : '') + '>' + title +
      (counts[key] ? '<span class="ins-tab-count"' + (titles[key] ? ' title="' + esc(titles[key]) + '"' : '') + '>' + (counts[key] > 99 ? '99+' : counts[key]) + '</span>' : '') + '</button>').join('') +
    ib('right', 'panel-right', '收起检查器', '', 'inspector-collapse') +
    '</nav></div>'
}

// ── 概览（执行）────────────────────────────────────────────────────────────
// 分区按开发者关注优先级：分支任务（仅分支）→ 执行计划 → Agent → 变更 → 产物 → 环境与权限。
// 运行状态由常驻执行条承载；空分区直接隐藏，不再用说明段落占位。
function overviewPanel() {
  return insBranchTaskGroup() + insPlanGroup() + insAgentGroup() + insChangesGroup() +
    insArtifactGroup() + insEnvironmentGroup()
}

// 分支会话的暂存/运行任务（branch_task_*）：此前只有 API 没有入口。
function insBranchTaskGroup() {
  const task = s.task
  if (!s.parent || !task?.task) return ''
  const busy = data.busy.includes(s.id)
  const status = busy ? 'running' : (task.status || 'created')
  const names = { created: '待启动', running: '运行中', completed: '已完成', failed: '失败', cancelled: '已停止', interrupted: '已中断' }
  const started = task.startedAt ? '<span>' + esc(insDuration({ ...task, status })) + '</span>' : ''
  const actions = busy ? '' :
    '<button type="button" class="btn outline tiny" data-ins-branch-task="run" data-v="' + esc(s.id) + '" title="开始执行分支任务">' + icon('play') + '开始</button>' +
    '<button type="button" class="btn outline tiny" data-ins-branch-task="clear" data-v="' + esc(s.id) + '" title="清除暂存任务">' + icon('x') + '清除</button>'
  return insGroup('分支任务', 'list-checks',
    '<p class="ins-branch-task">' + esc(task.task) + '</p>' +
    '<p class="ins-meta"><span>状态：' + esc(names[status] || status) + '</span><span class="grow"></span>' + started + '</p>',
    actions, 'branchtask')
}

function insGroup(title, glyph, body, actions = '', section = '') {
  return '<section class="ins-group"' + (section ? ' data-ins-section="' + section + '"' : '') + '><header class="ins-head">' + icon(glyph) +
    '<h3>' + esc(title) + '</h3><span class="grow"></span>' + actions + '</header>' + body + '</section>'
}

function insPermissionState() {
  const effective = sessionConfig()
  const envId = draft ? draftEnvId() : envIdOf(s)
  // 完全访问越过工作区边界（Host 权限）；其余模式约束在工作区内。
  const scope = effective.mode === 'full'
    ? 'Host · ' + envName(envId)
    : '工作区 · ' + envName(envId)
  return { effective, scope }
}
const permissionGlyph = (mode) => ({ ask: 'shield-check', read: 'eye', plan: 'list-checks', full: 'shield-off' }[mode] || 'shield-check')
function insPermissionPicker(effective, scope) {
  // 固定解释移入悬停提示：行内只保留模式名，范围（工作区/Host · 环境）也并入提示。
  const desc = permissionDescriptions[effective.mode] || ''
  return btn('permissionpick', esc(permissionNames[effective.mode] || '询问') + icon('chevron-down'),
    'permission-picker' + (effective.mode === 'full' ? ' full-access' : ''), '',
    desc + '（范围：' + scope + '；点击切换）')
}
// 草稿态（尚无运行记录）单独展示权限；会话概览中权限并入运行状态分区。
function insPermissionGroup() {
  const { effective, scope } = insPermissionState()
  return '<section class="ins-group ins-permission"><header class="ins-head">' +
    icon(permissionGlyph(effective.mode)) +
    '<h3>权限</h3><span class="grow"></span>' + insPermissionPicker(effective, scope) +
    '</header></section>'
}

// 环境与权限：正常时收敛为一行上下文（环境 + 状态 + 权限），连接器收进可展开详情；
// 环境断开 / MCP 失败等异常提升为通知条并默认展开详情。普通「未配置」不抢注意力。
const mcpStateNames = { registered: '已注册', available: '可用', failed: '失败', connecting: '连接中' }
function insEnvironmentGroup() {
  const envId = envIdOf(s)
  const env = envOf(envId)
  const state = envStateOf(envId)
  const busyConn = envBusy(envId)
  const permission = insPermissionState()
  const envRow = '<div class="ins-row ins-connector ins-ctx-row">' + icon(envIcon(env?.type || (envId === 'local' ? 'local' : undefined))) +
    '<span class="grow ellipsis" title="' + esc(envName(envId)) + '">' + esc(envName(envId)) + '</span>' +
    '<span class="ins-env-status">' +
    '<small>' + esc(envConnectionNames[state] || state) + '</small>' +
    envDot(envId) + '</span>' +
    insPermissionPicker(permission.effective, permission.scope) + '</div>'
  const loaded = !!(data.catalog || data.search)
  let connectors, mcpFailed = [], connectorSummary = ''
  if (!loaded) {
    connectors = '<p class="ins-empty">' + icon('loader-circle') + '正在读取连接器…</p>'
  } else {
    const servers = (data.catalog?.mcp || []).filter((x) => x.enabled !== false)
    const search = data.search?.search, fetch = data.search?.fetch
    const providerName = (kind, cfg) =>
      (data.search?.[kind + 'Providers'] || []).find((p) => p.id === cfg?.provider)?.name || cfg?.provider || ''
    const keyReady = (kind, cfg) => {
      const spec = (data.search?.[kind + 'Providers'] || []).find((p) => p.id === cfg?.provider)
      return !spec?.key || !!data.search?.keys?.[cfg.provider]
    }
    const builtin = (title, glyph, kind, cfg) => {
      const ready = cfg && keyReady(kind, cfg)
      const detail = ready ? providerName(kind, cfg) : cfg ? '待配置密钥' : '未配置'
      return '<div class="ins-row ins-connector">' + icon(glyph) +
        '<span class="grow ellipsis">' + esc(title) + '</span>' +
        '<small class="ellipsis">' + esc(detail) + '</small>' +
        '<b class="env-dot ' + (ready ? 'connected' : 'idle') + '" title="' + (ready ? '已配置' : '待配置') + '"></b>' +
        '</div>'
    }
    const mcpRows = servers.map((item) => {
      const mcpState = item.status || 'registered'
      if (mcpState === 'failed') mcpFailed.push(item.name)
      const mcpDot = mcpState === 'available' ? 'connected' : mcpState === 'failed' ? 'error' : mcpState === 'connecting' ? 'connecting' : 'idle'
      return '<div class="ins-row ins-connector">' + icon('plug-zap') +
        '<span class="grow ellipsis" title="' + esc(item.name) + '">' + esc(item.name) + '</span>' +
        '<small>' + esc(mcpStateNames[mcpState] || mcpState) + '</small>' +
        '<b class="env-dot ' + mcpDot + '" title="' + esc(mcpStateNames[mcpState] || mcpState) + '"></b>' +
        ib('mcpquicktest', 'rotate-cw', '重连并测试', item.name, 'tiny ins-hover') +
        ib('mcpdetail', 'arrow-up-right', '查看详情', item.name, 'tiny ins-hover') +
        '</div>'
    }).join('')
    connectorSummary = (servers.length ? 'MCP ' + servers.length + ' · ' : '') + '内置工具'
    connectors = '<details class="ins-ctx-details"' + (mcpFailed.length ? ' open' : '') + '>' +
      '<summary class="ins-row ins-line ins-ctx-summary">' + icon('plug-zap') +
      '<span class="grow ellipsis">连接器</span><small>' + esc(connectorSummary) + '</small>' + icon('chevron-right', 'arrow') + '</summary>' +
      '<div class="ins-ctx-body">' +
      (servers.length ? '<p class="ins-subhead">MCP 服务器</p>' + mcpRows : '') +
      '<p class="ins-subhead">内置工具</p>' +
      builtin('联网搜索', 'globe', 'search', search) +
      builtin('网页抓取', 'link-2', 'fetch', fetch) +
      '</div></details>'
  }
  const envNotice = (envId === 'local' || state === 'connected' ? '' :
    '<div class="ins-notice warn">' +
    icon(busyConn ? 'loader-circle' : 'wifi-off') +
    '<div class="grow"><b>' + esc(env?.name || '已移除的环境') + '</b>' +
    '<p>' + esc(envConnectionNames[state] || state) + (env?.error ? ' · ' + esc(env.error) : '') + '</p></div>' +
    (env && !busyConn ? ib('envreconnect', 'rotate-cw', '重连该环境', envId, 'tiny') : '') +
    '</div>') +
    (mcpFailed.length ? '<div class="ins-notice warn ins-ctx-alert">' + icon('plug-zap') +
      '<div class="grow"><b>' + mcpFailed.length + ' 个 MCP 连接失败</b><p>' + esc(mcpFailed.join('、')) + '</p></div></div>' : '')
  return insGroup('环境与权限', 'server', envRow + envNotice + connectors, ib('envmanage', 'settings-2', '管理环境', '', 'tiny'), 'context')
}

// 已完成计划默认折叠，用户手动展开的选择按会话+计划版本记忆。
const planFoldMemory = new Map()
document.addEventListener('toggle', (e) => {
  const el = e.target
  if (el?.classList?.contains?.('ins-plan-details') && el.dataset.planKey)
    planFoldMemory.set(el.dataset.planKey, el.open)
}, true)

function insPlanSteps(plan, currentId = '') {
  const live = insRunState().state.key === 'running'
  return plan.map((p, i) => {
    const historical = !live && (p.status === 'in_progress' || p.status === 'retrying')
    const html = btn('step', icon(historical ? 'history' : symbol[p.status]) + '<span class="grow ellipsis">' + esc(p.title) + '</span>', 'step ' + (historical ? 'historical' : p.status) + (p.id === currentId ? ' ins-step-current' : ''), i,
      (historical ? '上次记录：' : '') + label[p.status] + ' · 点击切换状态')
    return p.id === currentId ? html.replace(' data-v=', ' data-ins-step-current="1" data-v=') : html
  }).join('')
}

function insPlanEditor(draft) {
  const rows = draft.steps.map((step, index) => '<div class="plan-edit-row" data-plan-index="' + index + '">' +
    '<span class="plan-step-index" aria-hidden="true">' + (index + 1) + '</span>' +
    '<input data-plan-title aria-label="步骤 ' + (index + 1) + '" placeholder="填写步骤，可粘贴多行" value="' + esc(step.title || '') + '">' +
    '<div class="plan-step-actions">' +
    '<button type="button" data-plan-action="up" title="上移">' + icon('chevron-up') + '</button>' +
    '<button type="button" data-plan-action="down" title="下移">' + icon('chevron-down') + '</button>' +
    '<button type="button" data-plan-action="remove" title="移除步骤">' + icon('x') + '</button></div></div>').join('')
  return insGroup('执行计划', 'list-checks',
    '<div id="plan-inline-editor"><div class="plan-edit-rows">' + rows + '</div>' +
    '<div class="row plan-inline-actions"><button type="button" class="outline tiny" data-plan-action="add">' + icon('plus') + '添加步骤</button>' +
    '<span class="grow"></span>' + btn('plancancelinline', '取消', 'outline tiny') + btn('plansaveinline', '保存计划', 'primary tiny') + '</div>' +
    '<p class="ins-note">直接在这里编辑；Enter 新增下一步。</p></div>', '', 'plan')
}

function bindInlinePlanEditor() {
  const root = document.getElementById('plan-inline-editor')
  if (!root || typeof planEditDraft === 'undefined' || !planEditDraft) return
  const draft = planEditDraft
  const focusRow = (index) => requestAnimationFrame(() => root.querySelector('[data-plan-index="' + index + '"] input')?.focus())
  root.oninput = (event) => {
    const input = event.target.closest('[data-plan-title]')
    if (!input) return
    const row = input.closest('[data-plan-index]')
    draft.steps[Number(row.dataset.planIndex)].title = input.value
  }
  root.onclick = (event) => {
    const button = event.target.closest('[data-plan-action]')
    if (!button) return
    event.preventDefault()
    event.stopPropagation()
    const action = button.dataset.planAction
    if (action === 'add') {
      if (draft.steps.length >= 60) return toast('计划最多 60 步')
      draft.steps.push({ id: crypto.randomUUID(), title: '', status: 'pending' })
      inspector()
      focusRow(draft.steps.length - 1)
      return
    }
    const row = button.closest('[data-plan-index]')
    const index = Number(row.dataset.planIndex)
    if (action === 'up' && index > 0) [draft.steps[index - 1], draft.steps[index]] = [draft.steps[index], draft.steps[index - 1]]
    else if (action === 'down' && index < draft.steps.length - 1) [draft.steps[index + 1], draft.steps[index]] = [draft.steps[index], draft.steps[index + 1]]
    else if (action === 'remove') {
      draft.steps.splice(index, 1)
      if (!draft.steps.length) draft.steps.push({ id: crypto.randomUUID(), title: '', status: 'pending' })
    } else return
    inspector()
    focusRow(Math.max(0, index - (action === 'remove' ? 1 : 0)))
  }
  root.onkeydown = (event) => {
    if (event.key !== 'Enter' || event.isComposing || !event.target.matches('[data-plan-title]')) return
    event.preventDefault()
    const row = event.target.closest('[data-plan-index]')
    const index = Number(row.dataset.planIndex)
    if (draft.steps.length >= 60) return toast('计划最多 60 步')
    draft.steps.splice(index + 1, 0, { id: crypto.randomUUID(), title: '', status: 'pending' })
    inspector()
    focusRow(index + 1)
  }
  root.onpaste = (event) => {
    if (!event.target.matches('[data-plan-title]')) return
    const lines = event.clipboardData.getData('text').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    if (lines.length < 2) return
    event.preventDefault()
    const row = event.target.closest('[data-plan-index]')
    const index = Number(row.dataset.planIndex)
    event.target.value = lines.shift()
    draft.steps[index].title = event.target.value
    if (draft.steps.length + lines.length > 60) return toast('计划最多 60 步')
    draft.steps.splice(index + 1, 0, ...lines.map((title) => ({ id: crypto.randomUUID(), title, status: 'pending' })))
    inspector()
    focusRow(index + lines.length)
  }
}

function insPlanGroup() {
  if (typeof planEditDraft !== 'undefined' && planEditDraft?.sessionId === id) return insPlanEditor(planEditDraft)
  const plan = s.plan || []
  const done = plan.filter((p) => p.status === 'completed').length
  const currentStep = plan.find((p) => p.status === 'in_progress' || p.status === 'retrying')
  const awaiting = s.planApproval?.state === 'awaiting'
  const approval = awaiting
    ? '<div class="approval ins-approval"><b>计划待批准</b>' +
      (s.planApproval.request ? '<p class="ins-approval-req" title="' + esc(s.planApproval.request) + '">' + icon('message-square') + '<span>' + esc(s.planApproval.request) + '</span></p>' : '') +
      '<p>目标目录：<span class="ins-approval-cwd" title="' + esc(s.planApproval.cwd || s.cwd) + '">' + esc(s.planApproval.cwd || s.cwd) + '</span></p>' +
      '<p>批准后按当前权限执行 ' + plan.length + ' 个步骤；单个工具调用仍需在消息输入区确认。</p><div class="row">' +
      btn('rejectplan', '拒绝', 'outline tiny', s.planApproval.approvalId) +
      btn('approveplan', '批准并执行', 'primary tiny', s.planApproval.approvalId) +
      '</div></div>'
    : ''
  if (!plan.length)
    return insGroup('执行计划', 'list-checks',
      approval + '<p class="ins-empty">' + icon('list-checks') + '暂无计划' + btn('plan', icon('plus') + '创建', 'ins-link') + '</p>', '', 'plan')
  const edit = ib('plan', 'pencil', '编辑计划')
  const failed = plan.some((p) => p.status === 'failed')
  const complete = !awaiting && !failed && done === plan.length
  if (complete) {
    const planKey = id + '::' + (s.planRevision || '') + '::' + plan.length
    const open = planFoldMemory.get(planKey) === true
    return insGroup('执行计划', 'list-checks',
      '<details class="ins-plan-details" data-plan-key="' + esc(planKey) + '"' + (open ? ' open' : '') + '>' +
      '<summary class="ins-row ins-line">' + icon('circle-check') +
      '<span class="grow ellipsis">已完成 · ' + plan.length + ' 项</span>' + icon('chevron-right', 'arrow') +
      '</summary><div class="ins-plan-body">' + insPlanSteps(plan) + '</div></details>', edit, 'plan')
  }
  const run = insRunState().state.key
  const live = run === 'running'
  const status = awaiting ? '待批准' : failed ? '有失败步骤' : run === 'approval' ? '等待工具审批'
    : !live && (currentStep || done) ? '未在执行' : currentStep ? '执行中' : done ? '进行中' : '未开始'
  const stepLabel = live ? '当前步骤' : '上次步骤'
  const locate = currentStep
    ? '<button type="button" class="btn ins-link ins-plan-locate" data-ins-plan-locate title="滚动到' + stepLabel + '" aria-label="回到' + stepLabel + '">' + icon('locate-fixed') + stepLabel + '</button>'
    : ''
  if (currentStep) schedulePlanLocate(currentStep)
  return insGroup('执行计划', 'list-checks',
    approval +
    '<div class="ins-meta" data-plan-run="' + run + '"><span>' + done + ' / ' + plan.length + ' 已完成</span><span class="grow"></span><span>' + esc(status) + '</span></div>' +
    '<div class="track ins-track" role="progressbar" aria-valuemin="0" aria-valuemax="' + plan.length + '" aria-valuenow="' + done + '"><span style="width:' + (done / plan.length) * 100 + '%"></span></div>' +
    (currentStep ? (live ? '<p class="ins-current">' + icon('loader-circle') : '<p class="ins-meta">上次步骤：') + '<span class="ellipsis">' + esc(currentStep.title) + '</span></p>' : '') +
    insPlanSteps(plan, currentStep?.id), locate + edit, 'plan')
}

// ── 长计划定位：默认定位到当前步骤；用户手动滚动后停止自动跟随，可点「当前步骤」回去 ──
const planFollowMemory = new Map() // sessionId::planRevision::stepId → false（用户手动滚动后）
let planLocatedKey = ''
function currentPlanStep() {
  return (s?.plan || []).find((p) => p.status === 'in_progress' || p.status === 'retrying') || null
}
// 跟随开关按「会话+计划版本」记忆（用户手动滚动后整个计划视图都不再自动滚动）；
// 定位去重按步骤记忆（每推进到新步骤定位一次）。
function planFollowKey() {
  return id + '::' + (s.planRevision || '')
}
function scrollToPlanStep(stepEl, box, center = true) {
  if (!stepEl || !box) return
  const top = stepEl.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
  box.scrollTop = Math.max(0, center ? top - Math.max(0, (box.clientHeight - stepEl.offsetHeight) / 2) : top)
  panelScrollMemory.set(id + '::overview', box.scrollTop)
}
function schedulePlanLocate(step) {
  // 旧计划版本的跟随状态清理掉，避免 Map 增长。
  const follow = planFollowKey()
  for (const key of [...planFollowMemory.keys()]) if (key.startsWith(id + '::') && key !== follow) planFollowMemory.delete(key)
  requestAnimationFrame(() => {
    if (draft || mode !== 'chat' || panelMode !== 'overview') return
    const live = currentPlanStep()
    if (!live || live.id !== step.id) return
    const key = planFollowKey()
    const located = key + '::' + live.id
    if (!key || planFollowMemory.get(key) === false || planLocatedKey === located) return
    const box = $('#inspector .overview-scroll')
    const el = box?.querySelector('[data-ins-step-current="1"]')
    if (!box || !el) return
    planLocatedKey = located
    scrollToPlanStep(el, box, true)
  })
}
function markPlanManualScroll() {
  const key = planFollowKey()
  if (key) planFollowMemory.set(key, false)
}
function locateCurrentPlanStep({ focus = true } = {}) {
  const live = currentPlanStep()
  const box = $('#inspector .overview-scroll')
  const el = box?.querySelector('[data-ins-step-current="1"]')
  if (!live || !box || !el) return
  const key = planFollowKey()
  planFollowMemory.delete(key)
  planLocatedKey = key + '::' + live.id
  scrollToPlanStep(el, box, true)
  if (focus) el.focus({ preventScroll: true })
}

// 运行时长：优先 startedAt/finishedAt；老记录无时间戳则不显示。
function insDuration(item) {
  const start = item.startedAt || item.createdAt
  if (!start) return ''
  const end = item.status === 'in_progress' || item.status === 'running' ? Date.now() : (item.finishedAt || item.updatedAt || Date.now())
  const sec = Math.max(0, Math.round((end - start) / 1000))
  if (sec < 60) return sec + ' 秒'
  if (sec < 3600) return Math.floor(sec / 60) + ' 分' + (sec % 60 ? ' ' + (sec % 60) + ' 秒' : '')
  return Math.floor(sec / 3600) + ' 小时 ' + Math.floor((sec % 3600) / 60) + ' 分'
}
const branchStatusNames = { running: '运行中', queued: '排队中', waiting_approval: '待审批', failed: '失败', cancelled: '已停止', interrupted: '已中断', completed: '已完成', created: '待启动' }

function insAgentGroup() {
  const children = s.children || []
  // 主会话看自己委派的分支；分支会话看同根的兄弟分支（不含自己）。
  const root = s.parent ? rootOf(s) : s.id
  const branches = data.sessions.filter((x) => x.parent && !x.deletedAt && !x.archivedAt && x.id !== s.id && rootOf(x) === root)
  const running = children.filter((c) => c.status === 'in_progress').length + branches.filter((x) => data.busy.includes(x.id)).length
  // 空态收敛：没有 Agent 时整组隐藏（委派入口仍在输入区）；不再留一个只有标题的空分区。
  if (!children.length && !branches.length) return ''
  const head = (running ? '<span class="ins-count">' + running + ' 运行中</span>' : '') +
    (s.parent ? '' : ib('review', 'plus', '启动子代理'))
  const branchRows = branches.map((x) => {
    const status = data.busy.includes(x.id) ? 'running' : (x.task?.status && x.task.status !== 'running' ? x.task.status : x.failed ? 'failed' : x.stopped ? 'cancelled' : (x.messages?.length ? (x.parent ? 'created' : 'completed') : 'created'))
    const dur = insDuration(x)
    const meta = [branchStatusNames[status], envName(envIdOf(x)), x.worktree ? 'Worktree · ' + x.worktree.branch : '共享目录', dur].filter(Boolean).join(' · ')
    return '<div class="ins-row ins-agent">' +
      btn('switch', icon('git-branch') + '<span class="grow ellipsis">' + esc(x.title) + '</span>' +
        '<small>' + esc(meta) + '</small>', 'ins-agent-main ' + status, x.id, '打开分支会话：' + x.title) +
      (x.worktree ? ib('branchoutcome', 'package', '查看/整合成果', x.id, 'tiny ins-hover') : '') +
      (data.busy.includes(x.id) ? ib('stopbranch', 'square', '停止分支任务', x.id, 'tiny ins-hover') : '') +
      '</div>'
  }).join('')
  return insGroup('Agent', 'bot',
    (branches.length ? '<p class="ins-subhead">持久分支 · 点击进详情</p>' + branchRows : '') +
    (children.length ? '<p class="ins-subhead">临时子代理</p>' + childTree() : ''),
    head, 'agent')
}

// 概览产物：与产物页同源的 key，摘要行点击直达产物页对应详情。
function overviewArtifacts() {
  const items = [], seen = new Set()
  const runId = s.lastRun?.id || ''
  const add = (a, rid, nid) => {
    if (!a) return
    const key = a.key || [s.id, rid || '', nid || '', a.id || ''].join(':')
    if (seen.has(key)) return
    seen.add(key)
    items.push({ a, key })
  }
  for (const m of s.messages || []) if (m.artifact) {
    const rid = m.runId || m.artifact.meta?.runId || ''
    const node = rid && rid === runId ? (s.lastRun?.nodes || []).find((n) => n.artifact?.id === m.artifact.id) : null
    add(m.artifact, rid, m.nodeId || node?.id || '')
  }
  for (const n of s.lastRun?.nodes || []) if (n.artifact) add(n.artifact, runId, n.id)
  return items
}
function insArtifactGroup() {
  const arts = overviewArtifacts()
  if (!arts.length) return ''
  const recent = arts.slice(-3).reverse()
  return insGroup('产物', 'file-text',
    recent.map(({ a, key }) => {
      const name = a.meta?.name || a.type || artifactName(a)
      return btn('artifactopen', icon('file-text') +
        '<span class="grow ellipsis" title="' + esc(name) + '">' + esc(name) + '</span>' +
        '<small>' + esc(artifactMime(a).split('/').pop()) + '</small>', 'ins-row ins-line', key, '在产物页查看该产物')
    }).join('') +
    (arts.length > 3 ? btn('artifacts', '查看全部 ' + arts.length + ' 个产物' + icon('chevron-right'), 'ins-link') : ''),
    ib('artifacts', 'arrow-up-right', '打开产物页'), 'artifacts')
}

// ── 变更摘要：按范围（Worktree 成果 / 工作区）深链到变更页及具体文件 ────────
function insChangesSummaryKey() {
  return workspaceKey(envIdOf(s), s.cwd) + '::' + (s.worktree?.baseCommit || '')
}
function insChangesGroup() {
  if (!envReady(envIdOf(s))) {
    overviewSummary = null; overviewSummaryState = 'offline'
    overviewSummaryKey = ''; overviewSummaryOwner = ''
    return '<div class="ins-changes-slot"></div>'
  }
  const key = insChangesSummaryKey()
  if (overviewSummaryKey !== key || overviewSummaryOwner !== id) {
    overviewSummaryKey = key; overviewSummaryOwner = id; overviewSummary = null
    overviewSummaryState = 'loading'; overviewSummaryError = ''
    void loadOverviewSummary(key)
  }
  const head = '<header class="ins-head">' + icon('git-compare-arrows') + '<h3>变更摘要</h3><span class="grow"></span></header>'
  if (overviewSummaryState === 'loading' || overviewSummaryState === 'idle')
    return '<div class="ins-changes-slot"><section class="ins-group" data-ins-section="changes">' + head +
      '<p class="ins-empty">' + icon('loader-circle') + '正在读取变更摘要…</p></section></div>'
  if (overviewSummaryState === 'error')
    return '<div class="ins-changes-slot"><section class="ins-group" data-ins-section="changes">' + head +
      '<div class="ins-notice warn">' + icon('circle-alert') + '<div class="grow"><b>无法读取变更摘要</b><p>' +
      esc(overviewSummaryError || '读取失败') + '</p></div>' + ib('overviewretry', 'rotate-cw', '重新读取变更摘要', '', 'tiny') + '</div>' +
      btn('changes', '打开变更页' + icon('chevron-right'), 'ins-link', '', '查看变更详情') + '</section></div>'
  const sum = overviewSummary
  if (!sum) return '<div class="ins-changes-slot"></div>'
  // 空态收敛：没有文件变更（含非 Git 仓库）时不占分区，变更页仍可从标签进入。
  if (!sum.files) return '<div class="ins-changes-slot"></div>'
  const scope = sum.scope || 'uncommitted'
  const deep = (file) => JSON.stringify(file ? { scope, file } : { scope })
  const label = sum.branch || project(s.cwd).name
  const top = sum.top || []
  const rows = top.map((item) => {
    const parts = String(item.path || '').split('/')
    const name = parts.pop() || item.path
    const dir = parts.join('/')
    return btn('changedeep', icon(fileIcon(name)) +
      '<span class="grow ellipsis" title="' + esc(item.path) + '">' + esc(name) + '</span>' +
      (dir ? '<small class="ellipsis" title="' + esc(dir) + '">' + esc(dir) + '</small>' : ''),
      'ins-row ins-line', deep(item.path), '在变更页查看该文件')
  }).join('')
  // 范围写清：工作区未提交包含非本次运行改动，不能全部归给 Agent。
  const scopeNote = scope === 'session' ? 'Worktree 成果 · 相对会话起点' : '工作区未提交 · 含非本次改动'
  return '<section class="ins-group ins-changes-slot" data-ins-section="changes">' + head +
    btn('changedeep', icon('git-branch') + '<span class="grow ellipsis" title="' + esc(label) + '">' + esc(label) + '</span>' +
      (sum.added ? '<em class="ins-plus">+' + sum.added + '</em>' : '') +
      (sum.removed ? '<em class="ins-minus">−' + sum.removed + '</em>' : '') +
      '<small>' + sum.files + ' 文件</small>', 'ins-row ins-line', deep(''), '查看变更详情') +
    (rows ? '<p class="ins-subhead">' + esc(scopeNote) + ' · 最近变更</p>' + rows : '') +
    (sum.files > top.length
      ? btn('changedeep', '查看全部 ' + sum.files + ' 个变更文件' + icon('chevron-right'), 'ins-link', deep(''), '打开变更页')
      : '') +
    '</section>'
}

async function loadOverviewSummary(key) {
  const owner = id
  // 环境未连接时不自动拉起连接（离线仍可看历史）；摘要留空即隐藏。
  try {
    let sum
    if (s.worktree?.path === s.cwd && s.worktree?.baseCommit) {
      const r = await api('branch_diff', { id: owner, sessionId: owner })
      const files = r.files || []
      sum = {
        files: files.length, added: r.added || 0, removed: r.removed || 0, branch: r.gitBranch, scope: 'session',
        top: files.slice(0, 3).map((f) => ({ path: typeof f === 'string' ? f : f.path })),
      }
    } else {
      const r = await api('git_changes', { id: owner, scope: 'uncommitted', listOnly: true })
      const items = r.items || []
      sum = {
        files: r.total || items.length, added: 0, removed: 0, branch: gitInfo.current, scope: 'uncommitted',
        top: items.slice(0, 3).map((x) => ({ path: x.path, status: x.status })),
      }
    }
    if (owner !== id || overviewSummaryKey !== key || overviewSummaryOwner !== owner) return
    overviewSummary = sum
    overviewSummaryState = 'ready'
    overviewSummaryError = ''
  } catch (e) {
    if (owner !== id || overviewSummaryKey !== key || overviewSummaryOwner !== owner) return
    overviewSummary = null
    // 非 Git 仓库属于正常状态：隐藏变更摘要，不当作读取错误展示。
    if (/不在 Git 仓库/.test(e?.message || '')) {
      overviewSummaryState = 'ready'
      overviewSummaryError = ''
    } else {
      overviewSummaryState = 'error'
      overviewSummaryError = e?.message || '读取失败'
    }
  }
  refreshChangesSlot()
}
function refreshChangesSlot() {
  const box = $('#inspector .ins-changes-slot')
  if (box) { box.outerHTML = insChangesGroup(); localIcons($('#inspector')); updateNavBadges() }
  else if (mode === 'chat' && !draft && panelMode === 'overview') inspector()
}
function retryOverviewSummary() {
  const key = insChangesSummaryKey()
  overviewSummary = null
  overviewSummaryState = 'loading'
  overviewSummaryError = ''
  overviewSummaryKey = key
  overviewSummaryOwner = id
  refreshChangesSlot()
  void loadOverviewSummary(key)
}

// 深链：概览 → 变更页指定范围/文件（需 app.js 动作 changedeep）。
function openInspectorChange(scope, file) {
  if (draft || !s) return
  capturePanelScroll()
  if (panelMode === 'files') stashFileView(id)
  const base = s.worktree?.path === s.cwd && s.worktree.baseCommit
  changeSelections.set(id, {
    cwd: s.cwd, env: s.environmentId || 'local', base,
    scope: scope === 'session' && base ? 'session' : 'uncommitted',
    commit: '', offset: 0, open: new Set(file ? [file] : []), focusFile: file || '',
  })
  panelMemory.set(id, 'changes')
  panelMode = 'changes'
  if (terminalMax) { terminalMax = false; applyTerminalMax() }
  panelScrollMemory.delete(id + '::changes')
  inspector()
}

// 深链：概览 → 产物页指定产物（需 app.js 动作 artifactopen）。
let inspectorArtifactFocus = ''
function openInspectorArtifact(key) {
  if (draft || !s) return
  capturePanelScroll()
  if (panelMode === 'files') stashFileView(id)
  inspectorArtifactFocus = key || ''
  panelMemory.set(id, 'artifacts')
  panelMode = 'artifacts'
  if (terminalMax) { terminalMax = false; applyTerminalMax() }
  panelScrollMemory.delete(id + '::artifacts')
  inspector()
}

// ── 文件页：面包屑路径栏 + 类型图标 + 悬停操作 ────────────────────────────
function fileIcon(name) {
  const ext = fileType(name)
  if (/^(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/.test(ext)) return 'file-image'
  if (/^(json|jsonc|ya?ml|toml|ini|cfg|conf)$/.test(ext)) return 'file-json-2'
  if (/^(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|hpp|css|scss|html|vue|svelte|sh|bash|sql|rb|php)$/.test(ext)) return 'file-code-2'
  if (/^(zip|tar|gz|bz2|xz|7z|rar)$/.test(ext)) return 'file-archive'
  if (/^(md|markdown|txt|log|csv|pdf|docx?)$/.test(ext)) return 'file-text'
  return 'file'
}
function fileCrumbs(dir) {
  const raw = String(dir || '')
  if (raw.startsWith('/')) {
    // 完全访问模式可浏览工作区外的绝对路径：整条作为一个不可点的根显示。
    return '<div class="file-crumbs ellipsis"><span class="ins-crumb active ellipsis" title="' + esc(raw) + '">' +
      icon('folder') + esc(raw) + '</span></div>'
  }
  const parts = raw.split('/').filter(Boolean)
  let acc = ''
  return '<div class="file-crumbs ellipsis">' +
    btn('filecrumb', icon('folder') + '根目录', 'ins-crumb' + (parts.length ? '' : ' active'), '', '返回会话目录') +
    parts.map((p, i) => {
      acc = acc ? acc + '/' + p : p
      return '<i>/</i>' + btn('filecrumb', esc(p), 'ins-crumb' + (i === parts.length - 1 ? ' active' : ''), acc)
    }).join('') + '</div>'
}
function fileRows(items, nextCursor) {
  return (
    '<div class="file-list">' +
    '<div class="file-pathbar">' + fileCrumbs(fileItems.directory || filePath) +
    ib('uploadfile', 'upload', '上传到当前目录', '', 'tiny') + '</div>' +
    '<input type="file" id="fileUploadInput" multiple hidden>' +
    items.map((item) =>
      '<div class="file-row-wrap">' +
      btn('fileopen', icon(item.kind === 'directory' ? 'folder' : fileIcon(item.name)) +
        '<span class="ellipsis grow">' + esc(item.name) + '</span>' +
        (item.size != null ? '<small>' + esc(attSize(item.size)) + '</small>' : ''), 'file-row', item.path) +
      (item.kind === 'directory' ? '' :
        '<span class="file-actions">' +
        ib('downloadfile', 'download', '下载', item.path, 'tiny') +
        ib('attachref', 'paperclip', '添加到对话', item.path, 'tiny') +
        '</span>') +
      '</div>').join('') +
    (nextCursor ? btn('filemore', '加载更多', 'outline wide', nextCursor) : '') +
    '</div>'
  )
}

// ── 产物页：Agent 产物分类 + 预览/下载/附件/定位来源 ──────────────────────
function artifactCategory(a) {
  const mime = artifactMime(a)
  if (mime === 'application/vnd.wyrm.report+json' || mime === 'application/vnd.wyrm.sources+json') return '研究报告'
  if (mime.startsWith('image/')) return '图片'
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('markdown')) return '文档'
  if (a.content == null && a.uri) return '文件引用'
  return '数据'
}
function renderArtifactsPanel(box, items) {
  const focus = inspectorArtifactFocus
  inspectorArtifactFocus = ''
  if (!items.length) {
    box.innerHTML = '<p class="ins-empty">' + icon('package-open') + '当前会话没有产物</p>'
    return
  }
  const groups = groupBy(items.map((a, i) => ({ a, i })), ({ a }) => artifactCategory(a))
  box.innerHTML = [...groups].map(([cat, list]) =>
    '<section class="ins-group ins-artifacts"><header class="ins-head">' + icon('package-open') +
    '<h3>' + esc(cat) + '</h3><span class="grow"></span><span class="ins-count">' + list.length + '</span></header>' +
    list.map(({ a, i }) => {
      const name = a.meta?.name || a.type || artifactName(a)
      const mime = artifactMime(a)
      const source = a.runId
        ? '工作流运行 ' + a.runId.slice(0, 8) + (a.nodeId ? ' · ' + a.nodeId : '')
        : '对话产物'
      const key = 'art:' + i
      // 窄栏紧凑行：图标—名称—来源/类型（第二行）—主操作（预览）+ 更多菜单（下载/附件/定位来源）。
      return '<div class="ins-artifact" data-art-key="' + esc(a.key || '') + '" data-art-id="' + esc(a.id || '') + '">' +
        '<div class="ins-art-row">' +
        '<span class="ins-art-icon" aria-hidden="true">' + icon(fileIcon(name)) + '</span>' +
        '<span class="ins-art-main"><b class="ellipsis" title="' + esc(name) + '">' + esc(name) + '</b>' +
        '<small class="ellipsis" title="' + esc(source + ' · ' + mime) + '">' + esc(source) + ' · ' + esc(mime) + '</small></span>' +
        ib('artifactpreview', 'maximize-2', '打开预览', key, 'tiny ins-art-open') +
        '<button type="button" class="icon ins-art-more" data-ins-art-more="' + esc(key) + '" title="更多操作" aria-label="更多操作" aria-haspopup="menu">' + icon('ellipsis') + '</button>' +
        '</div>' +
        '<details class="ins-art-inline"><summary>' + icon('chevron-right', 'arrow') + '<span>内联预览</span></summary>' +
        '<div class="ins-art-body">' + artifactPreview(a) + '</div></details>' +
        '</div>'
    }).join('') + '</section>').join('')
  if (!focus) return
  // 深链进入：仅展开目标产物，其余折叠，避免长列表滚动丢失位置。
  requestAnimationFrame(() => {
    if (!box.isConnected) return
    const cards = [...box.querySelectorAll('.ins-artifact')]
    const target = cards.find((el) => el.dataset.artKey && el.dataset.artKey === focus) ||
      cards.find((el) => el.dataset.artId && el.dataset.artId === focus.split(':').pop())
    if (!target) { toast('该产物已不在当前会话产物中'); return }
    cards.forEach((el) => {
      if (el === target) return
      const detail = el.querySelector('details')
      if (detail) detail.open = false
    })
    // 深链落点：把焦点交给目标产物主按钮（不改变滚动），再高亮提示。
    const primary = target.querySelector('.ins-art-open') || target.querySelector('.ins-art-row')
    if (primary) { primary.tabIndex = -1; primary.focus({ preventScroll: true }) }
    flash(target)
  })
}

// ── 终端页：多标签 + 环境/目录标识 + 断线重连 + 最大化 + 退出/失败保留 ──────
// 会话级 UI 记忆：known=上次看到的终端；exited=已结束/失败终端的最后一屏与原因。
const insTerminalMemo = new Map() // sessionId → { known: Set, exited: Map<terminalId, { text, kind, exitCode, reason, sequence }> }
const insTerminalNotes = new Map() // terminalId → 尚未建立缓冲时收到的末屏文本
function insTerminalState(owner) {
  let memo = insTerminalMemo.get(owner)
  if (!memo) { memo = { known: new Set(), exited: new Map() }; insTerminalMemo.set(owner, memo) }
  return memo
}
function insTerminalText(tid, output) {
  const tail = output ?? (terminalBuffers.get(tid)?.text || insTerminalNotes.get(tid) || window.TerminalModule?.tail?.(tid) || '')
  return tail.replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n?/g, '\n').trimEnd().slice(-8000)
}
// Only the lifecycle event determines status. PTY output is untrusted display text.
window.wyrmTerminalEnd = (owner, p) => {
  const tid = p?.terminalId
  if (!owner || !tid || !p.end) return
  const memo = insTerminalState(owner)
  const { kind, exitCode, reason } = p.end
  if (memo.exited.get(tid)?.sequence >= p.sequence || terminalBuffers.get(tid)?.sequence > p.sequence) return
  memo.known.delete(tid)
  if (kind === 'closed') {
    memo.exited.delete(tid)
    window.TerminalModule?.forget?.(tid)
  } else {
    memo.exited.set(tid, { kind, exitCode, reason, sequence: p.sequence, text: insTerminalText(tid, p.output) })
    while (memo.exited.size > 5) memo.exited.delete(memo.exited.keys().next().value)
  }
  insTerminalNotes.delete(tid)
}
function insTerminalEndCard(rec, tid, { compact = false } = {}) {
  const titles = { exited: '终端已退出', lost: '连接已断开', failed: '终端启动失败' }
  const icons = { exited: 'terminal', lost: 'wifi-off', failed: 'circle-alert' }
  const title = titles[rec.kind] || '终端已结束'
  const code = Number.isInteger(rec.exitCode) ? rec.exitCode : null
  const reason = '退出码：' + (code ?? '未知') + (rec.reason ? ' · ' + rec.reason : '')
  return '<div class="terminal-end' + (rec.kind === 'failed' || (code !== null && code !== 0) ? ' failed' : '') + '">' +
    '<div class="terminal-end-head">' + icon(icons[rec.kind] || 'terminal') +
    '<b class="grow ellipsis">' + esc(title) + '</b>' +
    '<button type="button" class="btn outline tiny" data-ins-term-retry="' + esc(tid) + '" title="新建终端">' + icon('rotate-cw') + '重试</button>' +
    (compact ? '' : '<button type="button" class="btn outline tiny" data-ins-term-dismiss="' + esc(tid) + '" title="清除这条记录">' + icon('x') + '清除</button>') +
    '</div>' +
    '<p class="terminal-end-reason">' + esc(reason) + '</p>' +
    (rec.text ? '<pre class="terminal-retained" tabindex="0" aria-label="终端最后输出">' + esc(rec.text.slice(-8000)) + '</pre>' : '') +
    '</div>'
}
function terminalPanelHtml(tabs, active) {
  const envId = envIdOf(s)
  const offline = !envReady(envId) && !envBusy(envId)
  const memo = insTerminalState(id)
  const live = new Set(tabs.map((t) => t.terminalId))
  // 1) 已知但已不在服务器终端列表中的终端：保留最后一屏与退出/断开原因。
  for (const tid of [...memo.known]) {
    if (live.has(tid)) continue
    memo.known.delete(tid)
    // Older servers remove the tab without a structured end event.
    if (!memo.exited.has(tid)) {
      const fallback = { kind: 'unknown', text: insTerminalText(tid) }
      memo.exited.set(tid, fallback)
      const owner = id
      // Reconnect may have missed the final event. Never revive dismissed records.
      api('terminal_read', { terminalId: tid, lines: 500 }, owner).then((snapshot) => {
        if (!snapshot.end || memo.exited.get(tid) !== fallback) return
        window.wyrmTerminalEnd(owner, { terminalId: tid, ...snapshot })
        if (id === owner && !draft && mode === 'chat' && panelMode === 'terminal' && !terminalId) void loadInspectorPanel()
      }).catch(() => {}) // Old servers have no post-exit snapshot.
    }
    insTerminalNotes.delete(tid)
    while (memo.exited.size > 5) memo.exited.delete(memo.exited.keys().next().value)
  }
  for (const t of tabs) {
    if (t.failed && !memo.exited.has(t.terminalId)) {
      memo.exited.set(t.terminalId, { text: insTerminalText(t.terminalId), kind: 'failed', reason: t.end?.reason })
    }
    memo.known.add(t.terminalId)
  }
  const tabButtons = tabs.map((t, i) => {
    const on = terminalId === t.terminalId
    return '<span class="terminal-tab' + (on ? ' active' : '') + '">' +
      btn('terminalselect', '终端 ' + (i + 1), '', t.terminalId, t.cwd) +
      ib('terminalclose', 'x', '关闭终端 ' + (i + 1), t.terminalId, 'tiny') + '</span>'
  }).join('')
  const activeFailed = active?.failed ? memo.exited.get(active.terminalId) || { text: '', kind: 'failed' } : null
  const exitedList = [...memo.exited.entries()].filter(([tid]) => !tabs.some((t) => t.terminalId === tid))
  const latestExited = exitedList.length ? exitedList[exitedList.length - 1] : null
  let body = ''
  if (activeFailed) body = insTerminalEndCard(activeFailed, active.terminalId)
  else if (terminalId && active) body = '<div class="terminal-output terminal-xterm" data-terminal="' + esc(terminalId) + '" role="terminal" aria-label="交互终端"></div>'
  else if (!tabs.length) {
    body = latestExited
      ? insTerminalEndCard(latestExited[1], latestExited[0])
      : '<p class="ins-empty">' + icon('terminal') + '暂无终端' + btn('terminalnew', icon('plus') + '新建终端', 'ins-link') + '</p>'
  }
  const past = tabs.length && exitedList.length
    ? '<details class="terminal-past"><summary>' + icon('history') + '已结束的终端 · ' + exitedList.length + '</summary>' +
      exitedList.map(([tid, rec]) => insTerminalEndCard(rec, tid)).join('') + '</details>'
    : ''
  return '<div class="terminal-bar">' +
    '<div class="terminal-tabs">' + tabButtons + '</div>' +
    ib('terminalnew', 'plus', '新终端', '', 'tiny') +
    (active && !active.failed ? ib('terminalclear', 'eraser', '清屏', '', 'tiny') : '') +
    ib('terminalmax', terminalMax ? 'minimize-2' : 'maximize-2', terminalMax ? '还原' : '最大化终端', '', 'tiny') +
    '</div>' +
    '<div class="terminal-meta"><span>' + icon(envIcon(envOf(envId)?.type)) + esc(envName(envId)) + envDot(envId) + '</span>' +
    '<span title="' + esc(active?.cwd || s.cwd) + '">' + icon('folder') + '<span class="terminal-path">' + esc(active?.cwd || s.cwd) + '</span></span></div>' +
    (active && !active.failed && active.cwd !== s.cwd ? '<p class="hint">终端仍在旧目录：' + esc(active.cwd) + '。可新建终端进入当前目录。</p>' : '') +
    (offline ? '<div class="ins-notice warn">' + icon('wifi-off') +
      '<div class="grow"><b>环境未连接</b><p>终端不可用，历史输出仍可查看。</p></div>' +
      ib('envreconnect', 'rotate-cw', '重连环境', envId, 'tiny') + '</div>' : '') +
    body + past
}
// 供 app.js terminalPatch 在缓冲尚未建立时转交提示（启动失败/退出说明）。
window.wyrmTerminalNotice = (p) => {
  if (!p?.terminalId || p.end || typeof p.data !== 'string') return
  insTerminalNotes.set(p.terminalId, ((insTerminalNotes.get(p.terminalId) || '') + p.data).slice(-8000))
  if (insTerminalNotes.size > 40) insTerminalNotes.delete(insTerminalNotes.keys().next().value)
}
function applyTerminalMax() {
  layout.classList.toggle('terminal-max', terminalMax)
  if (terminalMax) layout.classList.remove('rightOff')
}

// ── 执行条深链：概览分区跳转 / 失败定位错误消息 ────────────────────────────
// 元素用 data-ins-jump 而不是 data-a，避免与 app.js 的动作分发重复。
document.addEventListener('click', (e) => {
  const jump = e.target.closest?.('[data-ins-jump]')
  if (!jump || draft || mode !== 'chat' || !s) return
  const kind = jump.dataset.insJump
  if (kind === 'error') {
    const errors = [...document.querySelectorAll('#messages .md.error')]
    const last = errors[errors.length - 1]
    if (last) { last.scrollIntoView({ block: 'center', behavior: 'smooth' }); flash(last); return }
  }
  if (panelMode !== 'overview') {
    capturePanelScroll()
    if (panelMode === 'files') stashFileView(id)
    panelMemory.set(id, 'overview')
    panelMode = 'overview'
    if (terminalMax) { terminalMax = false; applyTerminalMax() }
    insFocusKey = 'tab:overview'
    inspector()
  }
  if (kind === 'overview') {
    const box = $('#inspector .overview-scroll')
    if (box) { box.scrollTop = 0; panelScrollMemory.set(id + '::overview', 0) }
    return
  }
  const section = $('#inspector [data-ins-section="' + CSS.escape(kind) + '"]')
  const box = $('#inspector .overview-scroll')
  if (!section || !box) return
  const top = section.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
  box.scrollTop = Math.max(0, top)
  panelScrollMemory.set(id + '::overview', box.scrollTop)
  const head = section.querySelector('.ins-head h3') || section
  if (!head.hasAttribute('tabindex')) head.tabIndex = -1
  head.focus?.({ preventScroll: true })
})

// ── 执行页交互：回到当前步骤 / 手动滚动停止跟随 / 产物更多菜单 / 分支任务 / 终端记录 ──
document.addEventListener('click', async (e) => {
  if (draft || !s) return
  const locate = e.target.closest?.('[data-ins-plan-locate]')
  if (locate) { e.preventDefault(); locateCurrentPlanStep(); return }
  const more = e.target.closest?.('[data-ins-art-more]')
  if (more) {
    e.preventDefault()
    const key = more.dataset.insArtMore || ''
    const art = (typeof panelArtifacts !== 'undefined' ? panelArtifacts : [])[Number(key.slice(4))]
    if (!art) return
    const mime = artifactMime(art)
    const items = [{ label: '打开预览', icon: 'maximize-2', action: 'artifactpreview', value: key }]
    if (mime === 'application/vnd.wyrm.report+json') items.push({ label: '导出报告与来源', icon: 'file-down', action: 'exportreport', value: key })
    if (art.content == null && art.uri) items.push({ label: '复制文件引用', icon: 'copy', action: 'copyuri', value: key })
    else {
      items.push({ label: '下载产物', icon: 'download', action: 'download', value: key })
      items.push({ label: '添加到对话', icon: 'paperclip', action: 'attachart', value: key })
    }
    items.push({ divider: true }, { label: '定位来源', icon: 'locate-fixed', action: 'artsource', value: key })
    if (typeof openMenu === 'function') openMenu(items, more, 'artifact-menu')
    return
  }
  const branchTask = e.target.closest?.('[data-ins-branch-task]')
  if (branchTask) {
    e.preventDefault()
    const op = branchTask.dataset.insBranchTask
    const target = branchTask.dataset.v || s.id
    try {
      if (op === 'run') { await api('branch_task_run', { sessionId: target }); toast('分支任务已开始') }
      else if (op === 'clear') { await api('branch_task_clear', { sessionId: target }); toast('已清除分支任务') }
      if (typeof render === 'function') render()
    } catch (error) { toast(error.message) }
    return
  }
  const retry = e.target.closest?.('[data-ins-term-retry]')
  if (retry) {
    e.preventDefault()
    const owner = id
    try {
      const t = await api('terminal_open', {})
      if (id !== owner) return
      terminalId = t.terminalId
      // 清掉本地残留的 failed 占位（服务器端不存在）与已确认重试的旧失败记录，再登记新终端。
      const oldId = retry.dataset.insTermRetry
      data.terminals = (data.terminals || []).filter((tab) => tab.terminalId !== oldId || !tab.failed)
      const memo = insTerminalMemo.get(owner)
      if (memo?.exited.get(oldId)?.kind === 'failed') memo.exited.delete(oldId)
      memo?.known.delete(oldId)
      insTerminalNotes.delete(oldId)
      if (t.end) window.wyrmTerminalEnd(owner, t)
      else if (!data.terminals.some((tab) => tab.terminalId === terminalId)) data.terminals.push({ ...t, sessionId: owner })
      if (typeof loadInspectorPanel === 'function') await loadInspectorPanel()
    } catch (error) { toast(error.message) }
    return
  }
  const dismiss = e.target.closest?.('[data-ins-term-dismiss]')
  if (dismiss) {
    e.preventDefault()
    const tid = dismiss.dataset.insTermDismiss
    const memo = insTerminalMemo.get(id)
    memo?.exited.delete(tid)
    memo?.known.delete(tid)
    insTerminalNotes.delete(tid)
    window.TerminalModule?.forget?.(tid)
    if (typeof loadInspectorPanel === 'function') void loadInspectorPanel()
  }
})
// 用户手动滚动执行页时停止计划自动跟随（程序滚动不触发这些事件）。
function isManualScrollKey(e) {
  return ['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)
}
document.addEventListener('wheel', (e) => {
  if (e.target?.closest?.('#inspector .overview-scroll')) markPlanManualScroll()
}, { capture: true, passive: true })
document.addEventListener('touchmove', (e) => {
  if (e.target?.closest?.('#inspector .overview-scroll')) markPlanManualScroll()
}, { capture: true, passive: true })
document.addEventListener('pointerdown', (e) => {
  // 点在滚动容器本身（滚动条/空白）也算用户接管滚动。
  if (e.target?.matches?.('#inspector .overview-scroll')) markPlanManualScroll()
}, true)
document.addEventListener('keydown', (e) => {
  if (!isManualScrollKey(e)) return
  const box = document.querySelector('#inspector .overview-scroll')
  if (box && (e.target === box || e.target?.closest?.('#inspector .overview-scroll'))) markPlanManualScroll()
}, true)

// ── 焦点保持：检查器重绘后把焦点还给同一控件 / 当前标签页 ──────────────────
// 仅记录可稳定定位的控件（动作按钮、变更控件、标签页）；预览内临时按钮不覆盖。
let insFocusKey = '', insFocusTimer = 0
function insFocusableKey(el) {
  if (!el?.closest || !el.closest('#inspector')) return ''
  if (el.matches('.inspector-tab')) return 'tab:' + (el.dataset.v || '')
  if (el.dataset?.a) return 'a:' + el.dataset.a + ':' + (el.dataset.v || '')
  if (el.dataset?.change) return 'change:' + el.dataset.change + ':' + (el.dataset.value || '')
  return ''
}
function findInsFocus(key) {
  const root = $('#inspector')
  if (!root || !key) return null
  if (key.startsWith('tab:')) {
    const v = key.slice(4)
    return root.querySelector('.inspector-tab[data-v="' + CSS.escape(v) + '"]') || root.querySelector('.inspector-tab.active')
  }
  const parts = key.split(':')
  const kind = parts.shift()
  const name = parts.shift()
  const value = parts.join(':')
  if (kind === 'a') return root.querySelector('[data-a="' + CSS.escape(name) + '"][data-v="' + CSS.escape(value) + '"]')
  if (kind === 'change') return root.querySelector('[data-change="' + CSS.escape(name) + '"][data-value="' + CSS.escape(value) + '"]')
  return null
}
function scheduleInsFocusFallback() {
  if (insFocusTimer) return
  insFocusTimer = setTimeout(() => {
    insFocusTimer = 0
    if (!insFocusKey) return
    const active = document.activeElement
    if (active && active !== document.body && active !== document.documentElement) return
    $('#inspector .inspector-tab.active')?.focus({ preventScroll: true })
    insFocusKey = ''
  }, 600)
}
document.addEventListener('focusin', (e) => {
  const key = insFocusableKey(e.target)
  if (key) { insFocusKey = key; clearTimeout(insFocusTimer); insFocusTimer = 0; return }
  // 预览面板内的工具栏/文件树按钮是临时控件：保留之前记录的面板焦点（关闭预览后回到原文件行/标签）。
  if (e.target?.closest?.('#inspector .preview-panel')) return
  if (!e.target?.closest?.('#inspector')) insFocusKey = ''
}, true)
document.addEventListener('pointerdown', (e) => {
  if (!e.target?.closest?.('#inspector')) { insFocusKey = ''; clearTimeout(insFocusTimer); insFocusTimer = 0 }
}, true)
document.addEventListener('focusout', (e) => {
  // 焦点被移除（重绘）时 activeElement 会落回 body；由 MutationObserver 接手恢复。
  if (e.relatedTarget && !e.relatedTarget.closest?.('#inspector')) { insFocusKey = ''; clearTimeout(insFocusTimer); insFocusTimer = 0 }
}, true)
// 注意：本文件先于 app.js 加载，顶层不能调用 app.js 定义的 $；直接用 DOM API。
const insRoot = document.getElementById('inspector')
if (insRoot) new MutationObserver(() => {
  if (!insFocusKey || mode !== 'chat' || !$('#inspector')) return
  const active = document.activeElement
  // 焦点仍在页面内（用户正在别处输入，或浏览器/代码已把焦点交给新控件）时不抢。
  if (active && active !== document.body && active !== document.documentElement) return
  const target = findInsFocus(insFocusKey)
  if (target) {
    clearTimeout(insFocusTimer); insFocusTimer = 0
    target.focus({ preventScroll: true })
  } else scheduleInsFocusFallback()
}).observe(insRoot, { childList: true, subtree: true })

// 键盘操作标签页：←/→/Home/End 切换并保持焦点；切换后由上面的观察器恢复焦点。
document.addEventListener('keydown', (e) => {
  const tab = e.target?.closest?.('.inspector-tab')
  if (!tab || e.altKey || e.ctrlKey || e.metaKey) return
  const tabs = [...document.querySelectorAll('#inspector .inspector-tab')]
  const index = tabs.indexOf(tab)
  if (index < 0) return
  let next = -1
  if (e.key === 'ArrowRight') next = (index + 1) % tabs.length
  else if (e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = tabs.length - 1
  if (next < 0) return
  e.preventDefault()
  const target = tabs[next]
  insFocusKey = 'tab:' + (target.dataset.v || '')
  target.click()
}, true)

// 供 app.js 在非概览页收到 plan_updated 等事件时原地刷新执行条（不重绘面板、不丢滚动/焦点）。
window.refreshInspectorExecBar = () => {
  const el = $('#inspector [data-ins-exec]')
  if (!el || draft || mode !== 'chat' || !s) return
  el.outerHTML = insExecBar()
  const progress = $('#inspector [data-plan-run]')
  if (progress && progress.dataset.planRun !== insRunState().state.key) {
    const group = progress.closest('[data-ins-section="plan"]')
    const focused = group.contains(document.activeElement) ? [...group.querySelectorAll('button')].indexOf(document.activeElement) : -1
    group.outerHTML = insPlanGroup()
    const next = $('#inspector [data-ins-section="plan"]')
    localIcons(next)
    if (focused >= 0) next.querySelectorAll('button')[focused]?.focus({ preventScroll: true })
  }
  localIcons($('#inspector .ins-top'))
  updateNavBadges()
}