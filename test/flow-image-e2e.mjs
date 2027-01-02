// Flow 画布内图片预览验收（第二阶段追加）：真实 Host 子进程 + 无头 Chrome（CDP）+ 隔离 HOME/WYRM_HOME/端口 4720–4729。
// 媒体服务使用显式开发开关 WYRM_MEDIA_MOCK=1 的模拟产物（1×1 MOCK_PNG，非真实模型输出），仅用于验证画布内图片查看链路。
// 覆盖：运行产物图片在画布顶层可见（不被画布遮挡）、复用 ImageViewer 适配/1:1/缩放/键盘/多图切换、复制/加入输入/下载、
// 返回/Esc 不丢画布选中与运行上下文、重开画布的资源归属限制说明、120% 倍率下可操作。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'

const ROOTP = path.resolve(import.meta.dirname, '..')
const PORT_RANGE = [4720, 4721, 4722, 4723, 4724, 4725, 4726, 4727, 4728, 4729]
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fi-'))
const chromeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fi-chrome-'))
const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fi-proj-'))
fs.writeFileSync(path.join(home, 'models-dev.json'), '{}')
const MOCK_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
// 隔离本地合成真实尺寸 PNG（2400×1350）：按资源库对象/索引格式预置，由运行输出中的资源引用经真实 resource_read 加载。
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
function makePng(w, h, color = [60, 120, 200]) {
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    const off = y * (w * 4 + 1)
    for (let x = 0; x < w; x++) {
      raw[off + 1 + x * 4] = color[0]; raw[off + 2 + x * 4] = color[1]; raw[off + 3 + x * 4] = color[2]; raw[off + 4 + x * 4] = 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}
const bigPng = makePng(2400, 1350)
const bigHash = createHash('sha256').update(bigPng).digest('hex')
fs.mkdirSync(path.join(home, 'resources', 'objects'), { recursive: true })
fs.writeFileSync(path.join(home, 'resources', 'objects', bigHash), bigPng)
fs.writeFileSync(path.join(home, 'resources', 'index.json'), JSON.stringify([{
  id: 'res-big-2400', name: 'big-2400.png', mimeType: 'image/png', kind: 'artifact', size: bigPng.length, hash: bigHash,
  environmentId: null, sourceNode: 'big', runId: null, originalPath: null, createdAt: Date.now(), refs: 0,
}]))
let pass = 0, fail = 0
const ok = (name, condition, detail = {}) => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, JSON.stringify(detail).slice(0, 700)) }
}
const sessionA = '11111111-1111-4111-8111-111111111111'
const now = Date.now()
fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({
  sessions: [{
    id: sessionA, title: 'Flow图片验收', cwd: projDir, updated: now, activityAt: now, createdAt: now - 60000,
    deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null,
    resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages: [{ role: 'user', text: '运行图片工作流' }], plan: [], planRevision: 0, children: [], runs: [],
  }],
  config: { mode: 'ask', write: false, shell: false },
  projects: [{ cwd: projDir, name: 'flow-img-proj' }],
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
    env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', WYRM_MEDIA_MOCK: '1', SHELL: '/bin/bash' },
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
  async waitFor(expression, label, ms = 20000) {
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
    await delay(200)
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
    await delay(150)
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

const geomExpr = `(() => {
  const root = document.querySelector('.fx-imgview')
  const vp = root?.querySelector('.iv-viewport')
  const img = root?.querySelector('.iv-image')
  const st = window.ImageViewer?.getState?.()
  if (!root || root.hidden || !vp) return { open: false, dialogOpen: !!document.querySelector('.flowx')?.open }
  const vr = vp.getBoundingClientRect()
  const ir = img ? img.getBoundingClientRect() : null
  const Z = vp.clientWidth ? vr.width / vp.clientWidth : 1
  return {
    open: true, dialogOpen: !!document.querySelector('.flowx')?.open, Z,
    view: st?.view ? { scale: st.view.scale, tx: st.view.tx, ty: st.view.ty, mode: st.view.mode, natural: st.view.natural } : null,
    index: st?.index, count: st?.images?.length,
    zoomLabel: root.querySelector('[data-iv-zoom]')?.textContent || '',
    countLabel: root.querySelector('[data-iv-count]')?.textContent || '',
    title: root.querySelector('.fx-imgview-title b')?.textContent || '',
    vp: { l: vr.left, t: vr.top, r: vr.right, b: vr.bottom, w: vr.width, h: vr.height },
    img: ir ? { l: ir.left, t: ir.top, r: ir.right, b: ir.bottom, w: ir.width, h: ir.height } : null,
    nat: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
    inViewport: !!ir && ir.left >= vr.left - 2 && ir.top >= vr.top - 2 && ir.right <= vr.right + 2 && ir.bottom <= vr.bottom + 2,
    centered: !!ir && Math.abs((ir.left + ir.right) / 2 - (vr.left + vr.right) / 2) <= 3 && Math.abs((ir.top + ir.bottom) / 2 - (vr.top + vr.bottom) / 2) <= 3,
    error: root.querySelector('.iv-state.iv-error')?.textContent || '',
    topEl: (() => { const el = document.elementFromPoint(vr.left + vr.width / 2, vr.top + vr.height / 2); return !!el && !!el.closest('.fx-imgview') })(),
  }
})()`

let cdp = null
try {
  const port = await freePort()
  const cdpPort = await freePort(new Set([port]))
  await startHost(port)
  const saved = await api(port, 'flow_save', { workflow: {
    schema: 'wyrm-flow-v1', id: 'wf-img', name: '图片产物工作流',
    nodes: [
      { id: 'img', kind: 'image', params: { prompt: '测试图', n: 2, size: '64x64' } },
      { id: 'big', kind: 'set', params: { value: { id: 'res-big-2400', mimeType: 'image/png', name: 'big-2400.png', size: bigPng.length, kind: 'artifact' } } },
    ], edges: [],
  } })
  if (saved.error) throw Error('保存工作流失败: ' + JSON.stringify(saved))
  const wsUrl = await startChrome(port, cdpPort, 'http://127.0.0.1:' + port + '/')
  if (!wsUrl) { console.log('  - 未找到 Chrome/Chromium，跳过浏览器验收'); process.exitCode = 0; throw Object.assign(Error('skip'), { skip: true }) }
  cdp = new CDP(wsUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.ImageViewer && !!window.ImageActions && typeof id !== 'undefined'", '应用脚本就绪')
  await cdp.eval(`localStorage.wyrmId = ${JSON.stringify(sessionA)}; localStorage.wyrmAppearance = JSON.stringify({ theme: 'light' }); localStorage.wyrmFlowPanels = JSON.stringify({ lib: true, props: true, wide: false }); location.reload()`)
  await cdp.waitFor(`document.readyState === 'complete' && !!window.ImageViewer && !!window.ImageActions && typeof id !== 'undefined' && id === ${JSON.stringify(sessionA)}`, '模块就绪')
  await cdp.eval("window.openFlowCanvas('wf-img'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && !!document.querySelector('.fx-node')", '画布打开')
  // 选中图片节点（验证返回后选中与运行上下文不丢）
  await cdp.click('.fx-node .fx-nhead b')
  const selBefore = await cdp.eval("document.querySelectorAll('.fx-node.fx-sel').length")
  // 运行（媒体使用显式开发开关 WYRM_MEDIA_MOCK=1 的模拟产物）
  await cdp.click('.fx-tools ~ * [data-a="fc-run"], .flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '运行参数弹层')
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("document.querySelector('[data-tabcount=\"art\"]')?.textContent === '3' && !document.querySelector('.fx-st-run')", '运行完成并产生 3 个图片资源（2 张 mock + 1 张合成真实尺寸）', 25000)
  const runState = await cdp.eval("(() => ({ sel: document.querySelectorAll('.fx-node.fx-sel').length, summary: document.querySelector('.fx-runsummary')?.textContent || '', tab: document.querySelector('.fx-tab.active')?.dataset.v }))()")
  ok('运行完成（mock 媒体）且画布保持选中', runState.summary.includes('已完成') && runState.sel === selBefore && selBefore === 1, { runState, selBefore })
  await cdp.click('.fx-tab[data-v="art"]')
  await cdp.waitFor("document.querySelectorAll('.fx-resrow').length === 3", '产物页列出 3 个资源', 10000)
  const resNames = await cdp.eval("[...document.querySelectorAll('.fx-resrow b')].map((b) => b.textContent)")
  ok('产物页列出 3 个图片资源（mock 1×1 两张 + 合成真实尺寸 big-2400.png 2400×1350）', resNames.includes('image-0.png') && resNames.includes('image-1.png') && resNames.includes('big-2400.png'), resNames)

  // ── 画布内图片预览：顶层可见、复用 ImageViewer 操作 ─────────────────────────
  console.log('— 画布内图片预览 —')
  const beforeOpen = await cdp.eval("(() => ({ name: document.querySelector('.fx-name')?.value || '', selId: document.querySelector('.fx-node.fx-sel')?.dataset.node || '', props: (document.querySelector('.fx-propsinner')?.textContent || '').slice(0, 80), summary: document.querySelector('.fx-runsummary')?.textContent || '', tab: document.querySelector('.fx-tab.active')?.dataset.v || '' }))()")
  await cdp.click('.fx-resrow [data-a="fc-res-view"]')
  await cdp.waitFor("!!document.querySelector('.fx-imgview:not([hidden]) .iv-image') && document.querySelector('.fx-imgview .iv-image').naturalWidth === 1", '画布内图片预览打开并解码', 15000)
  await delay(350)
  const v1 = await cdp.eval(geomExpr)
  if (process.env.FLOWIMG_DEBUG) console.log('  · v1', JSON.stringify(v1))
  const ctx1 = await cdp.eval("(() => ({ name: document.querySelector('.fx-name')?.value || '', selId: document.querySelector('.fx-node.fx-sel')?.dataset.node || '', props: (document.querySelector('.fx-propsinner')?.textContent || '').slice(0, 80), summary: document.querySelector('.fx-runsummary')?.textContent || '', tab: document.querySelector('.fx-tab.active')?.dataset.v || '', resCount: document.querySelectorAll('.fx-resrow').length }))()")
  ok('图片在画布顶层可见（elementFromPoint 命中预览层，画布对话框保持打开）', v1.open && v1.dialogOpen && v1.topEl && v1.nat.w === 1, v1)
  ok('打开预览不丢画布编辑与运行上下文（名称、选中节点与属性、运行摘要、产物页均不变）', ctx1.name === beforeOpen.name && ctx1.selId === beforeOpen.selId && ctx1.selId !== '' && ctx1.props === beforeOpen.props && ctx1.summary === beforeOpen.summary && ctx1.tab === 'art' && ctx1.resCount === 3, { beforeOpen, ctx1 })
  ok('多图资源成组（1 / 3），初始适配完整可见并居中', v1.count === 3 && v1.index === 0 && v1.countLabel === '1 / 3' && v1.view.mode === 'fit' && v1.inViewport && v1.centered && v1.title === 'image-0.png', v1)
  await cdp.click('.fx-imgview [data-iv-action="actual"]')
  await delay(200)
  const vActual = await cdp.eval(geomExpr)
  ok('1:1 → 100%（1×1 原图像素 × Z）', vActual.view.mode === 'actual' && Math.abs(vActual.view.scale - 1) < 0.001 && vActual.zoomLabel === '100%', vActual)
  await cdp.click('.fx-imgview [data-iv-action="zoom-in"]')
  await delay(150)
  const vZoom = await cdp.eval(geomExpr)
  ok('放大按钮 → 120%', Math.abs(vZoom.view.scale - 1.2) < 0.001 && vZoom.zoomLabel === '120%', vZoom)
  await cdp.wheel(vZoom.vp.l + vZoom.vp.w / 2, vZoom.vp.t + vZoom.vp.h / 2, -120)
  const vWheel = await cdp.eval(geomExpr)
  ok('滚轮缩放 → ×1.12', vWheel.view.scale > vZoom.view.scale * 1.1 && vWheel.view.mode === 'free', { before: vZoom.view, after: vWheel.view })
  await cdp.press('0', 'Digit0', 48)
  const vFit = await cdp.eval(geomExpr)
  ok('键盘 0 → 复位适配', vFit.view.mode === 'fit' && vFit.inViewport && vFit.centered, vFit)
  await cdp.click('.fx-imgview [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('.fx-imgview .iv-image')?.naturalWidth === 1 && document.querySelector('.fx-imgview [data-iv-count]')?.textContent === '2 / 3'", '切到第二张资源', 15000)
  await delay(300)
  const vNext = await cdp.eval(geomExpr)
  ok('下一张 → 2 / 3（image-1.png），重新适配', vNext.index === 1 && vNext.title === 'image-1.png' && vNext.view.mode === 'fit' && vNext.inViewport, vNext)
  // 真实尺寸合成图 2400×1350：画布内适配/1:1/放大/滚轮锚点/拖动/键盘复位（非 1×1 模拟图）
  await cdp.click('.fx-imgview [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('.fx-imgview .iv-image')?.naturalWidth === 2400 && document.querySelector('.fx-imgview [data-iv-count]')?.textContent === '3 / 3'", '切到第三张真实尺寸图（2400×1350）', 15000)
  await delay(350)
  const bigFit = await cdp.eval(geomExpr)
  ok('大图 2400×1350 在画布内适配：比例 <100% 且完整可见居中（3 / 3）', bigFit.index === 2 && bigFit.nat.w === 2400 && bigFit.nat.h === 1350 && bigFit.view.mode === 'fit' && bigFit.view.scale < 1 && bigFit.view.scale > 0.3 && bigFit.inViewport && bigFit.centered && bigFit.title === 'big-2400.png', bigFit)
  await cdp.click('.fx-imgview [data-iv-action="actual"]')
  await delay(250)
  const bigActual = await cdp.eval(geomExpr)
  ok('大图 1:1 → 视觉宽 = 2400 × Z（超出视口，可拖动）', bigActual.view.mode === 'actual' && Math.abs(bigActual.img.w - 2400 * bigActual.Z) < 3 && Math.abs(bigActual.img.h - 1350 * bigActual.Z) < 3 && bigActual.zoomLabel === '100%', bigActual)
  await cdp.click('.fx-imgview [data-iv-action="zoom-in"]')
  await delay(200)
  const bigZoom = await cdp.eval(geomExpr)
  ok('大图放大 → 120%，视觉宽 = 2400 × 1.2 × Z', Math.abs(bigZoom.view.scale - 1.2) < 0.001 && Math.abs(bigZoom.img.w - 2400 * 1.2 * bigZoom.Z) < 4 && bigZoom.zoomLabel === '120%', bigZoom)
  const bigAnchor = await cdp.eval(`(() => {
    const vp = document.querySelector('.fx-imgview .iv-viewport'), img = document.querySelector('.fx-imgview .iv-image')
    const vr = vp.getBoundingClientRect(), Z = vr.width / vp.clientWidth
    const cx = vr.left + vr.width * 0.3, cy = vr.top + vr.height * 0.35
    const v = window.ImageViewer.getState().view
    return { cx, cy, scale: v.scale, x: ((cx - vr.left) / Z - (vp.clientWidth / 2 + v.tx - img.naturalWidth * v.scale / 2)) / v.scale, y: ((cy - vr.top) / Z - (vp.clientHeight / 2 + v.ty - img.naturalHeight * v.scale / 2)) / v.scale }
  })()`)
  await cdp.wheel(bigAnchor.cx, bigAnchor.cy, -120)
  const bigAnchor2 = await cdp.eval(`(() => {
    const vp = document.querySelector('.fx-imgview .iv-viewport'), img = document.querySelector('.fx-imgview .iv-image')
    const vr = vp.getBoundingClientRect(), Z = vr.width / vp.clientWidth
    const cx = ${bigAnchor.cx}, cy = ${bigAnchor.cy}
    const v = window.ImageViewer.getState().view
    return { scale: v.scale, x: ((cx - vr.left) / Z - (vp.clientWidth / 2 + v.tx - img.naturalWidth * v.scale / 2)) / v.scale, y: ((cy - vr.top) / Z - (vp.clientHeight / 2 + v.ty - img.naturalHeight * v.scale / 2)) / v.scale }
  })()`)
  ok('大图滚轮缩放：锚点自然坐标偏移 ≤ 1.5px，比例 ×1.12', bigAnchor2.scale > bigAnchor.scale * 1.1 && Math.abs(bigAnchor2.x - bigAnchor.x) < 1.5 && Math.abs(bigAnchor2.y - bigAnchor.y) < 1.5, { bigAnchor, bigAnchor2 })
  const bigBefore = await cdp.eval(geomExpr)
  await cdp.drag(bigBefore.vp.l + bigBefore.vp.w / 2, bigBefore.vp.t + bigBefore.vp.h / 2, bigBefore.vp.l + bigBefore.vp.w / 2 + 60, bigBefore.vp.t + bigBefore.vp.h / 2 + 40)
  const bigAfter = await cdp.eval(geomExpr)
  ok('大图放大后拖动 60×40 视觉像素 → 图片视觉位移一致', bigBefore.img.w > bigBefore.vp.w && Math.abs(bigAfter.img.l - bigBefore.img.l - 60) <= 3 && Math.abs(bigAfter.img.t - bigBefore.img.t - 40) <= 3, { before: bigBefore.img, after: bigAfter.img })
  await cdp.press('0', 'Digit0', 48)
  const bigReset = await cdp.eval(geomExpr)
  ok('大图键盘 0 → 复位适配（完整可见居中）', bigReset.view.mode === 'fit' && bigReset.inViewport && bigReset.centered, bigReset)
  await cdp.press('ArrowLeft', 'ArrowLeft', 37)
  await cdp.waitFor("document.querySelector('.fx-imgview .iv-image')?.naturalWidth === 1 && document.querySelector('.fx-imgview [data-iv-count]')?.textContent === '2 / 3'", '键盘 ← 回到 2 / 3', 15000)
  await delay(300)

  // 工具栏动作：复制 / 添加到对话 / 下载（复用 ImageActions 与 ImageViewer.download）
  await cdp.eval(`(() => {
    window.__clip = []; window.__clipType = ''; window.__clipSize = 0
    window.ClipboardItem = class { constructor(items) { this.items = items } }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async (items) => { const it = items[0]; const types = Object.keys(it.items || {}); const blob = it.items ? it.items[types[0]] : null; window.__clip.push({ types }); if (blob) { window.__clipType = blob.type; window.__clipSize = blob.size } } } })
    return true
  })()`)
  await cdp.click('.fx-imgview [data-a="fc-imgview-copy"]')
  await delay(900)
  const copy1 = await cdp.eval("({ n: window.__clip.length, type: window.__clipType, size: window.__clipSize, toast: document.querySelector('.fx-toast')?.textContent || '' })")
  ok('复制图片 → ImageActions.copyImage 写入当前选中资源（image/png，大小与 MOCK_PNG 一致），画布内提示已复制', copy1.n === 1 && copy1.type === 'image/png' && copy1.size === MOCK_PNG.length && copy1.toast.includes('已复制图片'), { ...copy1, expect: MOCK_PNG.length })
  await cdp.click('.fx-imgview [data-a="fc-imgview-chat"]')
  await cdp.waitFor("(typeof attList === 'function' ? attList().length : 0) >= 1", '添加到对话 → 待发送附件', 15000)
  await delay(300)
  const chat1 = await cdp.eval("(() => ({ n: attList().length, name: attList()[0]?.name, mime: attList()[0]?.mimeType }))()")
  ok('添加到对话 → ImageActions.addToInput 加入当前选中资源（image-1.png，image/png）', chat1.n === 1 && chat1.name === 'image-1.png' && chat1.mime === 'image/png', chat1)
  await cdp.eval(`(() => {
    window.__dl = []; window.__dlName = ''
    const orig = URL.createObjectURL
    URL.createObjectURL = (b) => { window.__dl.push({ size: b.size, type: b.type }); return orig.call(URL, b) }
    HTMLAnchorElement.prototype.click = function () { window.__dlName = this.download }
    return true
  })()`)
  await cdp.click('.fx-imgview [data-a="fc-imgview-download"]')
  await delay(900)
  const dl1 = await cdp.eval("({ dl: window.__dl.slice(), name: window.__dlName })")
  ok('下载 → 当前选中资源导出为同名 PNG blob', dl1.dl.length === 1 && dl1.dl[0].size === MOCK_PNG.length && dl1.dl[0].type === 'image/png' && dl1.name === 'image-1.png', { ...dl1, expect: MOCK_PNG.length })

  // Esc 返回画布：只关预览，不关画布；选中/运行上下文保留，焦点回到触发按钮
  const focusBefore = await cdp.eval("document.querySelector('.fx-resrow .fx-resimgbtn') === document.activeElement || !!document.querySelector('.fx-imgview')")
  await cdp.press('Escape', 'Escape', 27)
  await delay(350)
  const afterEsc = await cdp.eval("(() => ({ overlay: !!document.querySelector('.fx-imgview:not([hidden])'), dialogOpen: !!document.querySelector('.flowx')?.open, selId: document.querySelector('.fx-node.fx-sel')?.dataset.node || '', props: (document.querySelector('.fx-propsinner')?.textContent || '').slice(0, 80), summary: document.querySelector('.fx-runsummary')?.textContent || '', focusA: document.activeElement?.dataset?.a || '' }))()")
  ok('Esc 仅关闭图片预览并返回画布（不丢选中/运行上下文，焦点回到触发按钮）', focusBefore && !afterEsc.overlay && afterEsc.dialogOpen && afterEsc.selId === beforeOpen.selId && afterEsc.props === beforeOpen.props && afterEsc.summary === beforeOpen.summary && afterEsc.focusA === 'fc-res-view', afterEsc)
  // 返回后产物列表出现可点击内联图（已缓存）；点击内联图再次打开，并用「返回画布」按钮关闭
  await cdp.waitFor("!!document.querySelector('.fx-resrow .fx-resimgbtn')", '返回后产物列表出现可点击内联图', 10000)
  await cdp.click('.fx-resrow .fx-resimgbtn')
  await cdp.waitFor("!!document.querySelector('.fx-imgview:not([hidden]) .iv-image')", '再次打开图片预览（内联图）', 15000)
  await cdp.click('.fx-imgview [data-a="fc-imgview-close"]')
  await delay(300)
  const afterBtn = await cdp.eval("({ overlay: !!document.querySelector('.fx-imgview:not([hidden])'), dialogOpen: !!document.querySelector('.flowx')?.open })")
  ok('「返回画布」按钮关闭预览且画布保持打开', !afterBtn.overlay && afterBtn.dialogOpen, afterBtn)
  // 关闭画布（未修改，不弹确认）后重开：运行归属限制明确提示
  await cdp.click('.fx-back')
  await cdp.waitFor("!document.querySelector('.flowx')?.open", '关闭画布')
  await cdp.eval("window.openFlowCanvas('wf-img'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open", '重开画布')
  await cdp.click('.fx-tab[data-v="art"]')
  await delay(300)
  const reopened = await cdp.eval("(() => ({ rows: document.querySelectorAll('.fx-resrow').length, note: document.querySelector('.fx-bottombody')?.textContent || '', count: document.querySelector('[data-tabcount=\"art\"]')?.textContent || '' }))()")
  ok('重开画布不自动恢复上一次运行资源，并明确说明运行归属限制', reopened.rows === 0 && reopened.note.includes('运行资源按运行实例（runId）归属') && reopened.note.includes('重开画布不会自动恢复'), reopened)

  // ── 120% 倍率：画布内图片预览可操作（坐标按实测倍率 Z 换算）──────────────────
  console.log('— 120% 倍率 / 主题 / 截图 —')
  await cdp.eval("localStorage.wyrmAppearance = JSON.stringify({ theme: 'light', scale: 1.2 }); location.reload(); true")
  await cdp.waitFor(`document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.ImageViewer && typeof id !== 'undefined' && id === ${JSON.stringify(sessionA)} && Math.abs((window.wyrmUiScale?.() || 1) - 1.2) < 0.001`, '120% 倍率生效', 15000)
  await cdp.eval("window.openFlowCanvas('wf-img'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && !!document.querySelector('.fx-node')", '120% 画布打开')
  await cdp.click('.flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '120% 运行弹层')
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("document.querySelector('[data-tabcount=\"art\"]')?.textContent === '3'", '120% 运行完成', 25000)
  await cdp.click('.fx-tab[data-v="art"]')
  await cdp.waitFor("document.querySelectorAll('.fx-resrow').length === 3", '120% 产物列出', 10000)
  await cdp.click('.fx-resrow [data-a=\"fc-res-view\"]')
  await cdp.waitFor("!!document.querySelector('.fx-imgview:not([hidden]) .iv-image') && document.querySelector('.fx-imgview .iv-image').naturalWidth === 1", '120% 预览打开', 15000)
  await delay(400)
  const z = await cdp.eval(geomExpr)
  if (process.env.FLOWIMG_DEBUG) console.log('  · z', JSON.stringify(z))
  ok('120%：画布内预览 Z≈1.2，适配完整可见居中且在顶层', Math.abs(z.Z - 1.2) < 0.03 && z.view.mode === 'fit' && z.inViewport && z.centered && z.topEl && z.dialogOpen, z)
  // 切到真实尺寸大图（2400×1350）做 120% 适配/缩放/拖动
  await cdp.click('.fx-imgview [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('.fx-imgview .iv-image')?.naturalWidth === 1", '120% 第二张', 15000)
  await cdp.click('.fx-imgview [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('.fx-imgview .iv-image')?.naturalWidth === 2400 && document.querySelector('.fx-imgview [data-iv-count]')?.textContent === '3 / 3'", '120% 大图 2400×1350', 15000)
  await delay(400)
  const zFitBig = await cdp.eval(geomExpr)
  ok('120%：大图适配比例 <100% 且完整可见居中（视觉宽 = 2400×scale×Z）', zFitBig.view.mode === 'fit' && zFitBig.view.scale < 1 && zFitBig.inViewport && zFitBig.centered && Math.abs(zFitBig.img.w - 2400 * zFitBig.view.scale * zFitBig.Z) < 4, zFitBig)
  await cdp.click('.fx-imgview [data-iv-action="zoom-in"]')
  await delay(150)
  await cdp.click('.fx-imgview [data-iv-action="zoom-in"]')
  await delay(200)
  const zBig = await cdp.eval(geomExpr)
  await cdp.drag(zBig.vp.l + zBig.vp.w / 2, zBig.vp.t + zBig.vp.h / 2, zBig.vp.l + zBig.vp.w / 2 + 60, zBig.vp.t + zBig.vp.h / 2 + 36)
  const zPan = await cdp.eval(geomExpr)
  ok('120%：大图放大后拖动 60×36 视觉像素 → 图片视觉位移一致（÷Z 换算后 ×Z 还原）', zBig.img.w > zBig.vp.w && Math.abs(zPan.img.l - zBig.img.l - 60) <= 3.5 && Math.abs(zPan.img.t - zBig.img.t - 36) <= 3.5, { before: zBig.img, after: zPan.img, Z: zPan.Z })
  await cdp.press('0', 'Digit0', 48)
  const zFit = await cdp.eval(geomExpr)
  ok('120%：键盘 0 复位适配', zFit.view.mode === 'fit' && zFit.inViewport && zFit.centered, zFit)
  const zHits = await cdp.eval(`(() => {
    const hit = (sel) => { const el = document.querySelector(sel); if (!el) return { sel, missing: true }; const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { sel, ok: !!top && (top === el || el.contains(top)), inWin: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight } }
    const bar = document.querySelector('.fx-imgview .iv-bar')
    const barRect = bar.getBoundingClientRect()
    return { hits: ['[data-a="fc-imgview-close"]', '[data-a="fc-imgview-copy"]', '[data-a="fc-imgview-chat"]', '[data-a="fc-imgview-download"]', '[data-iv-action="zoom-out"]', '[data-iv-action="zoom-in"]', '[data-iv-action="fit"]', '[data-iv-action="actual"]', '[data-iv-action="reset"]', '[data-iv-action="next"]'].map((s) => hit('.fx-imgview ' + s)), barOverflow: bar.scrollWidth - bar.clientWidth, barInWin: barRect.left >= 0 && barRect.right <= innerWidth }
  })()`)
  ok('120%：返回/复制/加入输入/下载与缩放条按钮全部命中可点、无溢出', zHits.hits.every((h) => h.ok && h.inWin) && zHits.barOverflow <= 1 && zHits.barInWin, zHits)
  const shotDir = process.env.FLOWIMG_SHOTS || ''
  const shot = async (name) => {
    if (!shotDir) return
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(shotDir, name), Buffer.from(r.data, 'base64'))
  }
  await shot('B-flow-image-1024-120pct.png')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false })
  await delay(500)
  await cdp.eval("window.dispatchEvent(new Event('resize')); true")
  await delay(400)
  const zNarrow = await cdp.eval(geomExpr)
  const zNarrowHits = await cdp.eval(`(() => {
    const hit = (sel) => { const el = document.querySelector(sel); if (!el) return { sel, missing: true }; const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { sel, ok: !!top && (top === el || el.contains(top)), inWin: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight } }
    const bar = document.querySelector('.fx-imgview .iv-bar')
    return { hits: ['[data-a="fc-imgview-close"]', '[data-a="fc-imgview-copy"]', '[data-a="fc-imgview-chat"]', '[data-a="fc-imgview-download"]', '[data-iv-action="fit"]', '[data-iv-action="actual"]', '[data-iv-action="zoom-in"]', '[data-iv-action="next"]'].map((s) => hit('.fx-imgview ' + s)), barOverflow: bar.scrollWidth - bar.clientWidth }
  })()`)
  ok('1024×680@120%：预览仍完整可见、按钮命中可点、无溢出', zNarrow.inViewport && zNarrowHits.hits.every((h) => h.ok && h.inWin) && zNarrowHits.barOverflow <= 1, { zNarrow, zNarrowHits })
  await shot('B-flow-image-1024-120pct.png')
  await cdp.eval("localStorage.wyrmAppearance = JSON.stringify({ theme: 'light', scale: 1 }); location.reload(); true")
  await cdp.waitFor(`document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.ImageViewer && typeof id !== 'undefined' && id === ${JSON.stringify(sessionA)}`, '恢复 100%')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp.eval("window.openFlowCanvas('wf-img'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && !!document.querySelector('.fx-node')", '截图画布打开')
  await cdp.click('.flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '截图运行弹层')
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("document.querySelector('[data-tabcount=\"art\"]')?.textContent === '3'", '截图运行完成', 25000)
  await cdp.click('.fx-tab[data-v="art"]')
  await cdp.waitFor("document.querySelectorAll('.fx-resrow').length === 3", '截图产物列出', 10000)
  await cdp.click('.fx-resrow [data-a="fc-res-view"]')
  await cdp.waitFor("!!document.querySelector('.fx-imgview:not([hidden]) .iv-image')", '截图预览打开', 15000)
  await cdp.click('.fx-imgview [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('.fx-imgview .iv-image')?.naturalWidth === 1", '截图第二张', 15000)
  await cdp.click('.fx-imgview [data-iv-action="next"]')
  await cdp.waitFor("document.querySelector('.fx-imgview .iv-image')?.naturalWidth === 2400 && document.querySelector('.fx-imgview [data-iv-count]')?.textContent === '3 / 3'", '截图大图 2400×1350', 15000)
  await delay(400)
  await shot('B-flow-image-1440-light.png')
  await cdp.eval("document.documentElement.dataset.theme = 'dark'; true")
  await delay(350)
  const darkBg = await cdp.eval("getComputedStyle(document.querySelector('.fx-imgview .iv-viewport')).backgroundColor")
  await shot('B-flow-image-1440-dark.png')
  ok('深色主题下画布内预览随 token 变化且图片可见', darkBg !== 'rgba(0, 0, 0, 0)' && await cdp.eval("!!document.querySelector('.fx-imgview .iv-image')"), { darkBg })
  await cdp.eval("document.documentElement.dataset.theme = 'light'; true")
  await delay(200)
  ok('页面无未捕获异常', cdp.exceptions.length === 0, cdp.exceptions.slice(0, 5))
} catch (error) {
  if (!error?.skip) { fail++; console.log('  ✗ 致命错误:', error?.stack || error) }
} finally {
  try { cdp?.close() } catch {}
  await stopChrome()
  await stopHost()
  try { fs.rmSync(home, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(chromeHome, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(projDir, { recursive: true, force: true }) } catch {}
  console.log('Flow image e2e: ' + pass + ' passed, ' + fail + ' failed')
  if (fail > 0) process.exitCode = 1
}
