// E 只读验证：运行中小龙动画是否真实播放（#live-area 小龙可见、连续帧 path 变化、结束移除、关闭动画静止），
// 并附工具执行前后 Diff 有无与摘要实况。隔离 HOME/WYRM_HOME/临时 Git 项目/本地模型替身/临时 Chrome profile；
// 端口 4854–4855；不访问真实数据/网络；不触碰 4318。
// 运行：node test/dragon-animation-sweep.mjs   截图目录：WYRM_SWEEP_SHOTS_DIR=<dir>
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { requireBrowserOrSkip, freePorts } from './browser-bin.mjs'

const chromeBin = requireBrowserOrSkip('dragon-animation-sweep.mjs')
const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-dragon-sweep-'))
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-dragon-sweep-proj-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-dragon-sweep-chrome-'))
const shotsDir = process.env.WYRM_SWEEP_SHOTS_DIR ? path.resolve(process.env.WYRM_SWEEP_SHOTS_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-dragon-sweep-shots-'))
fs.mkdirSync(shotsDir, { recursive: true })
const [port, debugPort] = await freePorts(2)
let server = null
let chrome = null
let cdp = null
let stub = null
let pass = 0
let fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 500)) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, timeout = 15000, interval = 40) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; last = value } catch (error) { last = error }
    await sleep(interval)
  }
  throw new Error('等待超时: ' + (last?.message || String(last || '')))
}
const api = async (action, params = {}) => {
  const response = await fetch(`http://127.0.0.1:${port}/api`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }),
  })
  const json = await response.json()
  if (json.type === 'error') throw Object.assign(Error(json.payload?.error || json.error), { code: json.payload?.code })
  return json.payload
}
const getState = async () => (await (await fetch(`http://127.0.0.1:${port}/state`)).json()).payload
class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map() }
  async open() {
    this.ws = new WebSocket(this.url)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
    })
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (!message.id) return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)))
      else pending.resolve(message.result)
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })) })
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Runtime.evaluate failed')
    return result.result?.value
  }
  close() { try { this.ws?.close() } catch {} }
}
async function waitHttp(url, timeout = 15000) { await waitFor(async () => (await fetch(url)).ok, timeout) }
async function setViewport(width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await sleep(120)
}
async function shot(name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(shotsDir, name + '.png'), Buffer.from(result.data, 'base64'))
}

// ── 本地模型替身（OpenAI chat/completions SSE；带可控延迟，保证 busy 足够采样）──
// 场景由用户消息关键词决定：'编辑' → bash sleep 2 + edit app.txt + 流式文本；'只读' → bash sleep 1 + 文本；
// '静止' → 纯文本长流（无工具）。第二次及以后的请求按请求里是否含工具结果（role:"tool"）区分。
function startStub() {
  const log = []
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
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')
    const prompt = textOf(lastUser || {})
    const lastUserIndex = messages.map((m) => m.role).lastIndexOf('user')
    const toolResults = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool' || m.tool_call_id)
    const toolCount = toolResults.length
    const scenario = /编辑/.test(prompt) ? 'edit' : /只读/.test(prompt) ? 'readonly' : 'static'
    log.push({ scenario, toolCount, messages: messages.length, at: Date.now() })
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    const chunk = (delta, finish = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] })
    const toolCall = (id, name, args) => {
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      chunk({}, 'tool_calls')
      res.write('data: [DONE]\n\n')
      res.end()
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const aborted = () => res.destroyed || res.writableEnded
    if (scenario === 'edit') {
      if (toolCount === 0) { await sleep(1500); if (aborted()) return; return toolCall('tu1', 'bash', { command: 'sleep 2' }) }
      if (toolCount === 1) { await sleep(700); if (aborted()) return; return toolCall('tu2', 'edit', { path: 'app.txt', edits: [{ oldText: 'hello', newText: 'hello dragon' }] }) }
      await sleep(800)
      if (aborted()) return
      chunk({ role: 'assistant', content: '' })
      const parts = ['已修改 ', 'app.txt', '：', '把 hello ', '改为 ', 'hello dragon', '。', '完成。']
      for (const p of parts) { if (aborted()) return; chunk({ content: p }); await sleep(220) }
      if (aborted()) return
      chunk({}, 'stop'); res.write('data: [DONE]\n\n'); return res.end()
    }
    if (scenario === 'readonly') {
      if (toolCount === 0) { await sleep(900); if (aborted()) return; return toolCall('tu1', 'bash', { command: 'sleep 1' }) }
      await sleep(600)
      if (aborted()) return
      chunk({ role: 'assistant', content: '' })
      for (const p of ['只读检查完成，', '没有修改任何文件。']) { if (aborted()) return; chunk({ content: p }); await sleep(220) }
      if (aborted()) return
      chunk({}, 'stop'); res.write('data: [DONE]\n\n'); return res.end()
    }
    await sleep(500)
    if (aborted()) return
    chunk({ role: 'assistant', content: '' })
    for (let i = 0; i < 14; i++) { if (aborted()) return; chunk({ content: '静止场景流式片段 ' + (i + 1) + '。' }); await sleep(220) }
    if (aborted()) return
    chunk({}, 'stop'); res.write('data: [DONE]\n\n'); res.end()
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, log, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r) }) })))
}

// 页面内采样器：每 60ms 记录小龙 path 校验、phase、活动摘要文字、live 组摘要头、busy。
const START_SAMPLER = `(() => {
  window.__dragonSamples = []
  const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h }
  window.__dragonTimer = setInterval(() => {
    const d = dragonBody.getAttribute('d') || ''
    const holder = activity.parentElement
    window.__dragonSamples.push({
      t: Math.round(performance.now()),
      h: hash(d),
      dLen: d.length,
      connected: dragon.isConnected,
      inLive: holder?.id === 'live-area',
      activityHidden: activity.hidden,
      rect: (() => { const r = dragon.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height) })(),
      phase: dragon.dataset.phase || '',
      label: activityLabel.textContent || '',
      head: document.querySelector('#live-group .tools-head')?.textContent || '',
      headCalc: actLayout.live ? groupHead(actLayout.live) : '',
      busy: data.busy.includes(id),
      executing: !!data.executing?.includes(id),
      docHidden: document.hidden,
      reduceMotion: document.documentElement.classList.contains('reduce-motion'),
    })
  }, 60)
  return true
})()`
const STOP_SAMPLER = `(() => { clearInterval(window.__dragonTimer); return window.__dragonSamples })()`
async function sendPrompt(text) {
  await cdp.eval(`(() => { const el = document.querySelector('#input'); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#actions [data-a="send"]').click(); return true })()`)
}
async function waitBusy(sid, want = true, timeout = 10000) {
  await waitFor(async () => (await getState()).busy.includes(sid) === want, timeout)
}
const summarize = (samples) => {
  const byPhase = {}
  for (const s of samples) {
    const k = s.phase || '(none)'
    ;(byPhase[k] ||= { n: 0, hashes: new Set(), labels: new Set(), heads: new Set(), inLive: 0, connected: 0, hidden: 0, sizes: new Set() })
    const g = byPhase[k]
    g.n++; g.hashes.add(s.h); if (s.label) g.labels.add(s.label); if (s.head) g.heads.add(s.head)
    if (s.inLive) g.inLive++; if (s.connected) g.connected++; if (s.activityHidden) g.hidden++; g.sizes.add(s.rect)
  }
  return Object.fromEntries(Object.entries(byPhase).map(([k, g]) => [k, { n: g.n, distinctPaths: g.hashes.size, labels: [...g.labels], heads: [...g.heads].slice(0, 6), inLive: g.inLive, connected: g.connected, hidden: g.hidden, sizes: [...g.sizes] }]))
}

try {
  console.log('— 准备隔离项目 / 本地模型替身 / 隔离服务 —')
  const git = (...args) => { const r = spawnSync('git', args, { cwd: project, encoding: 'utf8' }); if (r.status !== 0) throw Error('git ' + args[0] + ': ' + r.stderr); return r.stdout }
  git('init', '-q'); git('config', 'user.email', 'e@example.test'); git('config', 'user.name', 'E')
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\nsecond line\n')
  git('add', '.'); git('commit', '-qm', 'init')
  stub = await startStub()

  server = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: root, env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', SHELL: '/bin/bash' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  await waitHttp(`http://127.0.0.1:${port}/state`)
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
    models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: false }],
  })
  await api('project', { path: project, environmentId: 'local' })
  const sid = await api('new', { cwd: project, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: sid, key: 'mock/mock-model' })
  await api('session_settings', { id: sid, patch: { permissionMode: 'full' } })

  chrome = spawn(chromeBin, [
    '--headless=new', '--remote-debugging-port=' + debugPort, '--remote-allow-origins=*',
    '--user-data-dir=' + chromeProfile, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--mute-audio',
    '--window-size=1440,900', 'about:blank',
  ], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
  await waitHttp(`http://127.0.0.1:${debugPort}/json/version`)
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json()
  cdp = new CDP(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable')
  await cdp.send('Page.bringToFront').catch(() => {})
  await setViewport(1440, 900)
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  await waitFor(async () => cdp.eval(`document.readyState === 'complete' && typeof data !== 'undefined' && !!data && typeof dragon !== 'undefined' && typeof syncDragon === 'function'`), 20000)
  await cdp.eval(`switchTo(${JSON.stringify(sid)})`)
  await sleep(300)
  await cdp.eval(`(() => { const a = JSON.parse(localStorage.wyrmAppearance || '{}'); a.theme = 'light'; a.scale = '1'; delete a.animations; localStorage.wyrmAppearance = JSON.stringify(a); applyAppearance() })()`)
  await sleep(200)
  const pageVisible = await cdp.eval(`({ hidden: document.hidden, vis: document.visibilityState })`)
  ok('无头页处于可见态（动画前提）', pageVisible.hidden === false, JSON.stringify(pageVisible))

  // ── 场景 A：正常动画 + 工具执行（bash sleep → edit → 流式文本） ──
  console.log('— 场景 A：正常动画（busy：thinking → executing → replying）+ 编辑工具 Diff —')
  const beforeA = await getState()
  const diffBefore = beforeA.sessions.find((x) => x.id === sid).messages.filter((m) => m.role === 'diff').length
  await cdp.eval(START_SAMPLER)
  await sendPrompt('请编辑 app.txt，把 hello 改成 hello dragon')
  await waitBusy(sid, true, 6000)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#live-area #activity .swimming-wyrm')`), 4000)
  await sleep(250)
  const busyState = await cdp.eval(`(() => { const el = document.querySelector('#live-area .swimming-wyrm'); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const holder = document.querySelector('#live-area'); return { inLive: el.closest('#live-area') !== null, w: Math.round(r.width), h: Math.round(r.height), visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !document.querySelector('#activity').hidden, phase: dragon.dataset.phase, firstChild: holder.firstElementChild?.id || '', hasLiveGroup: !!holder.querySelector('#live-group') } })()`)
  ok('busy 时小龙在 #live-area 内可见（28×28，非隐藏，activity 位于 live-area 顶部）', busyState.inLive && busyState.visible && busyState.w === 28 && busyState.h === 28 && busyState.firstChild === 'activity' && busyState.hasLiveGroup, JSON.stringify(busyState))
  await shot('dragon-busy-thinking')
  await waitFor(async () => cdp.eval(`dragon.dataset.phase === 'executing'`), 5000).catch(() => {})
  await sleep(200)
  await shot('dragon-busy-executing')
  await waitFor(async () => cdp.eval(`dragon.dataset.phase === 'replying'`), 6000).catch(() => {})
  await sleep(350)
  await shot('dragon-busy-replying')
  await waitBusy(sid, false, 15000)
  await sleep(450)
  const samplesA = await cdp.eval(STOP_SAMPLER)
  const sumA = summarize(samplesA)
  console.log('  [summary A]', JSON.stringify(sumA))
  const phasesA = Object.keys(sumA)
  ok('运行中经历 thinking/executing/replying 阶段', phasesA.includes('thinking') && phasesA.includes('executing') && phasesA.includes('replying'), JSON.stringify(phasesA))
  ok('thinking 阶段连续帧 path 变化（≥3 个不同 path）', (sumA.thinking?.distinctPaths || 0) >= 3, JSON.stringify(sumA.thinking))
  ok('executing 阶段连续帧 path 变化（≥3 个不同 path）', (sumA.executing?.distinctPaths || 0) >= 3, JSON.stringify(sumA.executing))
  ok('replying 阶段连续帧 path 变化（≥3 个不同 path）', (sumA.replying?.distinctPaths || 0) >= 3, JSON.stringify(sumA.replying))
  ok('全部 busy 采样帧小龙均在 #live-area 且可见（28×28）', samplesA.filter((s) => s.busy).every((s) => s.connected && s.inLive && !s.activityHidden && s.rect === '28x28'), JSON.stringify(samplesA.filter((s) => s.busy && !(s.connected && s.inLive && !s.activityHidden && s.rect === '28x28')).slice(0, 2)))
  const labelsA = [...new Set(samplesA.map((s) => s.label).filter(Boolean))]
  ok('活动摘要文字随真实阶段变化（Thinking/Running/Replying）', labelsA.some((x) => /Thinking/.test(x)) && labelsA.some((x) => /Running sleep 2/.test(x)) && labelsA.some((x) => /Replying/.test(x)), JSON.stringify(labelsA))
  const headsA = [...new Set(samplesA.map((s) => s.head).filter(Boolean))]
  ok('live 组摘要头显示当前工具用途与耗时格式（执行 sleep 2  Ns）', headsA.some((x) => /执行 sleep 2\s+\d+s/.test(x)), JSON.stringify(headsA))
  const headSecondsA = [...new Set(headsA.map((x) => x.match(/(\d+)s$/)?.[1]).filter(Boolean))]
  if (headSecondsA.length < 2) console.log('  [发现] 运行中 live 组摘要头耗时未递增（仅 ' + headSecondsA.join('/') + 's）：SSE 增量 assistant 消息无 turnId，turnStartTime 回落 Date.now()；属 app.js（A）')
  else ok('live 组摘要头耗时随运行递增（≥2 个不同秒值）', true)
  const afterA = await cdp.eval(`({ connected: dragon.isConnected, activityInLive: !!document.querySelector('#live-area #activity'), liveGroupHtml: document.querySelector('#live-group').innerHTML.length, activityParent: activity.parentElement?.id || '', busy: data.busy.includes(id), historyHeads: [...document.querySelectorAll('#messages .tools-head')].map((el) => el.textContent), lastReply: [...document.querySelectorAll('#messages .md')].at(-1)?.textContent || '', diffDom: document.querySelectorAll('#messages .diff').length, diffFile: document.querySelector('#messages .diff .fileName')?.textContent || '', diffText: document.querySelector('#messages .diff .code')?.textContent || '', msgs: s.messages.map((m) => ({ role: m.role, file: m.file || '', tools: (m.tools || []).map((t) => t.name + ':' + (t.done ? 'done' : 'open')) })) })`)
  ok('结束后小龙从 #live-area 移除（dragon 不再连接、activity 移除、live-group 清空、不再 busy）', afterA.connected === false && afterA.activityInLive === false && afterA.liveGroupHtml === 0 && afterA.activityParent === '' && afterA.busy === false, JSON.stringify({ c: afterA.connected, a: afterA.activityInLive, h: afterA.liveGroupHtml, p: afterA.activityParent, b: afterA.busy }))
  const stateA = (await getState()).sessions.find((x) => x.id === sid)
  const diffsA = stateA.messages.filter((m) => m.role === 'diff')
  const toolsA = stateA.messages.flatMap((m) => (m.tools || []).map((t) => ({ name: t.name, done: t.done, error: t.error })))
  ok('编辑工具执行后新增 Diff 消息（app.txt：-hello / +hello dragon）', diffsA.length === diffBefore + 1 && diffsA.at(-1).file === 'app.txt' && diffsA.at(-1).lines.some((l) => l[0] === '-' && l[1] === 'hello') && diffsA.at(-1).lines.some((l) => l[0] === '+' && l[1] === 'hello dragon'), JSON.stringify(diffsA.at(-1)?.lines))
  ok('Diff 在消息区实际渲染（.diff 文件头与代码）', afterA.diffDom === diffBefore + 1 && afterA.diffFile === 'app.txt' && /hello dragon/.test(afterA.diffText), JSON.stringify({ dom: afterA.diffDom, file: afterA.diffFile }))
  ok('bash 工具执行无 Diff 产生，工具记录均 done 且无错', toolsA.length === 2 && toolsA.every((t) => t.done && !t.error) && toolsA.some((t) => t.name === 'bash') && toolsA.some((t) => t.name === 'edit'), JSON.stringify(toolsA))
  ok('磁盘文件已真实修改', fs.readFileSync(path.join(project, 'app.txt'), 'utf8').startsWith('hello dragon\n'), fs.readFileSync(path.join(project, 'app.txt'), 'utf8'))
  ok('结束后历史摘要保留（工具组头概括真实动作，且最终回复正文已显示）', afterA.historyHeads.some((x) => /app\.txt|命令|执行|编辑/.test(x)) && /完成/.test(afterA.lastReply), JSON.stringify({ heads: afterA.historyHeads, reply: afterA.lastReply.slice(0, 30) }))
  await shot('dragon-after')

  // ── 场景 B：无 Diff 工具（bash sleep 1）+ 结束移除 ──
  console.log('— 场景 B：无编辑工具（只读场景）不产生 Diff —')
  const diffBeforeB = (await getState()).sessions.find((x) => x.id === sid).messages.filter((m) => m.role === 'diff').length
  await cdp.eval(START_SAMPLER)
  await sendPrompt('只读检查 app.txt')
  await waitBusy(sid, true, 6000)
  await waitFor(async () => cdp.eval(`dragon.dataset.phase === 'executing'`), 5000).catch(() => {})
  await sleep(180)
  await shot('dragon-busy-readonly')
  await waitBusy(sid, false, 12000)
  await sleep(400)
  const samplesB = await cdp.eval(STOP_SAMPLER)
  const sumB = summarize(samplesB)
  console.log('  [summary B]', JSON.stringify(sumB))
  ok('场景 B 运行中小龙 path 变化且可见', (sumB.thinking?.distinctPaths || 0) >= 3 && (sumB.executing?.distinctPaths || 0) >= 2 && samplesB.filter((s) => s.busy).every((s) => s.connected && s.inLive && !s.activityHidden), JSON.stringify({ t: sumB.thinking, e: sumB.executing }))
  const stateB = (await getState()).sessions.find((x) => x.id === sid)
  const diffsB = stateB.messages.filter((m) => m.role === 'diff').length
  ok('只读/非编辑工具执行后 Diff 数量不变（无 Diff）', diffsB === diffBeforeB, `${diffBeforeB} -> ${diffsB}`)
  ok('场景 B 结束后小龙移除', await cdp.eval(`!dragon.isConnected && !document.querySelector('#live-area #activity') && document.querySelector('#live-group').innerHTML === ''`))

  // ── 场景 C：关闭动画（外观 animations=false → reduce-motion）→ 小龙静止 ──
  console.log('— 场景 C：关闭动画时小龙静止 —')
  await cdp.eval(`(() => { const a = JSON.parse(localStorage.wyrmAppearance || '{}'); a.theme = 'light'; a.scale = '1'; a.animations = false; localStorage.wyrmAppearance = JSON.stringify(a); applyAppearance() })()`)
  await sleep(200)
  const reduced = await cdp.eval(`({ cls: document.documentElement.classList.contains('reduce-motion'), connected: dragon.isConnected })`)
  ok('关闭动画后进入 reduce-motion 且当前空闲小龙已卸载', reduced.cls && reduced.connected === false, JSON.stringify(reduced))
  await cdp.eval(START_SAMPLER)
  await sendPrompt('静止场景：请输出一段流式文本')
  await waitBusy(sid, true, 6000)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#live-area #activity .swimming-wyrm')`), 4000)
  await sleep(350)
  await shot('dragon-reduced-motion')
  await waitBusy(sid, false, 15000)
  await sleep(350)
  const samplesC = await cdp.eval(STOP_SAMPLER)
  const sumC = summarize(samplesC)
  console.log('  [summary C]', JSON.stringify(sumC))
  const busyC = samplesC.filter((s) => s.busy)
  ok('关闭动画时 busy 小龙仍可见（28×28）', busyC.length > 3 && busyC.every((s) => s.connected && s.inLive && !s.activityHidden && s.rect === '28x28'), JSON.stringify(busyC[0]))
  ok('关闭动画时连续帧 path 完全静止（1 个 path，不变化）', new Set(busyC.map((s) => s.h)).size === 1 && new Set(samplesC.map((s) => s.h)).size === 1, JSON.stringify({ busy: new Set(busyC.map((s) => s.h)).size, all: new Set(samplesC.map((s) => s.h)).size, n: busyC.length }))
  ok('关闭动画时阶段文字摘要仍实时更新（Thinking/Replying）', [...new Set(samplesC.map((s) => s.label))].some((x) => /Thinking/.test(x)) && [...new Set(samplesC.map((s) => s.label))].some((x) => /Replying/.test(x)), JSON.stringify([...new Set(samplesC.map((s) => s.label))]))
  ok('关闭动画场景结束后小龙移除', await cdp.eval(`!dragon.isConnected && !document.querySelector('#live-area #activity') && document.querySelector('#live-group').innerHTML === ''`))

  console.log('  [stub requests]', JSON.stringify(stub.log))
  ok('全部场景通过真实 prompt → 真实服务 busy 路径（每轮按最后 user 之后工具结果计）', JSON.stringify(stub.log.map((r) => r.scenario + ':' + r.toolCount)) === JSON.stringify(['edit:0', 'edit:1', 'edit:2', 'readonly:0', 'readonly:1', 'static:0']), JSON.stringify(stub.log.map((r) => r.scenario + ':' + r.toolCount)))
} catch (error) {
  fail++
  console.log('  ✗ 套件异常', error.stack || error.message)
  try { console.log('  page errors:', JSON.stringify(await cdp.eval(`window.__errs || []`))) } catch {}
} finally {
  cdp?.close()
  try { chrome?.kill('SIGKILL') } catch {}
  try { server?.kill('SIGTERM') } catch {}
  try { await stub?.close() } catch {}
  await sleep(300)
  try { server?.kill('SIGKILL') } catch {}
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
  fs.rmSync(chromeProfile, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
console.log('截图目录: ' + shotsDir)
process.exit(fail ? 1 : 0)
