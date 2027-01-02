import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'

const root = path.resolve(import.meta.dirname, '..')
const bundleFile = path.join(root, 'packages', 'coding-agent', 'dist', 'core', 'workbench', 'http.bundle.mjs')
const bundleSource = fs.readFileSync(bundleFile, 'utf8')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-backend-bundle-'))
const port = await new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)) })
})
const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
  cwd: root,
  env: { ...process.env, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', WYRM_BACKEND_BUNDLE: '1', WYRM_STARTUP_LOG: '1' },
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
try {
  ok('单包不含构建机绝对路径', !bundleSource.includes('file:///') && !bundleSource.includes(root.replaceAll('\\', '/')))
  ok('路径敏感模块使用运行时相对导入', bundleSource.includes('../extensions/loader.js') && bundleSource.includes('../env/bridge-manager.mjs') && fs.existsSync(path.join(root, 'packages', 'coding-agent', 'dist', 'core', 'env', 'local-provider.mjs')))
  const deadline = Date.now() + 15000
  let ready = false
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw Error('后台提前退出：' + output)
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/state')
      if (response.ok) { ready = true; break }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  ok('单包后台在 15 秒内就绪', ready, output)
  if (!ready) throw Error('单包后台未就绪')
  const state = await (await fetch('http://127.0.0.1:' + port + '/state')).json()
  ok('单包后台返回完整状态', state.payload?.version && Array.isArray(state.payload?.sessions))
  const html = await (await fetch('http://127.0.0.1:' + port + '/')).text()
  ok('单包后台正确定位静态资源根目录', html.includes('Wyrm') && html.includes('/app.js'))
  ok('单包后台保留 Agent 预设能力', (await api('agent_preset_list')).items.length === 3)
  ok('单包后台保留插件目录能力', Array.isArray(await api('plugin_list')))
  const searchSettings = await api('search_settings')
  ok('DeepSeek 搜索使用内置默认地址', searchSettings.searchProviders.find((p) => p.id === 'deepseek')?.fields.includes('apiKey') && !searchSettings.searchProviders.find((p) => p.id === 'deepseek')?.fields.includes('baseUrl'))
  const run = await api('flow_run', { workflow: { id: 'bundle-smoke', name: 'Bundle smoke', nodes: [{ id: 's', kind: 'set', params: { value: 'bundle-ok' } }], edges: [] }, params: {} })
  ok('单包后台可执行 Flow', run.outputs === 'bundle-ok')
  const attachment = await api('attachment_add', { name: 'bundle.txt', mimeType: 'text/plain', data: Buffer.from('bundle-attachment').toString('base64'), source: 'local' })
  const read = await api('attachment_read', { id: attachment.id })
  ok('单包后台保留附件存储能力', Buffer.from(read.data, 'base64').toString() === 'bundle-attachment')
  ok('启动阶段日志已输出', output.includes('[startup] backend_imported') && output.includes('[startup] listening') && output.includes('[startup] first_state'), output.slice(-2000))
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  child.kill('SIGTERM')
  await new Promise((resolve) => { if (child.exitCode != null) resolve(); else child.once('exit', resolve) })
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
