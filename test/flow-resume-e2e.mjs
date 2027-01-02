import { register } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(ROOT)
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-resume-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-resume-proj-'))
const port = 4394
process.env.WYRM_HOME = home
process.env.PORT = String(port)
process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, detail) }
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:' + port + '/api', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
  })
  const j = await r.json()
  if (!r.ok) throw Object.assign(Error(j.payload?.error || ('HTTP ' + r.status)), { code: j.payload?.code })
  return j.payload
}
let child = null
let childLog = ''
const startServer = async () => {
  childLog = ''
  child = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: ROOTP,
    env: { ...process.env, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => { childLog += chunk })
  child.stderr.on('data', (chunk) => { childLog += chunk })
  for (let i = 0; i < 600; i++) {
    if (child.exitCode != null) throw Error('测试服务提前退出: ' + childLog)
    try { const r = await fetch('http://127.0.0.1:' + port + '/state'); if (r.ok) return } catch {}
    await delay(50)
  }
  throw Error('测试服务启动超时: ' + childLog)
}
const stopServer = async () => {
  if (!child || child.exitCode != null) return
  child.kill('SIGTERM')
  await Promise.race([once(child, 'exit'), delay(3000)])
  if (child.exitCode == null) { child.kill('SIGKILL'); await once(child, 'exit').catch(() => {}) }
}
try {
  const interruptedDir = path.join(home, 'flow-runs', 'fr-interrupted')
  fs.mkdirSync(interruptedDir, { recursive: true })
  fs.writeFileSync(path.join(interruptedDir, 'run.json'), JSON.stringify({ runId: 'fr-interrupted', status: 'running', createdAt: Date.now(), updatedAt: Date.now(), workflow: { id: 'interrupted', nodes: [], edges: [] }, params: {} }))
  await startServer()
  const interrupted = await api('flow_run_get', { runId: 'fr-interrupted' })
  ok('启动时将无主运行标记为中断', interrupted?.status === 'interrupted', JSON.stringify(interrupted))
  const marker = path.join(proj, 'executions.txt')
  const workflow = {
    id: 'resume-flow', name: '重启恢复验收', version: 1,
    nodes: [
      { id: 'before', kind: 'code', params: { language: 'python', inputs: { path: marker }, code: 'def main(inputs):\n    with open(inputs["path"], "a", encoding="utf-8") as f:\n        f.write("executed\\n")\n    return {"value": 42}' } },
      { id: 'approval', kind: 'human', params: { prompt: '确认继续' } },
      { id: 'out', kind: 'output', params: {} },
    ],
    edges: [{ from: 'before', to: 'approval' }, { from: 'approval', to: 'out' }],
  }
  await api('flow_save', { workflow })
  const runId = 'fr-restart-resume'
  const pending = api('flow_run', { id: workflow.id, runId, cwd: proj, params: {} }).catch(() => null)
  let waiting = null
  for (let i = 0; i < 100; i++) {
    waiting = await api('flow_run_get', { runId })
    if (waiting?.status === 'waiting') break
    await delay(50)
  }
  ok('运行停在人工节点并落盘', waiting?.status === 'waiting' && waiting.waiting?.nodeId === 'approval', JSON.stringify(waiting))
  ok('人工节点前代码已执行一次', fs.readFileSync(marker, 'utf8') === 'executed\n', fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : 'missing')
  await stopServer()
  await pending

  await startServer()
  const recovered = await api('flow_run_get', { runId })
  ok('重启后仍保留等待状态', recovered?.status === 'waiting' && recovered.waiting?.nodeId === 'approval', JSON.stringify(recovered))
  const resolved = await api('flow_human_resolve', { runId, nodeId: 'approval', value: { approved: true } })
  ok('重启后可提交人工决定', resolved.resolved === true, JSON.stringify(resolved))
  const result = await api('flow_resume', { id: workflow.id, runId, cwd: proj, params: {} })
  ok('恢复执行完成', result.outputs.approved === true, JSON.stringify(result.outputs))
  ok('已完成代码节点不重复执行', fs.readFileSync(marker, 'utf8') === 'executed\n', fs.readFileSync(marker, 'utf8'))
  const done = await api('flow_run_get', { runId })
  ok('运行状态落盘为完成', done?.status === 'completed', JSON.stringify(done))

  const liveWorkflow = { id: 'live-human', name: '活动等待恢复', nodes: [{ id: 'h', kind: 'human', params: { prompt: '确认' } }, { id: 'o', kind: 'output', params: {} }], edges: [{ from: 'h', to: 'o' }] }
  await api('flow_save', { workflow: liveWorkflow })
  const liveRunId = 'fr-live-human'
  const first = api('flow_run', { id: liveWorkflow.id, runId: liveRunId, params: {} })
  for (let i = 0; i < 100; i++) {
    const current = await api('flow_run_get', { runId: liveRunId })
    if (current?.status === 'waiting') break
    await delay(50)
  }
  const second = api('flow_resume', { id: liveWorkflow.id, runId: liveRunId, params: {} })
  await delay(200)
  const live = await api('flow_run_get', { runId: liveRunId })
  ok('活动等待可被恢复会话复用', live?.status === 'waiting', JSON.stringify(live))
  await api('flow_human_resolve', { runId: liveRunId, nodeId: 'h', value: { approved: true } })
  const [firstResult, secondResult] = await Promise.all([first, second])
  ok('原运行与恢复运行都完成', firstResult.outputs.approved === true && secondResult.outputs.approved === true)
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  await stopServer()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
