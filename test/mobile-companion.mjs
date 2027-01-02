// E：手机远程（Wyrm Remote）后端验收：桌面 remote_* 动作 + 仅回环 companion 协议/安全/配对/待确认/精确停止/撤销/重启。
// 隔离 HOME/WYRM_HOME/临时项目/本地模型替身；桌面端口 5250，companion WYRM_REMOTE_PORT=5251；不访问网络/真实数据。
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mob-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mob-proj-'))
const proj2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mob-proj2-'))
const port = 5250
const companionPort = 5251
const base = 'http://127.0.0.1:' + port
const mobileBase = 'http://127.0.0.1:' + companionPort
let child = null, childLog = '', stub = null
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 500)) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function startStub() {
  const requests = []
  const srv = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const url = req.url || ''
    if (url.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'mock-model', display_name: 'Mock Model', provider: 'mock', max_input_tokens: 64000, max_output_tokens: 4096, input_modalities: ['text'] }] }))
    }
    if (req.method !== 'POST' || !url.includes('/chat/completions')) { res.writeHead(404); return res.end() }
    const json = body ? JSON.parse(body) : {}
    requests.push(json)
    const messages = Array.isArray(json.messages) ? json.messages : []
    const textOf = (m) => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => x?.text || '').join('') : ''
    const lastUserIndex = messages.map((m) => m.role).lastIndexOf('user')
    const prompt = textOf(messages[lastUserIndex] || {})
    const hasToolResult = messages.slice(lastUserIndex + 1).some((m) => m.role === 'tool' || m.tool_call_id)
    if (/FAILMODEL/.test(prompt)) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'mock upstream failure' } })) }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    const chunk = (delta, finish = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] })
    if (/ASK_TOOL/.test(prompt) && !hasToolResult) {
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_ask_1', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: 'ask.txt', content: 'needs-approval' }) } }] })
      chunk({}, 'tool_calls')
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    if (/EDIT_TOOL/.test(prompt) && !hasToolResult) {
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_edit_1', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: 'x.txt', content: 'written-by-tool' }) } }] })
      chunk({}, 'tool_calls')
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    if (/SLOW/.test(prompt)) await delay(1600)
    chunk({ role: 'assistant', content: '' })
    if (/LONG/.test(prompt)) chunk({ content: 'L'.repeat(5000) })
    else chunk({ content: 'MOCK_REPLY' })
    chunk({}, 'stop')
    res.write('data: [DONE]\n\n')
    res.end()
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, requests, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r) }) })))
}
async function startServer(extraEnv = {}) {
  childLog = ''
  child = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: root,
    env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_REMOTE_PORT: String(companionPort), WYRM_DEMO: '0', SHELL: '/bin/bash', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (c) => { childLog += c })
  child.stderr.on('data', (c) => { childLog += c })
  for (let i = 0; i < 400; i++) {
    if (child.exitCode != null) throw Error('服务提前退出: ' + childLog.slice(-1500))
    try { const r = await fetch(base + '/state'); if (r.ok) return } catch {}
    await delay(50)
  }
  throw Error('服务启动超时: ' + childLog.slice(-1500))
}
async function stopServer(sig = 'SIGTERM') {
  const c = child
  if (!c || c.exitCode != null || c.signalCode != null) { child = null; return }
  const gone = once(c, 'exit').catch(() => {})
  c.kill(sig)
  await Promise.race([gone, delay(3000)])
  if (c.exitCode == null && c.signalCode == null) { const g2 = once(c, 'exit').catch(() => {}); c.kill('SIGKILL'); await Promise.race([g2, delay(3000)]) }
  child = null
}
async function api(action, params = {}) {
  const r = await fetch(base + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (j.type === 'error') throw Object.assign(Error(j.payload?.error || j.error), { code: j.payload?.code })
  return j.payload
}
const tryApi = async (action, params) => { try { return { ok: true, value: await api(action, params) } } catch (e) { return { ok: false, error: e.message, code: e.code } } }
const state = async () => (await (await fetch(base + '/state')).json()).payload
const sess = async (id) => (await state()).sessions.find((x) => x.id === id)
async function waitIdle(id, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (!(await state()).busy.includes(id)) return; await delay(60) }
  throw Error('等待空闲超时')
}
async function prompt(id, text, timeout = 20000) {
  await api('prompt', { id, text })
  await delay(80)
  await waitIdle(id, timeout)
}
// companion 原始请求（可带任意头/方法），返回 {status, headers, json, raw}
function mobile(method, pathname, { body, token, headers = {}, rawBody } = {}) {
  return new Promise((resolve, reject) => {
    const payload = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined
    const h = { ...headers }
    if (payload !== undefined) {
      if (!Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) h['content-type'] = 'application/json'
      h['content-length'] = Buffer.byteLength(payload)
    }
    if (token) h.authorization = 'Bearer ' + token
    const req = http.request({ host: '127.0.0.1', port: companionPort, path: pathname, method, headers: h }, (res) => {
      let data = ''
      res.on('data', (c) => { data += c })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(data) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, raw: data })
      })
    })
    req.on('error', reject)
    req.end(payload)
  })
}
const mobileDown = async () => { try { await mobile('GET', '/v1/session'); return false } catch { return true } }
const SSE_EVENTS = []
async function openSse() {
  const controller = new AbortController()
  const res = await fetch(base + '/events', { signal: controller.signal })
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
          if (line) { try { SSE_EVENTS.push(JSON.parse(line.slice(6))) } catch {} }
        }
      }
    } catch {}
  })()
  return controller
}

try {
  for (const d of [proj, proj2]) fs.mkdirSync(d, { recursive: true })
  { const g = spawnSync('git', ['init', '-q'], { cwd: proj, encoding: 'utf8' }); if (g.status !== 0) throw Error('git init: ' + g.stderr) }
  stub = await startStub()
  await startServer()
  const sse = await openSse()
  await delay(120)
  const st0 = await state()
  ok('state.actions 暴露 remote_status/start/stop/decide', ['remote_status', 'remote_start', 'remote_stop', 'remote_decide'].every((a) => st0.actions.includes(a)), JSON.stringify(st0.actions.filter((a) => a.startsWith('remote'))))
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
    models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: false }],
  })
  await api('project', { path: proj, environmentId: 'local' })
  await api('project', { path: proj2, environmentId: 'local' })
  const s1 = await api('new', { cwd: proj, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s1, key: 'mock/mock-model' })
  await api('rename', { id: s1, title: '手机分享目标会话' })
  const s2 = await api('new', { cwd: proj2, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s2, key: 'mock/mock-model' })
  await api('rename', { id: s2, title: '另一个会话' })

  // 预置会话内容：工具调用（diff/空文本）、错误消息、长回复，用于验证手机只读纯文本与截断
  await api('session_settings', { id: s1, patch: { permissionMode: 'full' } })
  await prompt(s1, 'EDIT_TOOL 让工具写入文件')
  await prompt(s1, 'FAILMODEL 触发错误')
  for (let i = 0; i < 6; i++) await prompt(s1, 'LONG 长回复 ' + i)
  await api('session_settings', { id: s1, patch: { permissionMode: 'ask' } })
  const seeded = await sess(s1)
  ok('预置：会话含 diff/error/长回复等消息', seeded.messages.some((m) => m.role === 'diff') && seeded.messages.some((m) => m.role === 'error') && seeded.messages.some((m) => (m.text || '').length > 4000))

  console.log('— 默认关闭：不监听、状态 disabled、无公网/多余入口 —')
  const stOff = await api('remote_status')
  ok('默认 remote_status：enabled=false/sessionId=null/port=5251/paired=false/expiresAt=null/pending=null', stOff.enabled === false && stOff.sessionId === null && stOff.port === companionPort && stOff.paired === false && stOff.expiresAt === null && stOff.pending === null, JSON.stringify(stOff))
  ok('默认不监听 companion（连接被拒）', await mobileDown())

  console.log('— 开启分享：仅回环监听、配对码一次性高熵、不进状态/日志/SSE —')
  let windowToken = '', windowExp = 0
  const started = await api('remote_start', { id: s1 })
  ok('remote_start 返回 enabled/sessionId/port/paired/expiresAt/pairingCode', started.enabled === true && started.sessionId === s1 && started.port === companionPort && started.paired === false && typeof started.expiresAt === 'number' && started.expiresAt > Date.now() && started.expiresAt <= Date.now() + 8 * 3600 * 1000 + 1000 && typeof started.pairingCode === 'string' && /^[A-Za-z0-9_-]{32,}$/.test(started.pairingCode) && started.pending === null, JSON.stringify({ ...started, pairingCode: '***' }))
  const code = started.pairingCode
  const stateRaw = JSON.stringify(await state())
  const wsRaw = fs.readFileSync(path.join(home, 'workspace.json'), 'utf8')
  ok('配对码不进入 /state 与 workspace.json（不持久化）', !stateRaw.includes(code) && !wsRaw.includes(code) && !wsRaw.includes('pairingCode'))
  ok('同会话重复 start 轮换配对码并撤销旧码', await (async () => {
    const again = await api('remote_start', { id: s1 })
    const old = await mobile('POST', '/v1/pair', { body: { code } })
    const fresh = await mobile('POST', '/v1/pair', { body: { code: again.pairingCode } })
    ok('旧码失效（401）', old.status === 401 && old.json?.error)
    ok('新码可配对', fresh.status === 200 && typeof fresh.json?.token === 'string' && fresh.json.token.length >= 40 && /^[A-Za-z0-9_-]+$/.test(fresh.json.token), JSON.stringify(fresh.json).slice(0, 120))
    windowToken = fresh.json.token
    windowExp = fresh.json.expiresAt
    return fresh.status === 200
  })())
  let token = windowToken
  ok('token 不进入 /state/workspace.json', !stateRaw.includes(token) && !fs.readFileSync(path.join(home, 'workspace.json'), 'utf8').includes(token))
  ok('配对响应 expiresAt 与分享一致', windowExp === (await api('remote_status')).expiresAt)
  ok('其他会话开启分享被拒（会话独占）', await (async () => { const r = await tryApi('remote_start', { id: s2 }); return r.ok === false && /已有其他会话正在分享/.test(r.error) })())
  ok('companion 仅绑定 127.0.0.1（检查监听套接字地址）', await (async () => {
    try {
      const hexPort = companionPort.toString(16).toUpperCase().padStart(4, '0')
      const lines = fs.readFileSync('/proc/net/tcp', 'utf8').split('\n')
      const listen = lines.find((l) => l.trim().split(/\s+/)[3] === '0A' && l.trim().split(/\s+/)[1].endsWith(':' + hexPort))
      return !!listen && listen.trim().split(/\s+/)[1].startsWith('0100007F:')
    } catch {
      // 非 Linux /proc 不可用：尝试连接本机非回环 IPv4，应被拒绝
      const ext = Object.values(os.networkInterfaces()).flat().find((x) => x && x.family === 'IPv4' && !x.internal)
      if (!ext) return false
      return await new Promise((resolve) => {
        const sock = http.request({ host: ext.address, port: companionPort, path: '/v1/session', method: 'GET', timeout: 800 }, (res) => { res.resume(); resolve(false) })
        sock.on('error', () => resolve(true))
        sock.on('timeout', () => { sock.destroy(); resolve(true) })
        sock.end()
      })
    }
  })())

  console.log('— companion 协议与安全：仅 JSON/无 CORS/拒绝浏览器跨源与重定向/鉴权/入口最小 —')
  let r = await mobile('GET', '/state')
  ok('未授权访问 /state 返回 401 JSON（无 payload 信封）', r.status === 401 && r.json && typeof r.json.error === 'string' && !('payload' in r.json) && !('sessions' in r.json))
  r = await mobile('GET', '/v1/session', { token })
  ok('已配对访问 /state 仍 404（不暴露 /state）', (await mobile('GET', '/state', { token })).status === 404 && (await mobile('POST', '/api', { token, body: { action: 'remote_status' } })).status === 404)
  ok('无 CORS 响应头（无 access-control-*）', !Object.keys(r.headers).some((k) => k.toLowerCase().startsWith('access-control-')) && r.headers['cache-control'] === 'no-store' && /application\/json/.test(r.headers['content-type'] || ''))
  r = await mobile('GET', '/v1/session', { token, headers: { origin: 'https://evil.example' } })
  ok('带 Origin 的浏览器跨源请求被拒（403）', r.status === 403 && r.json?.error)
  r = await mobile('GET', '/v1/session', { token, headers: { 'sec-fetch-site': 'cross-site' } })
  ok('带 Sec-Fetch 的浏览器请求被拒（403）', r.status === 403)
  r = await mobile('POST', '/v1/prompt', { token, rawBody: 'text=hello', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  ok('非 JSON Content-Type 被拒（415）', r.status === 415)
  r = await mobile('GET', '/v1/session?x=1', { token })
  ok('查询参数被拒（400）', r.status === 400)
  r = await mobile('GET', '/v1/session', { token: 'wrong-token' })
  ok('错误 token 被拒（401）', r.status === 401)
  r = await mobile('POST', '/v1/pair', { body: { code: 'wrong' } })
  ok('错误配对码被拒（401）', r.status === 401)
  r = await mobile('POST', '/v1/pair', { body: { code } })
  ok('已使用过的旧配对码不可再用（401）', r.status === 401)
  r = await mobile('POST', '/v1/pair', { body: { code: 'x', permission: 'full' } })
  ok('配对请求未知字段被拒（400）', r.status === 400)
  r = await mobile('DELETE', '/v1/session', { token })
  ok('未支持方法被拒（405）', r.status === 405)
  r = await mobile('GET', '/v1/session', { token, headers: { upgrade: 'websocket' } })
  ok('升级连接被拒（400）', r.status === 400)

  console.log('— GET /v1/session：仅纯文本可见对话、截断标记、状态字段 —')
  r = await mobile('GET', '/v1/session', { token })
  const sessRes = r.json
  ok('GET /v1/session 字段：title/busy/runId/messages/truncated/pending', r.status === 200 && sessRes.title === '手机分享目标会话' && sessRes.busy === false && sessRes.runId === null && Array.isArray(sessRes.messages) && typeof sessRes.truncated === 'boolean' && sessRes.pending === false, JSON.stringify({ ...sessRes, messages: sessRes.messages?.length }).slice(0, 200))
  ok('仅 user/assistant 纯文本：排除 diff/error/工具/空文本/系统提示', sessRes.messages.every((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim() && !m.text.includes('written-by-tool')) && !sessRes.messages.some((m) => m.text.includes('mock upstream failure')) && !sessRes.messages.some((m) => m.text.includes('tool_calls')) && !JSON.stringify(sessRes).includes('MOCK_REPLY 系统') && !JSON.stringify(sessRes).includes('mock-model') && !JSON.stringify(sessRes).includes('x.txt'), JSON.stringify(sessRes.messages.map((m) => m.role + ':' + m.text.slice(0, 12))))
  ok('长回复截断：单条 ≤4000、总 ≤20000、truncated=true', sessRes.truncated === true && sessRes.messages.every((m) => Array.from(m.text).length <= 4000) && sessRes.messages.reduce((n, m) => n + m.text.length, 0) <= 20000, JSON.stringify({ n: sessRes.messages.length, total: sessRes.messages.reduce((n, m) => n + m.text.length, 0) }))
  ok('响应不含工具/系统提示/配置/凭据字段', !('tools' in sessRes) && !('config' in sessRes) && !('settings' in sessRes) && !JSON.stringify(sessRes).includes('test-key') && !JSON.stringify(sessRes).includes('systemPrompt'))

  console.log('— 手机发消息：桌面确认前不启动、幂等/限长/禁斜杠/拒权限字段 —')
  const reqsBefore = stub.requests.length
  r = await mobile('POST', '/v1/prompt', { token, body: { text: '手机消息一', requestId: 'req-1' } })
  ok('POST /v1/prompt → {ok:true}', r.status === 200 && r.json?.ok === true)
  let st = await api('remote_status')
  ok('桌面 remote_status 显示 pending {requestId,text}', st.pending && st.pending.requestId === 'req-1' && st.pending.text === '手机消息一')
  ok('确认前不启动任务（busy=false，无模型请求）', !(await state()).busy.includes(s1) && stub.requests.length === reqsBefore && (await mobile('GET', '/v1/session', { token })).json.busy === false)
  ok('手机 GET pending:boolean=true（不含原文）', (await mobile('GET', '/v1/session', { token })).json.pending === true && !JSON.stringify((await mobile('GET', '/v1/session', { token })).json).includes('手机消息一'))
  await delay(120)
  const remoteEvents = SSE_EVENTS.filter((e) => e.type === 'remote_updated')
  ok('SSE remote_updated 只发最小状态（无手机原文/配对码/令牌）', remoteEvents.length >= 1 && remoteEvents.every((e) => e.payload && !('pending' in e.payload) && !('text' in e.payload) && !('pairingCode' in e.payload) && !('token' in e.payload) && typeof e.payload.hasPending === 'boolean' && !JSON.stringify(e.payload).includes('手机消息一')), JSON.stringify(remoteEvents.at(-1)?.payload))
  ok('同 requestId 重复提交幂等（{ok:true}，不产生第二条 pending）', await (async () => { const d = await mobile('POST', '/v1/prompt', { token, body: { text: '手机消息一', requestId: 'req-1' } }); const s = await api('remote_status'); return d.status === 200 && d.json.ok === true && s.pending.requestId === 'req-1' })())
  ok('已有 pending 时新 requestId 被拒（409）', (await mobile('POST', '/v1/prompt', { token, body: { text: '第二条', requestId: 'req-x' } })).status === 409)
  ok('斜杠命令被拒（400，手机不支持 / 命令）', await (async () => { const s = await api('remote_status'); const d = await mobile('POST', '/v1/prompt', { token, body: { text: '/run wf', requestId: 'req-slash' } }); return d.status === 400 && /斜杠/.test(d.json.error) })())
  ok('携带 permission/mode 等权限字段被拒（400，不扩大权限）', await (async () => { const d = await mobile('POST', '/v1/prompt', { token, body: { text: 'x', requestId: 'req-perm', permission: 'full', mode: 'full' } }); return d.status === 400 && /不支持修改权限或配置/.test(d.json.error) })())
  ok('空文本/超长文本被拒（400）', (await mobile('POST', '/v1/prompt', { token, body: { text: '   ', requestId: 'req-empty' } })).status === 400 && (await mobile('POST', '/v1/prompt', { token, body: { text: 'x'.repeat(4001), requestId: 'req-long' } })).status === 400)
  // 桌面拒绝
  const rej = await api('remote_decide', { id: s1, requestId: 'req-1', accept: false })
  ok('桌面拒绝：返回 accepted=false，清除 pending，不启动任务', rej.ok === true && rej.accepted === false && (await api('remote_status')).pending === null && !(await state()).busy.includes(s1) && stub.requests.length === reqsBefore)
  ok('被拒 requestId 再次提交被拒（409，不重复提交）', (await mobile('POST', '/v1/prompt', { token, body: { text: '手机消息一', requestId: 'req-1' } })).status === 409)
  ok('手机 GET pending=false（拒绝后）', (await mobile('GET', '/v1/session', { token })).json.pending === false)

  console.log('— 桌面确认：送入既有 run 并真实进入模型请求 —')
  r = await mobile('POST', '/v1/prompt', { token, body: { text: '手机消息二', requestId: 'req-2' } })
  ok('提交第二条待确认', r.status === 200 && (await api('remote_status')).pending?.text === '手机消息二')
  const acc = await api('remote_decide', { id: s1, requestId: 'req-2', accept: true })
  ok('桌面批准：返回 accepted=true，任务启动', acc.ok === true && acc.accepted === true && acc.requestId === 'req-2')
  await delay(120)
  await waitIdle(s1)
  const reqsAfter = stub.requests.slice(reqsBefore)
  ok('真实模型请求包含手机消息二（经既有 run 路径）', reqsAfter.some((req) => JSON.stringify(req).includes('手机消息二')))
  r = await mobile('GET', '/v1/session', { token })
  ok('手机可见新对话（user 手机消息二 + assistant 回复）', r.json.messages.some((m) => m.role === 'user' && m.text === '手机消息二') && r.json.messages.some((m) => m.role === 'assistant' && m.text.includes('MOCK_REPLY')) && r.json.pending === false && r.json.busy === false)
  ok('同 requestId 已受理后重复提交幂等（200 {ok:true}，不重复提交）', await (async () => { const before = stub.requests.length; const d = await mobile('POST', '/v1/prompt', { token, body: { text: '手机消息二', requestId: 'req-2' } }); await delay(120); return d.status === 200 && d.json.ok === true && stub.requests.length === before && (await api('remote_status')).pending === null })())
  ok('错误 requestId 的 decide 被拒', (await tryApi('remote_decide', { id: s1, requestId: 'no-such', accept: true })).ok === false)

  console.log('— 完全访问模式：拒绝手机提交、确认时复检拒绝并保留可理解错误 —')
  await api('session_settings', { id: s1, patch: { permissionMode: 'full' } })
  r = await mobile('POST', '/v1/prompt', { token, body: { text: 'full 模式消息', requestId: 'req-full' } })
  ok('full 模式会话拒绝手机提交（409，提示仅同步普通对话）', r.status === 409 && /完全访问/.test(r.json.error) && /普通对话/.test(r.json.error) && (await api('remote_status')).pending === null)
  await api('session_settings', { id: s1, patch: { permissionMode: 'ask' } })
  r = await mobile('POST', '/v1/prompt', { token, body: { text: '待确认后转 full', requestId: 'req-full-2' } })
  ok('ask 模式可进入待确认', r.status === 200 && (await api('remote_status')).pending?.requestId === 'req-full-2')
  await api('session_settings', { id: s1, patch: { permissionMode: 'full' } })
  const fullDecide = await tryApi('remote_decide', { id: s1, requestId: 'req-full-2', accept: true })
  ok('确认时再次校验：转为 full 后拒绝执行并清除 pending，错误可理解', fullDecide.ok === false && /完全访问/.test(fullDecide.error) && /普通对话/.test(fullDecide.error) && (await api('remote_status')).pending === null && !(await state()).busy.includes(s1), JSON.stringify(fullDecide))
  ok('被拒的 full 待确认 requestId 不可重放', (await mobile('POST', '/v1/prompt', { token, body: { text: '待确认后转 full', requestId: 'req-full-2' } })).status === 409)
  await api('session_settings', { id: s1, patch: { permissionMode: 'ask' } })

  console.log('— 精确停止：按 runId 停止当前运行，错误 runId 不误停 —')
  r = await mobile('POST', '/v1/prompt', { token, body: { text: 'SLOW 手机运行中的任务', requestId: 'req-slow' } })
  await api('remote_decide', { id: s1, requestId: 'req-slow', accept: true })
  await delay(300)
  let running = await mobile('GET', '/v1/session', { token })
  ok('运行中：busy=true、runId 非空；手机再发消息被拒（409）', running.json.busy === true && typeof running.json.runId === 'string' && running.json.runId.length > 0 && (await mobile('POST', '/v1/prompt', { token, body: { text: '忙时消息', requestId: 'req-busy' } })).status === 409, JSON.stringify({ busy: running.json.busy, runId: running.json.runId }))
  const runId = running.json.runId
  r = await mobile('POST', '/v1/stop', { token, body: { runId: 'wrong-run-id' } })
  ok('错误 runId 停止被拒（409）且当前运行未受影响', r.status === 409 && /运行已变化或已结束/.test(r.json.error) && (await state()).busy.includes(s1))
  r = await mobile('POST', '/v1/stop', { token, body: { runId, extra: 1 } })
  ok('stop 携带未知字段被拒（400）', r.status === 400)
  r = await mobile('POST', '/v1/stop', { token, body: { runId } })
  ok('正确 runId 停止返回 {ok:true}', r.status === 200 && r.json?.ok === true)
  await waitIdle(s1)
  const afterStop = await sess(s1)
  ok('停止后：会话 stopped=true、无“已完成”伪终态、busy=false、runId=null', afterStop.stopped === true && !afterStop.messages.some((m) => (m.text || '').includes('已完成')) && !(await state()).busy.includes(s1) && (await mobile('GET', '/v1/session', { token })).json.runId === null)
  ok('结束后用旧 runId 再停被拒（409）', (await mobile('POST', '/v1/stop', { token, body: { runId } })).status === 409)

  console.log('— 保留本机工具审批：手机不能批准敏感操作 —')
  {
    const askFile = path.join(proj, 'ask.txt')
    fs.rmSync(askFile, { force: true })
    await api('session_settings', { id: s1, patch: { write: true } })
    r = await mobile('POST', '/v1/prompt', { token, body: { text: 'ASK_TOOL 触发工具审批', requestId: 'req-ask' } })
    await api('remote_decide', { id: s1, requestId: 'req-ask', accept: true })
    const pendingApproval = await (async () => {
      const end = Date.now() + 8000
      while (Date.now() < end) {
        const p = (await state()).pending.find((x) => x.session === s1)
        if (p) return p
        await delay(60)
      }
      return null
    })()
    ok('ask 模式：手机消息确认后敏感工具仍停在桌面审批（pending 出现、文件未写入）', !!pendingApproval && /write/.test(pendingApproval.name) && !fs.existsSync(askFile), JSON.stringify(pendingApproval))
    ok('审批未决时手机只读忙碌状态，无审批/允许入口（/v1/approve、/api 均 404）', (await mobile('GET', '/v1/session', { token })).json.busy === true && (await mobile('POST', '/v1/approve', { token, body: { token: pendingApproval?.id, allow: true } })).status === 404 && (await mobile('POST', '/api', { token, body: { action: 'allow', token: pendingApproval?.id, allow: true } })).status === 404 && !fs.existsSync(askFile))
    await api('allow', { id: s1, token: pendingApproval.id, allow: false })
    await waitIdle(s1)
    ok('桌面拒绝工具审批：敏感操作未执行（文件未写入）且会话结束', !fs.existsSync(askFile) && !(await state()).busy.includes(s1))
    await api('session_settings', { id: s1, patch: { write: false } })
  }

  console.log('— 跨网络丢线后 token 仍可重新读取；单客户端/限速 —')
  ok('新连接凭内存 token 重新读取会话', (await mobile('GET', '/v1/session', { token })).status === 200)
  // 配对限速：先停止/重开清空限速，再连续错误码
  await api('remote_stop')
  const restarted = await api('remote_start', { id: s1 })
  let rateHit = false
  for (let i = 0; i < 22; i++) {
    const rr = await mobile('POST', '/v1/pair', { body: { code: 'bad-' + i } })
    if (rr.status === 429) { rateHit = true; break }
  }
  ok('配对尝试限速（错误码过多后 429）', rateHit)

  console.log('— 撤销：stop/归档/回收站/删除/重启后 token 失效、监听关闭 —')
  ok('remote_stop 后 companion 关闭且状态 disabled', await (async () => { const s = await api('remote_stop'); await delay(150); return s.enabled === false && s.sessionId === null && s.paired === false && s.expiresAt === null && s.pending === null && await mobileDown() })())
  const started2 = await api('remote_start', { id: s1 })
  const paired2 = await mobile('POST', '/v1/pair', { body: { code: started2.pairingCode } })
  const token2 = paired2.json.token
  await api('archive', { id: s1, value: true })
  await delay(200)
  ok('归档会话立即撤销分享（监听关闭、状态 disabled）', (await api('remote_status')).enabled === false && await mobileDown())
  await api('archive', { id: s1, value: false })
  const started3 = await api('remote_start', { id: s1 })
  const token3 = (await mobile('POST', '/v1/pair', { body: { code: started3.pairingCode } })).json.token
  await api('trash_session', { id: s1 })
  await delay(200)
  ok('移入回收站立即撤销分享（旧 token 失效）', (await api('remote_status')).enabled === false && await mobileDown())
  await api('restore_session', { id: s1 })
  const started4 = await api('remote_start', { id: s1 })
  const paired4 = await mobile('POST', '/v1/pair', { body: { code: started4.pairingCode } })
  ok('恢复会话后可重新开启并配对（新 token）', paired4.status === 200 && paired4.json.token !== token3)
  // 重启：不持久化，token 失效、不监听
  await stopServer('SIGTERM')
  await startServer()
  await delay(200)
  const afterRestart = await api('remote_status')
  ok('桌面重启后分享未持久化（enabled=false、不监听、旧 token 失效）', afterRestart.enabled === false && afterRestart.sessionId === null && await mobileDown() && !fs.readFileSync(path.join(home, 'workspace.json'), 'utf8').includes(paired4.json.token))
  // 另一个会话隔离：开启 s2 时手机只看到 s2
  const st2 = await api('remote_start', { id: s2 })
  const tok2 = (await mobile('POST', '/v1/pair', { body: { code: st2.pairingCode } })).json.token
  const view2 = (await mobile('GET', '/v1/session', { token: tok2 })).json
  ok('会话隔离：开启 s2 后手机只看到 s2（标题/消息），不泄露 s1', view2.title === '另一个会话' && view2.messages.length === 0 && !JSON.stringify(view2).includes('手机消息二'))
  await api('remote_stop')

  console.log('— 过期：配对码 5 分钟上限与分享有效期（测试用小 TTL，仍受上限约束）—')
  await stopServer('SIGTERM')
  await startServer({ WYRM_REMOTE_PAIR_TTL_MS: '900', WYRM_REMOTE_SHARE_TTL_MS: '1600' })
  const short = await api('remote_start', { id: s1 })
  await delay(1100)
  let expiredPair = await mobile('POST', '/v1/pair', { body: { code: short.pairingCode } })
  ok('配对码过期后不可用（401）', expiredPair.status === 401 && /过期/.test(expiredPair.json.error))
  // 重开取新码并配对，等分享过期自动撤销
  const short2 = await api('remote_start', { id: s1 })
  const tokShort = (await mobile('POST', '/v1/pair', { body: { code: short2.pairingCode } })).json.token
  ok('短 TTL 分享可配对并读取', (await mobile('GET', '/v1/session', { token: tokShort })).status === 200)
  await delay(1900)
  ok('分享到期自动撤销（监听关闭、状态 disabled、token 失效）', (await api('remote_status')).enabled === false && await mobileDown())

  console.log('— 管理入口拒绝 / 非回环监听 —')
  const { createManagementService, MANAGEMENT_CATALOG, MANAGEMENT_DENIED } = await import('../packages/coding-agent/src/core/workbench/management.mjs')
  const acts = ['remote_status', 'remote_start', 'remote_stop', 'remote_decide']
  ok('remote_* 列入 MANAGEMENT_DENIED 且不在管理目录', acts.every((a) => MANAGEMENT_DENIED.has(a) && !MANAGEMENT_CATALOG.some((e) => e.name === a)))
  let invoked = 0
  const svc = createManagementService({ invoke: async () => { invoked++; return {} }, listSessions: () => [] })
  const denials = await Promise.all(acts.map((a) => svc.call(a, { id: s1 }, { sessionId: s1, ask: async () => true }).then(() => ({ ok: true }), (e) => ({ ok: false, error: e.message }))))
  ok('管理入口（Agent 能力）不能调用 remote_*（invoke=0）', denials.every((d) => d.ok === false && /仅限用户在界面执行/.test(d.error)) && invoked === 0)
  sse.abort()
} catch (e) {
  fail++
  console.log('  ✗ 套件异常', e.stack || e.message)
  try { console.log('server log tail:', childLog.slice(-800)) } catch {}
} finally {
  await stopServer('SIGKILL')
  try { await stub?.close() } catch {}
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
  fs.rmSync(proj2, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
