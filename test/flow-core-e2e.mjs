import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(ROOT)
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { startMockProvider } = await import('./mock-provider.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-core-'))
const mock = await startMockProvider({})
mock.setReply('42')
process.env.WYRM_HOME = home
process.env.PORT = '4393'
process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, detail) }
}
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4393/api', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
  })
  const j = await r.json()
  if (!r.ok) throw Object.assign(Error(j.payload?.error || ('HTTP ' + r.status)), { code: j.payload?.code })
  return j.payload
}
const runCase = async (name, fn) => {
  try { await fn() } catch (e) { fail++; console.log('  ✗', name, e.stack || e.message) }
}
const state = async () => (await (await fetch('http://127.0.0.1:4393/state')).json()).payload
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await delay(900)
try {
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock', baseUrl: 'http://127.0.0.1:' + mock.port + '/v1',
    api: 'openai-completions', key: 'test-key', models: [{ id: 'mock-model', input: ['text'] }],
  })

  await runCase('LLM 节点真实调用模型并返回模型输出', async () => {
    const before = mock.requests.length
    const wf = {
      nodes: [{ id: 'm', kind: 'model', params: { model: 'mock/mock-model', prompt: 'respond with 6*7', maxTokens: 64 } }],
      edges: [],
    }
    const result = await api('flow_run', { workflow: wf, params: {} })
    const requests = mock.requests.slice(before)
    ok('模拟模型服务收到请求', requests.length === 1, JSON.stringify(requests))
    ok('请求包含提示词与模型', requests[0]?.model === 'mock-model' && JSON.stringify(requests[0]?.messages).includes('respond with 6*7'))
    ok('返回真实模型文本', result.outputs.text === '42' && result.outputs.mock !== true, JSON.stringify(result.outputs))
  })

  await runCase('循环按每轮结果提前退出', async () => {
    const body = { nodes: [{ id: 'b', kind: 'set', params: { value: { done: true } } }], edges: [] }
    for (const until of ['{{last.done}}', '{{loop.state.done}}']) {
      const wf = { nodes: [{ id: 'l', kind: 'loop', params: { max: 4, initial: {}, until }, body }], edges: [] }
      const result = await api('flow_run', { workflow: wf, params: {} })
      ok('第一轮后停止 ' + until, result.outputs.iterations === 1 && result.outputs.items.length === 1, JSON.stringify(result.outputs))
    }
  })

  await runCase('校验覆盖未知节点与嵌套循环依赖', async () => {
    const wf = {
      nodes: [{ id: 'l', kind: 'loop', params: { max: 2 }, body: {
        nodes: [{ id: 'a', kind: 'set', params: { value: 1 } }, { id: 'b', kind: 'set', params: { value: 2 } }],
        edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
      } }],
      edges: [],
    }
    const nested = await api('flow_validate', { workflow: wf })
    ok('嵌套循环依赖被拒绝', nested.errors.some((e) => /循环依赖/.test(e.message)), JSON.stringify(nested))
    const unknown = await api('flow_validate', { workflow: { nodes: [{ id: 'x', kind: 'not_registered', params: {} }], edges: [] } })
    ok('未注册节点被拒绝', unknown.errors.some((e) => /未注册|未知/.test(e.message)), JSON.stringify(unknown))
  })

  await runCase('并行 any 不等待慢分支', async () => {
    const branch = (ms, value) => ({
      nodes: [{ id: 'w', kind: 'wait', params: { ms } }, { id: 'v', kind: 'set', params: { value } }],
      edges: [{ from: 'w', to: 'v' }],
    })
    const wf = { nodes: [{ id: 'p', kind: 'parallel', params: { join: 'any' }, branches: { fast: branch(20, 'fast'), slow: branch(1000, 'slow') } }], edges: [] }
    const started = Date.now()
    const result = await api('flow_run', { workflow: wf, params: {} })
    const elapsed = Date.now() - started
    ok('any 返回首个完成分支', result.outputs === 'fast', JSON.stringify(result.outputs))
    ok('any 不被慢分支阻塞', elapsed < 500, 'elapsed=' + elapsed)
  })

  await runCase('代码节点日志与结构化结果分离', async () => {
    const wf = { nodes: [{ id: 'c', kind: 'code', params: { language: 'python', code: 'def main(inputs):\n    print("debug-marker")\n    return {"value": 42}' } }], edges: [] }
    const result = await api('flow_run', { workflow: wf, params: {} })
    ok('Python 返回值保持结构化', result.outputs.value === 42, JSON.stringify(result.outputs))
    ok('Python 日志单独保留', JSON.stringify(result.state.logs || []).includes('debug-marker'), JSON.stringify(result.state.logs))
    const js = await api('flow_run', { workflow: { nodes: [{ id: 'j', kind: 'code', params: { language: 'javascript', code: 'async function main(inputs){ console.log("js-debug-marker"); return {value: 7} }' } }], edges: [] }, params: {} })
    ok('JavaScript 返回值保持结构化', js.outputs.value === 7, JSON.stringify(js.outputs))
    ok('JavaScript 日志单独保留', JSON.stringify(js.state.logs || []).includes('js-debug-marker'), JSON.stringify(js.state.logs))
  })

  await runCase('人工拒绝后不执行付费分支', async () => {
    const runId = 'fr-human-reject'
    const wf = {
      nodes: [
        { id: 'h', kind: 'human', params: { prompt: '确认是否生成视频' } },
        { id: 'gate', kind: 'if', params: { cond: '{{nodes.h.outputs.approved}}' }, branches: {
          then: { nodes: [{ id: 'paid', kind: 'set', params: { value: 'video-submitted' } }], edges: [] },
          else: { nodes: [{ id: 'rejected', kind: 'set', params: { value: 'rejected' } }], edges: [] },
        } },
      ],
      edges: [{ from: 'h', to: 'gate' }],
    }
    const pending = api('flow_run', { runId, workflow: wf, params: {} })
    let resolved = false
    for (let i = 0; i < 40 && !resolved; i++) {
      await delay(50)
      resolved = (await api('flow_human_resolve', { runId, nodeId: 'h', value: { approved: false } })).resolved
    }
    ok('人工等待可被解决', resolved)
    const result = await Promise.race([pending, delay(3000).then(() => { throw Error('人工节点未恢复') })])
    ok('拒绝分支执行', result.outputs.result === 'rejected', JSON.stringify(result.outputs))
    ok('付费分支未执行', !Object.hasOwn(result.state.nodes, 'paid'), JSON.stringify(Object.keys(result.state.nodes)))
  })
  await runCase('运行记录保留发起会话与工作目录', async () => {
    const sessionId = await api('new', { cwd: process.cwd(), environmentId: 'local' })
    const workflow = { id: 'caller-context', name: '调用上下文', nodes: [{ id: 's', kind: 'set', params: { value: 'ok' } }], edges: [] }
    await api('flow_save', { workflow })
    const runId = 'fr-caller-context'
    await api('flow_run', { id: workflow.id, runId, callerSessionId: sessionId })
    const run = await api('flow_run_get', { runId })
    ok('业务 ID 动作仍绑定发起会话', run.owner === sessionId, JSON.stringify(run))
    ok('未传 cwd 时继承发起会话目录', run.cwd === process.cwd(), JSON.stringify(run.cwd))
    const snapshot = await state()
    const source = snapshot.sessions.find((item) => item.id === sessionId)
    ok('Flow 画布运行写入会话运行历史', source.runs.some((item) => (item.id ?? item) === runId))
    ok('Flow 画布运行更新会话最近运行', source.lastRun?.id === runId && source.lastRun?.status === 'completed')
    const slashSession = await api('create_and_prompt', { text: '/run ' + workflow.id, cwd: process.cwd(), environmentId: 'local', model: '' })
    await delay(500)
    const slashSnapshot = await state()
    const slashSource = slashSnapshot.sessions.find((item) => item.id === slashSession.id)
    ok('/run 新版 Flow 走同一运行器并写入历史', slashSource.runs.length === 1 && slashSource.lastRun?.workflowId === workflow.id)
    let duplicate = false
    try { await api('flow_run', { id: workflow.id, runId, cwd: process.cwd() }) } catch (e) { duplicate = e.code === 'EEXIST' }
    ok('重复 runId 被拒绝', duplicate)
  })

  await runCase('示例流程人工拒绝后不提交媒体任务', async () => {
    const workflow = JSON.parse(fs.readFileSync(path.join(ROOTP, 'examples/flows/storyboard-media.json'), 'utf8'))
    workflow.nodes.find((node) => node.id === 'imgs').params.config = { mode: 'mock' }
    const before = (await api('task_list')).length
    const runId = 'fr-storyboard-reject'
    const pending = api('flow_run', { workflow, runId, params: { prompt: '测试分镜' } })
    let resolved = false
    for (let i = 0; i < 60 && !resolved; i++) {
      await delay(50)
      resolved = (await api('flow_human_resolve', { runId, nodeId: 'pick', value: { approved: false } })).resolved
    }
    const result = await Promise.race([pending, delay(3000).then(() => { throw Error('示例流程未恢复') })])
    ok('示例流程拒绝分支生效', result.outputs.condition === false && result.outputs.result?.status === 'rejected', JSON.stringify(result.outputs))
    ok('示例流程未执行视频节点', !Object.hasOwn(result.state.nodes, 'vid'), JSON.stringify(Object.keys(result.state.nodes)))
    ok('示例流程未新增媒体任务', (await api('task_list')).length === before)
  })

  await runCase('Agent 管理接口保留业务对象 ID', async () => {
    const { createManagementService } = await import(ROOT + 'packages/coding-agent/src/core/workbench/management.mjs')
    const calls = []
    const service = createManagementService({
      invoke: async (params) => { calls.push(params); return { ok: true } },
      listSessions: () => [{ id: 'session-1', title: '测试会话', cwd: '/tmp' }],
    })
    await service.call('capability_describe', { id: 'media.image' }, { sessionId: 'session-1' })
    ok('能力 ID 不被会话 ID 覆盖', calls.at(-1)?.id === 'media.image', JSON.stringify(calls.at(-1)))
    await service.call('plugin_inspect', { id: 'dedup-export' }, { sessionId: 'session-1' })
    ok('插件 ID 不被会话 ID 覆盖', calls.at(-1)?.id === 'dedup-export', JSON.stringify(calls.at(-1)))
    await service.call('flow_resume', { runId: 'fr-id-check' }, { sessionId: 'session-1', ask: async () => true })
    ok('Flow 恢复不伪造会话 ID', calls.at(-1)?.runId === 'fr-id-check' && calls.at(-1)?.id === undefined, JSON.stringify(calls.at(-1)))
    ok('管理调用保留发起会话上下文', calls.at(-1)?.callerSessionId === 'session-1', JSON.stringify(calls.at(-1)))
  })
} finally {
  await mock.close()
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
