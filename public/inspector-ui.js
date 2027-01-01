// ── 会话检查器（右栏）─────────────────────────────────────────────────────
// 纯浏览器 JS，无构建。本文件在 app.js 之前加载，函数只在运行期被调用，
// 可安全引用 app.js 的全局（api/show/render/input/draft/id/esc/icon/btn/ib…）。
// 视觉规范：分组靠留白 + 细分隔线；统一图标尺寸/字体层级；普通操作悬停显示。
let panelScrollMemory = new Map() // sessionId::panel → 滚动位置（切页/切会话保持）
const panelViewMemory = new Map() // sessionId → { filePath, filePreview, fileItems }（文件页浏览位置）
let overviewSummary = null, overviewSummaryKey = '', overviewSummaryOwner = ''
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
function stashFileView(owner) {
  if (!owner || owner === 'draft') return
  panelViewMemory.set(owner, { filePath, filePreview, fileItems, scope: fileScope() })
}
function restoreFileView(owner) {
  const view = panelViewMemory.get(owner)
  const usable = view && view.scope === fileScope()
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
function overviewPanel() {
  return insPermissionGroup() + insEnvNotice() + insConnectorGroup() +
    insPlanGroup() + insAgentGroup() + insArtifactGroup() + insChangesGroup()
}

function insGroup(title, glyph, body, actions = '') {
  return '<section class="ins-group"><header class="ins-head">' + icon(glyph) +
    '<h3>' + esc(title) + '</h3><span class="grow"></span>' + actions + '</header>' + body + '</section>'
}

function insPermissionGroup() {
  const effective = sessionConfig()
  const envId = draftEnvId()
  // 完全访问越过工作区边界（Host 权限）；其余模式约束在工作区内。
  const scope = effective.mode === 'full'
    ? 'Host · ' + envName(envId)
    : '工作区 · ' + envName(envId)
  return '<section class="ins-group ins-permission"><header class="ins-head">' +
    icon({ ask: 'shield-check', read: 'eye', plan: 'list-checks', full: 'shield-off' }[effective.mode] || 'shield-check') +
    '<h3>权限</h3><span class="grow"></span>' +
    btn('permissionpick', esc(permissionNames[effective.mode] || '询问') + icon('chevron-down'),
      'permission-picker' + (effective.mode === 'full' ? ' full-access' : ''), '', '切换当前会话的权限模式') +
    '</header><p class="ins-note">' + esc(permissionDescriptions[effective.mode] || '') +
    ' <span class="ins-scope">' + esc(scope) + '</span></p></section>'
}

// 环境离线：状态 + 恢复入口；失败显示可操作错误。
function insEnvNotice() {
  if (draft) return ''
  const envId = envIdOf(s)
  if (envId === 'local') return ''
  const state = envStateOf(envId)
  if (state === 'connected') return ''
  const env = envOf(envId)
  const busyConn = envBusy(envId)
  return '<section class="ins-group"><div class="ins-notice' + (state === 'error' || state === 'disconnected' ? ' warn' : '') + '">' +
    icon(busyConn ? 'loader-circle' : 'wifi-off') +
    '<div class="grow"><b>' + esc(env?.name || '已移除的环境') + '</b>' +
    '<p>' + esc(envConnectionNames[state] || state) + (env?.error ? ' · ' + env.error : '') + '</p></div>' +
    (env && !busyConn ? ib('envreconnect', 'rotate-cw', '重连该环境', envId, 'tiny') : '') +
    ib('envmanage', 'settings-2', '管理运行环境', '', 'tiny') +
    '</div></section>'
}

// 连接器：仅当前会话可用（MCP 状态 + 内置 WebSearch/Fetch）。完整管理走 MCP 目录/设置。
const mcpStateNames = { registered: '已注册', available: '可用', failed: '失败', connecting: '连接中' }
function insConnectorGroup() {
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
    return '<div class="ins-row ins-connector">' + icon(glyph) +
      '<span class="grow ellipsis">' + esc(title) + '</span>' +
      '<small class="ellipsis">' + esc(providerName(kind, cfg)) + '</small>' +
      '<b class="env-dot ' + (ready ? 'connected' : 'idle') + '" title="' + (ready ? '已配置' : '待配置密钥') + '"></b>' +
      ib('connectordetail', kind === 'search' ? 'globe' : 'link-2', '查看与配置', kind, 'tiny ins-hover') +
      '</div>'
  }
  const rows = servers.map((item) => {
    const state = item.status || 'registered'
    const dot = state === 'available' ? 'connected' : state === 'failed' ? 'error' : state === 'connecting' ? 'connecting' : 'idle'
    return '<div class="ins-row ins-connector">' + icon('plug-zap') +
      '<span class="grow ellipsis" title="' + esc(item.name) + '">' + esc(item.name) + '</span>' +
      '<small>' + esc(mcpStateNames[state] || state) + '</small>' +
      '<b class="env-dot ' + dot + '" title="' + esc(mcpStateNames[state] || state) + '"></b>' +
      ib('mcpquicktest', 'rotate-cw', '重连并测试', item.name, 'tiny ins-hover') +
      ib('mcpdetail', 'arrow-up-right', '查看详情', item.name, 'tiny ins-hover') +
      '</div>'
  }).join('') +
    builtin('联网搜索', 'globe', 'search', search) +
    builtin('网页抓取', 'link-2', 'fetch', fetch)
  return insGroup('连接器', 'plug-zap', rows,
    ib('mcp', 'settings-2', '管理 MCP 服务器') + ib('connectordetail', 'settings-2', '联网搜索设置', 'search'))
}

function insPlanGroup() {
  const plan = s.plan || []
  const done = plan.filter((p) => p.status === 'completed').length
  const currentStep = plan.find((p) => p.status === 'in_progress' || p.status === 'retrying')
  const awaiting = s.planApproval?.state === 'awaiting'
  const approval = awaiting
    ? '<div class="approval ins-approval"><b>计划待批准</b><p>批准后按原权限执行；工具级审批仍然有效。</p><div class="row">' +
      btn('rejectplan', '拒绝', 'outline tiny', s.planApproval.approvalId) +
      btn('approveplan', '批准并执行', 'primary tiny', s.planApproval.approvalId) +
      '</div></div>'
    : ''
  if (!plan.length)
    return insGroup('执行计划', 'list-checks',
      approval + '<p class="ins-empty">暂无计划' + btn('plan', icon('plus') + '创建', 'ins-link') + '</p>')
  const failed = plan.some((p) => p.status === 'failed')
  const status = awaiting ? '待批准' : failed ? '有失败步骤' : currentStep ? '执行中' : done === plan.length ? '已完成' : '进行中'
  return insGroup('执行计划', 'list-checks',
    approval +
    '<div class="ins-meta"><span>' + done + ' / ' + plan.length + ' 已完成</span><span class="grow"></span><span>' + esc(status) + '</span></div>' +
    '<div class="track ins-track"><span style="width:' + (done / plan.length) * 100 + '%"></span></div>' +
    (currentStep ? '<p class="ins-current">' + icon('loader-circle') + '<span class="ellipsis">' + esc(currentStep.title) + '</span></p>' : '') +
    plan.map((p, i) =>
      btn('step', icon(symbol[p.status]) + '<span>' + esc(p.title) + '</span>', 'step ' + p.status, i,
        label[p.status] + ' · 点击切换状态')).join(''),
    ib('plan', 'pencil', '编辑计划'))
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
    return insGroup('Agent', 'bot', '<p class="ins-empty">暂无子代理或分支' + (s.parent ? '' : btn('review', icon('plus') + '启动', 'ins-link')) + '</p>')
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

function insArtifactGroup() {
  const arts = []
  for (const m of s.messages || []) if (m.artifact) arts.push(m.artifact)
  for (const n of s.lastRun?.nodes || []) if (n.artifact) arts.push(n.artifact)
  if (!arts.length) return ''
  const recent = arts.slice(-3).reverse()
  return insGroup('最近产物', 'file-text',
    recent.map((a) => btn('artifacts', icon('file-text') +
      '<span class="grow ellipsis">' + esc(a.meta?.name || a.type || artifactName(a)) + '</span>' +
      '<small>' + esc(artifactMime(a).split('/').pop()) + '</small>', 'ins-row ins-line', '', '在产物页查看')).join('') +
    (arts.length > 3 ? btn('artifacts', '查看全部 ' + arts.length + ' 个产物' + icon('chevron-right'), 'ins-link') : ''),
    ib('artifacts', 'arrow-up-right', '打开产物页'))
}

function insChangesGroup() {
  const key = workspaceKey(envIdOf(s), s.cwd) + '::' + (s.worktree?.baseCommit || '')
  if (overviewSummaryKey !== key || overviewSummaryOwner !== id) {
    overviewSummaryKey = key; overviewSummaryOwner = id; overviewSummary = null
    void loadOverviewSummary(key)
  }
  const sum = overviewSummary
  if (!sum || (!sum.files && !sum.added && !sum.removed)) return '<div class="ins-changes-slot"></div>'
  const label = sum.branch || project(s.cwd).name
  return '<section class="ins-group ins-changes-slot"><header class="ins-head">' + icon('git-compare-arrows') +
    '<h3>变更摘要</h3><span class="grow"></span></header>' +
    btn('changes', icon('git-branch') + '<span class="grow ellipsis">' + esc(label) + '</span>' +
      (sum.added ? '<em class="ins-plus">+' + sum.added + '</em>' : '') +
      (sum.removed ? '<em class="ins-minus">−' + sum.removed + '</em>' : '') +
      '<small>' + sum.files + ' 文件</small>', 'ins-row ins-line', '', '查看变更详情') + '</section>'
}

async function loadOverviewSummary(key) {
  const owner = id
  // 环境未连接时不自动拉起连接（离线仍可看历史）；摘要留空即隐藏。
  if (!envReady(envIdOf(s))) return
  try {
    let sum = null
    if (s.worktree?.path === s.cwd && s.worktree?.baseCommit) {
      const r = await api('branch_diff', { id: owner, sessionId: owner })
      sum = { files: r.files?.length || 0, added: r.added || 0, removed: r.removed || 0, branch: r.gitBranch }
    } else {
      const r = await api('git_changes', { id: owner, scope: 'uncommitted', listOnly: true })
      sum = { files: r.total || 0, added: 0, removed: 0, branch: gitInfo.current }
    }
    if (owner !== id || overviewSummaryKey !== key || overviewSummaryOwner !== owner) return
    overviewSummary = sum
    const box = $('#inspector .ins-changes-slot')
    if (box) { box.outerHTML = insChangesGroup(); localIcons($('#inspector')) }
    else if (mode === 'chat' && !draft && panelMode === 'overview') inspector()
  } catch { /* 非 Git 目录 / 离线：隐藏摘要 */ }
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
  if (!items.length) { box.innerHTML = '<p class="ins-empty">当前会话没有产物。Agent 生成的报告、图片与文件会出现在这里。</p>'; return }
  const groups = groupBy(items.map((a, i) => ({ a, i })), ({ a }) => artifactCategory(a))
  box.innerHTML = [...groups].map(([cat, list]) =>
    '<section class="ins-group ins-artifacts"><header class="ins-head">' + icon('package-open') +
    '<h3>' + esc(cat) + '</h3><span class="grow"></span><span class="ins-count">' + list.length + '</span></header>' +
    list.map(({ a, i }) => {
      const source = a.runId
        ? '工作流运行 ' + a.runId.slice(0, 8) + (a.nodeId ? ' · ' + a.nodeId : '')
        : '对话产物'
      return '<div class="ins-artifact">' + artifactCard(a, 'art:' + i) +
        '<div class="ins-artifact-src"><small>' + esc(source) + '</small>' +
        btn('artsource', '定位来源' + icon('locate-fixed'), 'ins-link tiny', 'art:' + i) + '</div></div>'
    }).join('') + '</section>').join('')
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
    ib('terminalmax', terminalMax ? 'minimize-2' : 'maximize-2', terminalMax ? '还原' : '最大化终端', '', 'tiny') +
    '</div>' +
    '<div class="terminal-meta"><span>' + icon(envIcon(envOf(envId)?.type)) + esc(envName(envId)) + envDot(envId) + '</span>' +
    '<span class="ellipsis" title="' + esc(active?.cwd || s.cwd) + '">' + icon('folder') + esc(active?.cwd || s.cwd) + '</span></div>' +
    (active && active.cwd !== s.cwd ? '<p class="hint">终端仍在旧目录：' + esc(active.cwd) + '。可新建终端进入当前目录。</p>' : '') +
    (offline ? '<div class="ins-notice warn">' + icon('wifi-off') +
      '<div class="grow"><b>环境未连接</b><p>终端不可用，历史输出仍可查看。</p></div>' +
      ib('envreconnect', 'rotate-cw', '重连环境', envId, 'tiny') + '</div>' : '') +
    (terminalId
      ? '<pre class="terminal-output" data-terminal="' + esc(terminalId) + '">' + esc(terminalBuffers.get(terminalId)?.text || '') + '</pre>' +
        '<div class="terminal-keys">' +
        ['Ctrl+C', 'Ctrl+D', 'Tab', '↑', '↓'].map((key) => btn('terminalkey', key, 'outline tiny', key)).join('') +
        ib('terminalretry', 'rotate-cw', '重新读取输出；终端已结束时新建', terminalId, 'tiny') +
        '</div>' +
        '<div class="terminal-input"><span>$</span><input id="terminalInput" autocomplete="off" spellcheck="false" placeholder="输入命令，Enter 执行"' + (offline ? ' disabled' : '') + '></div>'
      : '<p class="ins-empty">打开一个交互终端。终端由你直接控制，模型不会自动读取输出。</p>')
}
function applyTerminalMax() {
  layout.classList.toggle('terminal-max', terminalMax)
  if (terminalMax) layout.classList.remove('rightOff')
}