// 独立 Flow 回归：循环人工节点、恢复快照、活动 run 去重、视频幂等与未完成等待。
// 使用隔离 WYRM_HOME、真实 Host 子进程和本机 HTTP 桩，不调用付费服务。
import { register } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(ROOT)
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-regression-'))
fs.writeFileSync(path.join(home, 'models-dev.json'), '{}')
let host = null, hostLog = '', markerPosts = 0, videoPosts = 0, videoDone = false
const stub = http.createServer(async (req, res) => {
  for await (const _ of req) {}
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/marker') { markerPosts++; return res.end('{"ok":true}') }
  if (req.method === 'POST' && req.url === '/v1/video/generations') {
    videoPosts++
    return res.end(JSON.stringify({ id: 'fake-' + videoPosts }))
  }
  if (req.method === 'GET' && /^\/v1\/video\/generations\/fake-\d+$/.test(req.url)) {
    return res.end(JSON.stringify(videoDone
      ? { status: 'succeeded', video_url: baseUrl + '/video.mp4', cost: 0 }
      : { status: 'running' }))
  }
  if (req.url === '/video.mp4') {
    res.setHeader('Content-Type', 'video/mp4')
    return res.end(Buffer.from('REALVIDEO'))
  }
  res.end('{"status":"running"}')
})
const listen = async (server) => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port }
const baseUrl = 'http://127.0.0.1:' + await listen(stub)
const tmp = http.createServer()
const port = await listen(tmp)
await new Promise((resolve) => tmp.close(resolve))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let pass = 0, fail = 0
const ok = (name, condition, detail = {}) => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, JSON.stringify(detail)) }
}
const api = async (action, params = {}) => {
  const response = await fetch('http://127.0.0.1:' + port + '/api', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }), signal: AbortSignal.timeout(12000),
  }).catch(() => null)
  if (!response) return { error: '连接关闭或超时' }
  return (await response.json()).payload
}
async function startHost() {
  hostLog = ''
  host = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: ROOTP,
    env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', TEST_MEDIA_KEY: 'local-regression-only' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  host.stdout.on('data', (chunk) => { hostLog += chunk })
  host.stderr.on('data', (chunk) => { hostLog += chunk })
  for (let i = 0; i < 150; i++) {
    if (host.exitCode != null) throw Error('Host 提前退出: ' + hostLog)
    try { const r = await fetch('http://127.0.0.1:' + port + '/state'); if (r.ok) return } catch {}
    await delay(50)
  }
  throw Error('Host 启动超时: ' + hostLog)
}
async function stopHost() {
  if (!host || host.exitCode != null) return
  host.kill('SIGTERM')
  await Promise.race([once(host, 'exit'), delay(3000)])
  if (host.exitCode == null) { host.kill('SIGKILL'); await once(host, 'exit').catch(() => {}) }
}
const flow = (id, nodes) => ({ schema: 'wyrm-flow-v1', id, version: 1, name: id, nodes, edges: nodes.slice(1).map((node, i) => ({ from: nodes[i].id, to: node.id })) })
const gate = { id: 'decision', kind: 'human', params: { prompt: 'Confirm item?' } }
const read = (runId) => api('flow_run_get', { runId })
const approve = (runId) => api('flow_human_resolve', { runId, nodeId: 'decision', value: { approved: true } })
const result = (value) => ({ id: 'finished', kind: 'set', params: { value } })
async function waiting(runId) {
  for (let i = 0; i < 150; i++) {
    const run = await read(runId)
    if (run?.status === 'waiting') return run
    if (run?.status === 'failed') throw Error(run.error)
    await delay(30)
  }
  throw Error('未进入等待状态 ' + runId)
}
async function getWaitingRun(workflowId) {
  for (let i = 0; i < 150; i++) {
    const run = (await api('flow_run_list')).find((item) => item.workflow?.id === workflowId && item.status === 'waiting')
    if (run) return run
    await delay(30)
  }
  throw Error('没有等到人工节点 ' + workflowId)
}
async function subscribeHumanEvents() {
  const controller = new AbortController()
  const response = await fetch('http://127.0.0.1:' + port + '/events', { signal: controller.signal })
  if (!response.ok) throw Error('无法订阅 SSE')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const events = []
  let buffer = ''
  const collecting = (async () => {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const message = JSON.parse(line.slice(5))
        if (message.type === 'flow_human_waiting') events.push(message.payload)
      }
    }
  })().catch(() => {})
  return { events, stop: async () => { controller.abort(); await collecting } }
}

try {
  await startHost()
  {
    const runId = 'two-items'
    const workflow = flow('items', [{ id: 'each', kind: 'foreach', params: { items: ['A', 'B'], concurrency: 1 }, body: { nodes: [gate], edges: [] } }])
    const pending = api('flow_run', { runId, workflow })
    await waiting(runId)
    await approve(runId)
    await delay(300)
    const state = await read(runId)
    ok('循环的第二项应独立等待确认', state.status === 'waiting', state)
    if (state.status === 'waiting') await approve(runId)
    await pending
  }
  {
    const runId = 'version-test'
    const old = await api('flow_save', { workflow: flow('frozen', [gate, result('ORIGINAL')]) })
    const pending = api('flow_run', { id: old.id, runId })
    await waiting(runId)
    await stopHost()
    await pending.catch(() => null)
    await startHost()
    const updated = await api('flow_save', { workflow: { ...old, nodes: [gate, result('REVISED')] } })
    if (!(updated.version > old.version)) throw Error('没有创建新版本')
    await approve(runId)
    const resumed = await api('flow_resume', { id: old.id, runId })
    ok('重启后恢复应使用暂停时的版本', resumed.outputs === 'ORIGINAL', { old: old.version, latest: updated.version, actual: resumed.outputs, error: resumed.error })
  }
  {
    const before = markerPosts
    const workflow = flow('autoid', [gate, { id: 'marker', kind: 'http', params: { url: baseUrl + '/marker', method: 'POST' } }])
    await api('flow_save', { workflow })
    const first = api('flow_run', { workflow, params: {}, environmentId: 'local' })
    const prior = await getWaitingRun(workflow.id)
    const resumed = api('flow_resume', { id: workflow.id, runId: prior.runId, params: prior.params, environmentId: prior.environmentId, cwd: prior.cwd })
    await delay(200)
    await api('flow_human_resolve', { runId: prior.runId, nodeId: gate.id, nodePath: prior.waiting.nodePath, approved: true })
    const runs = await Promise.all([first, resumed])
    ok('画布自动生成 runId 后恢复不能重复执行 POST', markerPosts === before + 1, { markerPosts, errors: runs.map((run) => run.error || null) })
  }
  {
    const workflow = flow('parallel-approval', [{ id: 'each', kind: 'foreach', params: { items: ['A', 'B'], concurrency: 2 }, body: { nodes: [{ id: 'choice', kind: 'human', params: { prompt: 'Confirm {{loop.item}}?' } }], edges: [] } }])
    const subscription = await subscribeHumanEvents()
    try {
      const pending = api('flow_run', { workflow, params: {} })
      for (let i = 0; i < 150 && subscription.events.length < 2; i++) await delay(30)
      const visible = subscription.events.at(-1)
      if (!visible) throw Error('未收到并行审批事件')
      const prior = await read(visible.runId)
      const expected = prior.waitingAll.find((item) => item.prompt === visible.prompt)
      ok('审批事件携带对应的完整 nodePath', !!expected && visible.nodePath === expected.nodePath, { visible, expected })
      const decision = await api('flow_human_resolve', { runId: visible.runId, nodeId: visible.nodeId, nodePath: visible.nodePath, approved: false })
      await delay(180)
      const next = await read(visible.runId)
      ok('拒绝的必须是画布展示的那一项', decision.resolved && next.resolutions?.[expected.nodePath]?.approved === false && next.waitingAll.some((item) => item.nodePath !== expected.nodePath), { prompt: visible.prompt, actual: next.resolutions, remaining: next.waitingAll })
      for (const item of next.waitingAll || []) await api('flow_human_resolve', { runId: visible.runId, nodeId: item.nodeId, nodePath: item.nodePath, approved: false })
      await pending
    } finally { await subscription.stop() }
  }
  {
    const runId = 'active-resume'
    const before = markerPosts
    const workflow = flow('once', [gate, { id: 'marker', kind: 'http', params: { url: baseUrl + '/marker', method: 'POST' } }])
    await api('flow_save', { workflow })
    const first = api('flow_run', { id: workflow.id, runId })
    await waiting(runId)
    const second = api('flow_resume', { id: workflow.id, runId })
    await delay(200)
    await approve(runId)
    const runs = await Promise.all([first, second])
    ok('同一运行重复恢复后下游 POST 只能执行一次', markerPosts === before + 1, { markerPosts, errors: runs.map((run) => run.error || null) })
  }
  {
    const params = { config: { baseUrl, model: 'videoTest', kind: 'video', credentialRef: 'env:TEST_MEDIA_KEY', provider: 'local', protocol: 'openai', idempotent: true }, prompt: 'same local fixture' }
    const jobs = await Promise.all([api('media_video', params), api('media_video', params)])
    ok('并发提交同一视频任务只产生一次远端请求', videoPosts === 1 && !!jobs[0].id && jobs[0].id === jobs[1].id, { videoPosts, errors: jobs.map((job) => job.error || null) })
    const workflow = flow('video-result', [
      { id: 'v', kind: 'video', params: { ...params, prompt: 'fresh fixture' } },
      { id: 'output', kind: 'output', params: { value: '{{nodes.v.outputs.result.video}}' } },
    ])
    const pending = api('flow_run', { workflow, runId: 'unfinished-video' })
    let running = null
    for (let i = 0; i < 150; i++) {
      running = await read('unfinished-video')
      const tasks = await api('task_list')
      if (tasks.length >= 2 && tasks.some((task) => task.status === 'running')) break
      await delay(30)
    }
    ok('输出请求成品视频时不能用未完成任务冒充成功', !!running?.status && running.status !== 'completed', { run: running?.status, error: running?.error })
    videoDone = true
    const completed = await pending
    ok('视频任务完成后 Flow 产出成品', completed.outputs?.kind === 'artifact' && completed.outputs?.name === 'video.mp4', { outputs: completed.outputs, error: completed.error })
  }
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
  if (hostLog) console.error(hostLog)
} finally {
  await stopHost()
  stub.closeAllConnections()
  await new Promise((resolve) => stub.close(resolve))
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
