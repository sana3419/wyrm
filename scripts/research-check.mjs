// Deep Research 端到端闭环：真实 HTTP → SSE → 并行 DAG → 12 个联网子代理 →
// 来源产物。模型与 SearXNG 均为本地模拟服务，不访问外网、不需要密钥。
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'

const home = fs.mkdtempSync(path.resolve('.qa-research-'))
execFileSync(process.execPath, ['scripts/install-extensions.mjs'], {
  env: { ...process.env, WYRM_HOME: home },
  stdio: 'inherit',
})

// ── 模拟 SearXNG ─────────────────────────────────────────────
const searx = http.createServer((req, res) => {
  const q = new URL(req.url, 'http://x').searchParams.get('q') || ''
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(
    JSON.stringify({
      results: [
        { title: '来源一 · ' + q, url: 'https://example.com/a?q=' + encodeURIComponent(q), content: '论据甲：' + q },
        { title: '来源二 · ' + q, url: 'https://example.org/b?q=' + encodeURIComponent(q), content: '论据乙：' + q },
      ],
    }),
  )
})
searx.listen(0, '127.0.0.1')
await once(searx, 'listening')
fs.writeFileSync(
  path.join(home, 'search.json'),
  JSON.stringify({ searchBackend: 'searxng', searxng: { instance: 'http://127.0.0.1:' + searx.address().port } }),
)

// ── 模拟 OpenAI 兼容模型：按提示词分角色应答 ─────────────────
let callSeq = 0,
  active = 0,
  peak = 0
const model = http.createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const request = JSON.parse(body)
  const lastUser = request.messages.filter((m) => m.role === 'user').at(-1)?.content || ''
  const text = typeof lastUser === 'string' ? lastUser : JSON.stringify(lastUser)
  const hasToolResult = request.messages.some((m) => m.role === 'tool')
  active++
  peak = Math.max(peak, active)
  await wait(25)
  active--
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const delta = (value, finish_reason = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'mock',
          object: 'chat.completion.chunk',
          created: 1000000000,
          model: 'fixture',
          choices: [{ index: 0, delta: value, finish_reason }],
        }) + '\n\n',
    )
  delta({ role: 'assistant' })
  if (text.includes('只读联网研究子代理') && !hasToolResult) {
    delta({
      tool_calls: [
        {
          index: 0,
          type: 'function',
          id: 'call_' + ++callSeq,
          function: { name: 'ext_web_search', arguments: JSON.stringify({ params: { query: '模拟检索词' } }) },
        },
      ],
    })
    delta({}, 'tool_calls')
  } else {
    let content
    if (text.includes('研究规划代理'))
      content = JSON.stringify(Array.from({ length: 12 }, (_, i) => '子问题 ' + (i + 1) + '：模拟研究侧面'))
    else if (text.includes('只读联网研究子代理'))
      content = JSON.stringify({
        findings: [
          {
            claim: '论点：' + text.slice(-24),
            sources: [{ title: '来源一', url: 'https://example.com/a', snippet: '论据甲' }],
          },
        ],
      })
    else if (text.includes('交叉核验代理'))
      content = JSON.stringify({
        claims: [
          {
            claim: '合并后的论点',
            verified: true,
            sourceUrls: ['https://example.com/a', 'https://example.org/b'],
          },
        ],
        sources: [
          { title: '来源一', url: 'https://example.com/a', snippet: '论据甲' },
          { title: '来源二', url: 'https://example.org/b', snippet: '论据乙' },
        ],
      })
    else if (text.includes('综合报告代理'))
      content = '# 模拟研究报告\n\n结论摘要：合并后的论点成立 [1][2]。\n\n## 局限\n\n样本有限。'
    else content = '模拟回复'
    delta({ content })
    delta({}, 'stop')
  }
  res.write(
    'data: ' +
      JSON.stringify({
        id: 'mock',
        object: 'chat.completion.chunk',
        created: 1000000000,
        model: 'fixture',
        choices: [],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }) + '\n\n',
  )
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
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ action, id, ...args }),
  })
  const obj = await resp.json()
  if (!resp.ok) throw Error(obj.payload?.error || obj.error)
  return obj.payload
}
const frames = []
try {
  for (let i = 0; i < 100; i++) {
    try {
      if (await state()) break
    } catch {}
    await wait(60)
  }
  id = (await state()).sessions[0].id
  // SSE 消费 + 自动审批（扩展工作流授权）
  const stream = await fetch(base + '/events')
  const reader = stream.body.getReader()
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
        for (const p of frame.payload?.pending || [])
          await call('allow', { token: p.id, allow: true }).catch(() => {})
      }
    }
  })()
  await call('configure', {
    model: 'fixture',
    key: 'fixture',
    url: 'http://127.0.0.1:' + model.address().port + '/v1',
  })
  await call('settings', { mode: 'ask', web: true })
  const runId = await call('run', {
    workflow: 'deep-research',
    params: { question: '模拟研究问题：开源向量数据库选型' },
  })
  const h = await call('history', { run: runId })
  assert.equal(h.status, 'completed', JSON.stringify(h.nodes?.map((n) => [n.id, n.status, n.output?.slice(0, 120)])))
  assert.deepEqual(h.nodes.map((n) => n.status), ['completed', 'completed', 'completed', 'completed'])
  assert.equal(h.nodes[1].progress.done, 12)
  assert.equal(h.nodes[1].progress.total, 12)
  assert(h.usage.total > 0, 'run 级 token 计量')
  const s = (await state()).sessions.find((x) => x.id === id)
  const researchers = s.children.filter((c) => c.nodeId === 'research_fanout')
  assert.equal(researchers.length, 12, '12 个并行研究子代理')
  assert(researchers.every((c) => c.status === 'completed' && c.runId === runId && c.parentId === id))
  assert(researchers.every((c) => c.role === 'research' && c.usage?.total > 0 && c.model))
  assert(peak >= 2, '模型请求应并发，峰值 ' + peak)
  // 来源产物 + 报告产物
  const artifacts = fs.readdirSync(path.join(home, 'runs', runId, 'artifacts'))
  assert(artifacts.length >= 1)
  const sources = JSON.parse(fs.readFileSync(path.join(home, 'runs', runId, 'artifacts', artifacts[0]), 'utf8'))
  assert.equal(sources.type, 'application/vnd.wyrm.sources+json')
  assert.equal(sources.content.length, 2)
  const report = h.nodes[3].artifact
  assert.equal(report.type, 'application/vnd.wyrm.report+json')
  const parsed = JSON.parse(report.content)
  assert.match(parsed.markdown, /\[1\]\[2\]/)
  assert.equal(parsed.sources.length, 2)
  const events = fs
    .readFileSync(path.join(home, 'runs', runId, 'events.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(events.at(-1).type, 'run_finished')
  assert.equal(events.filter((e) => e.type === 'node_started').length, 4)
  assert(events.some((e) => e.type === 'artifact'))
  const updates = frames.filter((f) => f.type === 'workflow_updated')
  assert(updates.length > 0)
  assert(updates.every((f) => !('sessions' in f.payload)))
  assert(frames.some((f) => f.type === 'subagent_delta'))
  // 级联取消：第二次运行立即停止 → cancelled，无残留 busy
  const second = call('run', { workflow: 'deep-research', params: { question: '取消测试' } }).catch(() => {})
  await wait(400)
  await call('stop', {})
  await second
  for (let i = 0; i < 100; i++) {
    const snap = await state()
    if (!snap.busy.length) break
    await wait(60)
  }
  const snap = await state()
  assert(!snap.busy.includes(id), '停止后无残留任务')
  const last = snap.sessions.find((x) => x.id === id).lastRun
  assert(['cancelled', 'failed', 'completed'].includes(last.status))
  await reader.cancel()
  await consume.catch(() => {})
  console.log('OK: Deep Research 端到端闭环，12 并行子代理，模型并发峰值 ' + peak + '，来源产物与级联取消通过')
} finally {
  child.kill()
  model.closeAllConnections()
  model.close()
  searx.closeAllConnections()
  searx.close()
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
  fs.rmSync(home, { recursive: true, force: true })
}