// Unified management surfaces for capabilities that already exist in the host.
// This file is loaded before app.js; functions resolve app.js globals at call time.
let managementPluginItems = []
let managementTaskItems = []
let managementTaskFilter = 'active'
let managementLoading = ''

const taskStatusNames = {
  submitting: '提交中', submitted: '已提交', running: '运行中', completed: '已完成',
  failed: '失败', unknown: '状态不明', cancel_requested: '取消中', cancelled: '已取消', cancelled_local: '本地已取消',
}
const taskTerminalStatuses = new Set(['completed', 'failed', 'cancelled', 'cancelled_local'])
const taskActiveStatuses = new Set(['submitting', 'submitted', 'running', 'unknown', 'cancel_requested'])

function managementTaskRows() {
  const items = managementTaskItems.filter((task) => managementTaskFilter === 'all' || (managementTaskFilter === 'active' ? taskActiveStatuses.has(task.status) : taskTerminalStatuses.has(task.status)))
  if (!items.length) return '<div class="empty-state"><p>没有符合条件的异步任务</p><small>视频等耗时媒体任务会在这里统一跟踪。</small></div>'
  return items.map((task) => {
    const terminal = taskTerminalStatuses.has(task.status)
    const cost = task.costKnown ? String(task.cost) : '未知'
    return '<div class="provider-row task-row"><div class="grow"><div><b>' + esc(task.kind || '任务') + '</b> <span class="tag ' + (terminal ? 'gray' : 'ok') + '">' + esc(taskStatusNames[task.status] || task.status) + '</span></div>' +
      '<small class="ellipsis">' + esc([task.provider, task.model].filter(Boolean).join(' · ') || task.id) + '</small>' +
      '<small>更新 ' + new Date(task.updatedAt || task.createdAt || Date.now()).toLocaleString('zh-CN') + ' · 费用 ' + esc(cost) + '</small></div>' +
      '<div class="row">' + btn('taskdetail', '详情', 'outline tiny', task.id) + btn('taskpoll', '刷新', 'outline tiny', task.id) +
      (task.status === 'unknown' ? btn('taskreconcile', '对账恢复', 'outline tiny', task.id) : '') +
      (!terminal ? btn('taskcancel', '取消', 'outline tiny danger', task.id) : '') + '</div></div>'
  }).join('')
}

function pluginsSettingsHtml() {
  const items = managementPluginItems
  return '<div class="row"><div class="grow"><h3>插件管理</h3><p class="hint">安装、启停、回滚与卸载扩展。安装脚本会单独要求确认。</p></div>' +
    btn('plugininstall', icon('plus') + '安装本地插件', 'primary') + btn('pluginrefresh', icon('refresh-cw') + '刷新', 'outline') + '</div>' +
    (items.length ? items.map((plugin) => {
      const enabled = plugin.enabled !== false
      return '<div class="provider-block plugin-row"><div class="grow"><div><b>' + esc(plugin.id) + '</b> <span class="tag ' + (enabled ? 'ok' : 'gray') + '">' + (enabled ? '已启用' : '已停用') + '</span> <span class="tag gray">' + esc(plugin.kind || 'extension') + '</span></div>' +
        '<small>' + esc([plugin.version ? 'v' + plugin.version : '', plugin.trust || '', plugin.source || ''].filter(Boolean).join(' · ')) + '</small>' +
        (plugin.error ? '<p class="error">' + esc(plugin.error) + '</p>' : '') + '</div>' +
        '<div class="row">' + btn(enabled ? 'plugindisable' : 'pluginenable', enabled ? '停用' : '启用', 'outline tiny', plugin.id) +
        (plugin.prevBackup ? btn('pluginrollback', '回滚', 'outline tiny', plugin.id) : '') +
        btn('pluginuninstall', '卸载', 'outline tiny danger', plugin.id) + '</div></div>'
    }).join('') : '<div class="empty-state"><p>尚未安装插件</p><small>可从包含 manifest.json 的本地目录安装。</small></div>')
}

function tasksSettingsHtml() {
  return '<div class="row"><div class="grow"><h3>异步任务中心</h3><p class="hint">统一查看、刷新、对账和取消耗时任务。状态不明时只查询远端，不会自动重复提交。</p></div>' +
    btn('taskrefresh', icon('refresh-cw') + '刷新', 'outline') + '</div>' +
    '<div class="row task-filters">' + [['active', '进行中'], ['terminal', '已结束'], ['all', '全部']].map(([key, label]) => btn('taskfilter', label, managementTaskFilter === key ? 'primary tiny' : 'outline tiny', key)).join('') + '</div>' +
    managementTaskRows()
}

function openPluginInstallDialog() {
  show('安装本地插件', '<p class="hint">来源目录必须包含 manifest.json。当前在线索引尚未启用。</p>' +
    field('path', '插件目录', '', '/workspace/wormdesk/tools/wyrm/extensions/example'), '检查并安装', async (p) => {
      const source = { type: 'dir', path: String(p.path || '').trim() }
      try {
        const result = await api('plugin_install', { source })
        await loadManagementCategory('extensions')
        toast('已安装插件 ' + result.id)
      } catch (error) {
        if (error.code !== 'APPROVAL') throw error
        const manifest = error.manifest || {}
        show('确认安装脚本', '<p>插件 <b>' + esc(manifest.id || '') + '</b> 包含安装脚本。</p>' +
          '<pre class="output">' + esc(JSON.stringify(manifest.scripts || {}, null, 2)) + '</pre>' +
          '<p class="hint">安装脚本将在本机执行。确认来源可信后再继续。</p>', '确认安装', async () => {
          const result = await api('plugin_install', { source, approved: true })
          await loadManagementCategory('extensions')
          toast('已安装插件 ' + result.id)
        })
        return false
      }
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
  api('mcp_inspect', { name }).then((item) => {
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
  api('flow_archive_list').then((result) => {
    const items = result.items || []
    show('已归档工作流', items.length ? items.map((workflow) => '<div class="provider-row"><div class="grow"><b>' + esc(workflow.name || workflow.id) + '</b><small>' + esc(workflow.id) + ' · ' + (workflow.nodes?.length || 0) + ' 个节点</small></div>' + btn('flowrestore', '恢复', 'outline tiny', workflow.id) + '</div>').join('') : '<p class="hint">没有已归档工作流。</p>', '关闭', null)
  }).catch((error) => toast('读取归档失败：' + error.message))
}

async function loadManagementCategory(category) {
  if (managementLoading === category) return
  managementLoading = category
  try {
    if (category === 'extensions') {
      managementPluginItems = await api('plugin_list')
      if (modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'extensions') renderSettingsPanel()
    } else if (category === 'tasks') {
      managementTaskItems = await api('task_list')
      if (modal.open && modal.classList.contains('settings-modal') && settingsCategory === 'tasks') renderSettingsPanel()
    }
  } catch (error) {
    if (modal.open && settingsCategory === category) toast('加载失败：' + error.message)
  } finally { managementLoading = '' }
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
