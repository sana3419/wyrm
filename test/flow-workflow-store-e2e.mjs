import { register } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(ROOT)
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-store-'))
const port = 4395
const writeWorkflow = (base, id, workflow) => {
  const dir = path.join(home, base, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(workflow))
}
writeWorkflow('workflows', 'legacy', { name: '旧版工作流', nodes: [{ id: 'scan', kind: 'files', title: '扫描文件' }], edges: [] })
writeWorkflow('flows', 'migrated', { id: 'migrated', name: '迁移 Flow', version: 1, nodes: [{ id: 's', kind: 'set', params: { value: 'migrated' } }], edges: [] })
writeWorkflow('workflows', 'conflict', { id: 'conflict', name: '旧版冲突', nodes: [{ id: 'scan', kind: 'files', title: '扫描文件' }], edges: [] })
writeWorkflow('flows', 'conflict', { id: 'conflict', name: '不应覆盖', version: 1, nodes: [{ id: 's', kind: 'set', params: { value: 'wrong' } }], edges: [] })
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) }
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:' + port + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (!r.ok) throw Object.assign(Error(j.payload?.error || ('HTTP ' + r.status)), { code: j.payload?.code })
  return j.payload
}
const state = async () => (await (await fetch('http://127.0.0.1:' + port + '/state')).json()).payload
let child = null
let childLog = ''
const start = async () => {
  childLog = ''
  child = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: ROOTP, env: { ...process.env, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => { childLog += chunk })
  child.stderr.on('data', (chunk) => { childLog += chunk })
  for (let i = 0; i < 100; i++) {
    if (child.exitCode != null) throw Error('测试服务提前退出: ' + childLog)
    try { const r = await fetch('http://127.0.0.1:' + port + '/state'); if (r.ok) return } catch {}
    await delay(50)
  }
  throw Error('测试服务启动超时: ' + childLog)
}
const stop = async () => {
  if (!child || child.exitCode != null) return
  child.kill('SIGTERM')
  await Promise.race([once(child, 'exit'), delay(3000)])
  if (child.exitCode == null) { child.kill('SIGKILL'); await once(child, 'exit').catch(() => {}) }
}
try {
  await start()
  const flows = await api('flow_list')
  ok('Flow 列表包含旧工作流', flows.some((w) => w.id === 'legacy'), JSON.stringify(flows.map((w) => w.id)))
  ok('flows 临时目录回填到统一 store', flows.some((w) => w.id === 'migrated' && w.schema === 'wyrm-flow-v1'))
  ok('迁移不覆盖同 ID 旧工作流', flows.find((w) => w.id === 'conflict')?.name === '旧版冲突')
  ok('临时源文件保留', fs.existsSync(path.join(home, 'flows', 'migrated', 'workflow.json')))
  const snap = await state()
  ok('目录与画布列表同源', JSON.stringify(snap.workflows.map((w) => w.id).sort()) === JSON.stringify(flows.map((w) => w.id).sort()))

  const workflow = { id: 'unified-flow', name: '统一保存', version: 1, nodes: [{ id: 's', kind: 'set', params: { value: 1 } }], edges: [] }
  const v1 = await api('flow_save', { workflow })
  ok('首次保存写入 workflows', v1.version === 1 && fs.existsSync(path.join(home, 'workflows', 'unified-flow', 'workflow.json')))
  ok('不再写入 flows', !fs.existsSync(path.join(home, 'flows', 'unified-flow')))
  const v2 = await api('flow_save', { workflow: { ...workflow, nodes: [{ id: 's', kind: 'set', params: { value: 2 } }] } })
  ok('内容变化生成新版本', v2.version === 2, JSON.stringify(v2))
  const versions = await api('flow_versions', { id: workflow.id })
  ok('历史版本可列举', versions.length === 1 && versions[0].version === 1, JSON.stringify(versions))
  const old = await api('flow_version_get', { id: workflow.id, version: 1 })
  ok('历史版本内容可读取', old.nodes[0].params.value === 1)
  const restored = await api('flow_restore', { id: workflow.id, version: 1 })
  ok('恢复版本生成新当前版本', restored.version === 3 && restored.nodes[0].params.value === 1, JSON.stringify(restored))
  const run = await api('flow_run', { id: workflow.id, params: {} })
  ok('统一目录中的 Flow 可运行', run.outputs === 1, JSON.stringify(run.outputs))
  let legacyRejected = false
  try { await api('flow_run', { id: 'legacy', params: {} }) } catch (e) { legacyRejected = /旧版工作流/.test(e.message) }
  ok('旧版工作流不会被 Flow 引擎误执行', legacyRejected)

  await stop()
  await start()
  const after = await api('flow_list')
  ok('重启迁移幂等', after.filter((w) => w.id === 'migrated').length === 1 && after.some((w) => w.id === 'unified-flow'))
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  await stop()
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
