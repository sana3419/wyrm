// R 双端发布独立验收：真实 Host + 本地模型替身 + 真实 Chrome 桌面 UI + 回环手机 HTTP 协议。
// 隔离 HOME/WYRM_HOME/临时项目/临时 Chrome profile；端口由 freePorts 动态分配；不触碰 4318/真实数据/外部服务。
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { requireBrowserOrSkip, freePorts } from './browser-bin.mjs'

const chromeBin = requireBrowserOrSkip('mobile-remote-e2e.mjs')
const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mobile-r-'))
const projA = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mobile-a-'))
const projB = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mobile-b-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mobile-chrome-'))
const shotsDir = process.env.WYRM_MOBILE_SHOTS ? path.resolve(process.env.WYRM_MOBILE_SHOTS) : ''
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true })
const [hostPort, remotePort, cdpPort] = await freePorts(3)
const base = 'http://127.0.0.1:' + hostPort
const remoteBase = 'http://127.0.0.1:' + remotePort
let child = null, childLog = '', stub = null, chrome = null
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 700)) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const SYSTEM_RULE_MARK = 'SYSTEM_RULE_SECRET_MARK_MOBILE'
const TOOL_OUTPUT_MARK = 'TOOL_OUTPUT_SECRET_MARK_MOBILE'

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
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')
    const userText = lastUser ? (typeof lastUser.content === 'string' ? lastUser.content : Array.isArray(lastUser.content) ? lastUser.content.map((x) => x.text || '').join(' ') : '') : ''
    const hasToolResult = messages.some((m) => m.role === 'tool')
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    const chunk = (delta, finish = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] })
    if (userText.includes('PHONE_TOOL') && !hasToolResult) {
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'tu-mobile-1', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'secret-tool.txt' }) } }] })
      chunk({}, 'tool_calls')
      res.write('data: [DONE]\n\n'); return res.end()
    }
    if (userText.includes('SLOW_PHONE')) await delay(1800)
    const reply = userText.includes('PHONE_TOOL') ? 'TOOL_REPLY'
      : userText.includes('SLOW_PHONE') ? 'SLOW_REPLY'
        : userText.includes('PHONE_APPROVED') ? 'APPROVED_REPLY'
          : userText.includes('DESKTOP_HELLO') ? 'DESKTOP_REPLY' : 'OK_REPLY'
    chunk({ role: 'assistant', content: '' })
    chunk({ content: reply })
    chunk({}, 'stop')
    res.write('data: [DONE]\n\n'); res.end()
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, requests, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r) }) })))
}

async function startServer() {
  childLog = ''
  child = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: root,
    env: {
      ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(hostPort),
      WYRM_REMOTE_PORT: String(remotePort), WYRM_REMOTE_PAIR_TTL_MS: '5000', WYRM_DEMO: '0', SHELL: '/bin/bash',
    },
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
const sessionState = async (id) => (await state()).sessions.find((x) => x.id === id)
async function waitIdle(id, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (!(await state()).busy.includes(id)) return; await delay(60) }
  throw Error('等待空闲超时')
}
async function turn(id, text) {
  const before = stub.requests.length
  await api('prompt', { id, text })
  await delay(80)
  await waitIdle(id)
  for (let i = 0; i < 60 && stub.requests.length <= before; i++) await delay(50)
  return stub.requests.at(-1) || {}
}

async function phone(method, pathname, { token = '', body, headers = {}, rawBody } = {}) {
  const h = { ...headers }
  if (token) h.authorization = 'Bearer ' + token
  if (body !== undefined) h['content-type'] = h['content-type'] || 'application/json'
  const payload = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined
  return await new Promise((resolve) => {
    let settled = false
    const done = (value) => { if (!settled) { settled = true; resolve(value) } }
    try {
      const req = http.request({ host: '127.0.0.1', port: remotePort, path: pathname, method, headers: h }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json = null
          try { json = JSON.parse(text) } catch {}
          const hdrs = new Headers()
          for (const [k, v] of Object.entries(res.headers)) if (v != null) hdrs.set(k, Array.isArray(v) ? v.join(', ') : String(v))
          done({ status: res.statusCode, headers: hdrs, json, text })
        })
      })
      req.on('error', (error) => done({ status: 0, headers: new Headers(), json: null, text: '', error: error.message }))
      req.setTimeout(8000, () => { req.destroy(new Error('timeout')); done({ status: 0, headers: new Headers(), json: null, text: '', error: 'timeout' }) })
      if (payload !== undefined) req.write(payload)
      req.end()
    } catch (error) {
      done({ status: 0, headers: new Headers(), json: null, text: '', error: error.message })
    }
  })
}

// ── CDP 浏览器辅助 ─────────────────────────────────────────────────────────────
async function launchBrowser() {
  const childChrome = spawn(chromeBin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--hide-scrollbars', '--remote-debugging-port=' + cdpPort,
    '--user-data-dir=' + chromeProfile, '--window-size=1440,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  chrome = { child: childChrome }
  let target = null
  for (let i = 0; i < 120 && !target; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json()
      target = list.find((t) => t.type === 'page')
    } catch {}
    if (!target) await delay(100)
  }
  if (!target) throw Error('Chrome 调试端口未就绪')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) p.reject(Error(msg.error.message)); else p.resolve(msg.result) }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const click = async (selector) => {
    const rect = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    if (!rect) throw Error('未找到元素: ' + selector)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await delay(180)
  }
  const press = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
    await delay(180)
  }
  const shot = async (name) => {
    if (!shotsDir) return
    const r = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(shotsDir, 'R-' + name + '.png'), Buffer.from(r.data, 'base64'))
  }
  await send('Page.enable'); await send('Runtime.enable')
  await send('Browser.grantPermissions', { origin: base, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
  await send('Page.navigate', { url: base + '/' })
  for (let i = 0; i < 120; i++) { if (await evaluate('document.readyState') === 'complete' && await evaluate('!!document.querySelector("#sidebar")')) break; await delay(100) }
  return { send, evaluate, click, press, shot }
}

async function waitFor(fn, ms = 6000, step = 80) {
  const end = Date.now() + ms
  while (Date.now() < end) { try { const v = await fn(); if (v) return v } catch {} await delay(step) }
  return null
}

try {
  fs.mkdirSync(path.join(projA, '.wyrm'), { recursive: true })
  fs.writeFileSync(path.join(projA, 'AGENTS.md'), '# rules\n' + SYSTEM_RULE_MARK + '\n')
  fs.writeFileSync(path.join(projA, 'secret-tool.txt'), TOOL_OUTPUT_MARK + '\n')
  fs.writeFileSync(path.join(projB, 'AGENTS.md'), '# B rules\n')
  stub = await startStub()
  await startServer()
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
    models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: true }],
  })
  await api('project', { path: projA, environmentId: 'local' })
  await api('project', { path: projB, environmentId: 'local' })
  const s1 = await api('new', { cwd: projA, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s1, key: 'mock/mock-model' })
  await api('session_settings', { id: s1, patch: { permissionMode: 'ask' } })
  await api('project_policy_set', { id: s1, root: projA, enabled: true })
  // 桌面在完全访问下先执行一次真实工具调用，手机随后只能读到纯文本消息、看不到工具输出。
  await api('session_settings', { id: s1, patch: { permissionMode: 'full' } })
  await turn(s1, 'PHONE_TOOL')
  await api('session_settings', { id: s1, patch: { permissionMode: 'ask' } })
  const s2 = await api('new', { cwd: projB, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s2, key: 'mock/mock-model' })
  await api('session_settings', { id: s2, patch: { permissionMode: 'ask' } })
  await api('rename', { id: s1, title: '手机会话一' })
  await api('rename', { id: s2, title: '第二项目会话' })
  await turn(s1, 'DESKTOP_HELLO')
  await turn(s2, 'SECOND_PROJECT_SECRET')
  const st0 = await state()
  ok('remote_* 动作暴露且管理入口拒绝', ['remote_status', 'remote_start', 'remote_stop', 'remote_decide'].every((a) => st0.actions.includes(a)))
  {
    const { createManagementService, MANAGEMENT_CATALOG, MANAGEMENT_DENIED } = await import('../packages/coding-agent/src/core/workbench/management.mjs')
    const actions = ['remote_status', 'remote_start', 'remote_stop', 'remote_decide']
    let invoked = 0
    const svc = createManagementService({ invoke: async () => { invoked++; return {} }, listSessions: () => [] })
    const denials = await Promise.all(actions.map((a) => svc.call(a, { id: s1 }, { sessionId: s1, ask: async () => true }).then(() => ({ ok: true }), (e) => ({ ok: false, error: e.message }))))
    ok('remote_* 全部列入 MANAGEMENT_DENIED 且管理调用被拒', actions.every((a) => MANAGEMENT_DENIED.has(a) && !MANAGEMENT_CATALOG.some((e) => e.name === a)) && denials.every((d) => d.ok === false && /仅限用户在界面执行/.test(d.error)) && invoked === 0, JSON.stringify(denials))
  }

  console.log('— 桌面 UI：会话菜单 → 分享对话框 → 配对码复制/隐私 → 离开后 dock —')
  const page = await launchBrowser()
  await page.evaluate(`localStorage.wyrmId = ${JSON.stringify(s1)}; location.reload()`)
  await waitFor(() => page.evaluate(`document.readyState === 'complete' && !!document.querySelector('#sidebar [data-a="sessionmenu"][data-v="${s1}"]')`), 8000)
  await page.click(`#sidebar [data-a="sessionmenu"][data-v="${s1}"]`)
  await waitFor(() => page.evaluate(`!!document.querySelector('.ctx-menu [data-a="remoteshare"]')`), 4000)
  ok('会话更多菜单注入「分享到手机…」入口', await page.evaluate(`!!document.querySelector('.ctx-menu [data-a="remoteshare"]')`))
  await page.click('.ctx-menu [data-a="remoteshare"]')
  await waitFor(() => page.evaluate(`document.querySelector('#modal[open] #remoteDialog [data-a="remotestart"]') !== null`), 5000)
  const dialogBefore = await page.evaluate(`document.querySelector('#remoteDialog')?.innerText || ''`)
  ok('未分享对话框说明目标/回环/隐私边界', dialogBefore.includes('手机会话一') && dialogBefore.includes('127.0.0.1') && /不监听公网|私网 HTTPS|Tailscale/.test(dialogBefore) && dialogBefore.includes('开启手机分享'), dialogBefore.slice(0, 300))
  await page.click('#remoteDialog [data-a="remotestart"]')
  const code = await waitFor(() => page.evaluate(`document.querySelector('#remotePairingCode')?.textContent?.trim() || ''`), 6000)
  ok('UI 开启分享显示一次性高熵配对码', typeof code === 'string' && code.length >= 22 && /^[A-Za-z0-9_-]+$/.test(code), code)
  const dialogActive = await page.evaluate(`document.querySelector('#remoteDialog')?.innerText || ''`)
  ok('UI 显示当前目标、监听地址、过期与等待配对', dialogActive.includes('手机会话一') && dialogActive.includes('127.0.0.1:' + remotePort) && /等待配对|已过期/.test(dialogActive) && dialogActive.includes('停止分享'), dialogActive.slice(0, 300))
  await page.click('#remoteDialog [data-a="remotecopy"]')
  const copied = await waitFor(() => page.evaluate(`navigator.clipboard.readText()`), 3000)
  ok('复制配对码写入剪贴板且不落入 localStorage', copied === code && !(await page.evaluate(`JSON.stringify(localStorage)`)).includes(code))
  await page.shot('01-share-dialog')
  await page.press('Escape', 'Escape', 27)
  await waitFor(() => page.evaluate(`!document.querySelector('#modal[open]') && !!document.querySelector('#remoteDock')`), 4000)
  const dock = await page.evaluate(`document.querySelector('#remoteDock')?.innerText || ''`)
  ok('关闭对话框后 dock 仍显示分享中/目标/停止分享', dock.includes('手机分享中') && dock.includes('手机会话一') && !!await page.evaluate(`!!document.querySelector('#remoteDock [data-a="remotestop"]')`), dock.slice(0, 220))

  console.log('— 手机 HTTP 配对与只读会话 —')
  const status0 = await api('remote_status', { id: s1 })
  ok('桌面 remote_status：已开启、未配对、端口/过期时间正确，无配对码泄漏', status0.enabled === true && status0.sessionId === s1 && status0.port === remotePort && status0.paired === false && typeof status0.expiresAt === 'number' && status0.expiresAt > Date.now() + 7.9 * 3600 * 1000 && !('pairingCode' in status0) && !JSON.stringify(status0).includes(code), JSON.stringify(status0))
  ok('状态/日志不含配对码', !JSON.stringify(await state()).includes(code) && !childLog.includes(code))
  ok('分享独占：另一会话启动被拒', (await tryApi('remote_start', { id: s2 })).ok === false)
  const noAuth = await phone('GET', '/v1/session')
  ok('未配对读取被拒 401 JSON/no-store/无 CORS', noAuth.status === 401 && typeof noAuth.json?.error === 'string' && /no-store/.test(noAuth.headers.get('cache-control') || '') && !noAuth.headers.get('access-control-allow-origin'))
  const origin = await phone('POST', '/v1/pair', { body: { code }, headers: { origin: 'http://evil.example' } })
  ok('浏览器跨源 Origin 被拒 403', origin.status === 403 && typeof origin.json?.error === 'string')
  const secFetch = await phone('GET', '/v1/session', { headers: { 'sec-fetch-site': 'cross-site' } })
  ok('Sec-Fetch 跨源被拒 403', secFetch.status === 403)
  const wrong = await phone('POST', '/v1/pair', { body: { code: 'wrong-code' } })
  ok('错误配对码 401', wrong.status === 401)
  const pair = await phone('POST', '/v1/pair', { body: { code } })
  const token = pair.json?.token
  ok('正确配对码返回短期高熵 token/过期时间', pair.status === 200 && typeof token === 'string' && token.length >= 40 && /^[A-Za-z0-9_-]+$/.test(token) && pair.json.expiresAt === status0.expiresAt && !pair.headers.get('access-control-allow-origin'))
  ok('配对成功后配对码立即失效', (await phone('POST', '/v1/pair', { body: { code } })).status === 401)
  ok('token 不在桌面状态/日志中', !JSON.stringify(await state()).includes(token) && !childLog.includes(token))
  const sess = await phone('GET', '/v1/session', { token })
  const sessJson = JSON.stringify(sess.json)
  ok('手机读取绑定会话：仅 title/busy/runId/messages/truncated/pending，纯文本正常对话',
    sess.status === 200 && sess.json.title === '手机会话一' && sess.json.busy === false && sess.json.runId === null && sess.json.pending === false && sess.json.truncated === false &&
    Array.isArray(sess.json.messages) && sess.json.messages.some((m) => m.role === 'user' && m.text === 'DESKTOP_HELLO') && sess.json.messages.some((m) => m.role === 'assistant' && m.text === 'DESKTOP_REPLY') &&
    Object.keys(sess.json).sort().join(',') === 'busy,messages,pending,runId,title,truncated' && sess.json.messages.every((m) => Object.keys(m).sort().join(',') === 'role,text' && ['user', 'assistant'].includes(m.role)), sessJson.slice(0, 500))
  ok('手机响应不含系统规则/工具输出/供应商密钥/第二项目内容', !sessJson.includes(SYSTEM_RULE_MARK) && !sessJson.includes(TOOL_OUTPUT_MARK) && !sessJson.includes('test-key') && !sessJson.includes('SECOND_PROJECT_SECRET') && !sessJson.includes('第二项目会话'))
  ok('查询参数/非 JSON/方法限制', (await phone('GET', '/v1/session?x=1', { token })).status === 400 && (await phone('POST', '/v1/prompt', { token, rawBody: 'text=hello', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status === 415 && (await phone('GET', '/v1/pair')).status === 405 && (await phone('GET', '/v1/nope', { token })).status === 404)

  console.log('— 手机发送 → 桌面确认（拒绝/批准）→ 真实模型请求 —')
  const beforeReject = stub.requests.length
  const p1 = await phone('POST', '/v1/prompt', { token, body: { text: 'PHONE_APPROVED', requestId: 'req-reject' } })
  ok('手机发文本进入待确认（不直接启动）', p1.status === 200 && p1.json?.ok === true && stub.requests.length === beforeReject)
  await waitFor(async () => (await phone('GET', '/v1/session', { token })).json?.pending === true, 2000)
  const pendingStatus = await api('remote_status', { id: s1 })
  ok('桌面 remote_status 暴露 pending 文本，手机 session pending=true', pendingStatus.pending?.requestId === 'req-reject' && pendingStatus.pending?.text === 'PHONE_APPROVED' && (await phone('GET', '/v1/session', { token })).json?.pending === true)
  ok('重复 requestId 不重复排队；另一请求在 pending 时被拒 409', (await phone('POST', '/v1/prompt', { token, body: { text: 'PHONE_APPROVED', requestId: 'req-reject' } })).status === 200 && (await phone('POST', '/v1/prompt', { token, body: { text: 'OTHER', requestId: 'req-other' } })).status === 409)
  ok('斜杠命令/额外字段/超长文本/缺 requestId 被拒', (await phone('POST', '/v1/prompt', { token, body: { text: '/help', requestId: 'req-slash' } })).status === 400 && (await phone('POST', '/v1/prompt', { token, body: { text: 'hi', requestId: 'req-extra', sessionId: s2 } })).status === 400 && (await phone('POST', '/v1/prompt', { token, body: { text: 'x'.repeat(4001), requestId: 'req-long' } })).status === 400 && (await phone('POST', '/v1/prompt', { token, body: { text: 'hi' } })).status === 400)
  await waitFor(() => page.evaluate(`!!document.querySelector('#remoteDock [data-a="remotereject"]') && document.querySelector('#remoteDock')?.innerText.includes('PHONE_APPROVED')`), 5000)
  ok('桌面 dock 显示待确认文本与允许/拒绝按钮', await page.evaluate(`!!document.querySelector('#remoteDock [data-a="remoteaccept"]') && !!document.querySelector('#remoteDock [data-a="remotereject"]')`))
  const sseCheck = await page.evaluate(`(async () => {
    const orig = window.api
    let calls = 0
    window.api = (...args) => { if (args[0] === 'remote_status') calls++; return orig(...args) }
    window.RemoteUI.onServerUpdate({ enabled: true, sessionId: ${JSON.stringify(s1)}, port: ${remotePort}, paired: true, expiresAt: Date.now() + 3600000, hasPending: true })
    for (let i = 0; i < 80 && !document.querySelector('#remoteDock [data-a="remotereject"]'); i++) await new Promise((r) => setTimeout(r, 50))
    const state = window.RemoteUI.state()
    window.api = orig
    return { calls, pending: state.status?.pending, dock: document.querySelector('#remoteDock')?.innerText || '' }
  })()`)
  ok('SSE 仅带 hasPending 时重新拉取 remote_status 并显示待确认原文', sseCheck.calls >= 1 && sseCheck.pending?.requestId === 'req-reject' && sseCheck.pending?.text === 'PHONE_APPROVED' && sseCheck.dock.includes('PHONE_APPROVED'), JSON.stringify(sseCheck).slice(0, 400))
  const failedOnce = await page.evaluate(`(async () => {
    const orig = window.api
    let failed = false
    window.api = (...args) => {
      if (args[0] === 'remote_decide' && !failed) { failed = true; return Promise.reject(new Error('模拟网络失败')) }
      return orig(...args)
    }
    document.querySelector('#remoteDock [data-a="remotereject"]').click()
    for (let i = 0; i < 80 && !/模拟网络失败/.test(window.RemoteUI.state().error || ''); i++) await new Promise((r) => setTimeout(r, 50))
    const out = { error: window.RemoteUI.state().error, busyAction: window.RemoteUI.state().busyAction, hasButton: !!document.querySelector('#remoteDock [data-a="remotereject"]'), refreshSeq: window.RemoteUI.state().refreshSeq }
    window.api = orig
    return out
  })()`)
  ok('桌面决定失败后显示错误并清 busyAction，可立即重试', /模拟网络失败/.test(failedOnce.error || '') && failedOnce.busyAction === '' && failedOnce.hasButton === true, JSON.stringify(failedOnce))
  const persistedError = await page.evaluate(`(async () => {
    const before = window.RemoteUI.state()
    window.RemoteUI.onServerUpdate({ enabled: true, sessionId: ${JSON.stringify(s1)}, port: ${remotePort}, paired: true, expiresAt: before.status?.expiresAt || Date.now() + 3600000, hasPending: true })
    for (let i = 0; i < 80; i++) {
      const current = window.RemoteUI.state()
      if (current.refreshSeq > before.refreshSeq && current.refreshInFlight === 0) break
      await new Promise((r) => setTimeout(r, 50))
    }
    const state = window.RemoteUI.state()
    return { error: state.error, refreshSeq: state.refreshSeq, refreshInFlight: state.refreshInFlight, pending: state.status?.pending?.requestId }
  })()`)
  ok('后台 SSE/轮询刷新不抹掉动作错误，待下一次显式操作清理', persistedError.error === failedOnce.error && persistedError.refreshSeq > failedOnce.refreshSeq && persistedError.refreshInFlight === 0 && persistedError.pending === 'req-reject', JSON.stringify({ failedOnce, persistedError }))
  await page.shot('02-pending-dock')
  await page.click('#remoteDock [data-a="remotereject"]')
  await waitFor(() => page.evaluate(`(() => { const s = window.RemoteUI.state(); return s.busyAction === '' && s.status?.pending === null && s.refreshInFlight === 0 })()`), 4000)
  const afterRetry = await page.evaluate('window.RemoteUI.state()')
  ok('下一次显式拒绝成功后清理旧错误', afterRetry.error === '' && afterRetry.busyAction === '' && afterRetry.status?.pending === null && afterRetry.refreshInFlight === 0, JSON.stringify({ error: afterRetry.error, busyAction: afterRetry.busyAction, pending: afterRetry.status?.pending }))
  await waitFor(() => page.evaluate(`!document.querySelector('#remoteDock [data-a="remotereject"]')`), 4000)
  ok('桌面拒绝后不启动任务、手机不出现该消息、重复同 requestId 被拒', (await api('remote_status', { id: s1 })).pending === null && stub.requests.length === beforeReject && !JSON.stringify(await phone('GET', '/v1/session', { token })).includes('PHONE_APPROVED') && (await phone('POST', '/v1/prompt', { token, body: { text: 'PHONE_APPROVED', requestId: 'req-reject' } })).status === 409)

  const beforeApprove = stub.requests.length
  const p2 = await phone('POST', '/v1/prompt', { token, body: { text: 'PHONE_APPROVED', requestId: 'req-approve' } })
  ok('第二条手机文本进入待确认', p2.status === 200 && (await api('remote_status', { id: s1 })).pending?.text === 'PHONE_APPROVED')
  await waitFor(() => page.evaluate(`!!document.querySelector('#remoteDock [data-a="remoteaccept"]')`), 5000)
  await page.click('#remoteDock [data-a="remoteaccept"]')
  await waitFor(async () => (await api('remote_status', { id: s1 })).pending === null, 5000)
  await waitFor(async () => !(await state()).busy.includes(s1), 15000)
  for (let i = 0; i < 80 && stub.requests.length <= beforeApprove; i++) await delay(60)
  const approvedReq = stub.requests.slice(beforeApprove).find((r) => JSON.stringify(r).includes('PHONE_APPROVED'))
  ok('桌面批准后真实模型请求收到手机文本与项目规则，任务完成', !!approvedReq && JSON.stringify(approvedReq).includes(SYSTEM_RULE_MARK) && stub.requests.length > beforeApprove)
  const afterTool = await phone('GET', '/v1/session', { token })
  const afterToolText = JSON.stringify(afterTool.json)
  ok('批准后的正常消息可读，工具输出/系统规则/密钥仍不进入手机响应', afterTool.json.messages.some((m) => m.role === 'user' && m.text === 'PHONE_APPROVED') && afterTool.json.messages.some((m) => m.role === 'assistant' && m.text === 'APPROVED_REPLY') && afterTool.json.messages.some((m) => m.role === 'assistant' && m.text === 'TOOL_REPLY') && !afterToolText.includes(TOOL_OUTPUT_MARK) && !afterToolText.includes(SYSTEM_RULE_MARK) && !afterToolText.includes('test-key'))
  const countAfterAccept = stub.requests.length
  ok('已接受 requestId 重发不重复提交', (await phone('POST', '/v1/prompt', { token, body: { text: 'PHONE_APPROVED', requestId: 'req-approve' } })).status === 200 && stub.requests.length === countAfterAccept)

  console.log('— 精确停止 / 撤销 / 会话隔离 / 重启 —')
  const pSlow = await phone('POST', '/v1/prompt', { token, body: { text: 'SLOW_PHONE', requestId: 'req-slow' } })
  await waitFor(() => page.evaluate(`!!document.querySelector('#remoteDock [data-a="remoteaccept"]') && document.querySelector('#remoteDock')?.innerText.includes('SLOW_PHONE')`), 5000)
  await page.click('#remoteDock [data-a="remoteaccept"]')
  const busySess = await waitFor(async () => { const r = await phone('GET', '/v1/session', { token }); return r.json?.busy ? r.json : null }, 5000)
  ok('手机可读忙碌状态与 runId', !!busySess && typeof busySess.runId === 'string' && busySess.runId.length > 0, busySess)
  ok('忙碌时发送被拒 409', pSlow.status === 200 && (await phone('POST', '/v1/prompt', { token, body: { text: 'NEXT', requestId: 'req-busy' } })).status === 409)
  ok('错误 runId 停止被拒 409', (await phone('POST', '/v1/stop', { token, body: { runId: 'wrong-run-id' } })).status === 409)
  const stopRes = await phone('POST', '/v1/stop', { token, body: { runId: busySess.runId } })
  await waitIdle(s1)
  const stoppedSess = await phone('GET', '/v1/session', { token })
  ok('正确 runId 精确停止并恢复空闲', stopRes.status === 200 && stopRes.json?.ok === true && stoppedSess.json.busy === false && stoppedSess.json.runId === null)

  await page.evaluate(`window.__dockBeforeStop = !!document.querySelector('#remoteDock')`)
  await page.click('#remoteDock [data-a="remotestop"]')
  await waitFor(() => page.evaluate(`!document.querySelector('#remoteDock')`), 5000)
  const stoppedStatus = await api('remote_status', { id: s1 })
  const afterStop = await phone('GET', '/v1/session', { token })
  ok('桌面停止分享立即撤销：UI dock 消失、status disabled、token 失效/端口关闭', (await page.evaluate('window.__dockBeforeStop')) === true && stoppedStatus.enabled === false && stoppedStatus.paired === false && (afterStop.status === 0 || afterStop.status === 404) && !childLog.includes(token))

  const start2 = await api('remote_start', { id: s2 })
  const pair2 = await phone('POST', '/v1/pair', { body: { code: start2.pairingCode } })
  const token2 = pair2.json?.token
  const sess2 = await phone('GET', '/v1/session', { token: token2 })
  const sess2Json = JSON.stringify(sess2.json)
  ok('会话隔离：新分享只返回 s2 的标题/消息，不含 s1', pair2.status === 200 && sess2.json.title === '第二项目会话' && sess2Json.includes('SECOND_PROJECT_SECRET') && !sess2Json.includes('DESKTOP_HELLO') && !sess2Json.includes('PHONE_TOOL'))
  await api('archive', { id: s2, value: true })
  await waitFor(async () => (await api('remote_status', { id: s2 })).enabled === false, 3000)
  ok('归档共享会话立即撤销分享', (await api('remote_status', { id: s2 })).enabled === false && (await phone('GET', '/v1/session', { token: token2 })).status !== 200)
  await api('archive', { id: s2, value: false })

  const s3 = await api('new', { cwd: projB, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s3, key: 'mock/mock-model' })
  const start3 = await api('remote_start', { id: s3 })
  const pair3 = await phone('POST', '/v1/pair', { body: { code: start3.pairingCode } })
  const token3 = pair3.json?.token
  await api('trash_session', { id: s3 })
  await waitFor(async () => (await api('remote_status', { id: s3 })).enabled === false, 3000)
  ok('移入回收站共享会话立即撤销分享', (await api('remote_status', { id: s3 })).enabled === false && (await phone('GET', '/v1/session', { token: token3 })).status !== 200)

  const sFull = await api('new', { cwd: projB, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: sFull, key: 'mock/mock-model' })
  await api('session_settings', { id: sFull, patch: { permissionMode: 'full' } })
  const startFull = await api('remote_start', { id: sFull })
  const pairFull = await phone('POST', '/v1/pair', { body: { code: startFull.pairingCode } })
  const tokenFull = pairFull.json?.token
  const fullPrompt = await phone('POST', '/v1/prompt', { token: tokenFull, body: { text: 'FULL_BLOCKED', requestId: 'req-full' } })
  ok('完全访问模式会话拒绝手机提交（不进入待确认、不执行）', fullPrompt.status === 409 && /完全访问/.test(fullPrompt.json?.error || '') && (await api('remote_status', { id: sFull })).pending === null && !(await state()).busy.includes(sFull), fullPrompt.text)
  await page.evaluate(`window.RemoteUI.onServerUpdate(${JSON.stringify({ enabled: true, sessionId: sFull, port: remotePort, paired: true, expiresAt: startFull.expiresAt, hasPending: false })})`)
  await page.evaluate(`window.RemoteUI.openDialog(${JSON.stringify(sFull)})`)
  await waitFor(() => page.evaluate(`document.querySelector('#remoteDialog')?.innerText.includes('完全访问模式')`), 4000)
  ok('完全访问会话 UI 明确提示手机仅查看/停止且停止分享可用', await page.evaluate(`document.querySelector('#remoteDialog')?.innerText.includes('完全访问模式') && !!document.querySelector('#remoteDialog [data-a="remotestop"]')`))
  await page.click('#remoteDialog [data-a="remotestop"]')
  await waitFor(async () => (await api('remote_status', { id: sFull })).enabled === false, 4000)
  ok('完全访问会话可从 UI 紧急停止分享', (await api('remote_status', { id: sFull })).enabled === false && (await phone('GET', '/v1/session', { token: tokenFull })).status === 0)
  await page.press('Escape', 'Escape', 27)

  const start4 = await api('remote_start', { id: s1 })
  const pair4 = await phone('POST', '/v1/pair', { body: { code: start4.pairingCode } })
  const token4 = pair4.json?.token
  await stopServer('SIGTERM')
  await startServer()
  const afterRestart = await api('remote_status', { id: s1 })
  ok('桌面重启立即撤销分享且不持久化', afterRestart.enabled === false && afterRestart.paired === false && (await phone('GET', '/v1/session', { token: token4 })).status === 0)

  // 旧操作不能清掉新操作：晚到的 refresh 结果不得复活已停止的分享。
  await page.evaluate(`window.RemoteUI.onServerUpdate({ enabled: false })`)
  const startRace1 = await api('remote_start', { id: s1 })
  const pairRace1 = await phone('POST', '/v1/pair', { body: { code: startRace1.pairingCode } })
  const tokenRace1 = pairRace1.json?.token
  await page.evaluate(`window.RemoteUI.onServerUpdate(${JSON.stringify({ enabled: true, sessionId: s1, port: remotePort, paired: true, expiresAt: startRace1.expiresAt, hasPending: false })})`)
  await waitFor(() => page.evaluate(`!!document.querySelector('#remoteDock [data-a="remotestop"]')`), 4000)
  await page.evaluate(`(() => {
    window.__origApi = window.api
    let held = false
    window.api = (...args) => {
      if (args[0] === 'remote_status' && !held) {
        held = true
        return window.__origApi(...args).then((value) => new Promise((resolve) => setTimeout(() => resolve(value), 700)))
      }
      return window.__origApi(...args)
    }
    window.RemoteUI.refresh()
  })()`)
  await page.click('#remoteDock [data-a="remotestop"]')
  await waitFor(() => page.evaluate(`!document.querySelector('#remoteDock')`), 4000)
  await delay(950)
  const staleRefresh = await page.evaluate(`(() => { const s = window.RemoteUI.state(); window.api = window.__origApi; return { dock: !!document.querySelector('#remoteDock'), status: s.status, busyAction: s.busyAction } })()`)
  ok('旧 refresh 晚到不能复活已停止分享', !staleRefresh.dock && !staleRefresh.status && staleRefresh.busyAction === '' && (await api('remote_status', { id: s1 })).enabled === false && (await phone('GET', '/v1/session', { token: tokenRace1 })).status === 0, JSON.stringify(staleRefresh))

  // 旧决定晚到不能清掉/覆盖新的紧急停止。
  const startRace2 = await api('remote_start', { id: s1 })
  const pairRace2 = await phone('POST', '/v1/pair', { body: { code: startRace2.pairingCode } })
  const tokenRace2 = pairRace2.json?.token
  const racePrompt = await phone('POST', '/v1/prompt', { token: tokenRace2, body: { text: 'RACE_STOP', requestId: 'req-race' } })
  await page.evaluate(`window.RemoteUI.onServerUpdate(${JSON.stringify({ enabled: true, sessionId: s1, port: remotePort, paired: true, expiresAt: startRace2.expiresAt, hasPending: true })})`)
  await waitFor(() => page.evaluate(`!!document.querySelector('#remoteDock [data-a="remotereject"]')`), 4000)
  await page.evaluate(`(() => {
    window.__origApi = window.api
    let held = false
    window.api = (...args) => {
      if (args[0] === 'remote_decide' && !held) {
        held = true
        return window.__origApi(...args).then((value) => new Promise((resolve) => setTimeout(() => resolve(value), 700)))
      }
      return window.__origApi(...args)
    }
  })()`)
  await page.click('#remoteDock [data-a="remotereject"]')
  await page.click('#remoteDock [data-a="remotestop"]')
  await waitFor(() => page.evaluate(`!document.querySelector('#remoteDock')`), 4000)
  await delay(950)
  const staleDecide = await page.evaluate(`(() => { const s = window.RemoteUI.state(); window.api = window.__origApi; return { dock: !!document.querySelector('#remoteDock'), status: s.status, busyAction: s.busyAction, error: s.error } })()`)
  ok('旧决定晚到不能覆盖新的紧急停止', racePrompt.status === 200 && !staleDecide.dock && !staleDecide.status && staleDecide.busyAction === '' && (await api('remote_status', { id: s1 })).enabled === false && (await phone('GET', '/v1/session', { token: tokenRace2 })).status === 0, JSON.stringify(staleDecide))

  const start5 = await api('remote_start', { id: s1 })
  const expiredCode = start5.pairingCode
  await delay(5400)
  ok('配对码超时后不可配对（5 秒测试 TTL）', (await phone('POST', '/v1/pair', { body: { code: expiredCode } })).status === 401)
  await api('remote_stop', { id: s1 })

  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
} catch (e) {
  fail++
  console.log('  ✗ 套件异常', e.stack || e.message)
  try { console.log('server log tail:', childLog.slice(-1000)) } catch {}
} finally {
  const c = chrome?.child
  if (c && c.exitCode == null && c.signalCode == null) {
    const exited = once(c, 'exit').catch(() => {})
    try { c.kill('SIGKILL') } catch {}
    await Promise.race([exited, delay(3000)])
  }
  await stopServer('SIGKILL')
  try { await stub?.close() } catch {}
  for (const dir of [home, projA, projB]) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {} }
  try { fs.rmSync(chromeProfile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }) } catch {}
}
process.exit(fail ? 1 : 0)
