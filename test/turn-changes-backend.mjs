// E 后端轮末净变更回归（E-contract.md）：新建/编辑/多次编辑/净零/写回原样/二进制/超限/外部介入/缺失统计/部分统计、
// diff 消息 toolCallId+path、SSE 增量 turnId/turnStartedAt/toolCallId、持久化与重启恢复、示例会话 demo。
// 隔离 HOME/WYRM_HOME/临时 Git 项目/本地模型替身；端口 4950–4952；不访问网络/真实数据。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-turnui-e-'))
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-turnui-e-proj-'))
const demoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-turnui-e-demo-'))
const port = 4950
const demoPort = 4952
let server = null
let demoServer = null
let stub = null
let sseAbort = null
let pass = 0
let fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 500)) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, timeout = 20000, interval = 40) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; last = value } catch (error) { last = error }
    await sleep(interval)
  }
  throw new Error('等待超时: ' + (last?.message || String(last || '')))
}
const api = async (action, params = {}, basePort = port) => {
  const response = await fetch(`http://127.0.0.1:${basePort}/api`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }),
  })
  const json = await response.json()
  if (json.type === 'error') throw Object.assign(Error(json.payload?.error || json.error), { code: json.payload?.code })
  return json.payload
}
const getState = async (basePort = port) => (await (await fetch(`http://127.0.0.1:${basePort}/state`)).json()).payload
async function waitHttp(url, timeout = 15000) { await waitFor(async () => (await fetch(url)).ok, timeout) }

// ── 本地模型替身：按用户消息关键词选择本轮工具序列，工具结果齐全后回复文本 ──
function startStub() {
  const log = []
  const stepsFor = (prompt) => {
    if (/新建/.test(prompt)) return [{ tool: 'write', args: { path: 'notes/new.txt', content: 'alpha\nbeta\ngamma\n' } }]
    if (/多次/.test(prompt)) return [
      { tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'hello', newText: 'a\nb\nc' }] } },
      { tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'b', newText: 'B' }] } },
    ]
    if (/净零/.test(prompt)) return [
      { tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'hello', newText: 'changed' }] } },
      { tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'changed', newText: 'hello' }] } },
    ]
    if (/写回原样/.test(prompt)) return [{ tool: 'write', args: { path: 'app.txt', content: 'hello\nsecond line\n' } }]
    if (/二进制/.test(prompt)) return [{ tool: 'write', args: { path: 'bin.dat', content: 'a\u0000b\n' } }]
    if (/超限/.test(prompt)) return [{ tool: 'write', args: { path: 'big.txt', content: 'x'.repeat(2 * 1024 * 1024 + 100) } }]
    if (/外部介入/.test(prompt)) return [
      { tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'hello', newText: 'changed' }] } },
      { tool: 'bash', args: { command: "printf 'external\\n' > app.txt" } },
      { tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'external', newText: 'external2' }] } },
    ]
    if (/未记录/.test(prompt)) return [{ tool: 'write', args: { path: '.wyrm/hidden.txt', content: 'x\n' } }]
    if (/部分/.test(prompt)) return [
      { tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'hello', newText: 'hello dragon' }] } },
      { tool: 'write', args: { path: 'bin.dat', content: 'a\u0000b\n' } },
    ]
    if (/编辑/.test(prompt)) return [{ tool: 'edit', args: { path: 'app.txt', edits: [{ oldText: 'hello', newText: 'hello dragon' }] } }]
    return []
  }
  const srv = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const json = body ? JSON.parse(body) : {}
    const url = req.url || ''
    if (url.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'mock-model', display_name: 'Mock Model', provider: 'mock', max_input_tokens: 64000, max_output_tokens: 4096, input_modalities: ['text'] }] }))
    }
    if (req.method !== 'POST' || !url.includes('/chat/completions')) { res.writeHead(404); return res.end() }
    const messages = Array.isArray(json.messages) ? json.messages : []
    const textOf = (m) => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => x?.text || '').join('') : ''
    const lastUserIndex = messages.map((m) => m.role).lastIndexOf('user')
    const prompt = textOf(messages[lastUserIndex] || {})
    const toolCount = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool' || m.tool_call_id).length
    const steps = stepsFor(prompt)
    log.push({ prompt: prompt.slice(0, 12), toolCount })
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    const chunk = (delta, finish = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] })
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    if (toolCount < steps.length) {
      const step = steps[toolCount]
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-' + toolCount + '-' + Date.now(), type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args) } }] })
      chunk({}, 'tool_calls')
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    chunk({ role: 'assistant', content: '' })
    chunk({ content: '完成。' })
    chunk({}, 'stop')
    res.write('data: [DONE]\n\n')
    res.end()
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, log, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r) }) })))
}

function startServer(portNumber, homeDir, env = {}) {
  // 直接从 src 启动（经 test/hooks.mjs 解析 TS），不依赖/不重建共享 dist。
  return spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: root,
    env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir, WYRM_HOME: homeDir, PORT: String(portNumber), WYRM_DEMO: '0', SHELL: '/bin/bash', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function runTurn(sid, text, beforeCount) {
  const sseStart = sseEvents.length
  await api('prompt', { id: sid, text })
  await waitFor(async () => {
    const st = await getState()
    const s = st.sessions.find((x) => x.id === sid)
    const user = s?.messages?.[beforeCount]
    return s && !st.busy.includes(sid) && s.messages.length > beforeCount && user?.role === 'user' && user.turnChanges
  }, 30000)
  await sleep(120)
  const st = await getState()
  const s = st.sessions.find((x) => x.id === sid)
  return { s, events: sseEvents.slice(sseStart), turnStart: beforeCount, end: s.messages.length - 1 }
}
const sliceOf = (s, start, end) => s.messages.slice(start, end + 1)
const isDiff = (m) => m.role === 'diff'
const toolIds = (s, start, end) => sliceOf(s, start, end).flatMap((m) => (m.tools || []).map((t) => t.id))

const sseEvents = []
let sseTimer = null
async function openSse() {
  const controller = new AbortController()
  sseAbort = controller
  const res = await fetch(`http://127.0.0.1:${port}/events`, { signal: controller.signal })
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  ;(async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx); buf = buf.slice(idx + 2)
          const line = block.split('\n').find((l) => l.startsWith('data: '))
          if (!line) continue
          try { sseEvents.push(JSON.parse(line.slice(6))) } catch {}
        }
      }
    } catch {}
  })()
}

try {
  console.log('— 准备隔离项目 / 模型替身 / 服务 —')
  const git = (...args) => { const r = spawnSync('git', args, { cwd: project, encoding: 'utf8' }); if (r.status !== 0) throw Error('git ' + args[0] + ': ' + r.stderr); return r.stdout }
  git('init', '-q'); git('config', 'user.email', 'e@example.test'); git('config', 'user.name', 'E')
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\nsecond line\n')
  git('add', '.'); git('commit', '-qm', 'init')
  stub = await startStub()
  server = startServer(port, home)
  await waitHttp(`http://127.0.0.1:${port}/state`)
  await openSse()
  await sleep(150)
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
    models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: false }],
  })
  await api('project', { path: project, environmentId: 'local' })
  const sid = await api('new', { cwd: project, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: sid, key: 'mock/mock-model' })
  await api('session_settings', { id: sid, patch: { permissionMode: 'full' } })
  const reset = () => {
    fs.writeFileSync(path.join(project, 'app.txt'), 'hello\nsecond line\n')
    for (const f of ['bin.dat', 'big.txt', 'notes/new.txt', '.wyrm/hidden.txt']) fs.rmSync(path.join(project, f), { force: true })
  }
  const count = async () => (await getState()).sessions.find((x) => x.id === sid).messages.length

  console.log('— 新建文件（write 补 diff + turnChanges）—')
  reset()
  let r = await runTurn(sid, '场景：新建文件', await count())
  let tc = r.s.messages[r.turnStart].turnChanges
  let diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  let ops = tc.ops
  ok('新建：status complete / complete true / totals 1 文件 +3 −0', tc.status === 'complete' && tc.complete === true && tc.totals.files === 1 && tc.totals.added === 3 && tc.totals.removed === 0, JSON.stringify(tc.totals))
  ok('新建：文件 added/exact/+3/0 且带净 diff', tc.files.length === 1 && tc.files[0].path === 'notes/new.txt' && tc.files[0].status === 'added' && tc.files[0].stats === 'exact' && tc.files[0].added === 3 && tc.files[0].removed === 0 && tc.files[0].diff?.length >= 3, JSON.stringify(tc.files[0]))
  ok('新建：write 生成 diff 消息（toolCallId/path/lines）', diffs.length === 1 && diffs[0].toolCallId && diffs[0].path === 'notes/new.txt' && diffs[0].file === 'notes/new.txt' && diffs[0].lines.filter((l) => l[0] === '+').length === 3, JSON.stringify(diffs.map((d) => ({ f: d.file, p: d.path, t: d.toolCallId }))))
  ok('新建：op 与 tool.id / diff.id 双向关联', ops.length === 1 && ops[0].tool === 'write' && ops[0].status === 'changed' && ops[0].added === 3 && ops[0].removed === 0 && ops[0].toolCallId === diffs[0].toolCallId && ops[0].diffMessageId === diffs[0].id && toolIds(r.s, r.turnStart, r.end).includes(ops[0].toolCallId) && tc.files[0].toolCallIds.includes(ops[0].toolCallId) && tc.files[0].diffMessageIds.includes(diffs[0].id), JSON.stringify({ ops, ids: toolIds(r.s, r.turnStart, r.end) }))
  ok('新建：turnChanges.turnId 与用户消息一致，diff 消息带 turnId', tc.turnId === r.s.messages[r.turnStart].turnId && diffs.every((d) => d.turnId === r.s.messages[r.turnStart].turnId))

  console.log('— SSE 增量事件携带 turnId / turnStartedAt / toolCallId —')
  {
    const user = r.s.messages[r.turnStart]
    const evs = r.events.filter((e) => e.sessionId === sid && ['message_delta', 'tool_started', 'tool_finished', 'run_started', 'run_finished'].includes(e.type))
    const deltas = evs.filter((e) => e.type === 'message_delta')
    const started = evs.filter((e) => e.type === 'tool_started')
    const finished = evs.filter((e) => e.type === 'tool_finished')
    const rf = evs.filter((e) => e.type === 'run_finished').at(-1)
    ok('SSE：message_delta 带 turnId 与 turnStartedAt(=用户消息 time)', deltas.length >= 1 && deltas.every((e) => e.payload.turnId === user.turnId && e.payload.turnStartedAt === user.time), JSON.stringify(deltas[0]?.payload))
    ok('SSE：tool_started 带 turnId/turnStartedAt/toolCallId', started.length >= 1 && started.every((e) => e.payload.turnId === user.turnId && e.payload.turnStartedAt === user.time && e.payload.toolCallId === e.payload.tool.id), JSON.stringify(started[0]?.payload))
    ok('SSE：tool_finished 带 turnId/turnStartedAt/toolCallId 且 added diff 带 toolCallId/path', finished.length >= 1 && finished.every((e) => e.payload.turnId === user.turnId && e.payload.turnStartedAt === user.time && e.payload.toolCallId === e.payload.tool.id) && finished.at(-1).payload.added[0]?.toolCallId === finished.at(-1).payload.toolCallId && finished.at(-1).payload.added[0]?.path === 'notes/new.txt', JSON.stringify(finished.at(-1)?.payload?.added))
    const rfUser = rf?.payload?.messages?.[r.turnStart - (rf?.payload?.from ?? 0)]
    ok('SSE：run_finished 的 messages 切片含带 turnChanges 的用户消息', !!rf && rfUser?.role === 'user' && rfUser?.turnChanges?.status === 'complete' && rfUser.turnChanges.turnId === user.turnId, JSON.stringify({ from: rf?.payload?.from, role: rfUser?.role }))
  }

  console.log('— 编辑（edit 已有 diff 带 toolCallId/path）—')
  reset()
  r = await runTurn(sid, '场景：编辑 app.txt', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('编辑：modified/exact/+1/−1，totals 1 文件 +1 −1', tc.status === 'complete' && tc.files[0]?.status === 'modified' && tc.files[0]?.added === 1 && tc.files[0]?.removed === 1 && tc.totals.files === 1 && tc.totals.added === 1 && tc.totals.removed === 1, JSON.stringify({ f: tc.files[0] && { s: tc.files[0].status, a: tc.files[0].added, r: tc.files[0].removed }, t: tc.totals }))
  ok('编辑：diff 消息带 toolCallId 与 path=app.txt，op 单次 +1 −1', diffs.length === 1 && diffs[0].path === 'app.txt' && diffs[0].toolCallId === tc.ops[0].toolCallId && tc.ops[0].tool === 'edit' && tc.ops[0].added === 1 && tc.ops[0].removed === 1 && tc.ops[0].diffMessageId === diffs[0].id, JSON.stringify({ d: diffs.map((x) => ({ p: x.path, t: x.toolCallId })), ops: tc.ops }))

  console.log('— 同文件多次编辑：单次 op 与净统计不同 —')
  reset()
  r = await runTurn(sid, '场景：多次编辑', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('多次：净统计 +3 −1（首前 hello → 末后 a/B/c），不是单次之和', tc.files[0]?.status === 'modified' && tc.files[0]?.added === 3 && tc.files[0]?.removed === 1 && tc.totals.added === 3 && tc.totals.removed === 1, JSON.stringify({ f: tc.files[0]?.added, r: tc.files[0]?.removed, t: tc.totals }))
  ok('多次：2 个 op（各 +3−1 / +1−1）与 2 条 diff 消息按 toolCallId 对应', tc.ops.length === 2 && tc.ops[0].added === 3 && tc.ops[0].removed === 1 && tc.ops[1].added === 1 && tc.ops[1].removed === 1 && diffs.length === 2 && tc.ops[0].diffMessageId === diffs[0].id && tc.ops[1].diffMessageId === diffs[1].id && tc.ops[0].toolCallId !== tc.ops[1].toolCallId && tc.files[0].toolCallIds.length === 2 && tc.files[0].diffMessageIds.length === 2, JSON.stringify({ ops: tc.ops, diffs: diffs.map((d) => d.id) }))
  ok('多次：文件 ops=2 且净 diff 含 a/B/c 三行新增', tc.files[0].ops === 2 && tc.files[0].diff.filter((l) => l[0] === '+').map((l) => l[1]).join('|') === 'a|B|c', JSON.stringify(tc.files[0].diff))

  console.log('— 编辑后改回：净零（不计 totals，不捏造）—')
  reset()
  r = await runTurn(sid, '场景：净零', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('净零：文件 net-zero / netZero=true / added=0 removed=0 / stats exact', tc.files[0]?.status === 'net-zero' && tc.files[0]?.netZero === true && tc.files[0]?.added === 0 && tc.files[0]?.removed === 0 && tc.files[0]?.stats === 'exact', JSON.stringify(tc.files[0] && { s: tc.files[0].status, z: tc.files[0].netZero, a: tc.files[0].added }))
  ok('净零：totals 不计该文件（0 文件 +0 −0），status 仍为 complete', tc.totals.files === 0 && tc.totals.added === 0 && tc.totals.removed === 0 && tc.status === 'complete' && tc.complete === true, JSON.stringify(tc.totals))
  ok('净零：2 个 op 均 changed 且各自有 diff 消息，文件无净 diff', tc.ops.length === 2 && tc.ops.every((o) => o.status === 'changed') && diffs.length === 2 && !tc.files[0].diff, JSON.stringify(tc.ops))

  console.log('— 写回原样（单次 write 即净零，无 diff 消息）—')
  reset()
  r = await runTurn(sid, '场景：写回原样', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('写回原样：文件 net-zero、op net-zero、无 diff 消息', tc.files[0]?.status === 'net-zero' && tc.files[0]?.netZero === true && tc.ops.length === 1 && tc.ops[0].status === 'net-zero' && tc.ops[0].added === 0 && tc.ops[0].removed === 0 && tc.ops[0].diffMessageId === null && diffs.length === 0 && tc.totals.files === 0, JSON.stringify({ f: tc.files[0], ops: tc.ops, diffs: diffs.length }))

  console.log('— 二进制：不捏造行数、无 diff、状态 unknown/partial —')
  reset()
  r = await runTurn(sid, '场景：二进制', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('二进制：文件 stats=binary、added/removed=null、status=added、无 diff 消息', tc.files[0]?.stats === 'binary' && tc.files[0]?.status === 'added' && tc.files[0]?.added === null && tc.files[0]?.removed === null && !tc.files[0]?.diff && diffs.length === 0, JSON.stringify(tc.files[0]))
  ok('二进制：整体 unknown/complete=false、totals 全 0 且 issue 说明', tc.status === 'unknown' && tc.complete === false && tc.totals.files === 0 && tc.totals.added === 0 && tc.totals.removed === 0 && /二进制/.test(tc.issue || '') && tc.ops[0].status === 'unknown' && tc.ops[0].added === null, JSON.stringify({ s: tc.status, i: tc.issue, ops: tc.ops }))

  console.log('— 超限（>2MB 文本）：too-large，不统计行数 —')
  reset()
  r = await runTurn(sid, '场景：超限文件', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('超限：stats=too-large、added/removed=null、无 diff 消息、issue 说明', tc.files[0]?.stats === 'too-large' && tc.files[0]?.added === null && tc.files[0]?.removed === null && !tc.files[0]?.diff && diffs.length === 0 && /2 MB/.test(tc.files[0]?.issue || ''), JSON.stringify(tc.files[0] && { st: tc.files[0].stats, a: tc.files[0].added, i: tc.files[0].issue }))
  ok('超限：整体 unknown、totals 全 0', tc.status === 'unknown' && tc.complete === false && tc.totals.files === 0, JSON.stringify({ s: tc.status, t: tc.totals }))

  console.log('— 外部介入（两写之间被 bash 改动）：stats=unknown，不捏造 —')
  reset()
  r = await runTurn(sid, '场景：外部介入', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('外部介入：文件 stats=unknown、status=unknown、added/removed=null、issue 提及外部改动', tc.files[0]?.stats === 'unknown' && tc.files[0]?.status === 'unknown' && tc.files[0]?.added === null && tc.files[0]?.removed === null && /外部改动/.test(tc.files[0]?.issue || ''), JSON.stringify(tc.files[0] && { st: tc.files[0].stats, s: tc.files[0].status, i: tc.files[0].issue }))
  ok('外部介入：整体 unknown/complete=false/totals 0，ops 记录两次 edit 为 changed', tc.status === 'unknown' && tc.complete === false && tc.totals.files === 0 && tc.ops.filter((o) => o.tool === 'edit').length === 2 && diffs.length === 2, JSON.stringify({ s: tc.status, ops: tc.ops.map((o) => o.tool + ':' + o.status), diffs: diffs.length }))

  console.log('— 缺失统计（无法记录原件）：files 为空、issue、unknown —')
  reset()
  r = await runTurn(sid, '场景：未记录文件', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  ok('未记录：files 为空、status unknown、complete false、totals 0、issue 说明无法记录', tc.files.length === 0 && tc.status === 'unknown' && tc.complete === false && tc.totals.files === 0 && /无法记录原件/.test(tc.issue || '') && tc.ops.length === 1 && tc.ops[0].status === 'unknown', JSON.stringify({ f: tc.files.length, s: tc.status, i: tc.issue, ops: tc.ops }))

  console.log('— 部分统计（精确编辑 + 二进制）：partial，totals 仅含 exact —')
  reset()
  r = await runTurn(sid, '场景：部分统计', await count())
  tc = r.s.messages[r.turnStart].turnChanges
  diffs = sliceOf(r.s, r.turnStart, r.end).filter(isDiff)
  ok('部分：status partial / complete false / totals 仅 app.txt（1 文件 +1 −1）', tc.status === 'partial' && tc.complete === false && tc.totals.files === 1 && tc.totals.added === 1 && tc.totals.removed === 1, JSON.stringify({ s: tc.status, t: tc.totals }))
  ok('部分：两文件记录（app.txt exact modified / bin.dat binary added null），仅 app.txt 有 diff', tc.files.length === 2 && tc.files[0].stats === 'exact' && tc.files[0].status === 'modified' && tc.files[1].stats === 'binary' && tc.files[1].status === 'added' && tc.files[1].added === null && diffs.length === 1 && diffs[0].path === 'app.txt' && /仅统计有记录的变更|二进制/.test(tc.issue || ''), JSON.stringify({ files: tc.files.map((f) => f.path + ':' + f.stats), issue: tc.issue }))

  console.log('— 切轮：各轮 turnChanges 独立、不随后续轮重算 —')
  reset()
  const first = (await getState()).sessions.find((x) => x.id === sid).messages.find((m) => m.role === 'user' && m.turnChanges)
  const firstCopy = JSON.stringify(first.turnChanges)
  const beforeCount = await count()
  r = await runTurn(sid, '场景：编辑 app.txt 第二轮', beforeCount)
  const second = r.s.messages[r.turnStart]
  const allState = (await getState()).sessions.find((x) => x.id === sid)
  ok('切轮：新一轮用户消息有自己的 turnChanges 与不同 turnId', second.role === 'user' && second.turnChanges && second.turnChanges.turnId === second.turnId && second.turnId !== first.turnId && second.turnChanges.totals.files === 1, JSON.stringify({ t: second.turnId, f: second.turnChanges?.totals?.files }))
  ok('切轮：第一轮 turnChanges 持久内容保持不变（不被后续轮覆盖/重算）', JSON.stringify(allState.messages.find((m) => m.id === first.id).turnChanges) === firstCopy)
  ok('切轮：每轮 diff 消息只出现在各自 [start,end] 且 turnId 属于该轮', allState.messages.every((m, i) => {
    if (m.role !== 'diff') return true
    let u = null
    for (let k = i; k >= 0; k--) if (allState.messages[k].role === 'user') { u = allState.messages[k]; break }
    return u && m.turnId === u.turnId && (u.turnChanges?.ops || []).some((o) => o.toolCallId === m.toolCallId && o.diffMessageId === m.id)
  }))

  console.log('— 持久化与重启恢复 —')
  const beforeRestart = JSON.stringify((await getState()).sessions.find((x) => x.id === sid).messages)
  const wsRaw = fs.readFileSync(path.join(home, 'workspace.json'), 'utf8')
  ok('持久化：workspace.json 含 turnChanges、toolCallId、path 字段', wsRaw.includes('"turnChanges"') && wsRaw.includes('"toolCallId"') && wsRaw.includes('"netZero"'))
  ok('持久化：超限文件条目不含 diff 内容（不存整文件/大快照）', !/"path":\s*"big\.txt"[^}]*"diff"/.test(wsRaw) && wsRaw.length < 8 * 1024 * 1024)
  sseAbort?.abort()
  try { server.kill('SIGTERM') } catch {}
  await waitFor(async () => { try { await fetch(`http://127.0.0.1:${port}/state`); return false } catch { return true } }, 5000)
  server = startServer(port, home)
  await waitHttp(`http://127.0.0.1:${port}/state`)
  const afterRestart = JSON.stringify((await getState()).sessions.find((x) => x.id === sid).messages)
  ok('重启恢复：会话消息（含 turnChanges、diff toolCallId/path、ops）与重启前一致', afterRestart === beforeRestart)
  const persisted = (await getState()).sessions.find((x) => x.id === sid)
  ok('重启恢复：各轮 turnChanges 仍可按 [start,end] 首尾索引读到（start 即用户消息）', persisted.messages.every((m, i) => {
    if (m.role !== 'user') return true
    return !m.turnChanges || (m.turnChanges.turnId === m.turnId && Array.isArray(m.turnChanges.files) && Array.isArray(m.turnChanges.ops))
  }))

  console.log('— 既有回退兼容（recordedWrite 记录结构未被破坏）—')
  reset()
  const s2 = await api('new', { cwd: project, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s2, key: 'mock/mock-model' })
  await api('session_settings', { id: s2, patch: { permissionMode: 'full' } })
  {
    const before2 = (await getState()).sessions.find((x) => x.id === s2).messages.length
    const rr = await runTurn(s2, '场景：编辑 app.txt', before2)
    const user2 = rr.s.messages[rr.turnStart]
    ok('回退前：编辑已写入磁盘且带 turnChanges', fs.readFileSync(path.join(project, 'app.txt'), 'utf8').startsWith('hello dragon') && user2.turnChanges?.files?.[0]?.status === 'modified')
    const preview = await api('rewind_preview', { id: s2, messageId: user2.id })
    ok('回退预览：列出 app.txt 为替换动作且带 token', Array.isArray(preview.files) && preview.files.some((f) => f.path === 'app.txt' && f.action === 'replace') && !!preview.token, JSON.stringify(preview.files))
    await api('rewind', { id: s2, messageId: user2.id, mode: 'both', token: preview.token, overwrite: false })
    const after = (await getState()).sessions.find((x) => x.id === s2)
    ok('回退：文件恢复原内容、该轮消息（含 turnChanges/diff）移除', fs.readFileSync(path.join(project, 'app.txt'), 'utf8') === 'hello\nsecond line\n' && !after.messages.some((m) => m.id === user2.id || m.toolCallId), JSON.stringify({ n: after.messages.length, first: after.messages[0]?.role }))
  }

  console.log('— 示例会话（WYRM_DEMO=1 → sample.mjs）—')
  demoServer = startServer(demoPort, demoHome, { WYRM_DEMO: '1' })
  await waitHttp(`http://127.0.0.1:${demoPort}/state`)
  const demoState = await getState(demoPort)
  const demo = demoState.sessions.find((x) => x.example) || demoState.sessions[0]
  const demoUser = demo?.messages?.find((m) => m.role === 'user')
  const demoDiffs = (demo?.messages || []).filter(isDiff)
  const dtc = demoUser?.turnChanges
  const demoTools = (demo?.messages || []).flatMap((m) => (m.tools || []).map((t) => t.id))
  ok('demo：用户消息含 turnChanges（complete，2 文件：modified + added）', dtc?.version === 1 && dtc.status === 'complete' && dtc.complete === true && dtc.totals.files === 2 && dtc.files.length === 2 && dtc.files[0].path === 'src/utils/validate.js' && dtc.files[0].status === 'modified' && dtc.files[1].path === 'validate.test.mjs' && dtc.files[1].status === 'added', JSON.stringify(dtc && { t: dtc.totals, f: dtc.files.map((f) => f.path + ':' + f.status) }))
  ok('demo：files[].diff 行数与 added/removed 一致', dtc.files.every((f) => f.diff && f.diff.filter((l) => l[0] === '+').length === f.added && f.diff.filter((l) => l[0] === '-').length === f.removed))
  ok('demo：2 条 diff 消息带 toolCallId/path 且与 ops/tools 对应', demoDiffs.length === 2 && dtc.ops.length === 2 && dtc.ops.every((o, i) => demoDiffs[i].toolCallId === o.toolCallId && demoDiffs[i].path === o.path && o.diffMessageId === demoDiffs[i].id && demoTools.includes(o.toolCallId)) && demoDiffs.every((d) => d.turnId === demoUser.turnId), JSON.stringify(demoDiffs.map((d) => ({ p: d.path, t: d.toolCallId }))))
  ok('demo：totals = files 净之和（2 文件 +A −R）', dtc.totals.added === dtc.files.reduce((n, f) => n + f.added, 0) && dtc.totals.removed === dtc.files.reduce((n, f) => n + f.removed, 0))
  ok('demo：示例会话不写 fileHistory/不伪造原件 blob（与真实路径分开）', !demoUser.fileHistory)
} catch (error) {
  fail++
  console.log('  ✗ 套件异常', error.stack || error.message)
} finally {
  try { sseAbort?.abort() } catch {}
  try { server?.kill('SIGTERM') } catch {}
  try { demoServer?.kill('SIGTERM') } catch {}
  try { await stub?.close() } catch {}
  await sleep(300)
  try { server?.kill('SIGKILL') } catch {}
  try { demoServer?.kill('SIGKILL') } catch {}
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
  fs.rmSync(demoHome, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
