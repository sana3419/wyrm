// 图片闭环（第二阶段 01）B 线真实验收：真实 Host 子进程 + 无头 Chrome（CDP）+ 隔离 HOME/WYRM_HOME/端口 4720–4729。
// 覆盖：生产加载（index.html 的 image-viewer.js/.css，不注入替代样式）、位图产物与 Markdown 图片统一进入右栏查看器、
// 缩放/平移/适配/1:1/键盘复位/多图切换/下载、错误与安全拒绝（SVG/远程 URL/超 8MB/缺失文件）、切会话保护、
// ImageActions 加入输入与复制反馈、深色主题、1024×680 与 120% 倍率下的适配与可操作。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const ROOTP = path.resolve(import.meta.dirname, '..')
const PORT_RANGE = [4720, 4721, 4722, 4723, 4724, 4725, 4726, 4727, 4728, 4729]
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-iv-'))
const chromeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-iv-chrome-'))
const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-iv-proj-'))
fs.writeFileSync(path.join(home, 'models-dev.json'), '{}')
let pass = 0, fail = 0
const ok = (name, condition, detail = {}) => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, JSON.stringify(detail).slice(0, 700)) }
}

// ── 最小 PNG 生成（zlib deflate + CRC32；level 0 用于生成 >8MB 大图）───────────
function crc32(buf) {
  let crc = 0xffffffff
  for (let n = 0; n < buf.length; n++) {
    let c = (crc ^ buf[n]) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function makePng(w, h, color = [200, 60, 60], level = 9) {
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    const off = y * (w * 4 + 1)
    for (let x = 0; x < w; x++) {
      raw[off + 1 + x * 4] = color[0]
      raw[off + 2 + x * 4] = color[1]
      raw[off + 3 + x * 4] = color[2]
      raw[off + 4 + x * 4] = 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level })), pngChunk('IEND', Buffer.alloc(0)),
  ])
}
const pngA = makePng(400, 300, [200, 60, 60])
const pngB = makePng(800, 200, [60, 160, 90])
const pngC = makePng(200, 800, [60, 90, 200])
const pngHuge = makePng(1700, 1700, [120, 120, 120], 0) // > 8MB（预览上限）
fs.writeFileSync(path.join(projDir, 'imgA.png'), pngA)
fs.writeFileSync(path.join(projDir, 'imgB.png'), pngB)
fs.writeFileSync(path.join(projDir, 'imgC.png'), pngC)
fs.writeFileSync(path.join(projDir, 'huge.png'), pngHuge)
const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>'

// ── 隔离会话数据（真实 Host 读取 workspace.json）──────────────────────────────
const now = Date.now()
const baseSession = (id, title, cwd, extra = {}) => ({
  id, title, cwd, updated: now, activityAt: now, createdAt: now - 60000,
  deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null,
  resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages: [], plan: [], planRevision: 0, children: [], runs: [], ...extra,
})
const sessionA = '11111111-1111-4111-8111-111111111111'
const sessionB = '22222222-2222-4222-8222-222222222222'
const artPngA = { id: 'art-img-1', type: 'image/png', meta: { name: 'chart-a.png', encoding: 'base64' }, content: pngA.toString('base64') }
const artPngB = { id: 'art-img-2', type: 'image/png', meta: { name: 'chart-b.png', encoding: 'base64' }, content: pngB.toString('base64') }
const artSvg = { id: 'art-svg-1', type: 'image/svg+xml', meta: { name: 'diagram.svg', encoding: 'base64' }, content: Buffer.from(svgText).toString('base64') }
const sessA = baseSession(sessionA, '图片闭环验收', projDir, {
  messages: [
    // 两轮：第 1 轮最终回复含 Markdown 本地图片（轮次最终回复默认可见）；第 2 轮的独立图片产物默认在过程之外可见（.turn-artifact）。
    { role: 'user', text: '看看这些图片' },
    { role: 'assistant', text: '本地图片：![甲图](imgA.png) 和 ![乙图](imgB.png)' },
    { role: 'user', text: '看看产物' },
    { role: 'assistant', text: '位图产物一', artifact: artPngA },
    { role: 'assistant', text: '位图产物二', artifact: artPngB },
    { role: 'assistant', text: '矢量图产物', artifact: artSvg },
  ],
})
const sessB = baseSession(sessionB, '另一会话', projDir, { messages: [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'world' }] })
fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({
  sessions: [sessA, sessB],
  config: { mode: 'ask', write: false, shell: false },
  projects: [{ cwd: projDir, name: 'img-proj' }],
}, null, 2))

async function freePort(exclude = new Set()) {
  for (const port of PORT_RANGE) {
    if (exclude.has(port)) continue
    const okPort = await new Promise((resolve) => {
      const server = net.createServer()
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
    })
    if (okPort) return port
  }
  throw Error('4720–4729 端口均被占用')
}
let host = null, hostLog = ''
async function startHost(port) {
  host = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: ROOTP,
    env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', SHELL: '/bin/bash' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  host.stdout.on('data', (chunk) => { hostLog += chunk })
  host.stderr.on('data', (chunk) => { hostLog += chunk })
  for (let i = 0; i < 300; i++) {
    if (host.exitCode != null) throw Error('Host 提前退出: ' + hostLog.slice(-2000))
    try { const r = await fetch('http://127.0.0.1:' + port + '/state'); if (r.ok) return } catch {}
    await delay(100)
  }
  throw Error('Host 启动超时: ' + hostLog.slice(-2000))
}
async function stopHost() {
  if (!host || host.exitCode != null) return
  host.kill('SIGTERM')
  await Promise.race([once(host, 'exit'), delay(3000)])
  if (host.exitCode == null) { host.kill('SIGKILL'); await once(host, 'exit').catch(() => {}) }
}
let chrome = null
async function startChrome(port, cdpPort, url) {
  const bin = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((name) => {
    try { return fs.existsSync('/usr/bin/' + name) || fs.existsSync('/usr/local/bin/' + name) } catch { return false }
  })
  if (!bin) return false
  chrome = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--window-size=1440,900', '--user-data-dir=' + path.join(chromeHome, 'profile'),
    '--remote-debugging-port=' + cdpPort, url,
  ], { env: { ...process.env, HOME: chromeHome, USERPROFILE: chromeHome }, stdio: ['ignore', 'ignore', 'pipe'] })
  chrome.stderr.on('data', () => {})
  for (let i = 0; i < 150; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + cdpPort + '/json/list')
      if (r.ok) {
        const list = await r.json()
        const page = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:' + port))
        if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
      }
    } catch {}
    await delay(100)
  }
  throw Error('Chrome CDP 未就绪')
}
async function stopChrome() {
  if (!chrome || chrome.exitCode != null) return
  chrome.kill('SIGTERM')
  await Promise.race([once(chrome, 'exit'), delay(3000)])
  if (chrome.exitCode == null) { chrome.kill('SIGKILL'); await once(chrome, 'exit').catch(() => {}) }
}

class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.seq = 0; this.pending = new Map(); this.exceptions = [] }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve()
      this.ws.onerror = () => reject(Error('CDP WebSocket 连接失败'))
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data)
        if (msg.method === 'Runtime.exceptionThrown') this.exceptions.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'exception')
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id)
          this.pending.delete(msg.id)
          if (msg.error) rej(Error(msg.error.message)); else res(msg.result)
        }
      }
    })
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw Error('页面执行失败: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text))
    return r.result.value
  }
  async waitFor(expression, label, ms = 15000) {
    const deadline = Date.now() + ms
    let last
    while (Date.now() < deadline) {
      try { last = await this.eval(expression); if (last) return last } catch (e) { last = e.message }
      await delay(120)
    }
    throw Error('等待超时: ' + label + ' — ' + JSON.stringify(last))
  }
  async click(selector) {
    const rect = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    if (!rect) throw Error('未找到元素: ' + selector)
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await delay(180)
  }
  async drag(x0, y0, x1, y1, steps = 4) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 })
    for (let i = 1; i <= steps; i++) {
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps, button: 'left', buttons: 1 })
      await delay(20)
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 })
    await delay(120)
  }
  async wheel(x, y, deltaY) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY })
    await delay(150)
  }
  async press(key, code, vk) {
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
    await delay(120)
  }
  async pressMod(key, code, vk) {
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
    await delay(120)
  }
  close() { try { this.ws.close() } catch {} }
}

const api = async (port, action, params = {}) => {
  const response = await fetch('http://127.0.0.1:' + port + '/api', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }), signal: AbortSignal.timeout(30000),
  }).catch(() => null)
  if (!response) return { error: '连接关闭或超时' }
  const j = await response.json()
  const payload = j.payload ?? {}
  return response.ok ? payload : { error: payload.error || '请求失败', code: payload.code }
}

// 页面内查看器几何：视口/图片矩形（视觉 px）、状态（ImageViewer.getState）、布局缩放 Z
const geomExpr = `(() => {
  const vp = document.querySelector('#inspector .iv-viewport')
  const img = document.querySelector('#inspector .iv-image')
  const st = window.ImageViewer?.getState?.()
  if (!vp) return null
  const vr = vp.getBoundingClientRect()
  const ir = img ? img.getBoundingClientRect() : null
  const Z = vp.clientWidth ? vr.width / vp.clientWidth : 1
  return {
    Z, view: st?.view ? { scale: st.view.scale, tx: st.view.tx, ty: st.view.ty, mode: st.view.mode, natural: st.view.natural } : null,
    index: st?.index, count: st?.images?.length,
    zoomLabel: document.querySelector('#inspector [data-iv-zoom]')?.textContent || '',
    countLabel: document.querySelector('#inspector [data-iv-count]')?.textContent || '',
    vp: { l: vr.left, t: vr.top, r: vr.right, b: vr.bottom, w: vr.width, h: vr.height },
    img: ir ? { l: ir.left, t: ir.top, r: ir.right, b: ir.bottom, w: ir.width, h: ir.height } : null,
    nat: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
    error: document.querySelector('#inspector .iv-state.iv-error')?.textContent || '',
    loading: !!document.querySelector('#inspector .iv-state[data-iv-state="loading"]'),
    mode: !!document.querySelector('#inspector .pv-image-mode'),
    inViewport: !!ir && ir.left >= vr.left - 2 && ir.top >= vr.top - 2 && ir.right <= vr.right + 2 && ir.bottom <= vr.bottom + 2,
    centered: !!ir && Math.abs((ir.left + ir.right) / 2 - (vr.left + vr.right) / 2) <= 3 && Math.abs((ir.top + ir.bottom) / 2 - (vr.top + vr.bottom) / 2) <= 3,
  }
})()`

let cdp = null
try {
  const port = await freePort()
  const cdpPort = await freePort(new Set([port]))
  await startHost(port)
  const wsUrl = await startChrome(port, cdpPort, 'http://127.0.0.1:' + port + '/')
  if (!wsUrl) { console.log('  - 未找到 Chrome/Chromium，跳过浏览器验收'); process.exitCode = 0; throw Object.assign(Error('skip'), { skip: true }) }
  cdp = new CDP(wsUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas !== 'undefined' && !!window.lucide && typeof id !== 'undefined'", '应用脚本就绪')
  await cdp.eval(`localStorage.wyrmId = ${JSON.stringify(sessionA)}; localStorage.wyrmAppearance = JSON.stringify({ theme: 'light' }); location.reload()`)
  await cdp.waitFor("document.readyState === 'complete' && !!window.ImageViewer && !!window.ImageActions && !!window.OutputUI && !!window.PreviewWorkspace && typeof id !== 'undefined' && id === " + JSON.stringify(sessionA), '图片闭环模块就绪（生产加载）')
  await cdp.eval("localStorage.wyrmFlowPanels = '{}'; true")

  // ── 1. 生产加载（不注入替代样式）──────────────────────────────────────────
  console.log('— 生产加载 / 统一渲染 —')
  const prod = await cdp.eval(`(() => ({
    ivJs: [...document.scripts].some((s) => (s.src || '').endsWith('/image-viewer.js')),
    ivCss: [...document.styleSheets].some((s) => (s.href || '').endsWith('/image-viewer.css')),
    ivApi: typeof window.ImageViewer?.open === 'function' && typeof window.ImageViewer?.inlineHtml === 'function' && typeof window.ImageViewer?.download === 'function',
    actions: typeof (window.ImageActions?.attach || window.ImageActions?.addToInput) === 'function' && typeof (window.ImageActions?.copy || window.ImageActions?.copyImage) === 'function',
    temp: !!document.getElementById('fx-temp-zoom'),
  }))()`)
  ok('index.html 已加载 image-viewer.js/.css，ImageViewer 与 ImageActions 可用（无测试注入）', prod.ivJs && prod.ivCss && prod.ivApi && prod.actions && !prod.temp, prod)

  // 等待 Markdown 图片（A 的 output-ui）与产物图片（B 的 views.js）渲染完成
  await cdp.waitFor("document.querySelectorAll('#messages .iv-inline').length >= 2 && document.querySelectorAll('#messages .out-image-fig[data-out-state=\"ready\"]').length >= 2", '内联图片与 Markdown 图片就绪', 15000)
  const feedInfo = await cdp.eval(`(() => ({
    inline: [...document.querySelectorAll('#messages .iv-inline')].map((f) => ({ img: !!f.querySelector('.iv-inline-img'), src: (f.querySelector('.iv-inline-img')?.getAttribute('src') || '').slice(0, 22), name: f.querySelector('figcaption .ellipsis')?.textContent || '' })),
    media: document.querySelectorAll('#messages img.media').length,
    outFigs: [...document.querySelectorAll('#messages .out-image-fig')].map((f) => ({ state: f.dataset.outState, alt: f.querySelector('.out-image-alt')?.textContent || '', src: (f.querySelector('img')?.getAttribute('src') || '').slice(0, 22) })),
  }))()`)
  ok('位图产物由 views.js 统一渲染为 .iv-inline（2 张，data:image/png）', feedInfo.inline.length === 2 && feedInfo.inline.every((x) => x.img && x.src.startsWith('data:image/png;base64')) && feedInfo.inline.some((x) => x.name === 'chart-a.png'), feedInfo)
  ok('SVG 产物不进入图片查看器（保持既有 img.media 安全路径）', feedInfo.media === 1, feedInfo)
  ok('Markdown 本地图片由 A 渲染为受控图片（2 张就绪，保留 alt）', feedInfo.outFigs.length === 2 && feedInfo.outFigs.every((x) => x.state === 'ready' && x.src.startsWith('data:image/png;base64')) && feedInfo.outFigs[0].alt === '甲图' && feedInfo.outFigs[1].alt === '乙图', feedInfo)
  // 产品行为验收：不展开任何 details（过程默认关闭）时，独立图片产物与最终回复图片默认可见、唯一且可直接单击。
  const feedVisible = await cdp.eval(`(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.getClientRects().length > 0 }
    const inlines = [...document.querySelectorAll('#messages .iv-inline-open')]
    const visInlines = inlines.filter(visible)
    const figs = [...document.querySelectorAll('#messages .out-image-fig .out-image-img')]
    const visFigs = figs.filter(visible)
    return {
      openDetails: document.querySelectorAll('#messages details[open]').length,
      processOpen: document.querySelectorAll('#messages details.turn-process[open]').length,
      totalInlines: inlines.length, visibleInlines: visInlines.length,
      visibleInlineNames: visInlines.map((b) => (b.getAttribute('aria-label') || '')),
      figsTotal: figs.length, visibleFigs: visFigs.length,
      svgVisible: [...document.querySelectorAll('#messages img.media')].filter(visible).length,
    }
  })()`)
  ok('过程详情默认关闭（未展开任何 details）时：独立图片产物默认可见且唯一（2 张 .iv-inline 均可见，各出现一次）', feedVisible.processOpen === 0 && feedVisible.totalInlines === 2 && feedVisible.visibleInlines === 2 && feedVisible.visibleInlineNames.filter((n) => n.includes('chart-a.png')).length === 1 && feedVisible.visibleInlineNames.filter((n) => n.includes('chart-b.png')).length === 1, feedVisible)
  ok('默认关闭过程时：最终回复的 2 张 Markdown 图片与 SVG 安全图均可见（无需展开）', feedVisible.figsTotal === 2 && feedVisible.visibleFigs === 2 && feedVisible.svgVisible === 1, feedVisible)

  // ── 2. 产物图片 → 右栏统一查看器（复用右栏展开 terminalMax）─────────────────
  console.log('— 产物图片 → 右栏查看器 —')
  const closedBeforeClick = await cdp.eval("document.querySelectorAll('#messages details.turn-process[open]').length")
  await cdp.click('#messages .iv-inline-open')
  await cdp.waitFor("!!document.querySelector('#inspector .pv-image-mode .iv-image') && document.querySelector('#inspector .iv-image').naturalWidth === 400", '产物图片在右栏查看器打开', 10000)
  ok('无需展开任何 details 即可单击独立图片产物打开查看器', closedBeforeClick === 0)
  await delay(300)
  const openArt = await cdp.eval(`(() => {
    const g = ${geomExpr}
    const layout = document.querySelector('#layout')
    const toolbar = document.querySelector('#inspector .pv-actions')
    return { ...g, maximized: layout.classList.contains('terminal-max'),
      actions: [...toolbar.querySelectorAll('[data-pv-action],[data-a]')].map((b) => b.dataset.pvAction || b.dataset.a),
      meta: document.querySelector('#inspector .pv-meta')?.textContent || '', title: document.querySelector('#inspector .pv-title b')?.textContent || '',
      hasOldImg: !!document.querySelector('#inspector .pv-content .pv-image'), shell: !!document.querySelector('#inspector .pv-image-mode .iv-shell') }
  })()`)
  ok('点击产物图片在右栏打开统一查看器（复用右栏展开，不新建弹窗）', openArt.mode && openArt.shell && openArt.maximized && !openArt.hasOldImg && openArt.title === 'chart-a.png', openArt)
  ok('查看器工具栏含 复制图片/下载/添加到对话/最大化/关闭 与产物定位', ['copy-image', 'download', 'chat', 'maximize', 'close', 'artifactopen'].every((a) => openArt.actions.includes(a)), openArt.actions)
  ok('初始为适配视图：图片完整在视口内且居中，缩放标签与状态一致', openArt.inViewport && openArt.centered && openArt.view?.mode === 'fit' && Math.abs(openArt.view.scale - parseFloat(openArt.zoomLabel) / 100) < 0.011 && openArt.nat.w === 400 && openArt.nat.h === 300, openArt)
  ok('页脚元信息显示类型/大小', openArt.meta.includes('image/png') && openArt.meta.includes('bytes'), openArt.meta)

  // 1:1 / 放大 / 滚轮锚点 / 平移 / 键盘复位
  await cdp.click('#inspector [data-iv-action="actual"]')
  await delay(200)
  const actual = await cdp.eval(geomExpr)
  ok('点击 1:1 → 缩放 100% 且图片按原始像素显示（400px 宽 × Z）', actual.view.mode === 'actual' && Math.abs(actual.view.scale - 1) < 0.001 && Math.abs(actual.img.w - 400 * actual.Z) < 2.5 && actual.zoomLabel === '100%', actual)
  await cdp.click('#inspector [data-iv-action="zoom-in"]')
  await delay(150)
  const zoomed = await cdp.eval(geomExpr)
  ok('点击放大 → 比例 ×1.2，标签同步', Math.abs(zoomed.view.scale - 1.2) < 0.001 && zoomed.zoomLabel === '120%' && zoomed.view.mode === 'free', zoomed)
  // 滚轮以光标为锚点：缩放前后光标下的图片自然坐标不变
  const wheelAnchor = await cdp.eval(`(() => {
    const vp = document.querySelector('#inspector .iv-viewport'), img = document.querySelector('#inspector .iv-image')
    const vr = vp.getBoundingClientRect(), Z = vr.width / vp.clientWidth
    const cx = vr.left + vr.width * 0.32, cy = vr.top + vr.height * 0.4
    const nat = (v) => ({ x: ((cx - vr.left) / Z - (vp.clientWidth / 2 + v.tx - img.naturalWidth * v.scale / 2)) / v.scale, y: ((cy - vr.top) / Z - (vp.clientHeight / 2 + v.ty - img.naturalHeight * v.scale / 2)) / v.scale })
    return { cx, cy, before: nat(window.ImageViewer.getState().view) }
  })()`)
  await cdp.eval("window.__wheels = []; document.querySelector('#inspector .iv-viewport').addEventListener('wheel', (e) => window.__wheels.push({ x: e.clientX, y: e.clientY, dy: e.deltaY }), { capture: true, once: true }); true")
  await cdp.wheel(wheelAnchor.cx, wheelAnchor.cy, -120)
  const wheelDbg = await cdp.eval("({ wheels: window.__wheels, tx: window.ImageViewer.getState().view.tx, ty: window.ImageViewer.getState().view.ty })")
  const wheelAfter = await cdp.eval(`(() => {
    const vp = document.querySelector('#inspector .iv-viewport'), img = document.querySelector('#inspector .iv-image')
    const vr = vp.getBoundingClientRect(), Z = vr.width / vp.clientWidth
    const cx = ${wheelAnchor.cx}, cy = ${wheelAnchor.cy}
    const v = window.ImageViewer.getState().view
    const x = ((cx - vr.left) / Z - (vp.clientWidth / 2 + v.tx - img.naturalWidth * v.scale / 2)) / v.scale
    const y = ((cy - vr.top) / Z - (vp.clientHeight / 2 + v.ty - img.naturalHeight * v.scale / 2)) / v.scale
    return { scale: v.scale, after: { x, y }, label: document.querySelector('#inspector [data-iv-zoom]').textContent }
  })()`)
  ok('滚轮缩放：以光标处为锚点（自然坐标偏移 ≤ 1.5px），比例 ×1.12', wheelAfter.scale > zoomed.view.scale * 1.1 && Math.abs(wheelAfter.after.x - wheelAnchor.before.x) < 1.5 && Math.abs(wheelAfter.after.y - wheelAnchor.before.y) < 1.5 && wheelAfter.label === Math.round(wheelAfter.scale * 100) + '%', { before: wheelAnchor, after: wheelAfter, dbg: wheelDbg })
  // 平移：先复位居中，再放大到超出视口后拖动图片（视觉位移按 Z 换算）
  await cdp.click('#inspector [data-iv-action="fit"]')
  await delay(120)
  for (let i = 0; i < 4; i++) { await cdp.click('#inspector [data-iv-action="zoom-in"]'); await delay(120) }
  const beforePan = await cdp.eval(geomExpr)
  const panStart = { x: beforePan.vp.l + beforePan.vp.w / 2, y: beforePan.vp.t + beforePan.vp.h / 2 }
  await cdp.drag(panStart.x, panStart.y, panStart.x + 60, panStart.y + 40)
  const afterPan = await cdp.eval(geomExpr)
  ok('拖动平移：放大到超出视口后图片跟随指针移动约 (+60, +40) 视觉像素', beforePan.img.w > beforePan.vp.w && Math.abs(afterPan.img.l - beforePan.img.l - 60) <= 3 && Math.abs(afterPan.img.t - beforePan.img.t - 40) <= 3, { before: beforePan.img, after: afterPan.img })
  // 键盘：0/r 复位适配、1 1:1、+/- 缩放
  await cdp.press('0', 'Digit0', 48)
  const keyFit = await cdp.eval(geomExpr)
  ok('键盘 0 → 复位适配（完整可见且居中）', keyFit.view.mode === 'fit' && keyFit.inViewport && keyFit.centered, keyFit)
  await cdp.press('1', 'Digit1', 49)
  const keyActual = await cdp.eval(geomExpr)
  ok('键盘 1 → 1:1', keyActual.view.mode === 'actual' && Math.abs(keyActual.view.scale - 1) < 0.001, keyActual)
  await cdp.press('=', 'Equal', 187)
  const keyPlus = await cdp.eval(geomExpr)
  ok('键盘 + → 放大', keyPlus.view.scale > 1.19 && keyPlus.view.mode === 'free', keyPlus)
  await cdp.press('-', 'Minus', 189)
  await cdp.press('-', 'Minus', 189)
  const keyMinus = await cdp.eval(geomExpr)
  ok('键盘 - → 缩小', keyMinus.view.scale < keyPlus.view.scale - 0.1, keyMinus)
  await cdp.press('r', 'KeyR', 82)
  const keyReset = await cdp.eval(geomExpr)
  ok('键盘 R → 复位适配', keyReset.view.mode === 'fit' && keyReset.inViewport && keyReset.centered, keyReset)

  // 复用右栏最大化：切换后重新适配，不丢查看器
  await cdp.click('#inspector [data-pv-action="maximize"]')
  await delay(350)
  const unmax = await cdp.eval(`(() => ({ ...${geomExpr}, maximized: document.querySelector('#layout').classList.contains('terminal-max') }))()`)
  await cdp.click('#inspector [data-pv-action="maximize"]')
  await delay(350)
  const remax = await cdp.eval(`(() => ({ ...${geomExpr}, maximized: document.querySelector('#layout').classList.contains('terminal-max') }))()`)
  ok('最大化切换沿用现有右栏展开，切换后适配视图仍完整可见', !unmax.maximized && unmax.inViewport && remax.maximized && remax.inViewport && remax.centered, { unmax, remax })

  // ── 3. 多图切换（A 的 Markdown 同消息图片组 → ImageViewer.open({owner, images, index})）──
  console.log('— 多图切换 —')
  await cdp.click('#inspector [data-pv-action="close"]')
  await delay(250)
  await cdp.click('#messages .out-image-fig .out-image-img')
  await cdp.waitFor("!!document.querySelector('#inspector .pv-image-mode .iv-image') && document.querySelector('#inspector [data-iv-count]')?.textContent.includes('/ 2')", 'Markdown 图片组在右栏打开（2 张）', 10000)
  await delay(300)
  const multiA = await cdp.eval(`(() => ({ ...${geomExpr}, alt: document.querySelector('#inspector .iv-image')?.getAttribute('alt') || '', thumbs: document.querySelectorAll('#inspector .iv-thumb').length, title: document.querySelector('#inspector .pv-title b')?.textContent || '', owner: window.ImageViewer.getState()?.ownerSessionId }))()`)
  ok('A→B：同消息两张 Markdown 图片一起进入查看器（计数 1/2，缩略条 2 项，owner 为当前会话）', multiA.count === 2 && multiA.index === 0 && multiA.countLabel === '1 / 2' && multiA.thumbs === 2 && multiA.nat.w === 400 && multiA.owner === sessionA && multiA.title === 'imgA.png' && multiA.alt === '甲图', multiA)
  await cdp.click('#inspector [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 800 && document.querySelector('#inspector [data-iv-count]')?.textContent === '2 / 2'", '切到第二张（800×200）', 10000)
  const multiB = await cdp.eval(geomExpr)
  ok('下一张按钮 → 2/2（800×200），切换后重新适配', multiB.index === 1 && multiB.nat.w === 800 && multiB.nat.h === 200 && multiB.view.mode === 'fit' && multiB.inViewport, multiB)
  await cdp.press('ArrowLeft', 'ArrowLeft', 37)
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 400 && document.querySelector('#inspector [data-iv-count]')?.textContent === '1 / 2'", '键盘 ← 回第一张', 10000)
  await cdp.press('End', 'End', 35)
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 800", '键盘 End → 最后一张', 10000)
  await cdp.press('Home', 'Home', 36)
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 400", '键盘 Home → 第一张', 10000)
  await cdp.click('#inspector .iv-thumb[data-iv-index="1"]')
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 800 && document.querySelector('#inspector [data-iv-count]')?.textContent === '2 / 2'", '点击缩略图切换', 10000)
  ok('键盘 Home/End/← 与缩略图点击均可切换图片', true)

  // 直接 API：3 张工作区图片（无内联 dataUri，走 preview_file 真实解析）
  await cdp.eval(`window.ImageViewer.open({ images: [
    { source: 'workspace', path: 'imgA.png', name: '甲图', mimeType: 'image/png' },
    { source: 'workspace', path: 'imgB.png', name: '乙图', mimeType: 'image/png' },
    { source: 'workspace', path: 'imgC.png', name: '丙图', mimeType: 'image/png' },
  ], index: 0, ownerSessionId: id }); true`)
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 400 && document.querySelector('#inspector [data-iv-count]')?.textContent === '1 / 3'", '三图打开（preview_file 解析）', 10000)
  await cdp.click('#inspector [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 800 && document.querySelector('#inspector [data-iv-count]')?.textContent === '2 / 3'", '第二张解析', 10000)
  await cdp.click('#inspector [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 200 && document.querySelector('#inspector .iv-image')?.naturalHeight === 800 && document.querySelector('#inspector [data-iv-count]')?.textContent === '3 / 3'", '第三张解析（200×800）', 10000)
  const third = await cdp.eval(geomExpr)
  await cdp.click('#inspector [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 400 && document.querySelector('#inspector [data-iv-count]')?.textContent === '1 / 3'", '末张 next 回绕到第一张', 10000)
  ok('三图：真实 preview_file 解析、竖图适配完整可见、next 回绕', third.inViewport && third.view.mode === 'fit' && third.nat.h === 800, third)

  // ── 4. 下载（统一入口；沿用既有受控读取）────────────────────────────────────
  console.log('— 下载 —')
  await cdp.eval(`(() => { window.__dl = []; window.__dlName = ''; const orig = URL.createObjectURL; URL.createObjectURL = (b) => { window.__dl.push({ size: b.size, type: b.type }); return orig.call(URL, b) }; HTMLAnchorElement.prototype.click = function () { window.__dlName = this.download }; return true })()`)
  const dlWorkspace = await cdp.eval("window.ImageViewer.download({ source: 'workspace', path: 'imgA.png', mimeType: 'image/png', name: 'imgA.png' }, { ownerSessionId: id })")
  await delay(300)
  const dl1 = await cdp.eval("({ dl: window.__dl.slice(), name: window.__dlName })")
  ok('下载工作区图片（download_file）→ PNG blob 大小与原文件一致', dlWorkspace === true && dl1.dl.length === 1 && dl1.dl[0].size === pngA.length && dl1.dl[0].type === 'image/png' && dl1.name === 'imgA.png', { dlWorkspace, dl1, expect: pngA.length })
  // 产物图片：打开产物查看器后点工具栏下载按钮
  await cdp.click('#inspector [data-pv-action="close"]')
  await delay(250)
  await cdp.eval("window.__dl = []; true")
  await cdp.click('#messages .iv-inline-open')
  await cdp.waitFor("!!document.querySelector('#inspector .pv-image-mode .iv-image')", '产物查看器再次打开', 10000)
  await delay(250)
  await cdp.click('#inspector [data-pv-action="download"]')
  await delay(500)
  const dl2 = await cdp.eval("({ dl: window.__dl.slice(), name: window.__dlName })")
  ok('工具栏下载按钮 → 产物 base64 导出为同名 PNG blob', dl2.dl.length === 1 && dl2.dl[0].size === pngA.length && dl2.dl[0].type === 'image/png' && dl2.name === 'chart-a.png', dl2)

  // ── 5. 错误态与安全拒绝 ─────────────────────────────────────────────────────
  console.log('— 错误态与安全拒绝 —')
  const openAndWaitError = async (label, expr, expectText) => {
    await cdp.eval(expr)
    await cdp.waitFor("!!document.querySelector('#inspector .iv-state.iv-error')", label, 10000)
    const g = await cdp.eval(geomExpr)
    ok(label + ' → 明确原因且保留文字，不显示图片', g.error.includes(expectText) && !g.img, { expectText, error: g.error, hasImg: !!g.img })
    return g
  }
  await openAndWaitError('缺失工作区图片', "window.ImageViewer.open({ images: [{ source: 'workspace', path: 'missing.png', name: '缺失图', mimeType: 'image/png' }], index: 0, ownerSessionId: id }); true", '缺失图')
  const errRetry = await cdp.eval("!!document.querySelector('#inspector [data-iv-action=\"retry\"]') && document.querySelector('#inspector .iv-state.iv-error').textContent.includes('missing.png')")
  ok('错误态保留 alt/名称与路径，并提供重试按钮', errRetry)
  await openAndWaitError('SVG 内联数据', "window.ImageViewer.open({ images: [{ source: 'data', dataUri: 'data:image/svg+xml;base64,PHN2Zy8+', mimeType: 'image/svg+xml', name: 'x.svg' }], index: 0, ownerSessionId: id }); true", 'SVG 仅走文本安全预览')
  await openAndWaitError('远程 URL 路径', "window.ImageViewer.open({ images: [{ source: 'workspace', path: 'https://example.com/a.png', mimeType: 'image/png', name: 'remote.png' }], index: 0, ownerSessionId: id }); true", '不接受远程 URL')
  await openAndWaitError('远程 URL 作为 dataUri', "window.ImageViewer.open({ images: [{ source: 'data', dataUri: 'https://example.com/a.png', mimeType: 'image/png', name: 'remote2.png' }], index: 0, ownerSessionId: id }); true", '仅支持受控图片数据')
  await openAndWaitError('file URL 路径', "window.ImageViewer.open({ images: [{ source: 'workspace', path: 'file:///etc/passwd', mimeType: 'image/png', name: 'local.png' }], index: 0, ownerSessionId: id }); true", '不接受远程 URL')
  await openAndWaitError('超过 8MB 的位图', "window.ImageViewer.open({ images: [{ source: 'workspace', path: 'huge.png', name: '超大图', mimeType: 'image/png' }], index: 0, ownerSessionId: id }); true", '超过 8MB 预览上限')
  await openAndWaitError('非位图 mime', "window.ImageViewer.open({ images: [{ source: 'data', dataUri: 'data:text/html;base64,PHNjcmlwdD4=', mimeType: 'text/html', name: 'x.html' }], index: 0, ownerSessionId: id }); true", '仅支持位图预览')
  const staleResolve = await cdp.eval("window.ImageViewer.resolve({ source: 'workspace', path: 'imgA.png', mimeType: 'image/png' }, { ownerSessionId: 'other-session' }).then((r) => ({ ok: r.ok, code: r.code, error: r.error }))")
  ok('owner 与当前会话不一致时解析被拒绝（OWNER_CHANGED）', staleResolve.ok === false && staleResolve.code === 'OWNER_CHANGED', staleResolve)
  // 错误态多图仍可切换：第一张缺失、第二张正常
  await cdp.eval("window.ImageViewer.open({ images: [{ source: 'workspace', path: 'missing.png', name: '缺失图', mimeType: 'image/png' }, { source: 'workspace', path: 'imgB.png', name: '乙图', mimeType: 'image/png' }], index: 0, ownerSessionId: id }); true")
  await cdp.waitFor("!!document.querySelector('#inspector .iv-state.iv-error')", '多图首张失败', 10000)
  await cdp.click('#inspector [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 800", '错误后切到第二张仍可查看', 10000)
  ok('多图第一张失败时切到第二张正常显示', true)

  // ── 6. ImageActions：加入输入 / 复制图片（D 提供动作与反馈）──────────────────
  console.log('— 加入输入 / 复制图片 —')
  await cdp.click('#inspector [data-pv-action="close"]')
  await delay(250)
  await cdp.click('#messages .iv-inline-open')
  await cdp.waitFor("!!document.querySelector('#inspector .pv-image-mode .iv-image')", '产物查看器打开（动作测试）', 10000)
  await delay(250)
  await cdp.click('#inspector [data-pv-action="chat"]')
  await cdp.waitFor("(typeof attList === 'function' ? attList().length : 0) >= 1", '添加到对话 → 待发送附件出现', 10000)
  const att = await cdp.eval("(() => { const list = attList(); return { n: list.length, items: list.map((x) => ({ name: x.name, mime: x.mimeType || x.mime, state: x.state || x.status })) } })()")
  ok('查看器「添加到对话」经 ImageActions.attach 写入待发送附件（image/png）', att.n === 1 && att.items[0].name === 'chart-a.png' && att.items[0].mime === 'image/png', att)
  await cdp.click('#inspector [data-pv-action="chat"]')
  await delay(900)
  const att2 = await cdp.eval("({ n: attList().length, toast: document.querySelector('#toast')?.textContent || '' })")
  ok('重复加入同来源图片不产生重复附件（D 去重提示）', att2.n === 1, att2)
  // 复制：stub 剪贴板成功
  await cdp.eval(`(() => {
    window.__clip = []
    window.ClipboardItem = class { constructor(items) { this.items = items } }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async (items) => { const it = items[0]; const types = Object.keys(it.items || {}); window.__clip.push({ types }); const blob = it.items ? it.items[types[0]] : null; if (blob) window.__clipType = blob.type } } })
    return true
  })()`)
  await cdp.click('#inspector [data-pv-action="copy-image"]')
  await delay(900)
  const copyOk = await cdp.eval("({ clip: window.__clip.slice(), type: window.__clipType || '', toast: document.querySelector('#toast')?.textContent || '' })")
  ok('查看器「复制图片」经 ImageActions.copy 写入剪贴板（image/png）并提示已复制', copyOk.clip.length === 1 && copyOk.clip[0].types.includes('image/png') && copyOk.type === 'image/png' && copyOk.toast.includes('已复制图片'), copyOk)
  // 复制：剪贴板拒绝 → 明确失败，不假成功
  await cdp.eval(`(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async () => { throw Object.assign(Error('denied'), { name: 'NotAllowedError' }) } } })
    return true
  })()`)
  await cdp.click('#inspector [data-pv-action="copy-image"]')
  await delay(900)
  const copyFail = await cdp.eval("document.querySelector('#toast')?.textContent || ''")
  ok('剪贴板拒绝时明确失败提示（不提示已复制）', copyFail.includes('复制图片失败') && !copyFail.includes('已复制图片'), copyFail)

  // 多图切换后用当前选中项：切到 2/2 再点「添加到对话」→ 加入的是第二张（imgB.png）
  await cdp.eval("window.ImageViewer.open({ images: [{ source: 'workspace', path: 'imgA.png', name: 'imgA.png', mimeType: 'image/png' }, { source: 'workspace', path: 'imgB.png', name: 'imgB.png', mimeType: 'image/png' }], index: 0, ownerSessionId: id }); true")
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 400 && document.querySelector('#inspector [data-iv-count]')?.textContent === '1 / 2'", '多图动作测试打开（1/2）', 10000)
  await cdp.click('#inspector [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('#inspector .iv-image')?.naturalWidth === 800 && document.querySelector('#inspector [data-iv-count]')?.textContent === '2 / 2'", '切到 2/2', 10000)
  await cdp.click('#inspector [data-pv-action="chat"]')
  await cdp.waitFor("(typeof attList === 'function' ? attList().length : 0) >= 2", '多图 2/2 添加到对话', 10000)
  await delay(400)
  const attMulti = await cdp.eval("(() => ({ n: attList().length, names: attList().map((x) => x.name), toast: document.querySelector('#toast')?.textContent || '' }))()")
  ok('多图切到 2/2 后「添加到对话」走 ImageActions.addToInput(当前选中项) → 加入 imgB.png', attMulti.names.includes('imgB.png') && attMulti.names.includes('chart-a.png') && !attMulti.toast.includes('暂无可添加'), attMulti)
  await cdp.eval(`(() => {
    window.__clip = []; window.__clipType = ''
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async (items) => { const it = items[0]; const types = Object.keys(it.items || {}); window.__clip.push({ types }); const blob = it.items ? it.items[types[0]] : null; if (blob) { window.__clipType = blob.type; window.__clipSize = blob.size } } } })
    return true
  })()`)
  await cdp.click('#inspector [data-pv-action="copy-image"]')
  await delay(700)
  const copyMulti = await cdp.eval("({ clip: window.__clip.slice(), type: window.__clipType || '', size: window.__clipSize || 0, toast: document.querySelector('#toast')?.textContent || '' })")
  ok('多图 2/2「复制图片」走 ImageActions.copyImage(当前选中项) → 写入第二张（imgB）成功', copyMulti.clip.length === 1 && copyMulti.type === 'image/png' && copyMulti.size === pngB.length && copyMulti.toast.includes('已复制图片'), { ...copyMulti, expectSize: pngB.length })

  // ── 7. 切会话保护（预览关闭 + 在途结果作废）────────────────────────────────
  console.log('— 切会话保护 —')
  await cdp.click('#inspector [data-pv-action="close"]')
  await delay(200)
  await cdp.click('#messages .iv-inline-open')
  await cdp.waitFor("!!document.querySelector('#inspector .pv-image-mode .iv-image')", '切会话前打开产物查看器', 10000)
  await delay(200)
  const preSwitch = await cdp.eval("({ owner: window.ImageViewer.getState()?.ownerSessionId, open: PreviewWorkspace.isOpen(), preview: !!previewData })")
  await cdp.eval(`document.querySelector('#sidebar .session-row[data-session-id="${sessionB}"]').scrollIntoView({ block: 'center' }); true`)
  await cdp.click(`#sidebar .session-row[data-session-id="${sessionB}"]`)
  await cdp.waitFor(`typeof id !== 'undefined' && id === "${sessionB}"`, '切换到另一会话', 10000)
  await delay(400)
  const postSwitch = await cdp.eval("({ id, preview: previewData ?? null, open: PreviewWorkspace.isOpen(), viewer: !!document.querySelector('#inspector .pv-image-mode'), inspectorText: (document.querySelector('#inspector')?.textContent || '').slice(0, 80) })")
  ok('切会话后图片预览关闭、无上一会话图片残留', preSwitch.owner === sessionA && preSwitch.open && preSwitch.preview && !postSwitch.open && !postSwitch.viewer && postSwitch.preview == null, { preSwitch, postSwitch })
  const staleResolve2 = await cdp.eval(`window.ImageViewer.resolve({ source: 'workspace', path: 'imgA.png', mimeType: 'image/png' }, { ownerSessionId: ${JSON.stringify(sessionA)} }).then((r) => ({ ok: r.ok, code: r.code, error: r.error }))`)
  ok('切走后以旧会话 owner 解析图片被拒绝（OWNER_CHANGED）', staleResolve2.ok === false && staleResolve2.code === 'OWNER_CHANGED', staleResolve2)
  await cdp.eval(`document.querySelector('#sidebar .session-row[data-session-id="${sessionA}"]').scrollIntoView({ block: 'center' }); true`)
  await cdp.click(`#sidebar .session-row[data-session-id="${sessionA}"]`)
  await cdp.waitFor(`id === "${sessionA}" && document.querySelectorAll('#messages .iv-inline').length >= 2`, '切回原会话', 10000)
  await cdp.waitFor("document.querySelectorAll('#messages .out-image-fig[data-out-state=\"ready\"]').length >= 2", '切回后图片恢复', 10000)

  // ── 8. 主题跟随（浅/深色均使用现有 token）───────────────────────────────────
  console.log('— 主题 / 窄屏 / 120% 倍率 —')
  await cdp.click('#messages .iv-inline-open')
  await cdp.waitFor("!!document.querySelector('#inspector .pv-image-mode .iv-image')", '主题测试打开查看器', 10000)
  await delay(250)
  const shotDir = process.env.IMGVIEW_SHOTS || ''
  const shot = async (name) => {
    if (!shotDir) return
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(shotDir, name), Buffer.from(r.data, 'base64'))
  }
  const lightLook = await cdp.eval("(() => { const vp = document.querySelector('#inspector .iv-viewport'); const bar = document.querySelector('#inspector .iv-bar'); return { vpBg: getComputedStyle(vp).backgroundColor, barBg: getComputedStyle(bar).backgroundColor, surface: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(), theme: document.documentElement.dataset.theme || '' } })()")
  await shot('B-image-viewer-1440-light.png')
  await cdp.eval("document.documentElement.dataset.theme = 'dark'; true")
  await delay(300)
  const darkLook = await cdp.eval("(() => { const vp = document.querySelector('#inspector .iv-viewport'); const bar = document.querySelector('#inspector .iv-bar'); return { vpBg: getComputedStyle(vp).backgroundColor, barBg: getComputedStyle(bar).backgroundColor, imgVisible: !!document.querySelector('#inspector .iv-image') } })()")
  await shot('B-image-viewer-1440-dark.png')
  ok('深色主题下查看器背景随 token 变化且图片仍可见', lightLook.vpBg !== darkLook.vpBg && lightLook.barBg !== darkLook.barBg && darkLook.imgVisible && lightLook.vpBg !== 'rgba(0, 0, 0, 0)', { lightLook, darkLook })
  await cdp.eval("document.documentElement.dataset.theme = 'light'; true")

  // 1024×680：工具栏/缩放条可操作、不横向溢出
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false })
  await delay(500)
  await cdp.eval("window.dispatchEvent(new Event('resize')); true")
  await delay(400)
  const narrow = await cdp.eval(`(() => {
    const hit = (sel) => { const el = document.querySelector(sel); if (!el) return { sel, missing: true }; const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { sel, ok: !!top && (top === el || el.contains(top)), w: Math.round(r.width), h: Math.round(r.height) } }
    const insp = document.querySelector('#inspector')
    const bar = document.querySelector('#inspector .iv-bar')
    const g = ${geomExpr}
    return { g, hits: ['[data-iv-action="zoom-out"]', '[data-iv-action="zoom-in"]', '[data-iv-action="fit"]', '[data-iv-action="actual"]', '[data-iv-action="reset"]', '[data-pv-action="copy-image"]', '[data-pv-action="download"]', '[data-pv-action="chat"]', '[data-pv-action="maximize"]', '[data-pv-action="close"]'].map((s) => hit('#inspector ' + s)),
      inspOverflow: insp.scrollWidth - insp.clientWidth, barOverflow: bar.scrollWidth - bar.clientWidth, barH: Math.round(bar.getBoundingClientRect().height) }
  })()`)
  ok('1024×680：缩放条与工具栏按钮全部命中可点、无横向溢出、图片适配可见', narrow.hits.every((h) => h.ok) && narrow.inspOverflow <= 1 && narrow.barOverflow <= 1 && narrow.g.inViewport && narrow.g.view.mode === 'fit', narrow)
  await shot('B-image-viewer-1024.png')

  // 120% 倍率：适配/拖动/滚轮锚点/按钮命中（坐标按实测倍率换算，不重复乘倍率）
  await cdp.eval("localStorage.wyrmAppearance = JSON.stringify({ theme: 'light', scale: 1.2 }); location.reload(); true")
  await cdp.waitFor(`document.readyState === 'complete' && !!window.ImageViewer && typeof id !== 'undefined' && id === ${JSON.stringify(sessionA)} && Math.abs((window.wyrmUiScale?.() || 1) - 1.2) < 0.001`, '120% 倍率生效', 15000)
  await cdp.waitFor("document.querySelectorAll('#messages .iv-inline').length >= 2", '120% 下产物图片渲染', 10000)
  await cdp.click('#messages .iv-inline-open')
  await cdp.waitFor("!!document.querySelector('#inspector .pv-image-mode .iv-image') && document.querySelector('#inspector .iv-image').naturalWidth === 400", '120% 下查看器打开', 10000)
  await delay(500)
  const z120 = await cdp.eval(geomExpr)
  ok('120%：实测倍率 Z≈1.2，适配视图完整可见且居中（未重复乘倍率）', Math.abs(z120.Z - 1.2) < 0.03 && z120.inViewport && z120.centered && z120.view.mode === 'fit' && Math.abs(z120.img.w - 400 * z120.view.scale * z120.Z) < 4, z120)
  await cdp.click('#inspector [data-iv-action="actual"]')
  await delay(250)
  const z120actual = await cdp.eval(geomExpr)
  ok('120%：1:1 视觉宽度 = 400 × Z（≈480px）', Math.abs(z120actual.img.w - 400 * z120actual.Z) < 3 && Math.abs(z120actual.img.h - 300 * z120actual.Z) < 3, z120actual)
  await cdp.click('#inspector [data-iv-action="zoom-in"]')
  await delay(200)
  const z120zoom = await cdp.eval(geomExpr)
  await cdp.click('#inspector [data-iv-action="zoom-in"]')
  await delay(200)
  const z120zoom2 = await cdp.eval(geomExpr)
  const dragFrom = { x: z120zoom2.vp.l + z120zoom2.vp.w / 2, y: z120zoom2.vp.t + z120zoom2.vp.h / 2 }
  await cdp.drag(dragFrom.x, dragFrom.y, dragFrom.x + 60, dragFrom.y + 36)
  const z120pan = await cdp.eval(geomExpr)
  ok('120%：拖动 60×36 视觉像素 → 图片视觉位移一致（÷Z 换算后 ×Z 还原）', Math.abs(z120pan.img.l - z120zoom2.img.l - 60) <= 3.5 && Math.abs(z120pan.img.t - z120zoom2.img.t - 36) <= 3.5, { before: z120zoom2.img, after: z120pan.img, Z: z120pan.Z })
  const zAnchor = await cdp.eval(`(() => {
    const vp = document.querySelector('#inspector .iv-viewport'), img = document.querySelector('#inspector .iv-image')
    const vr = vp.getBoundingClientRect(), Z = vr.width / vp.clientWidth
    const cx = vr.left + vr.width * 0.35, cy = vr.top + vr.height * 0.45
    const v = window.ImageViewer.getState().view
    return { cx, cy, scale: v.scale, x: ((cx - vr.left) / Z - (vp.clientWidth / 2 + v.tx - img.naturalWidth * v.scale / 2)) / v.scale, y: ((cy - vr.top) / Z - (vp.clientHeight / 2 + v.ty - img.naturalHeight * v.scale / 2)) / v.scale }
  })()`)
  await cdp.wheel(zAnchor.cx, zAnchor.cy, -120)
  const zAnchor2 = await cdp.eval(`(() => {
    const vp = document.querySelector('#inspector .iv-viewport'), img = document.querySelector('#inspector .iv-image')
    const vr = vp.getBoundingClientRect(), Z = vr.width / vp.clientWidth
    const cx = ${zAnchor.cx}, cy = ${zAnchor.cy}
    const v = window.ImageViewer.getState().view
    return { scale: v.scale, x: ((cx - vr.left) / Z - (vp.clientWidth / 2 + v.tx - img.naturalWidth * v.scale / 2)) / v.scale, y: ((cy - vr.top) / Z - (vp.clientHeight / 2 + v.ty - img.naturalHeight * v.scale / 2)) / v.scale }
  })()`)
  ok('120%：滚轮缩放锚点自然坐标偏移 ≤ 1.5px', zAnchor2.scale > zAnchor.scale * 1.1 && Math.abs(zAnchor2.x - zAnchor.x) < 1.5 && Math.abs(zAnchor2.y - zAnchor.y) < 1.5, { zAnchor, zAnchor2 })
  await cdp.press('0', 'Digit0', 48)
  const z120hit = await cdp.eval(`(() => {
    const hit = (sel) => { const el = document.querySelector(sel); if (!el) return { sel, missing: true }; const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { sel, ok: !!top && (top === el || el.contains(top)), inWin: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight } }
    const g = ${geomExpr}
    const insp = document.querySelector('#inspector')
    return { g, hits: ['[data-iv-action="fit"]', '[data-iv-action="actual"]', '[data-iv-action="zoom-in"]', '[data-pv-action="copy-image"]', '[data-pv-action="download"]', '[data-pv-action="chat"]', '[data-pv-action="maximize"]', '[data-pv-action="close"]'].map((s) => hit('#inspector ' + s)), inspOverflow: insp.scrollWidth - insp.clientWidth, scale: window.wyrmUiScale() }
  })()`)
  ok('120%：缩放条/工具栏按钮在窗口内且命中可点、无溢出、复位后适配可见', z120hit.hits.every((h) => h.ok && h.inWin) && z120hit.inspOverflow <= 1 && z120hit.g.inViewport && z120hit.g.view.mode === 'fit', z120hit)
  await shot('B-image-viewer-1024-120pct.png')

  // 异常收集（页面未捕获异常应为 0）
  await delay(300)
  ok('页面无未捕获异常', cdp.exceptions.length === 0, cdp.exceptions.slice(0, 5))
  await cdp.eval("localStorage.wyrmAppearance = JSON.stringify({ theme: 'light', scale: 1 }); true")
} catch (error) {
  if (!error?.skip) { fail++; console.log('  ✗ 致命错误:', error?.stack || error) }
} finally {
  try { cdp?.close() } catch {}
  await stopChrome()
  await stopHost()
  try { fs.rmSync(home, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(chromeHome, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(projDir, { recursive: true, force: true }) } catch {}
  console.log('ImageViewer e2e: ' + pass + ' passed, ' + fail + ' failed')
  if (fail > 0) process.exitCode = 1
}
