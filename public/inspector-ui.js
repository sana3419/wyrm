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

// 切页/重绘保持滚动位置：重绘前 capture，重绘后 restore。
function capturePanelScroll() {
  if (mode !== 'chat') return
  const box = $('#inspector .panel-content') || $('#inspector .overview-scroll')
  if (box) panelScrollMemory.set(inspectorPanelKey(), box.scrollTop)
}
function restorePanelScroll() {
  const box = $('#inspector .panel-content') || $('#inspector .overview-scroll')
  const top = panelScrollMemory.get(inspectorPanelKey())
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

// ── 导航行：五页 + 收起按钮同排，当前页轻量下划线 ─────────────────────────
function inspectorNav() {
  const tabs = [['overview', '概览'], ['files', '文件'], ['changes', '变更'], ['artifacts', '产物'], ['terminal', '终端']]
  return '<nav class="inspector-nav" role="tablist" aria-label="会话检查器">' +
    tabs.map(([key, title]) =>
      '<button type="button" role="tab" aria-selected="' + (panelMode === key) + '" class="inspector-tab' +
      (panelMode === key ? ' active' : '') + '" data-a="panel" data-v="' + key + '">' + title + '</button>').join('') +
    ib('right', 'panel-right', '收起检查器', '', 'inspector-collapse') +
    '</nav>'
}

// ── 概览 ──────────────────────────────────────────────────────────────────
// 分区顺序固定：运行状态（含权限选择）→ 环境与连接器 → 计划 → Agent → 产物 → 变更。
// 空状态尽量隐藏说明段落：无产物/无子代理/非 Git 仓库不再占据右栏滚动空间。
function overviewPanel() {
  return insRunGroup() + insEnvironmentGroup() + insPlanGroup() +
    insAgentGroup() + insArtifactGroup() + insChangesGroup()
}

function insGroup(title, glyph, body, actions = '') {
  return '<section class="ins-group"><header class="ins-head">' + icon(glyph) +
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

// 运行状态：置顶显示实时阶段。工具审批在消息输入区（allow/deny），计划审批在检查器计划区（approveplan/rejectplan）。
function insRunGroup() {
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
  const dur = s.task ? insDuration(s.task) : ''
  const actions = busy ? btn('stop', icon('square') + '停止', 'outline tiny', '', '停止当前运行') : ''
  let extra = ''
  if (state.key === 'approval')
    extra = '<div class="ins-notice warn">' + icon('shield-alert') +
      '<div class="grow"><b>等待工具审批</b><p>' + esc(pending.name || '工具调用') + ' · 请在消息输入区选择“仅允许一次”或“拒绝”。</p></div></div>'
  else if (state.key === 'plan')
    extra = '<div class="ins-notice warn">' + icon('shield-alert') +
      '<div class="grow"><b>等待计划批准</b><p>请在下方「执行计划」区批准或拒绝；工具级审批仍在消息输入区确认。</p></div></div>'
  // 空闲不再附加说明段落；失败合并为单个可展开状态行，避免重复展示。
  const permission = insPermissionState()
  const rowInner = '<span class="env-dot ' + dot + '" aria-hidden="true"></span>' +
    '<b class="grow ellipsis">' + esc(state.label) + '</b>' +
    (dur ? '<small>' + esc(dur) + '</small>' : '') + insPermissionPicker(permission.effective, permission.scope)
  const row = state.key === 'failed'
    ? '<details class="ins-run-details"><summary class="ins-row ins-run-state failed">' + rowInner + '</summary>' +
      '<p class="ins-note">可在对话中查看错误信息后重新发送。</p></details>'
    : '<div class="ins-row ins-run-state ' + state.key + '">' + rowInner + '</div>'
  return insGroup('运行状态', 'activity', row + extra, actions)
}

// 环境与连接器：运行环境行 + 离线/失败通知 + 当前会话可用连接器（MCP 状态、内置 WebSearch/Fetch）。
const mcpStateNames = { registered: '已注册', available: '可用', failed: '失败', connecting: '连接中' }
function insEnvironmentGroup() {
  const envId = envIdOf(s)
  const env = envOf(envId)
  const state = envStateOf(envId)
  const busyConn = envBusy(envId)
  const envRow = '<div class="ins-row ins-connector">' + icon(envIcon(env?.type || (envId === 'local' ? 'local' : undefined))) +
    '<span class="grow ellipsis" title="' + esc(envName(envId)) + '">' + esc(envName(envId)) + '</span>' +
    btn('envmanage', icon('settings-2') + '管理环境', 'outline tiny') +
    '<span class="ins-env-status">' +
    (envId === 'local' ? '' : '<small>' + esc(envConnectionNames[state] || state) + '</small>') +
    envDot(envId) + '</span></div>'
  const envNotice = envId === 'local' || state === 'connected' ? '' :
    '<div class="ins-notice' + (state === 'error' || state === 'disconnected' ? ' warn' : '') + '">' +
    icon(busyConn ? 'loader-circle' : 'wifi-off') +
    '<div class="grow"><b>' + esc(env?.name || '已移除的环境') + '</b>' +
    '<p>' + esc(envConnectionNames[state] || state) + (env?.error ? ' · ' + esc(env.error) : '') + '</p></div>' +
    (env && !busyConn ? ib('envreconnect', 'rotate-cw', '重连该环境', envId, 'tiny') : '') +
    '</div>'
  const loaded = !!(data.catalog || data.search)
  let connectors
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
      const mcpDot = mcpState === 'available' ? 'connected' : mcpState === 'failed' ? 'error' : mcpState === 'connecting' ? 'connecting' : 'idle'
      return '<div class="ins-row ins-connector">' + icon('plug-zap') +
        '<span class="grow ellipsis" title="' + esc(item.name) + '">' + esc(item.name) + '</span>' +
        '<small>' + esc(mcpStateNames[mcpState] || mcpState) + '</small>' +
        '<b class="env-dot ' + mcpDot + '" title="' + esc(mcpStateNames[mcpState] || mcpState) + '"></b>' +
        ib('mcpquicktest', 'rotate-cw', '重连并测试', item.name, 'tiny ins-hover') +
        ib('mcpdetail', 'arrow-up-right', '查看详情', item.name, 'tiny ins-hover') +
        '</div>'
    }).join('')
    connectors = (servers.length
      ? '<p class="ins-subhead">MCP 服务器 · ' + servers.length + '</p>' + mcpRows
      : '') +
      '<p class="ins-subhead">内置工具</p>' +
      builtin('联网搜索', 'globe', 'search', search) +
      builtin('网页抓取', 'link-2', 'fetch', fetch)
  }
  return insGroup('环境与连接器', 'server', envRow + envNotice + connectors)
}

// 已完成计划默认折叠，用户手动展开的选择按会话+计划版本记忆。
const planFoldMemory = new Map()
document.addEventListener('toggle', (e) => {
  const el = e.target
  if (el?.classList?.contains?.('ins-plan-details') && el.dataset.planKey)
    planFoldMemory.set(el.dataset.planKey, el.open)
}, true)

function insPlanSteps(plan) {
  return plan.map((p, i) =>
    btn('step', icon(symbol[p.status]) + '<span class="grow ellipsis">' + esc(p.title) + '</span>', 'step ' + p.status, i,
      label[p.status] + ' · 点击切换状态')).join('')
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
    '<p class="ins-note">直接在这里编辑；Enter 新增下一步。</p></div>')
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
    ? '<div class="approval ins-approval"><b>计划待批准</b><p>检查器审批：批准后按原权限执行计划；单个工具调用仍需在消息输入区确认。</p><div class="row">' +
      btn('rejectplan', '拒绝', 'outline tiny', s.planApproval.approvalId) +
      btn('approveplan', '批准并执行', 'primary tiny', s.planApproval.approvalId) +
      '</div></div>'
    : ''
  if (!plan.length)
    return insGroup('执行计划', 'list-checks',
      approval + '<p class="ins-empty">' + icon('list-checks') + '暂无计划' + btn('plan', icon('plus') + '创建', 'ins-link') + '</p>')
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
      '</summary><div class="ins-plan-body">' + insPlanSteps(plan) + '</div></details>', edit)
  }
  const status = awaiting ? '待批准' : failed ? '有失败步骤' : currentStep ? '执行中' : done ? '进行中' : '未开始'
  return insGroup('执行计划', 'list-checks',
    approval +
    '<div class="ins-meta"><span>' + done + ' / ' + plan.length + ' 已完成</span><span class="grow"></span><span>' + esc(status) + '</span></div>' +
    '<div class="track ins-track" role="progressbar" aria-valuemin="0" aria-valuemax="' + plan.length + '" aria-valuenow="' + done + '"><span style="width:' + (done / plan.length) * 100 + '%"></span></div>' +
    (currentStep ? '<p class="ins-current">' + icon('loader-circle') + '<span class="ellipsis">' + esc(currentStep.title) + '</span></p>' : '') +
    insPlanSteps(plan), edit)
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
  const head = (running ? '<span class="ins-count">' + running + ' 运行中</span>' : '') +
    (s.parent ? '' : ib('review', 'plus', '启动子代理'))
  if (!children.length && !branches.length)
    return insGroup('Agent', 'bot', '', s.parent ? '' : ib('review', 'plus', '启动子代理'))
  const branchRows = branches.map((x) => {
    const status = data.busy.includes(x.id) ? 'running' : (x.task?.status && x.task.status !== 'running' ? x.task.status : x.failed ? 'failed' : x.stopped ? 'cancelled' : (x.messages?.length ? (x.parent ? 'created' : 'completed') : 'created'))
    const dur = insDuration(x)
    const meta = [branchStatusNames[status], envName(envIdOf(x)), x.worktree ? 'Worktree · ' + x.worktree.branch : '共享目录', dur].filter(Boolean).join(' · ')
    return '<div class="ins-row ins-agent">' +
      btn('switch', icon('git-branch') + '<span class="grow ellipsis">' + esc(x.title) + '</span>' +
        '<small class="ellipsis">' + esc(meta) + '</small>', 'ins-agent-main ' + status, x.id, '打开分支会话') +
      (x.worktree ? ib('branchoutcome', 'package', '查看/整合成果', x.id, 'tiny ins-hover') : '') +
      (data.busy.includes(x.id) ? ib('stopbranch', 'square', '停止分支任务', x.id, 'tiny ins-hover') : '') +
      '</div>'
  }).join('')
  return insGroup('Agent', 'bot',
    (branches.length ? '<p class="ins-subhead">持久分支 · 点击进详情</p>' + branchRows : '') +
    (children.length ? '<p class="ins-subhead">临时子代理</p>' + childTree() : ''),
    head)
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
    ib('artifacts', 'arrow-up-right', '打开产物页'))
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
    return '<div class="ins-changes-slot"><section class="ins-group">' + head +
      '<p class="ins-empty">' + icon('loader-circle') + '正在读取变更摘要…</p></section></div>'
  if (overviewSummaryState === 'error')
    return '<div class="ins-changes-slot"><section class="ins-group">' + head +
      '<div class="ins-notice warn">' + icon('circle-alert') + '<div class="grow"><b>无法读取变更摘要</b><p>' +
      esc(overviewSummaryError || '读取失败') + '</p></div>' + ib('overviewretry', 'rotate-cw', '重新读取变更摘要', '', 'tiny') + '</div>' +
      btn('changes', '打开变更页' + icon('chevron-right'), 'ins-link', '', '查看变更详情') + '</section></div>'
  const sum = overviewSummary
  if (!sum) return '<div class="ins-changes-slot"></div>'
  if (!sum.files)
    return '<div class="ins-changes-slot"><section class="ins-group">' + head +
      '<p class="ins-empty">' + icon('check-circle') + '当前范围没有文件变更。</p>' +
      btn('changes', '打开变更页' + icon('chevron-right'), 'ins-link', '', '查看变更详情') + '</section></div>'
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
  const scopeNote = scope === 'session' ? 'Worktree 成果' : '工作区未提交'
  return '<section class="ins-group ins-changes-slot">' + head +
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
  if (box) { box.outerHTML = insChangesGroup(); localIcons($('#inspector')) }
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
    commit: '', offset: 0, open: new Set(file ? [file] : []),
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
    box.innerHTML = '<p class="ins-empty">' + icon('package-open') + '当前会话没有产物。Agent 生成的报告、图片与文件会出现在这里。</p>'
    return
  }
  const groups = groupBy(items.map((a, i) => ({ a, i })), ({ a }) => artifactCategory(a))
  box.innerHTML = [...groups].map(([cat, list]) =>
    '<section class="ins-group ins-artifacts"><header class="ins-head">' + icon('package-open') +
    '<h3>' + esc(cat) + '</h3><span class="grow"></span><span class="ins-count">' + list.length + '</span></header>' +
    list.map(({ a, i }) => {
      const source = a.runId
        ? '工作流运行 ' + a.runId.slice(0, 8) + (a.nodeId ? ' · ' + a.nodeId : '')
        : '对话产物'
      return '<div class="ins-artifact" data-art-key="' + esc(a.key || '') + '" data-art-id="' + esc(a.id || '') + '">' +
        artifactCard(a, 'art:' + i) +
        '<div class="ins-artifact-src"><small>' + esc(source) + '</small>' +
        btn('artsource', '定位来源' + icon('locate-fixed'), 'ins-link tiny', 'art:' + i) + '</div></div>'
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
    flash(target)
  })
}

// ── 终端页：多标签 + 环境/目录标识 + 断线重连 + 最大化 ─────────────────────
function terminalPanelHtml(tabs, active) {
  const envId = envIdOf(s)
  const offline = !envReady(envId) && !envBusy(envId)
  const tabButtons = tabs.map((t, i) => {
    const on = terminalId === t.terminalId
    return '<span class="terminal-tab' + (on ? ' active' : '') + '">' +
      btn('terminalselect', '终端 ' + (i + 1), '', t.terminalId, t.cwd) +
      ib('terminalclose', 'x', '关闭终端', t.terminalId, 'tiny') + '</span>'
  }).join('')
  return '<div class="terminal-bar">' + tabButtons +
    ib('terminalnew', 'plus', '新终端', '', 'tiny') +
    '<span class="grow"></span>' +
    ib('terminalclear', 'eraser', '清屏', '', 'tiny') +
    ib('terminalmax', terminalMax ? 'minimize-2' : 'maximize-2', terminalMax ? '还原' : '最大化终端', '', 'tiny') +
    '</div>' +
    '<div class="terminal-meta"><span>' + icon(envIcon(envOf(envId)?.type)) + esc(envName(envId)) + envDot(envId) + '</span>' +
    '<span class="ellipsis" title="' + esc(active?.cwd || s.cwd) + '">' + icon('folder') + esc(active?.cwd || s.cwd) + '</span></div>' +
    (active && active.cwd !== s.cwd ? '<p class="hint">终端仍在旧目录：' + esc(active.cwd) + '。可新建终端进入当前目录。</p>' : '') +
    (offline ? '<div class="ins-notice warn">' + icon('wifi-off') +
      '<div class="grow"><b>环境未连接</b><p>终端不可用，历史输出仍可查看。</p></div>' +
      ib('envreconnect', 'rotate-cw', '重连环境', envId, 'tiny') + '</div>' : '') +
    (terminalId
      ? '<div class="terminal-output terminal-xterm" data-terminal="' + esc(terminalId) + '" role="terminal" aria-label="交互终端"></div>'
      : '<p class="ins-empty">打开一个交互终端。终端由你直接控制，模型不会自动读取输出。</p>')
}
function applyTerminalMax() {
  layout.classList.toggle('terminal-max', terminalMax)
  if (terminalMax) layout.classList.remove('rightOff')
}