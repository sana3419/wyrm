// No HTTP, workbench adapter, business module or provider credentials.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAgentSession, SessionManager, SettingsManager } from '@wyrm/coding-agent'
import { AgentRuntime, NativeToolRegistry } from '@wyrm/agent-core/runtime'
import { fauxAssistantMessage, fauxToolCall, createAssistantMessageEventStream } from '@wyrm/ai'

function temp(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-test-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return home
}
const names = [
  'read',
  'bash',
  'edit',
  'write',
  'update_plan',
  'review_workspace',
  'search_workflows',
  'save_workflow',
  'run_workflow',
]
const sample = { id: 'a', title: '读取文件', status: 'pending' }
async function open(t, home, options = {}) {
  const { session } = await createAgentSession({ cwd: home, agentDir: home, ...options })
  t.after(() => session.dispose())
  return session
}
test('standalone SDK has native tools, plan, workflow events and snapshots with no runner', async (t) => {
  const home = temp(t)
  const s = await open(t, home)
  assert.deepEqual(s.getActiveToolNames().sort(), [...names].sort())
  assert.equal(s._extensionRunner, undefined)
  assert.equal(SettingsManager.create(home, home).isProjectTrusted(), false)
  const rt = s.runtime
  const events = []
  rt.events.subscribe((e) => events.push(e))
  const call = (name, input) => s.agent.state.tools.find((tool) => tool.name === name).execute('1', input)
  await call('update_plan', { steps: [sample] })
  assert.equal(rt.plan[0].title, sample.title)
  const data = { name: '本地验证', nodes: [{ id: 'n', kind: 'report', params: { text: 'OK' } }], edges: [] }
  await call('save_workflow', { json: JSON.stringify(data) })
  const [template] = JSON.parse((await call('search_workflows', { query: '验证' })).content[0].text)
  const result = JSON.parse((await call('run_workflow', { id: template.id })).content[0].text)
  assert.match(result.output, /OK/)
  assert.equal(rt.workflows.history(result.id).snapshot.name, data.name)
  assert.deepEqual(
    events.map((e) => e.sequence),
    events.map((_, i) => i + 1),
  )
  assert.equal(events[0].type, 'plan_updated')
  assert.equal(events.at(-1).type, 'workflow_finished')
  await s.reload()
  assert.equal(s._extensionRunner, undefined)
  assert.equal(s.getActiveToolNames().length, 9)
})
test('limited tool selections stay limited and omit unavailable plan instructions', async (t) => {
  const home = temp(t)
  for (const [opts, expected] of [
    [{ noTools: 'all' }, []],
    [{ tools: ['read'] }, ['read']],
    [{ tools: ['-update_plan'] }, names.filter((x) => x !== 'update_plan')],
    [{ readOnly: true, tools: ['write', 'read', 'update_plan'] }, ['read']],
  ]) {
    const s = await open(t, home, opts)
    assert.deepEqual(s.getActiveToolNames().sort(), [...expected].sort())
    assert(!s.systemPrompt.includes('update_plan'))
  }
})
test('native registry rejects shadowing including SDK tools with the same name', async (t) => {
  const reg = new NativeToolRegistry()
  const builtin = { name: 'read' }
  reg.register(builtin)
  assert.throws(() => reg.register(builtin), /Duplicate/)
  assert.equal(reg.merge([{ name: 'read' }]).get('read'), builtin)
  const s = await open(t, temp(t), {
    customTools: [
      {
        name: 'update_plan',
        description: 'shadow',
        execute() {
          throw Error('overridden')
        },
      },
    ],
  })
  await s.agent.state.tools.find((t) => t.name === 'update_plan').execute('1', { steps: [sample] })
  assert.equal(s.runtime.plan[0].title, sample.title)
})
test('subagent limit, independent cancellation, terminal states, no recursive dispatch', async (t) => {
  const home = temp(t)
  const rt = new AgentRuntime({
    cwd: home,
    home,
    manager: SessionManager.inMemory(home),
    child: async (task, signal) =>
      new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
  })
  t.after(() => rt.dispose())
  const tasks = ['A', 'B', 'C'].map((task) => rt.review(task))
  const settled = Promise.allSettled(tasks)
  await assert.rejects(rt.review('D'), /并发/)
  assert.throws(() => rt.updatePlan([]), /移除/)
  rt.scheduler.cancel(rt.children[1].id)
  await assert.rejects(tasks[1], /aborted/)
  assert.equal(rt.scheduler.size, 2)
  rt.cancel()
  await settled
  assert.equal(rt.scheduler.size, 0)
  assert.deepEqual(
    rt.plan.map((s) => s.status),
    ['skipped', 'skipped', 'skipped'],
  )
  const ro = new AgentRuntime({ cwd: home, home, manager: SessionManager.inMemory(home), readOnly: true })
  await assert.rejects(ro.review('task'), /只读/)
  ro.dispose()
})
test('loop enforces policy even without session hooks and does not leak runtime to provider', async (t) => {
  const home = temp(t)
  fs.writeFileSync(
    path.join(home, 'models.json'),
    JSON.stringify({
      providers: {
        local: {
          baseUrl: 'http://127.0.0.1:1/v1',
          api: 'openai-completions',
          apiKey: 'fixture',
          models: [{ id: 'fixture' }],
        },
      },
    }),
  )
  const s = await open(t, home, { runtimeOptions: { policy: { mode: 'read' } } })
  await s.setModel(s.modelRuntime.getModel('local', 'fixture'))
  s.agent.beforeToolCall = undefined
  let count = 0
  s.modelRuntime.streamSimple = (m, ctx, opts) => {
    assert(!('runtime' in opts))
    const stream = createAssistantMessageEventStream()
    const msg =
      ++count === 1
        ? fauxAssistantMessage([fauxToolCall('write', { path: 'forbidden.txt', content: 'no' })], {
            stopReason: 'toolUse',
          })
        : fauxAssistantMessage('end')
    stream.push({ type: 'start', partial: msg })
    stream.push({ type: 'done', reason: msg.stopReason, message: msg })
    return stream
  }
  await s.prompt('check')
  assert.equal(count, 2)
  assert(!fs.existsSync(path.join(home, 'forbidden.txt')))
  assert.equal(s._extensionRunner, undefined)
  assert.match(JSON.stringify(s.messages), /Wyrm 权限/)
})
test('local packages contain no dependency on published Pi modules', () => {
  const lock = JSON.parse(fs.readFileSync('package-lock.json'))
  assert(!JSON.stringify(lock).includes('@earendil-works/'))
  for (const pkg of ['agent-core', 'ai', 'coding-agent', 'tui', 'schema', 'mcp', 'telemetry']) {
    assert.equal(lock.packages['node_modules/@wyrm/' + pkg].link, true)
  }
})

test('plans persist before the first prompt, workflows are visible to already open sessions', async (t) => {
  const home = temp(t)
  const a = await open(t, home)
  const b = await open(t, home)
  a.runtime.updatePlan([sample])
  assert.equal(
    SessionManager.open(a.sessionManager.getSessionFile()).getBranch().at(-1).customType,
    'wyrm.plan',
  )
  const tpl = a.runtime.save({ name: '共享中文索引', nodes: [{ id: 'one', kind: 'report' }], edges: [] })
  assert.equal(b.runtime.workflows.search('共享')[0].id, tpl.id)
  assert.equal((await b.runtime.run(tpl.id)).status, 'completed')
})
test('only enabled manifests register business tools, never arbitrary extension files', async (t) => {
  const home = temp(t)
  const dir = path.join(home, 'extensions', 'demo')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(home, 'extensions', 'rogue.js'), "throw Error('raw extension was executed')")
  fs.writeFileSync(
    path.join(dir, 'index.mjs'),
    "export default ({params})=>({type:'future/asset',content:params.value})",
  )
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ id: 'demo', entry: 'index.mjs', kind: 'tool', enabled: true }),
  )
  const s = await open(t, home)
  assert.equal(s.resourceLoader.getExtensions().errors.length, 0)
  const plugin = s.agent.state.tools.find((tool) => tool.name === 'ext_demo')
  assert(plugin)
  assert.match((await plugin.execute('demo', { params: { value: 'demo' } })).content[0].text, /future\/asset/)
  const w = s.runtime.save({
    name: '扩展',
    nodes: [{ id: 'a', kind: 'demo', params: { value: 'demo' } }],
    edges: [],
  })
  await assert.rejects(s.runtime.run(w.id), /未授权/)
  s.runtime.setApprovalHandler(() => true)
  const run = await s.runtime.run(w.id)
  assert.equal(run.nodes[0].artifact.type, 'future/asset')
  const without = await open(t, home, { business: false })
  assert.equal(without._extensionRunner, undefined)
  assert.deepEqual(without.getActiveToolNames().sort(), [...names].sort())
  assert.equal((await without.runtime.run(w.id)).status, 'failed')
})

test('a child cannot spawn grandchildren even if the read-only flag is missing', async (t) => {
  const home = temp(t)
  const rt = new AgentRuntime({
    home,
    cwd: home,
    manager: SessionManager.inMemory(home),
    parentAgent: 'root',
  })
  t.after(() => rt.dispose())
  await assert.rejects(rt.review('grandchild'), /子会话不能继续派生/)
  assert.deepEqual(rt.plan, [])
  const job = new AgentRuntime({ home, cwd: home, manager: SessionManager.inMemory(home) })
  t.after(() => job.dispose())
  job.scheduler.set(job.id, { parent: 'root', controller: new AbortController() })
  await assert.rejects(job.review('grandchild'), /子会话不能继续派生/)
})
