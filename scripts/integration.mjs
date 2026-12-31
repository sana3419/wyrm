import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createAgentSession } from '@wyrm/coding-agent'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
const home = fs.mkdtempSync(path.resolve('.qa-http-'))
const requests = [],
  frames = []
const model = http.createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const request = JSON.parse(body)
  requests.push(request)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const delta = (value, finish_reason = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'test',
          object: 'chat.completion.chunk',
          created: 1000000000,
          model: 'fixture',
          choices: [{ index: 0, delta: value, finish_reason }],
        }) +
        '\n\n',
    )
  delta({ role: 'assistant' })
  if (requests.length === 1) {
    delta({
      tool_calls: [
        {
          index: 0,
          type: 'function',
          id: 'call_001',
          function: {
            name: 'update_plan',
            arguments: JSON.stringify({ steps: [{ title: '集成测试步骤', status: 'pending' }] }),
          },
        },
      ],
    })
    delta({}, 'tool_calls')
  } else {
    delta({ content: '本地模型协议验证完成' })
    delta({}, 'stop')
  }
  res.end('data: [DONE]\n\n')
})
model.listen(0, '127.0.0.1')
await once(model, 'listening')
const port = String(30000 + Math.floor(Math.random() * 10000))
const child = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, WYRM_HOME: home, PORT: port },
  stdio: 'inherit',
})
const base = 'http://127.0.0.1:' + port
const state = async () => (await (await fetch(base + '/state')).json()).payload
let id
const call = async (action, args = {}) => {
  const resp = await fetch(base + '/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, id, ...args }),
  })
  const obj = await resp.json()
  if (!resp.ok) throw Error(obj.error)
  return obj.payload
}
async function idle() {
  for (let i = 0; i < 100; i++) {
    const snapshot = await state()
    if (!snapshot.busy.includes(id)) return snapshot.sessions.find((s) => s.id === id)
    await wait(60)
  }
  throw Error('timeout')
}
try {
  for (let i = 0; i < 100; i++) {
    try {
      if (await state()) break
    } catch {}
    await wait(60)
  }
  const first = await state()
  id = first.sessions[0].id
  for (const [mime, code] of [
    ['application/json; charset=utf-8', 200],
    ['Application/JSON ; charset=UTF-8', 200],
    ['application/jsonp', 400],
    ['text/plain', 400],
  ]) {
    const resp = await fetch(base + '/api', {
      method: 'POST',
      headers: { 'Content-Type': mime },
      body: JSON.stringify({ id, action: 'search', query: '概览' }),
    })
    assert.equal(resp.status, code)
    await resp.text()
  }
  const stream = await fetch(base + '/events')
  const reader = stream.body.getReader(),
    types = []
  const consume = (async () => {
    let text = ''
    const dec = new TextDecoder()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      text += dec.decode(chunk.value, { stream: true })
      const parts = text.split('\n\n')
      text = parts.pop()
      for (const part of parts) {
        const frame = JSON.parse(part.slice(6))
        frames.push(frame)
        types.push(frame.type)
      }
    }
  })()
  await call('configure', {
    model: 'fixture',
    key: 'fixture',
    url: 'http://127.0.0.1:' + model.address().port + '/v1',
  })
  await call('prompt', { text: '集成测试' })
  const original = await idle()
  assert.equal(
    original.messages.at(-1).text,
    '本地模型协议验证完成',
    JSON.stringify(original.messages.slice(-2)),
  )
  assert.equal(original.plan[0].title, '集成测试步骤')
  assert.match(JSON.stringify(requests[1].messages), /集成测试步骤/)
  assert(requests[0].tools.some((t) => t.function.name === 'update_plan'))
  const parent = id
  id = await call('fork')
  await call('plan', { steps: [{ title: '新分支', status: 'pending' }] })
  await call('prompt', { text: '/review 检查项目' })
  const copy = await idle()
  assert.equal(copy.children.at(-1).status, 'completed', JSON.stringify(copy.children))
  // /review attaches to the fork's existing pending user step and persists it.
  assert.equal(copy.plan[0].title, '新分支')
  assert.equal(copy.plan[0].subagent_id, copy.children[0].id)
  assert.equal(copy.children[0].parentId, copy.id)
  assert.equal((await state()).sessions.find((s) => s.id === parent).plan[0].title, '集成测试步骤')
  const run = await call('run', { workflow: first.workflows[0].id, filter: '.js' })
  const h = await call('history', { run })
  assert.equal(h.status, 'completed')
  assert.equal(h.snapshot.name, '项目概览')
  assert(types.includes('plan_updated'))
  assert(types.includes('subagent_finished'))
  await reader.cancel()
  await consume
  for (const type of [
    'message_delta',
    'tool_started',
    'tool_finished',
    'subagent_delta',
    'plan_updated',
    'workflow_updated',
  ]) {
    const deltas = frames.filter((f) => f.type === type)
    assert(deltas.length > 0, type)
    for (const { payload } of deltas) {
      assert(!('sessions' in payload || 'workflows' in payload || 'log' in payload))
      if (type.endsWith('_delta')) assert.equal(typeof payload.delta, 'string')
    }
  }
  const changes = frames.filter((f) => f.type === 'workflow_updated').map((f) => f.payload)
  assert.equal(changes[0].nodes.length, 1)
  assert.equal(changes.at(-1).status, 'completed')
  assert(changes.every((c) => c.runId === run))
  const firstModel = original.model
  const secondUrl = 'http://127.0.0.1:' + model.address().port + '/other/v1'
  await call('configure', { model: 'fixture', key: 'second', url: secondUrl })
  const second = (await state()).sessions.find((x) => x.id === id).model
  assert.notEqual(firstModel, second)
  await call('configure', { model: 'fixture', key: 'rotated', url: secondUrl + '/' })
  await call('configure', { model: 'fixture-2', key: 'additional', url: secondUrl })
  const configured = await state()
  assert.equal(configured.sessions.find((x) => x.id === parent).model, firstModel)
  assert.equal(configured.models.filter((m) => m.key.startsWith('wyrm')).length, 3)
  assert(!JSON.stringify(configured.models).includes('rotated'))
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'models.json'))).providers
  assert.equal(saved.wyrm.apiKey, 'fixture')
  assert.equal(saved[second.split('/')[0]].apiKey, 'rotated')
  await call('model', { key: firstModel })
  const toolNames = (r) => r.tools.map((t) => t.function.name).sort()
  const nine = [
    'read',
    'write',
    'edit',
    'bash',
    'update_plan',
    'review_workspace',
    'search_workflows',
    'save_workflow',
    'run_workflow',
  ].sort()
  assert.deepEqual(toolNames(requests[0]), nine)
  assert.deepEqual(toolNames(requests.at(-1)), ['read', 'ls', 'grep', 'find', 'search_workflows'].sort())
  assert.match(
    JSON.stringify(requests[1].messages.filter((m) => m.role === 'system' || m.role === 'developer')),
    /集成测试步骤/,
  )
  // Neither entry point below receives HTTP callbacks, a workbench object or a plugin.
  const { session } = await createAgentSession({ cwd: home, agentDir: home, business: false })
  try {
    await session.setModel(session.modelRuntime.getModel('wyrm', 'fixture'))
    const result = await session.runtime.review('standalone review')
    assert.match(result, /本地模型协议验证完成/)
    // Auto subagent steps stay in memory; the user plan is untouched.
    assert.deepEqual(session.runtime.plan, [])
    assert.equal(session.runtime.children[0].status, 'completed')
    assert.equal(session._extensionRunner, undefined)
    await session.prompt('standalone SDK')
    assert.deepEqual(toolNames(requests.at(-1)), nine)
  } finally {
    session.dispose()
  }
  const cli = promisify(execFile)(
    process.execPath,
    [
      path.resolve('packages/coding-agent/dist/cli.js'),
      '--no-extensions',
      '--no-session',
      '--model',
      'wyrm/fixture',
      '-p',
      'CLI 测试',
    ],
    { cwd: home, env: { ...process.env, WYRM_HOME: home, PI_OFFLINE: '1' }, timeout: 20000 },
  )
  cli.child.stdin.end()
  const output = await cli
  assert.match(output.stdout, /本地模型协议验证完成/)
  assert.deepEqual(toolNames(requests.at(-1)), nine)
  console.log(
    'OK: same 9 native tools in Web, standalone SDK and CLI; restricted child, branch plan, SSE and DAG',
  )
} finally {
  child.kill()
  model.closeAllConnections()
  model.close()
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
  fs.rmSync(home, { recursive: true, force: true })
}
