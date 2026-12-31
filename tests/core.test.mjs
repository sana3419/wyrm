import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { fauxToolCall, fauxAssistantMessage, createAssistantMessageEventStream } from '@wyrm/ai'
import { SessionManager, engine, branchSession, risk } from '../packages/coding-agent/dist/core/workbench/engine.mjs'
import { branchPlan, persistPlan, planContext } from '@wyrm/agent-core/runtime'
import { workflowStore, save, order } from '@wyrm/agent-core/runtime'
import { Scheduler } from '@wyrm/agent-core/runtime'
import { registry } from '../packages/coding-agent/dist/core/business/registry.mjs'
import { blank, example } from '../packages/coding-agent/dist/core/workbench/sample.mjs'
const temp = (t) => {
  const p = fs.mkdtempSync(path.resolve('.qa-'))
  fs.mkdirSync(path.join(p, 'extensions'))
  t.after(() => fs.rmSync(p, { recursive: true, force: true }))
  return p
}
const steps = [{ title: '检查源码', status: 'pending' }]
test('real built-in tools execute the sample', async (t) => {
  const s = await example(temp(t))
  assert.equal(s.messages.at(-1).tests, 8)
  assert.match(fs.readFileSync(path.join(s.cwd, 'src/utils/validate.js'), 'utf8'), /trim/)
})
test('session leaf, fork, restart and compaction preserve distinct plans', (t) => {
  const cwd = temp(t),
    manager = SessionManager.create(cwd, cwd)
  manager.appendMessage({ role: 'user', content: 'start', timestamp: Date.now() })
  persistPlan(manager, steps)
  const leaf = manager.getLeafId()
  persistPlan(manager, [{ title: 'B', status: 'completed' }])
  manager.branch(leaf)
  manager.appendCompaction('summary', null, 12)
  assert.equal(branchPlan(manager)[0].title, '检查源码')
  assert.match(planContext(manager, { plan: [] }), /检查源码/)
  const file = branchSession(manager.getSessionFile())
  const next = SessionManager.open(file)
  persistPlan(next, [])
  assert.deepEqual(branchPlan(SessionManager.open(file)), [])
  assert.equal(branchPlan(SessionManager.open(manager.getSessionFile()))[0].title, '检查源码')
})
test('native session runs sequential plan tool, denies bash, carries state into request without external extensions', async (t) => {
  const home = temp(t),
    store = workflowStore(home),
    pi = await engine(home, store, registry(home))
  const s = blank(home)
  s.model = await pi.configure({ model: 'fixture', url: 'http://127.0.0.1:1/v1', key: 'fixture' })
  const events = [],
    requests = []
  let asked = 0
  const session = await pi.open(s, {
    changed: (k) => events.push(k),
    config: { mode: 'ask' },
    ask: async () => {
      asked++
      return false
    },
  })
  t.after(() => session.dispose())
  assert.equal(session.settingsManager.isProjectTrusted(), false)
  assert.match(session.systemPrompt, /Wyrm/)
  assert(session.getActiveToolNames().includes('update_plan'))
  assert.equal(session.agent.state.tools.find((x) => x.name === 'update_plan').executionMode, 'sequential')
  session.modelRuntime.streamSimple = (model, context) => {
    requests.push(context)
    const stream = createAssistantMessageEventStream()
    const msg =
      requests.length === 1
        ? fauxAssistantMessage(
            [fauxToolCall('update_plan', { steps }), fauxToolCall('bash', { command: 'echo forbidden' })],
            { stopReason: 'toolUse' },
          )
        : fauxAssistantMessage('ok')
    stream.push({ type: 'start', partial: msg })
    stream.push({ type: 'done', reason: msg.stopReason, message: msg })
    return stream
  }
  await session.prompt('test')
  assert.equal(asked, 1)
  assert.deepEqual(events, ['plan_updated'])
  assert.equal(requests.length, 2)
  assert.match(requests[1].systemPrompt, /检查源码/)
  assert.equal(branchPlan(SessionManager.open(s.file))[0].title, '检查源码')
  assert.equal(risk('write', {}, { mode: 'read' }), 'deny')
})
test('DAG validation, immutable history and two-character Chinese search', async (t) => {
  const home = temp(t),
    store = workflowStore(home)
  const w = store.create({ name: '自动生成音频摘要', nodes: [{ id: 'a', kind: 'report' }], edges: [] })
  assert.equal(store.search('音频')[0].id, w.id)
  assert.throws(() => order({ ...w, edges: [{ from: 'a', to: 'b' }] }), /不存在/)
  assert.throws(() => order({ ...w, edges: [{ from: 'a', to: 'a' }] }), /循环/)
  const r = store.begin(w.id, home, {})
  save(path.join(home, 'workflows', w.id, 'workflow.json'), { ...w, name: 'new' })
  await store.execute(r, () => {}, new AbortController().signal)
  assert.equal(store.history(r.id).snapshot.name, w.name)
  assert.equal(r.status, 'completed')
  assert.equal(workflowStore(home).search('new').length, 1)
})
test('soft concurrency cap queues, parent cancellation cascades, independent steps', async () => {
  const jobs = new Scheduler(2),
    s = blank('.')
  jobs.set(s.id, { controller: new AbortController() })
  const a = await jobs.reserve(s, 'A')
  const b = await jobs.reserve(s, 'B')
  assert.notEqual(a.stepId, b.stepId)
  assert.equal(a.parentId, s.id)
  let admitted = false
  const pending = jobs.reserve(s, 'C').then((c) => {
    admitted = true
    return c
  })
  await new Promise((r) => setImmediate(r))
  assert.equal(admitted, false) // queued, not rejected
  jobs.cancel(a.id, () => {})
  jobs.delete(a.id)
  const c = await pending
  assert.equal(c.title, 'C')
  jobs.cancel(s.id, () => {})
  for (const j of jobs.values()) assert(j.controller.signal.aborted)
  jobs.finish(s, b, 'skipped')
  assert.equal(s.plan.find((x) => x.subagent_id === b.id).status, 'skipped')
  assert(b.finishedAt >= b.startedAt)
})
test('recursion depth caps at 3 while breadth stays unbounded', async () => {
  const jobs = new Scheduler(),
    s = blank('.')
  jobs.set(s.id, { controller: new AbortController() })
  const asParent = (c) => ({ id: c.id, plan: [], children: [] })
  const a = await jobs.reserve(s, 'L1')
  const b = await jobs.reserve(asParent(a), 'L2')
  const c = await jobs.reserve(asParent(b), 'L3')
  assert.equal(c.depth, 3)
  await assert.rejects(jobs.reserve(asParent(c), 'L4'), /递归深度/)
  const many = await Promise.all(Array.from({ length: 20 }, (_, i) => jobs.reserve(s, '广度' + i)))
  assert.equal(many.length, 20)
})
test('parallel DAG isolates local failure, retries, and keeps sibling branches running', async (t) => {
  const home = temp(t),
    store = workflowStore(home)
  let active = 0,
    peak = 0,
    attempts = 0
  const delay = (ms) => new Promise((r) => setTimeout(r, ms))
  const nodes = new Map([
    [
      'ok',
      async (inputs, n) => {
        active++
        peak = Math.max(peak, active)
        await delay(n.id === 'slow' ? 60 : 20)
        active--
        return 'ok-' + n.id
      },
    ],
    ['boom', async () => {
      throw Error('节点故障')
    }],
    ['flaky', async () => {
      if (++attempts < 3) throw Error('暂时失败')
      return '恢复'
    }],
  ])
  const w = store.create({
    name: '并行隔离',
    nodes: [
      { id: 'a', kind: 'ok' },
      { id: 'slow', kind: 'ok' },
      { id: 'b', kind: 'boom' },
      { id: 'b2', kind: 'ok' },
      { id: 'c', kind: 'ok' },
      { id: 'retry', kind: 'flaky', retry: 2 },
    ],
    edges: [
      { from: 'a', to: 'c' },
      { from: 'b', to: 'b2' },
    ],
  })
  const run = store.begin(w.id, home, {})
  const seen = []
  await store.execute(run, (r) => seen.push(...r.nodes.filter((n) => n.status === 'retrying').map((n) => n.id)), new AbortController().signal, nodes)
  const byId = Object.fromEntries(run.nodes.map((n) => [n.id, n]))
  assert.equal(byId.b.status, 'failed')
  assert.equal(byId.b2.status, 'skipped')
  for (const id of ['a', 'slow', 'c', 'retry']) assert.equal(byId[id].status, 'completed')
  assert.equal(byId.retry.attempt, 3)
  assert(seen.includes('retry'))
  assert.equal(run.status, 'failed')
  assert(peak >= 2, '无依赖节点应并发执行')
  const dir = path.join(home, 'runs', run.id)
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(events[0].type, 'run_started')
  assert.equal(events.at(-1).type, 'run_finished')
  assert(events.some((e) => e.type === 'node_skipped' && e.node === 'b2'))
  assert(fs.statSync(path.join(dir, 'artifacts')).isDirectory())
})
test('ctx spawns subagents, aggregates usage and writes open artifacts', async (t) => {
  const home = temp(t),
    store = workflowStore(home)
  const nodes = new Map([
    [
      'fanout',
      async (inputs, n, signal, ctx) => {
        const texts = await ctx.spawnSubagents(['子题一', '子题二'], { web: true })
        const artifact = ctx.writeArtifact({ type: 'application/vnd.wyrm.sources+json', meta: { name: 'sources.json' } }, [{ title: '来源' }])
        assert.deepEqual(ctx.getArtifact(artifact.id).content, [{ title: '来源' }])
        ctx.emitProgress({ summary: '检索完成', done: 2, total: 2 })
        return texts.join('|')
      },
    ],
  ])
  const w = store.create({ name: '扇出', nodes: [{ id: 'f', kind: 'fanout' }], edges: [] })
  const run = store.begin(w.id, home, {})
  const spawned = []
  const host = {
    spawn: async (task, opts) => {
      spawned.push({ task, ...opts })
      return { text: '答:' + task, usage: { input: 10, output: 5, total: 15 }, id: 'child-' + task }
    },
  }
  await store.execute(run, () => {}, new AbortController().signal, nodes, host)
  assert.equal(run.status, 'completed')
  assert.equal(run.nodes[0].output, '答:子题一|答:子题二')
  assert.deepEqual(run.usage, { input: 20, output: 10, total: 30 })
  assert.equal(spawned[0].runId, run.id)
  assert.equal(spawned[0].nodeId, 'f')
  assert.equal(spawned[0].web, true)
  assert.equal(run.nodes[0].progress.summary, '检索完成')
})
test('cancelling a run marks in-flight nodes cancelled and pending nodes skipped', async (t) => {
  const home = temp(t),
    store = workflowStore(home)
  const controller = new AbortController()
  const nodes = new Map([
    [
      'hang',
      (inputs, n, signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          if (n.id === 'first') setTimeout(() => controller.abort(), 20)
        }),
    ],
  ])
  const w = store.create({
    name: '取消',
    nodes: [
      { id: 'first', kind: 'hang' },
      { id: 'second', kind: 'hang' },
      { id: 'after', kind: 'hang' },
    ],
    edges: [{ from: 'first', to: 'after' }],
  })
  const run = store.begin(w.id, home, {})
  await store.execute(run, () => {}, controller.signal, nodes)
  const byId = Object.fromEntries(run.nodes.map((n) => [n.id, n]))
  assert.equal(run.status, 'cancelled')
  assert.equal(byId.first.status, 'cancelled')
  assert.equal(byId.second.status, 'cancelled')
  assert.equal(byId.after.status, 'skipped')
})
test('open registry supports custom JS, subprocess and MCP manifests', async (t) => {
  const dir = temp(t),
    ext = path.join(dir, 'extensions')
  for (const m of [
    { id: 'note', kind: 'custom', entry: 'index.mjs' },
    { id: 'external', kind: 'worker', runtime: 'subprocess', entry: 'python3', args: ['-c', 'print(42)'] },
    { id: 'docs', kind: 'mcp', server: { url: 'http://localhost:3210/mcp' } },
  ]) {
    save(path.join(ext, m.id, 'manifest.json'), { ...m, enabled: true })
  }
  fs.writeFileSync(path.join(ext, 'note/index.mjs'), 'export default ({params})=>params.msg')
  const reg = registry(dir)
  assert.equal(reg.loadConfig({ cwd: dir }).servers[0].name, 'docs')
  const store = workflowStore(dir, reg)
  const w = store.create({
    name: 'custom',
    nodes: [
      { id: '1', kind: 'note', params: { msg: 'hello' } },
      { id: '2', kind: 'external' },
    ],
    edges: [],
  })
  const run = store.begin(w.id, dir, {})
  await store.execute(run, () => {}, new AbortController().signal)
  assert.deepEqual(
    run.nodes.map((n) => n.output),
    ['hello', '42'],
  )
})

test('cancelling a parent with queued children leaks no concurrency slots', async () => {
  const jobs = new Scheduler(1),
    s = blank('.')
  jobs.set(s.id, { controller: new AbortController() })
  const a = await jobs.reserve(s, 'A')
  const queued = jobs.reserve(s, 'B')
  const rejected = assert.rejects(queued, /停止/)
  jobs.cancel(s.id, () => {})
  await rejected
  jobs.delete(a.id)
  jobs.delete(s.id)
  assert.equal(jobs.reserving, 0)
  assert.equal(jobs.queue.length, 0)
  // The scheduler must still admit new work after the cancelled queue entry.
  const t = blank('.')
  jobs.set(t.id, { controller: new AbortController() })
  const c = await jobs.reserve(t, 'C')
  assert.equal(c.title, 'C')
})
test('interrupted runs resume from persisted node values', async (t) => {
  const home = temp(t),
    store = workflowStore(home)
  let failSecond = true
  const nodes = new Map([
    ['step', async (inputs, n) => {
      if (n.id === 'b' && failSecond) throw Error('模拟中断')
      return '值-' + n.id
    }],
  ])
  const w = store.create({
    name: '续跑',
    nodes: [
      { id: 'a', kind: 'step' },
      { id: 'b', kind: 'step' },
      { id: 'c', kind: 'report' },
    ],
    edges: [
      { from: 'a', to: 'c' },
      { from: 'b', to: 'c' },
    ],
  })
  const run = store.begin(w.id, home, {})
  await store.execute(run, () => {}, new AbortController().signal, nodes)
  assert.equal(run.status, 'failed')
  assert.equal(run.nodes.find((n) => n.id === 'a').status, 'completed')
  failSecond = false
  const resumed = await store.resume(run.id, () => {}, new AbortController().signal, nodes)
  assert.equal(resumed.status, 'completed')
  assert.match(resumed.nodes.find((n) => n.id === 'c').output, /值-a/)
  assert.match(resumed.nodes.find((n) => n.id === 'c').output, /值-b/)
  const events = fs.readFileSync(path.join(home, 'runs', run.id, 'events.jsonl'), 'utf8')
  assert.match(events, /run_resumed/)
})
test('aborting a subprocess node kills the child with no orphan', async (t) => {
  const dir = temp(t),
    ext = path.join(dir, 'extensions', 'sleeper')
  save(path.join(ext, 'manifest.json'), {
    id: 'sleeper',
    kind: 'worker',
    runtime: 'subprocess',
    entry: 'python3',
    args: ['-c', 'import time; time.sleep(60)'],
    enabled: true,
  })
  const reg = registry(dir)
  const store = workflowStore(dir, reg)
  const w = store.create({ name: '睡眠', nodes: [{ id: 'n', kind: 'sleeper' }], edges: [] })
  const run = store.begin(w.id, dir, {})
  const controller = new AbortController()
  const executing = store.execute(run, () => {}, controller.signal)
  setTimeout(() => controller.abort(), 150)
  await executing
  assert.equal(run.status, 'cancelled')
  assert.equal(run.nodes[0].status, 'cancelled')
})

test('migration preserves old conversations, redirects managed paths and refuses overwrite', async (t) => {
  const { migrate } = await import('../scripts/migrate.mjs')
  const folder = temp(t),
    from = path.join(folder, '.luma'),
    to = path.join(folder, '.wyrm')
  const cwd = path.join(from, 'demo')
  fs.mkdirSync(cwd, { recursive: true })
  const manager = SessionManager.create(cwd, path.join(from, 'sessions'))
  manager.appendMessage({ role: 'user', content: 'Luma 原文 ' + cwd, timestamp: Date.now() })
  manager.appendCustomEntry('luma.plan', steps)
  const oldFile = manager.getSessionFile()
  const original = fs.readFileSync(oldFile, 'utf8')
  save(path.join(from, 'workspace.json'), {
    projects: [{ name: 'Luma', cwd }],
    sessions: [{ cwd, file: oldFile }],
  })
  migrate(from, to)
  const state = JSON.parse(fs.readFileSync(path.join(to, 'workspace.json'), 'utf8'))
  assert.equal(state.projects[0].name, 'Wyrm')
  assert.equal(state.sessions[0].cwd, path.join(to, 'demo'))
  const copied = SessionManager.open(state.sessions[0].file, path.join(to, 'sessions'))
  assert.equal(copied.getCwd(), path.join(to, 'demo'))
  assert.deepEqual(branchPlan(copied), steps)
  assert.equal(copied.getBranch()[0].message.content, 'Luma 原文 ' + cwd)
  persistPlan(copied, [{ title: 'Wyrm', status: 'completed' }])
  assert.equal(branchPlan(copied)[0].title, 'Wyrm')
  assert.equal(fs.readFileSync(oldFile, 'utf8'), original)
  assert.throws(() => migrate(from, to), /未覆盖/)
})

test('parseJson survives fences-within-strings and surrounding prose', async () => {
  const { parseJson } = await import('../extensions/deep-research/lib.mjs')
  assert.deepEqual(parseJson('前言```json\n["a","b"]\n```后记'), ['a', 'b'])
  assert.deepEqual(parseJson('说明 (含括号) 如下：{"x": 1} 完毕 (再见)'), { x: 1 })
  assert.deepEqual(parseJson('```json\n{"code": "```js\\nx```"}\n```'), { code: '```js\nx```' })
  assert.equal(parseJson('完全没有 JSON'), null)
  assert.deepEqual(parseJson('["a"] 和 ["b"]'), ['a'])
})
