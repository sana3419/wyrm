import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-management-lifecycle-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-management-proj-'))
const port = await new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)) })
})
const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
  cwd: root,
  env: { ...process.env, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', WYRM_BACKEND_BUNDLE: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => { if (condition) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) } }
const api = async (action, params = {}) => {
  const response = await fetch('http://127.0.0.1:' + port + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const json = await response.json()
  if (!response.ok) throw Object.assign(Error(json.payload?.error || json.error), { code: json.payload?.code })
  return json.payload
}
const state = async () => (await (await fetch('http://127.0.0.1:' + port + '/state')).json()).payload
try {
  const deadline = Date.now() + 15000
  let ready = false
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw Error('服务提前退出：' + output)
    try { if ((await fetch('http://127.0.0.1:' + port + '/state')).ok) { ready = true; break } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!ready) throw Error('服务未就绪：' + output)

  await api('mcp', { name: 'mgmt-mcp', transport: 'http', url: 'http://127.0.0.1:9/mcp', exposure: 'direct' })
  const inspected = await api('mcp_inspect', { name: 'mgmt-mcp' })
  ok('MCP 配置可读取', inspected.server?.url === 'http://127.0.0.1:9/mcp')
  await api('mcp', { name: 'mgmt-mcp', transport: 'http', url: 'http://127.0.0.1:9/mcp', exposure: 'deferred', update: true, enabled: true })
  await api('mcp_set_enabled', { name: 'mgmt-mcp', enabled: false })
  let snapshot = await state()
  ok('MCP 可就地更新并停用', snapshot.catalog.mcp.find((item) => item.name === 'mgmt-mcp')?.enabled === false && snapshot.catalog.mcp.find((item) => item.name === 'mgmt-mcp')?.exposure === 'deferred')
  await api('mcp_set_enabled', { name: 'mgmt-mcp', enabled: true })
  await api('mcp_delete', { name: 'mgmt-mcp' })

  await api('skill', { name: 'mgmt-skill', body: '临时技能正文' })
  ok('技能可创建', (await state()).skills.includes('mgmt-skill'))
  await api('skill_delete', { name: 'mgmt-skill' })
  ok('技能可移除', !(await state()).skills.includes('mgmt-skill'))

  const workflow = { id: 'mgmt-flow', name: '管理生命周期', nodes: [{ id: 's', kind: 'set', params: { value: 1 } }], edges: [] }
  await api('flow_save', { workflow })
  await api('flow_archive', { id: workflow.id })
  ok('工作流可归档', !(await api('flow_list')).some((item) => item.id === workflow.id))
  ok('归档列表可读取', (await api('flow_archive_list')).items.some((item) => item.id === workflow.id))
  await api('flow_unarchive', { id: workflow.id })
  ok('工作流可恢复', (await api('flow_list')).some((item) => item.id === workflow.id))
  await api('flow_publish', { id: workflow.id })
  ok('工作流可发布为工具', (await api('plugin_list')).some((item) => item.id === 'wf-' + workflow.id))
  await api('flow_delete', { id: workflow.id })
  ok('工作流可删除并清理发布工具', !(await api('flow_list')).some((item) => item.id === workflow.id) && !(await api('plugin_list')).some((item) => item.id === 'wf-' + workflow.id))

  await api('project', { path: proj, environmentId: 'local' })
  const main = await api('new', { cwd: proj, environmentId: 'local' })
  const branch = await api('create_branch_advanced', { id: main, mode: 'blank', workspace: { mode: 'shared' }, task: '暂存任务', start: false })
  snapshot = await state()
  const branchSession = snapshot.sessions.find((item) => item.id === branch.sessionId)
  ok('分支任务可暂存且不执行', branchSession.task?.status === 'created' && branchSession.task?.task === '暂存任务' && !snapshot.busy.includes(branch.sessionId))
  await api('branch_task_save', { sessionId: branch.sessionId, task: '更新后的暂存任务' })
  snapshot = await state()
  ok('分支暂存任务可编辑', snapshot.sessions.find((item) => item.id === branch.sessionId)?.task?.task === '更新后的暂存任务')
  await api('branch_task_clear', { sessionId: branch.sessionId })
  snapshot = await state()
  ok('分支暂存任务可清除', !snapshot.sessions.find((item) => item.id === branch.sessionId)?.task)
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  child.kill('SIGTERM')
  await new Promise((resolve) => { if (child.exitCode != null) resolve(); else child.once('exit', resolve) })
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
