// D v1.0 integration: project memory UI + context usage popover with real Host src + local model stub.
// Isolated HOME/WYRM_HOME/temp project/Chrome; D ports 5140-5141; no external network.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-context-ui-'))
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-context-ui-proj-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-context-ui-chrome-'))
const shotsDir = process.env.WYRM_CONTEXT_SHOTS_DIR
  ? path.resolve(process.env.WYRM_CONTEXT_SHOTS_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-context-ui-shots-'))
fs.mkdirSync(shotsDir, { recursive: true })
const port = 5140
const debugPort = 5141
const base = 'http://127.0.0.1:' + port
const RULE_MARK = 'RULE_CONTEXT_UI_MARKER'
const MEMORY_MARK = 'MEMORY_UI_MARKER'
const MEMORY_MARK_UPDATED = 'MEMORY_UI_MARKER_UPDATED'
let server = null
let stub = null
let chrome = null
let cdp = null
let pass = 0
let fail = 0
let serverLog = ''
let chromeLog = ''
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 700)) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, timeout = 15000, interval = 60) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
      last = value
    } catch (error) { last = error }
    await sleep(interval)
  }
  throw new Error('等待超时: ' + (last?.message || String(last || '')))
}
const api = async (action, params = {}) => {
  const response = await fetch(base + '/api', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }),
  })
  const json = await response.json()
  if (!response.ok || json.type === 'error') throw Object.assign(Error(json.payload?.error || json.error), { code: json.payload?.code })
  return json.payload
}
const getState = async () => (await (await fetch(base + '/state')).json()).payload
async function waitIdle(sid, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (!(await getState()).busy.includes(sid)) return
    await sleep(60)
  }
  throw Error('等待空闲超时')
}
function systemText(req) {
  return (req?.messages || []).filter((m) => m.role === 'system').map((m) =>
    typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => x?.text || '').join('') : '').join('\n')
}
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
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    const chunk = (delta, finish = null, usage = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })
    chunk({ role: 'assistant', content: '' })
    chunk({ content: 'OK' })
    chunk({}, 'stop', { prompt_tokens: 1200, completion_tokens: 5, total_tokens: 1205 })
    res.write('data: [DONE]\n\n')
    res.end()
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    port: srv.address().port,
    requests,
    close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r) }),
  })))
}
async function startServer() {
  serverLog = ''
  server = spawn(process.execPath, ['--input-type=module', '-e',
    "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: root,
    env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', SHELL: '/bin/bash' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', (c) => { serverLog += c })
  server.stderr.on('data', (c) => { serverLog += c })
  for (let i = 0; i < 400; i++) {
    if (server.exitCode != null) throw Error('服务提前退出: ' + serverLog.slice(-1500))
    try { const r = await fetch(base + '/state'); if (r.ok) return } catch {}
    await sleep(50)
  }
  throw Error('服务启动超时: ' + serverLog.slice(-1500))
}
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
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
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
  await sleep(100)
}
async function shot(name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(shotsDir, 'D-' + name + '.png'), Buffer.from(result.data, 'base64'))
}
async function pressKey(key, code, vk) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }
  await cdp.send('Input.dispatchKeyEvent', { ...base, type: key === 'Escape' ? 'rawKeyDown' : 'keyDown' })
  await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
  await sleep(120)
}
async function turn(sid, text) {
  const before = stub.requests.length
  await api('prompt', { id: sid, text })
  await sleep(80)
  await waitIdle(sid)
  for (let i = 0; i < 60 && stub.requests.length <= before; i++) await sleep(50)
  return stub.requests.at(-1) || {}
}
async function openProjectSettings() {
  await waitFor(async () => cdp.eval(`!!document.querySelector('#top [data-a="projectrules"]')`), 10000)
  await cdp.eval(`document.querySelector('#top [data-a="projectrules"]')?.click()`)
  await waitFor(async () => cdp.eval(`modal.open && modal.classList.contains('settings-modal') && modal.dataset.section === 'project'`), 10000)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy') && !document.querySelector('#modal.settings-modal .project-policy-loading')`), 10000)
  await sleep(120)
}
async function waitMemoryLoaded() {
  await waitFor(async () => cdp.eval(`!!document.querySelector('#projectMemoryMount [data-ctx-memory]') && !document.querySelector('#projectMemoryMount')?.textContent.includes('正在读取项目记忆')`), 10000)
  await sleep(100)
}

fs.mkdirSync(path.join(project, '.wyrm'), { recursive: true })
fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Project Rules\n' + RULE_MARK + '\n')
fs.writeFileSync(path.join(project, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: 'UI 风格', defaultThinking: 'low', context: { maxInstructionChars: 4096 } }, null, 2))

async function main() {
  try {
    console.log('— 启动真实 Host(src) + 本地模型替身 + 无头浏览器 —')
    stub = await startStub()
    await startServer()
    await api('provider_save', {
      id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
      models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: true }],
    })
    await api('project', { path: project, environmentId: 'local' })
    const sessionId = await api('new', { cwd: project, environmentId: 'local', model: 'mock/mock-model' })
    await api('model', { id: sessionId, key: 'mock/mock-model' })
    await waitIdle(sessionId)
    const initialRequest = await turn(sessionId, '初始请求')
    ok('未授权项目规则/记忆不进入真实模型请求', !systemText(initialRequest).includes(RULE_MARK) && !systemText(initialRequest).includes(MEMORY_MARK))

    chrome = spawn('google-chrome', [
      '--headless=new', '--remote-debugging-port=' + debugPort, '--remote-allow-origins=*',
      '--user-data-dir=' + chromeProfile, '--no-first-run', '--no-default-browser-check',
      '--disable-gpu', '--disable-extensions', '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--mute-audio',
      '--window-size=1440,900', 'about:blank',
    ], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
    chrome.stdout.on('data', (chunk) => { chromeLog += chunk })
    chrome.stderr.on('data', (chunk) => { chromeLog += chunk })
    await waitHttp(`http://127.0.0.1:${debugPort}/json/version`)
    const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json()
    cdp = new CDP(target.webSocketDebuggerUrl)
    await cdp.open()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await setViewport(1440, 900)
    await cdp.send('Page.navigate', { url: base + '/' })
    await waitFor(async () => cdp.eval(`document.readyState === 'complete' && typeof data !== 'undefined' && !!data && typeof switchTo === 'function' && !!window.ContextUI`), 20000)
    await cdp.eval(`switchTo(${JSON.stringify(sessionId)})`)
    await waitFor(async () => cdp.eval(`id === ${JSON.stringify(sessionId)} && !draft`))

    console.log('— 项目规则 + 记忆区：启用规则、新建默认停用记忆 —')
    await openProjectSettings()
    await cdp.eval(`window.confirm = () => true`)
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="projectpolicytoggle"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    await waitMemoryLoaded()
    const memoryEmpty = await cdp.eval(`document.querySelector('#projectMemoryMount')?.textContent || ''`)
    ok('项目规则页嵌入真实项目记忆区（空态）', memoryEmpty.includes('项目记忆') && memoryEmpty.includes('还没有项目记忆') && memoryEmpty.includes('下一轮模型请求'), memoryEmpty.slice(0, 400))
    await cdp.eval(`document.querySelector('#projectMemoryMount [data-ctx-memory-action="new"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#projectMemoryMount [data-ctx-memory-form]')`))
    await cdp.eval(`(() => {
      const form = document.querySelector('#projectMemoryMount [data-ctx-memory-form]')
      form.querySelector('[name="title"]').value = 'UI 记忆'
      form.querySelector('[name="content"]').value = ${JSON.stringify(MEMORY_MARK + '：先核对来源与预算。')}
      form.querySelector('[name="enabled"]').checked = false
      form.querySelector('[name="title"]').dispatchEvent(new Event('input', { bubbles: true }))
      form.querySelector('[name="content"]').dispatchEvent(new Event('input', { bubbles: true }))
      form.querySelector('[data-ctx-memory-action="save"]').click()
    })()`)
    await waitFor(async () => cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].some((el) => el.textContent.includes('UI 记忆'))`), 10000)
    await sleep(120)
    const list1 = await api('project_memory_list', { id: sessionId })
    const created = list1.items.find((x) => x.title === 'UI 记忆')
    ok('UI 新建记忆默认停用并持久化到用户数据区', !!created && created.enabled === false && created.content.includes(MEMORY_MARK) && list1.items.length === 1, JSON.stringify(list1.items.map((x) => ({ title: x.title, enabled: x.enabled }))))
    const row1 = await cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].find((el) => el.textContent.includes('UI 记忆'))?.textContent || ''`)
    ok('记忆列表显示停用/字符/预览编辑删除入口', row1.includes('已停用') && row1.includes('字符') && row1.includes('预览') && row1.includes('编辑') && row1.includes('启用') && row1.includes('删除'), row1)

    let req = await turn(sessionId, '记忆停用请求')
    ok('记忆默认停用：真实模型请求含规则但不含记忆', systemText(req).includes(RULE_MARK) && !systemText(req).includes(MEMORY_MARK))

    console.log('— UI 启用记忆 → 真实下一轮请求注入；上下文 popover 展示来源/预算 —')
    await cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].find((el) => el.textContent.includes('UI 记忆'))?.querySelector('[data-ctx-memory-action="toggle"]')?.click()`)
    await waitFor(async () => cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].find((el) => el.textContent.includes('UI 记忆'))?.textContent.includes('已启用')`), 10000)
    await sleep(120)
    const enabledList = await api('project_memory_list', { id: sessionId })
    ok('UI 显式启用记忆并写入持久化状态', enabledList.items.find((x) => x.title === 'UI 记忆')?.enabled === true)
    req = await turn(sessionId, '记忆启用请求')
    const sys = systemText(req)
    ok('启用后真实下一轮请求含规则与记忆且规则在前', sys.includes(RULE_MARK) && sys.includes(MEMORY_MARK) && sys.indexOf(RULE_MARK) < sys.indexOf(MEMORY_MARK), JSON.stringify({ rule: sys.indexOf(RULE_MARK), mem: sys.indexOf(MEMORY_MARK) }))
    const usage = await api('context_usage', { id: sessionId })
    ok('context_usage 字符预算/来源/固定项真实且不含记忆正文', usage.chars?.instructions?.enabled === true && usage.chars.instructions.budget.used > 0 && usage.chars.memory?.items?.some((x) => x.title === 'UI 记忆' && x.chars > 0) && usage.pinned?.some((p) => p.kind === 'memory') && !JSON.stringify(usage).includes(MEMORY_MARK), JSON.stringify({ instr: usage.chars?.instructions?.budget, mem: usage.chars?.memory?.budget }))
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="closesettings"]')?.click()`)
    await waitFor(async () => cdp.eval(`!modal.open`))
    await sleep(160)
    await cdp.eval(`document.querySelector('[data-a="context"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-popover .ctx-ui')`), 10000)
    await sleep(180)
    const pop = await cdp.eval(`({ text: document.querySelector('.ctx-popover')?.textContent || '', html: document.querySelector('.ctx-popover')?.innerHTML || '' })`)
    ok('上下文 popover 接入 ContextUI 并展示规则/记忆字符预算与固定项', pop.text.includes('模型窗口') && pop.text.includes('规则预算') && pop.text.includes('记忆预算') && pop.text.includes('UI 记忆') && pop.text.includes('已固定项') && pop.text.includes('压缩状态') && !pop.html.includes(MEMORY_MARK), pop.text.slice(0, 600))
    ok('上下文 popover 不显示记忆正文', !pop.text.includes(MEMORY_MARK))
    await shot('context-popover')
    await cdp.eval(`document.querySelector('[data-a="context"]')?.focus()`)
    await pressKey('Escape', 'Escape', 27)
    const popClosed = await cdp.eval(`({ open: !!document.querySelector('.ctx-popover:not(.closing)'), focus: document.activeElement?.dataset?.a || '' })`)
    ok('上下文 popover Escape 关闭并回焦触发按钮', !popClosed.open && popClosed.focus === 'context', JSON.stringify(popClosed))

    console.log('— 重开设置保留记忆；编辑后下一轮生效 —')
    await openProjectSettings()
    await waitMemoryLoaded()
    const reopenedText = await cdp.eval(`document.querySelector('#projectMemoryMount')?.textContent || ''`)
    ok('关闭重开设置后记忆列表/启用状态仍从后端加载', reopenedText.includes('UI 记忆') && reopenedText.includes('已启用'), reopenedText.slice(0, 300))
    await cdp.eval(`document.querySelector('#projectMemoryMount')?.scrollIntoView({ block: 'start' })`)
    await sleep(140)
    await shot('project-memory')
    await cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].find((el) => el.textContent.includes('UI 记忆'))?.querySelector('[data-ctx-memory-action="preview"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#projectMemoryMount [data-ctx-memory-preview]')`))
    const previewText = await cdp.eval(`document.querySelector('#projectMemoryMount [data-ctx-memory-preview]')?.textContent || ''`)
    ok('记忆预览显示正文并保留下轮发送范围说明', previewText.includes(MEMORY_MARK) && previewText.includes('预览 · UI 记忆'), previewText.slice(0, 240))
    await cdp.eval(`document.querySelector('#projectMemoryMount [data-ctx-memory-preview] [data-ctx-memory-action="close-preview"]')?.click()`)
    await waitFor(async () => cdp.eval(`!document.querySelector('#projectMemoryMount [data-ctx-memory-preview]')`))
    await cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].find((el) => el.textContent.includes('UI 记忆'))?.querySelector('[data-ctx-memory-action="edit"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#projectMemoryMount [data-ctx-memory-form]')`))
    await cdp.eval(`(() => {
      const form = document.querySelector('#projectMemoryMount [data-ctx-memory-form]')
      form.querySelector('[name="title"]').value = 'UI 记忆（更新）'
      form.querySelector('[name="content"]').value = ${JSON.stringify(MEMORY_MARK_UPDATED + '：更新后的记忆。')}
      form.querySelector('[name="title"]').dispatchEvent(new Event('input', { bubbles: true }))
      form.querySelector('[name="content"]').dispatchEvent(new Event('input', { bubbles: true }))
      form.querySelector('[data-ctx-memory-action="save"]').click()
    })()`)
    await waitFor(async () => cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].some((el) => el.textContent.includes('UI 记忆（更新）'))`), 10000)
    await sleep(120)
    req = await turn(sessionId, '记忆更新请求')
    ok('UI 编辑记忆后下一轮请求只含更新内容', systemText(req).includes(MEMORY_MARK_UPDATED) && !systemText(req).includes(MEMORY_MARK + '：先核对'), systemText(req).slice(-400))

    console.log('— 窄屏 120% 记忆区/上下文 popover —')
    await setViewport(1024, 680)
    await cdp.eval(`document.documentElement.style.setProperty('--ui-scale', '1.2')`)
    await sleep(160)
    await waitMemoryLoaded()
    await cdp.eval(`document.querySelector('#projectMemoryMount')?.scrollIntoView({ block: 'start' })`)
    await sleep(160)
    const narrowMemory = await cdp.eval(`(() => {
      const m = document.querySelector('#modal.settings-modal'); const r = m.getBoundingClientRect()
      const mem = document.querySelector('#projectMemoryMount .ctx-ui-memory'); const mr = mem?.getBoundingClientRect()
      const body = m.querySelector('.settings-body')
      const row = document.querySelector('#projectMemoryMount .ctx-ui-memory-row')
      return { modal: [Math.round(r.width), Math.round(r.height), Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], memWidth: Math.round(mr?.width || 0), bodyOverflow: body.scrollWidth > body.clientWidth + 1, rowVisible: !!row && row.getBoundingClientRect().width > 0 && row.getBoundingClientRect().right <= r.right + 1 }
    })()`)
    ok('1024×680/120% 记忆区在设置弹窗内无横向溢出', narrowMemory.modal[0] <= 1024 && narrowMemory.modal[1] <= 680 && narrowMemory.modal[2] >= 0 && narrowMemory.modal[3] >= 0 && narrowMemory.modal[4] <= 1024 && narrowMemory.modal[5] <= 680 && !narrowMemory.bodyOverflow && narrowMemory.rowVisible && narrowMemory.memWidth > 0, JSON.stringify(narrowMemory))
    await shot('project-memory-1024-120')
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="closesettings"]')?.click()`)
    await waitFor(async () => cdp.eval(`!modal.open`))
    await sleep(160)
    await cdp.eval(`document.querySelector('[data-a="context"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-popover .ctx-ui')`), 10000)
    await sleep(160)
    const narrowPop = await cdp.eval(`(() => {
      const p = document.querySelector('.ctx-popover'); const r = p.getBoundingClientRect()
      return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), overflow: p.scrollWidth > p.clientWidth + 1, hasMemory: p.textContent.includes('记忆预算') }
    })()`)
    ok('1024×680/120% 上下文 popover 位于视口内且无横向溢出', narrowPop.left >= 0 && narrowPop.top >= 0 && narrowPop.right <= 1024 && narrowPop.bottom <= 680 && !narrowPop.overflow && narrowPop.hasMemory, JSON.stringify(narrowPop))
    await shot('context-popover-1024-120')
    await pressKey('Escape', 'Escape', 27)
    await cdp.eval(`document.documentElement.style.removeProperty('--ui-scale')`)
    await setViewport(1440, 900)
    await sleep(120)

    console.log('— 权限撤销：下一轮不注入记忆；重开保留；删除后不再注入 —')
    await openProjectSettings()
    await waitMemoryLoaded()
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="projectpolicytoggle"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy-title .tag.gray') && !document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    await waitMemoryLoaded()
    const revokedUi = await cdp.eval(`document.querySelector('#projectMemoryMount')?.textContent || ''`)
    ok('撤销项目授权后记忆区提示不发送但条目仍可管理', revokedUi.includes('项目规则尚未授权') && revokedUi.includes('不会读取或发送') && revokedUi.includes('UI 记忆（更新）'), revokedUi.slice(0, 400))
    req = await turn(sessionId, '撤销后请求')
    ok('撤销项目授权后下一轮真实请求不含规则/记忆', !systemText(req).includes(RULE_MARK) && !systemText(req).includes(MEMORY_MARK_UPDATED) && !systemText(req).includes(MEMORY_MARK))
    const usageRevoked = await api('context_usage', { id: sessionId })
    ok('撤销后 context_usage 如实标记未启用/不注入', usageRevoked.chars?.instructions?.enabled === false && (usageRevoked.chars?.memory?.items || []).length === 0, JSON.stringify({ i: usageRevoked.chars?.instructions?.enabled, m: usageRevoked.chars?.memory }))

    // Re-enable project, verify memory persists and injects again, then delete via UI.
    await cdp.eval(`document.querySelector('#modal.settings-modal [data-a="projectpolicytoggle"]')?.click()`)
    await waitFor(async () => cdp.eval(`!!document.querySelector('#modal.settings-modal .project-policy-title .tag.ok')`), 10000)
    req = await turn(sessionId, '重新授权请求')
    ok('重新启用项目后持久化记忆再次进入下一轮请求', systemText(req).includes(RULE_MARK) && systemText(req).includes(MEMORY_MARK_UPDATED))
    await waitMemoryLoaded()
    await cdp.eval(`[...document.querySelectorAll('#projectMemoryMount .ctx-ui-memory-row')].find((el) => el.textContent.includes('UI 记忆（更新）'))?.querySelector('[data-ctx-memory-action="delete"]')?.click()`)
    await waitFor(async () => cdp.eval(`document.querySelector('#projectMemoryMount')?.textContent.includes('还没有项目记忆')`), 10000)
    await sleep(120)
    req = await turn(sessionId, '删除后请求')
    ok('UI 删除记忆后下一轮请求不再注入记忆（规则仍在）', systemText(req).includes(RULE_MARK) && !systemText(req).includes(MEMORY_MARK_UPDATED) && !systemText(req).includes(MEMORY_MARK))
    ok('项目记忆已从用户数据区删除', (await api('project_memory_list', { id: sessionId })).items.length === 0)

    console.log('  截图目录: ' + shotsDir)
  } catch (error) {
    fail++
    console.log('  ✗ 异常:', error.stack || error.message)
    if (serverLog) console.log('--- server log ---\n' + serverLog.slice(-2000))
    if (chromeLog) console.log('--- chrome log ---\n' + chromeLog.slice(-2000))
  } finally {
    cdp?.close()
    if (chrome) {
      chrome.kill('SIGTERM')
      await new Promise((resolve) => { if (chrome.exitCode != null) resolve(); else chrome.once('exit', resolve) })
    }
    if (server) {
      server.kill('SIGTERM')
      await new Promise((resolve) => { if (server.exitCode != null) resolve(); else server.once('exit', resolve) })
    }
    if (stub) await stub.close().catch(() => {})
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(chromeProfile, { recursive: true, force: true })
  }
}
await main()
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
