// Unified management surfaces for capabilities that already exist in the host.
// This file is loaded before app.js; functions resolve app.js globals at call time.
let managementPluginItems = []
let managementTaskItems = []
let managementTaskFilter = 'active'
const managementLoading = new Set()
const managementLoadSeq = new Map()
let managementDialogSeq = 0
function asyncDialogAllowed(seq, wasSettings, category) {
  if (seq !== managementDialogSeq) return false
  if (wasSettings) return modal.open && modal.classList.contains('settings-modal') && settingsCategory === category
  return !modal.open
}

const taskStatusNames = {
  submitting: '提交中', submitted: '已提交', running: '运行中', completed: '已完成',
  failed: '失败', unknown: '状态不明', cancel_requested: '取消中', cancelled: '已取消', cancelled_local: '本地已取消',
}
const taskTerminalStatuses = new Set(['completed', 'failed', 'cancelled', 'cancelled_local'])
const taskActiveStatuses = new Set(['submitting', 'submitted', 'running', 'unknown', 'cancel_requested'])

const managementMoreButton = (kind, id, title = '更多操作') =>
  '<button type="button" class="icon-btn tiny settings-more-btn" data-mgmt-menu="' + esc(kind) + '" data-v="' + esc(id) +
  '" title="' + esc(title) + '" aria-label="' + esc(title) + '" aria-haspopup="menu">' + icon('ellipsis') + '</button>'

function managementMenuItems(kind, id) {
  if (kind === 'plugin') {
    const plugin = managementPluginItems.find((item) => item.id === id)
    const items = []
    if (plugin?.prevBackup) items.push({ label: '回滚到上一版本', icon: 'rotate-ccw', action: 'pluginrollback', value: id })
    if (items.length) items.push({ divider: true })
    items.push({ label: '卸载插件', icon: 'trash-2', action: 'pluginuninstall', value: id, danger: true })
    return items
  }
  if (kind === 'task') {
    const task = managementTaskItems.find((item) => item.id === id)
    const items = [{ label: '刷新状态', icon: 'refresh-cw', action: 'taskpoll', value: id }]
    if (task?.status === 'unknown') items.push({ label: '对账恢复', icon: 'activity', action: 'taskreconcile', value: id })
    return items
  }
  if (kind === 'preset') return [{ label: '删除预设', icon: 'trash-2', action: 'presetdelete', value: id, danger: true }]
  if (kind === 'agentpreset') {
    const preset = (typeof data !== 'undefined' ? data.settings?.agentPresets || [] : []).find((item) => item.id === id)
    return [
      { label: preset?.enabled ? '停用预设' : '启用预设', icon: preset?.enabled ? 'pause' : 'play', action: 'agentpresettoggle', value: id },
      { label: '复制预设', icon: 'copy', action: 'agentpresetduplicate', value: id },
      { divider: true },
      { label: '删除预设', icon: 'trash-2', action: 'agentpresetdelete', value: id, danger: true },
    ]
  }
  if (kind === 'model') return [{ label: '移除模型', icon: 'trash-2', action: 'removemodel', value: id, danger: true }]
  return []
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest?.('[data-mgmt-menu]')
  if (!trigger) return
  const items = managementMenuItems(trigger.dataset.mgmtMenu, trigger.dataset.v || '')
  if (!items.length || typeof openMenu !== 'function') return
  event.preventDefault()
  event.stopImmediatePropagation()
  openMenu(items, trigger, 'mgmt-menu')
})

function managementTaskRows() {
  const items = managementTaskItems.filter((task) => managementTaskFilter === 'all' || (managementTaskFilter === 'active' ? taskActiveStatuses.has(task.status) : taskTerminalStatuses.has(task.status)))
  if (!items.length) return '<div class="empty-state"><p>没有符合条件的异步任务</p><small>视频等耗时媒体任务会在这里统一跟踪。</small></div>'
  return items.map((task) => {
    const terminal = taskTerminalStatuses.has(task.status)
    const cost = task.costKnown ? String(task.cost) : '未知'
    return '<div class="provider-row task-row"><div class="grow"><div><b>' + esc(task.kind || '任务') + '</b> <span class="tag ' + (terminal ? 'gray' : 'ok') + '">' + esc(taskStatusNames[task.status] || task.status) + '</span></div>' +
      '<small class="ellipsis">' + esc([task.provider, task.model].filter(Boolean).join(' · ') || task.id) + '</small>' +
      '<small>更新 ' + (task.updatedAt || task.createdAt ? new Date(task.updatedAt || task.createdAt).toLocaleString('zh-CN') : '—') + ' · 费用 ' + esc(cost) + '</small></div>' +
      '<div class="row">' + btn('taskdetail', '详情', 'outline tiny', task.id) +
      (!terminal ? btn('taskcancel', '取消', 'outline tiny danger', task.id) : '') + managementMoreButton('task', task.id) + '</div></div>'
  }).join('')
}

function pluginKindLabel(kind) {
  return ({ instructions: '声明式指令', tool: '工具', 'workflow-pack': '工作流包', hook: '钩子', extension: '扩展' })[kind] || kind || '扩展'
}

function pluginContributionsHtml(contributions) {
  const list = Array.isArray(contributions) ? contributions : []
  if (!list.length) return '<p class="hint">无声明贡献。</p>'
  return '<ul>' + list.map((item) => '<li><span class="tag gray">' + esc(pluginKindLabel(item?.kind || '贡献')) + '</span> ' + esc(item?.path || '') + '</li>').join('') + '</ul>'
}

function pluginsSettingsHtml() {
  const items = managementPluginItems
  return '<div class="row"><div class="grow"><h3>插件管理</h3><p class="hint">先预检本地 manifest.json，再显式安装；安装默认停用，启用范围为当前用户（用户级）。预检与安装不执行代码或安装脚本，只有显式启用后才贡献指令或工具。</p></div>' +
    btn('plugininstall', icon('plus') + '预检本地插件', 'primary') + btn('pluginrefresh', icon('refresh-cw') + '刷新', 'outline') + '</div>' +
    (items.length ? items.map((plugin) => {
      const enabled = plugin.enabled !== false
      const kind = pluginKindLabel(plugin.kind)
      const contributions = Array.isArray(plugin.contributions) ? plugin.contributions : []
      const diagnostics = Array.isArray(plugin.diagnostics) ? plugin.diagnostics.map((d) => typeof d === 'string' ? d : d?.message).filter(Boolean) : []
      return '<div class="provider-block plugin-row"><div class="grow"><div><b>' + esc(plugin.name || plugin.id) + '</b> <span class="tag ' + (enabled ? 'ok' : 'gray') + '">' + (enabled ? '已启用' : '已停用') + '</span> <span class="tag gray">' + esc(kind) + '</span> <span class="tag gray">用户级</span></div>' +
        (plugin.name && plugin.name !== plugin.id ? '<small>' + esc(plugin.id) + '</small>' : '') +
        (plugin.description ? '<small>' + esc(plugin.description) + '</small>' : '') +
        '<small>' + esc([plugin.version ? 'v' + plugin.version : '', plugin.trust || '', plugin.source || ''].filter(Boolean).join(' · ')) + '</small>' +
        (contributions.length ? '<small>贡献：' + esc(contributions.map((item) => [item?.kind, item?.path].filter(Boolean).join(' · ')).filter(Boolean).join('；')) + '</small>' : '') +
        (plugin.error ? '<p class="error">' + esc(plugin.error) + '</p>' : '') +
        (diagnostics.length ? '<p class="error">' + esc(diagnostics.join('；')) + '</p>' : '') + '</div>' +
        '<div class="row">' + btn(enabled ? 'plugindisable' : 'pluginenable', enabled ? '停用' : '启用', 'outline tiny', plugin.id) +
        managementMoreButton('plugin', plugin.id) + '</div></div>'
    }).join('') : '<div class="empty-state"><p>尚未安装插件</p><small>可从包含 manifest.json 的本地目录预检并安装。</small></div>')
}

function tasksSettingsHtml() {
  return '<div class="row"><div class="grow"><h3>异步任务中心</h3><p class="hint">统一查看、刷新、对账和取消耗时任务。状态不明时只查询远端，不会自动重复提交。</p></div>' +
    btn('taskrefresh', icon('refresh-cw') + '刷新', 'outline') + '</div>' +
    '<div class="row task-filters">' + [['active', '进行中'], ['terminal', '已结束'], ['all', '全部']].map(([key, label]) =>
      '<button type="button" class="btn outline tiny' + (managementTaskFilter === key ? ' active' : '') +
      '" data-a="taskfilter" data-v="' + key + '" aria-pressed="' + (managementTaskFilter === key) + '">' + label + '</button>').join('') + '</div>' +
    managementTaskRows()
}

function pluginPreviewHtml(preview, source) {
  const diagnostics = Array.isArray(preview?.diagnostics) ? preview.diagnostics : []
  const contributions = Array.isArray(preview?.contributions) ? preview.contributions : []
  const canInstall = preview?.canInstall !== false
  const installed = preview?.enabled === true
  const meta = [
    preview?.id || '',
    preview?.version ? 'v' + preview.version : '',
    pluginKindLabel(preview?.kind),
  ].filter(Boolean).map((item) => '<span class="tag gray">' + esc(item) + '</span>').join(' ')
  const executable = preview?.executable === true
  const scope = preview?.scope === 'user' || !preview?.scope ? '用户级' : String(preview.scope)
  return '<div class="plugin-preview">' +
    '<div class="provider-row"><div class="grow"><b>' + esc(preview?.name || preview?.id || '未命名插件') + '</b>' +
      (preview?.description ? '<small>' + esc(preview.description) + '</small>' : '') + '</div>' +
      '<span class="tag ' + (installed ? 'ok' : 'gray') + '">' + (installed ? '当前已启用' : '当前未启用') + '</span></div>' +
    '<div class="row plugin-preview-meta">' + meta + '<span class="tag gray">' + esc(scope) + '</span>' +
      (executable ? '<span class="tag gray">可执行扩展</span>' : '<span class="tag ok">声明式数据</span>') + '</div>' +
    '<h4>来源</h4><code class="plugin-preview-source">' + esc(preview?.source || source?.path || '') + '</code>' +
    '<h4>声明贡献</h4>' + pluginContributionsHtml(contributions) +
    '<h4>诊断</h4>' + (diagnostics.length
      ? '<ul class="plugin-preview-diag">' + diagnostics.map((item) => '<li>' + esc(typeof item === 'string' ? item : item?.message || '') + '</li>').join('') + '</ul>'
      : '<p class="hint">无诊断。</p>') +
    (executable
      ? '<p class="hint">该插件为可执行扩展（非纯声明式数据）；预检不加载入口或执行代码，安装脚本不会执行；请确认来源可信。</p>'
      : '<p class="hint">该插件为纯声明式数据，不包含可执行代码；启用范围为当前用户（用户级），只有显式启用后才会贡献。</p>') +
    '<p class="hint">安装后默认停用，版本升级不会静默授予；请安装后在列表显式启用。</p>' +
    (canInstall ? '' : '<p class="hint">当前不可安装：请先处理上述诊断。</p>') +
    '</div>'
}

function openPluginPreviewDialog(preview, source, { returnToSettings = false } = {}) {
  const canInstall = preview?.canInstall !== false
  show('插件预检结果', pluginPreviewHtml(preview, source), canInstall ? '安装插件' : null, async () => {
    try {
      const result = await api('plugin_install', { source })
      await loadManagementCategory('extensions')
      toast('已安装插件 ' + result.id + '（默认停用，请在列表显式启用）')
      if (returnToSettings && typeof openSettingsPanel === 'function') {
        openSettingsPanel('extensions')
        return false
      }
    } catch (error) {
      if (error.code === 'APPROVAL') throw Error('该插件包含安装脚本；当前仅支持声明式插件，未执行安装脚本')
      throw error
    }
  })
}

function openPluginInstallDialog() {
  const seq = ++managementDialogSeq
  const wasSettings = modal.open && modal.classList.contains('settings-modal')
  const category = wasSettings ? settingsCategory : ''
  show('预检本地插件', '<p class="hint">来源目录必须包含 manifest.json。预检只读取清单与声明文件，不执行代码或安装脚本；安装后默认停用，启用范围为当前用户（用户级），需在列表显式启用。</p>' +
    field('path', '插件目录', '', '例如 /path/to/plugin', 'text'), '预检', async (p) => {
      const dialogForm = modal.querySelector('form')
      const source = { type: 'dir', path: String(p.path || '').trim() }
      if (!source.path) throw Error('请输入插件目录')
      let preview
      try {
        preview = await api('plugin_preview', { source })
      } catch (error) {
        throw Error('预检失败：' + (error.message || String(error)))
      }
      if (seq !== managementDialogSeq || !modal.open || !dialogForm?.isConnected) return false
      openPluginPreviewDialog(preview, source, { returnToSettings: wasSettings && category === 'extensions' })
      return false
    })
}

function openTaskDetailDialog(taskId) {
  const task = managementTaskItems.find((item) => item.id === taskId)
  if (!task) return toast('任务不存在')
  const details = {
    id: task.id, status: task.status, kind: task.kind, provider: task.provider, model: task.model,
    owner: task.owner, runId: task.runId, nodeId: task.nodeId, remoteId: task.remoteId,
    cost: task.cost, costKnown: task.costKnown, error: task.error, result: task.result,
    createdAt: task.createdAt, updatedAt: task.updatedAt,
  }
  show('异步任务详情', '<pre class="output">' + esc(JSON.stringify(details, null, 2)) + '</pre>', '关闭', null)
}

function openMcpEditDialog(name) {
  const seq = ++managementDialogSeq
  const wasSettings = modal.open && modal.classList.contains('settings-modal')
  const category = wasSettings ? settingsCategory : ''
  api('mcp_inspect', { name }).then((item) => {
    if (!asyncDialogAllowed(seq, wasSettings, category)) return
    const stdio = !!item.server?.command
    show('编辑 MCP · ' + name,
      '<input type="hidden" name="name" value="' + esc(name) + '">' +
      '<label>传输方式</label><select name="transport"><option value="http"' + (!stdio ? ' selected' : '') + '>Streamable HTTP</option><option value="stdio"' + (stdio ? ' selected' : '') + '>stdio</option></select>' +
      '<div data-mcp-transport="http"><label>HTTP 服务地址</label><input name="url" value="' + esc(item.server?.url || '') + '" placeholder="http://localhost:3001/mcp"></div>' +
      '<div data-mcp-transport="stdio"><label>启动命令</label><input name="command" value="' + esc(item.server?.command || '') + '"><label>启动参数（每行一个）</label><textarea name="args" rows="4">' + esc((item.server?.args || []).join('\n')) + '</textarea></div>' +
      '<label>工具加载方式</label><select name="exposure">' + [['direct', '直接加载'], ['deferred', '按需加载'], ['codemode', '代码调用'], ['hidden', '隐藏']].map(([value, label]) => '<option value="' + value + '"' + (item.server?.exposure === value ? ' selected' : '') + '>' + label + '</option>').join('') + '</select>' +
      '<label class="branch-check"><input type="checkbox" name="enabled" ' + (item.enabled ? 'checked' : '') + '> 启用此服务</label>',
      '保存', async (p) => {
        p.update = true
        p.enabled = p.enabled === 'on'
        p.args = String(p.args || '').split('\n').map((line) => line.trim()).filter(Boolean)
        await api('mcp', p)
        render()
        toast('MCP 服务已更新')
      })
    const transport = modal.querySelector('[name=transport]')
    const sync = () => modal.querySelectorAll('[data-mcp-transport]').forEach((box) => { box.hidden = box.dataset.mcpTransport !== transport.value })
    transport.onchange = sync
    sync()
  }).catch((error) => toast('读取 MCP 配置失败：' + error.message))
}

function openWorkflowArchiveDialog() {
  const seq = ++managementDialogSeq
  const wasSettings = modal.open && modal.classList.contains('settings-modal')
  const category = wasSettings ? settingsCategory : ''
  api('flow_archive_list').then((result) => {
    if (!asyncDialogAllowed(seq, wasSettings, category)) return
    const items = result.items || []
    show('已归档工作流', items.length ? items.map((workflow) => '<div class="provider-row"><div class="grow"><b>' + esc(workflow.name || workflow.id) + '</b><small>' + esc(workflow.id) + ' · ' + (workflow.nodes?.length || 0) + ' 个节点</small></div>' + btn('flowrestore', '恢复', 'outline tiny', workflow.id) + '</div>').join('') : '<p class="hint">没有已归档工作流。</p>', '关闭', null)
  }).catch((error) => toast('读取归档失败：' + error.message))
}

async function loadManagementCategory(category) {
  if (managementLoading.has(category)) return
  managementLoading.add(category)
  const seq = (managementLoadSeq.get(category) || 0) + 1
  managementLoadSeq.set(category, seq)
  try {
    if (category === 'extensions') {
      const items = await api('plugin_list')
      if (managementLoadSeq.get(category) !== seq) return
      managementPluginItems = Array.isArray(items) ? items : []
      if (modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'extensions') renderSettingsPanel()
    } else if (category === 'tasks') {
      const items = await api('task_list')
      if (managementLoadSeq.get(category) !== seq) return
      managementTaskItems = Array.isArray(items) ? items : []
      if (modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'tasks') renderSettingsPanel()
    }
  } catch (error) {
    if (managementLoadSeq.get(category) === seq && modal.open && settingsCategory === category) toast('加载失败：' + error.message)
  } finally { managementLoading.delete(category) }
}

window.ManagementUI = {
  pluginsHtml: pluginsSettingsHtml,
  tasksHtml: tasksSettingsHtml,
  load: loadManagementCategory,
  installPlugin: openPluginInstallDialog,
  taskDetail: openTaskDetailDialog,
  editMcp: openMcpEditDialog,
  workflowArchive: openWorkflowArchiveDialog,
  refreshTasks: () => loadManagementCategory('tasks'),
  refreshPlugins: () => loadManagementCategory('extensions'),
}
