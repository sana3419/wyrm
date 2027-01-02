// Wyrm Flow 纵向验收：真实 Host 进程 + 真实 HTTP 模型/搜索 + 进程重启 + Agent 工具调用。
// 默认使用本地确定性 HTTP 服务（不耗付费额度）；--live 使用环境变量中的真实服务。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const live = process.argv.includes('--live')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-vertical-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-vertical-proj-'))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let host = null, hostLog = '', modelServer = null, searchServer = null
let modelRequests = [], searchRequests = [], assessCount = 0
const checks = []
const ok = (name, condition = true, detail = '') => { assert.ok(condition, name + (detail ? ': ' + detail : '')); checks.push(name); console.log('  ✓', name) }

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}
function sendSse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (value) => res.write('data: ' + JSON.stringify(value) + '\n\n')
  let final = 'stop'
  for (const delta of chunks) {
    const finish = delta.finish_reason || null
    if (finish) final = finish
    send({ id: 'v1', object: 'chat.completion.chunk', model: 'verify-model', choices: [{ index: 0, delta, finish_reason: finish }] })
  }
  if (final === 'stop') send({ id: 'v1', object: 'chat.completion.chunk', model: 'verify-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  res.write('data: [DONE]\n\n')
  res.end()
}
async function startLocalServices() {
  modelServer = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'verify-model', display_name: 'Verify Model', provider: 'verify', upstream_model: 'verify-up', input_modalities: ['text'] }] }))
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    modelRequests.push(body)
    const messages = body.messages || []
    const text = messages.filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content : (m.content || []).map((c) => c.text || '').join(' ')).join('\n')
    const hasToolResult = messages.some((m) => m.role === 'tool')
    const toolName = text.match(/USE_TOOL:([A-Za-z0-9_]+)/)?.[1]
    if (toolName && !hasToolResult) {
      const chunks = [
        { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'ext_' + toolName, arguments: '{"params":{"topic":"tool topic"}}' } }] },
        {},
      ]
      chunks[1].finish_reason = 'tool_calls'
      return sendSse(res, chunks)
    }
    let reply = 'OK'
    if (toolName && hasToolResult) reply = 'TOOL_DONE'
    else if (text.includes('sufficient')) reply = JSON.stringify({ sufficient: ++assessCount > 1 })
    else if (text.includes('report')) reply = '# Report\n\nFinding [1](https://example.com/1).'
    return sendSse(res, [{ role: 'assistant', content: reply }, {}])
  })
  searchServer = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    searchRequests.push(raw ? JSON.parse(raw) : {})
    const round = searchRequests.length
    const results = round === 1
      ? [{ title: 'A', url: 'https://example.com/a', snippet: 'a' }, { title: 'A duplicate', url: 'https://example.com/a', snippet: 'a' }]
      : [
          { title: 'A', url: 'https://example.com/a', snippet: 'a' },
          { title: 'B', url: 'https://example.com/b', snippet: 'b' },
          { title: 'B duplicate', url: 'https://example.com/b', snippet: 'b' },
          { title: 'C', url: 'https://example.com/c', snippet: 'c' },
        ]
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ results }))
  })
  await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => searchServer.listen(0, '127.0.0.1', resolve))
  return {
    modelBase: 'http://127.0.0.1:' + modelServer.address().port + '/v1',
    searchUrl: 'http://127.0.0.1:' + searchServer.address().port + '/search',
    modelId: 'verify-model', modelKey: 'test-key', searchKey: 'test-key',
  }
}
const port = await freePort()
const api = async (action, params = {}) => {
  const response = await fetch('http://127.0.0.1:' + port + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const json = await response.json()
  if (!response.ok) throw Object.assign(Error(json.payload?.error || action), { code: json.payload?.code })
  return json.payload
}
async function startHost() {
  hostLog = ''
  host = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: ROOT, env: { ...process.env, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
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
const state = async () => (await (await fetch('http://127.0.0.1:' + port + '/state')).json()).payload
async function waitIdle(sessionId, timeout = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const current = await state()
    if (!current.busy.includes(sessionId)) return current.sessions.find((s) => s.id === sessionId)
    await delay(100)
  }
  throw Error('会话等待超时: ' + sessionId)
}

try {
  const services = live ? {
    modelBase: process.env.WYRM_VERIFY_MODEL_BASE_URL,
    searchUrl: process.env.WYRM_VERIFY_SEARCH_URL,
    modelId: process.env.WYRM_VERIFY_MODEL_ID,
    modelKey: process.env.WYRM_VERIFY_MODEL_KEY,
    searchKey: process.env.WYRM_VERIFY_SEARCH_KEY || '',
  } : await startLocalServices()
  for (const [name, value] of Object.entries({ modelBase: services.modelBase, searchUrl: services.searchUrl, modelId: services.modelId, modelKey: services.modelKey })) assert.ok(value, '缺少验收配置: ' + name)
  await startHost()
  await api('provider_save', { id: 'verify', create: true, name: 'Verify', baseUrl: services.modelBase, api: 'openai-completions', key: services.modelKey, models: [{ id: services.modelId, input: ['text'] }] })
  await api('search_settings', { search: { provider: 'custom', auth: 'bearer', apiKey: services.searchKey, custom: { url: services.searchUrl, method: 'POST', resultsPath: 'results' } } })
  await api('settings_update', { modelDefaults: { chat: 'verify/' + services.modelId, flow: 'verify/' + services.modelId } })

  const dedupCode = 'def main(inputs):\n    seen=set(); out=[]\n    for r in inputs.get("results",[]):\n        u=r.get("url")\n        if u and u not in seen:\n            seen.add(u); out.append(r)\n    return {"count":len(out),"results":out}'
  const assess = (id, source) => ({ id, kind: 'model', params: { purpose: 'flow', format: 'json', prompt: '判断资料是否 sufficient，只返回 JSON {"sufficient": true/false}：{{nodes.' + source + '.outputs.results}}' } })
  const mainFlow = {
    id: 'vertical-main', name: '纵向验收', version: 1,
    nodes: [
      { id: 'start', kind: 'start' },
      { id: 'search', kind: 'search', params: { query: '{{input.topic}}', maxResults: 5 } },
      { id: 'dedup', kind: 'code', params: { language: 'python', code: dedupCode, inputs: { results: '{{nodes.search.outputs.results}}' } } },
      assess('assess', 'dedup'),
      { id: 'enough', kind: 'if', params: { cond: '{{nodes.assess.outputs.json.sufficient}}' }, branches: {
        then: { nodes: [], edges: [] },
        else: { nodes: [{ id: 'more', kind: 'loop', params: { max: 3, until: '{{last.json.sufficient}}' }, body: { nodes: [
          { id: 'search_more', kind: 'search', params: { query: '{{input.topic}} 补充', maxResults: 5 } },
          assess('assess_more', 'search_more'),
        ], edges: [{ from: 'search_more', to: 'assess_more' }] } }], edges: [] },
      } },
      { id: 'confirm', kind: 'human', params: { prompt: '确认生成报告' } },
      { id: 'approved', kind: 'if', params: { cond: '{{nodes.confirm.outputs.approved}}' }, branches: {
        then: { nodes: [
          { id: 'report', kind: 'model', params: { purpose: 'flow', prompt: '基于研究主题 {{input.topic}} 生成带引用的 Markdown report。' } },
          { id: 'artifact', kind: 'artifact', params: { name: 'report.md', mimeType: 'text/markdown', value: '{{nodes.report.outputs.text}}' } },
          { id: 'out', kind: 'output', params: {} },
        ], edges: [{ from: 'report', to: 'artifact' }, { from: 'artifact', to: 'out' }] },
        else: { nodes: [{ id: 'rejected', kind: 'set', params: { value: { status: 'rejected' } } }], edges: [] },
      } },
    ],
    edges: [{ from: 'start', to: 'search' }, { from: 'search', to: 'dedup' }, { from: 'dedup', to: 'assess' }, { from: 'assess', to: 'enough' }, { from: 'enough', to: 'confirm' }, { from: 'confirm', to: 'approved' }],
  }
  await api('flow_save', { workflow: mainFlow })
  const runId = 'fr-vertical-main'
  const pending = api('flow_run', { id: mainFlow.id, runId, cwd: proj, params: { topic: 'vector database' } }).catch(() => null)
  let waiting = null
  for (let i = 0; i < 200; i++) {
    waiting = await api('flow_run_get', { runId })
    if (waiting?.status === 'waiting') break
    if (waiting?.status === 'failed') throw Error('主流程失败: ' + waiting.error)
    await delay(50)
  }
  ok('主流程到达人工节点', waiting?.status === 'waiting')
  if (!live) ok('搜索与模型均发出真实 HTTP', searchRequests.length >= 1 && modelRequests.length >= 2)
  await stopHost()
  await pending.catch(() => null)
  await startHost()
  ok('重启后等待状态保留', (await api('flow_run_get', { runId }))?.status === 'waiting')
  await api('flow_human_resolve', { runId, nodeId: 'confirm', value: { approved: true } })
  const completed = await api('flow_resume', { id: mainFlow.id, runId, cwd: proj, params: { topic: 'vector database' } })
  ok('恢复后生成报告产物', completed.outputs?.result?.kind === 'artifact' && completed.outputs?.result?.mimeType === 'text/markdown', JSON.stringify(completed.outputs))
  const artifacts = await api('resource_list', { runId, kind: 'artifact' })
  ok('产物进入资源库', artifacts.some((item) => item.name === 'report.md'))
  const artifact = artifacts.find((item) => item.name === 'report.md')
  const artifactData = await api('resource_read', { id: artifact.id })
  ok('产物内容可读', Buffer.from(artifactData.data, 'base64').toString('utf8').includes('Report'))
  if (!live) ok('资料不足时执行补搜', searchRequests.length >= 2)

  const toolFlow = {
    id: 'vertical-tool', name: '纵向工具', version: 1,
    nodes: [
      { id: 'start', kind: 'start' },
      { id: 'search', kind: 'search', params: { query: '{{input.topic}}', maxResults: 5 } },
      { id: 'dedup', kind: 'code', params: { language: 'python', code: dedupCode, inputs: { results: '{{nodes.search.outputs.results}}' } } },
      { id: 'report', kind: 'model', params: { purpose: 'flow', prompt: '生成 Markdown report：{{input.topic}}' } },
      { id: 'artifact', kind: 'artifact', params: { name: 'tool-report.md', mimeType: 'text/markdown', value: '{{nodes.report.outputs.text}}' } },
      { id: 'out', kind: 'output', params: {} },
    ],
    edges: [{ from: 'start', to: 'search' }, { from: 'search', to: 'dedup' }, { from: 'dedup', to: 'report' }, { from: 'report', to: 'artifact' }, { from: 'artifact', to: 'out' }],
  }
  await api('flow_save', { workflow: toolFlow })
  const published = await api('flow_publish', { workflow: toolFlow })
  const key = published.published
  ok('工作流发布为工具', /^wf_/.test(key))
  const found = await api('capability_search', { query: key })
  ok('Agent 可发现工具', found.some((item) => item.id === key))
  const session = await api('create_and_prompt', { text: 'USE_TOOL:' + key, cwd: proj, model: 'verify/' + services.modelId, preferences: { permissionMode: 'full' } })
  const done = await waitIdle(session.id)
  ok('新聊天实际调用工具', (done.messages || []).some((m) => m.role === 'assistant' && /TOOL_DONE/.test(m.text || '')))
  const allRuns = await api('flow_run_list')
  const allToolRuns = allRuns.filter((run) => run.workflow?.id === toolFlow.id)
  const toolRun = allToolRuns.find((run) => run.status === 'completed' && run.owner === session.id)
  ok('工具运行归属新会话', !!toolRun, JSON.stringify({ sessionId: session.id, runs: allRuns.map((run) => ({ runId: run.runId, workflowId: run.workflow?.id, owner: run.owner, status: run.status, error: run.error })), messages: done.messages }))
  const toolArtifacts = await api('resource_list', { runId: toolRun.runId, kind: 'artifact' })
  ok('工具运行产物可追溯', toolArtifacts.some((item) => item.name === 'tool-report.md'))
  console.log('\n纵向验收通过：' + checks.length + ' 项')
} catch (error) {
  console.error('\n纵向验收失败:', error.stack || error.message)
  if (hostLog) console.error('Host log:\n' + hostLog)
  process.exitCode = 1
} finally {
  await stopHost()
  if (modelServer) await new Promise((resolve) => modelServer.close(resolve))
  if (searchServer) await new Promise((resolve) => searchServer.close(resolve))
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
}
