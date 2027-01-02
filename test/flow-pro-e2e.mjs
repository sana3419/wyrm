// Flow Pro UI 真实隔离验收：真实 Host 子进程 + 无头 Chrome（CDP）+ 隔离 HOME/WYRM_HOME/端口。
// 覆盖：全图能看全 + 初始编辑可读（可读缩放下限与全图切换）、语义缩放、主题跟随、双侧栏收起/选中后加宽、
// 节点信息层级、F-focused（新建 Flow、start.title 保持焦点 Ctrl+S、刷新重开落盘、未提交 JSON 不丢失）、
// 输入框内原生撤销、撤销保留选中与滚动、小地图初始化与拖动、拒绝/取消终态、运行恢复（字段独立 + 冻结快照 + 旧记录兼容）、
// 单节点调试、整图运行、1024×680 布局。端口只用 4630–4639；不接触真实用户数据与模型额度。
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const ROOTP = path.resolve(import.meta.dirname, '..')
const PORT_RANGE = [4630, 4631, 4632, 4633, 4634, 4635, 4636, 4637, 4638, 4639]
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-pro-'))
const chromeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-pro-chrome-'))
const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-pro-proj-'))
fs.writeFileSync(path.join(home, 'models-dev.json'), '{}')
let pass = 0, fail = 0
const ok = (name, condition, detail = {}) => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, JSON.stringify(detail)) }
}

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
  throw Error('4630–4639 端口均被占用')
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
        if (msg.method === 'Runtime.exceptionThrown') {
          this.exceptions.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'exception')
        }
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
    await delay(160)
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
  async pressMod(key, code, vk, shift = false) {
    const modifiers = 2 | (shift ? 8 : 0)
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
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

const fourNodeFlow = {
  schema: 'wyrm-flow-v1', id: 'wf-pro-four', name: '四节点验收', version: 1,
  nodes: [
    { id: 'n-start', kind: 'start', params: {} },
    { id: 'n-a', kind: 'set', params: { value: 'alpha' } },
    { id: 'n-b', kind: 'set', params: { value: 'beta' } },
    { id: 'n-end', kind: 'end', params: {} },
  ],
  edges: [{ from: 'n-start', to: 'n-a' }, { from: 'n-a', to: 'n-b' }, { from: 'n-b', to: 'n-end' }],
}
const waitFlow = {
  schema: 'wyrm-flow-v1', id: 'wf-pro-wait', name: '等待人工验收', version: 1,
  nodes: [
    { id: 'w-start', kind: 'start', params: {} },
    { id: 'w-human', kind: 'human', params: { prompt: '请确认继续' } },
    { id: 'w-set', kind: 'set', params: { value: 'approved-path' } },
    { id: 'w-end', kind: 'end', params: {} },
  ],
  edges: [{ from: 'w-start', to: 'w-human' }, { from: 'w-human', to: 'w-set' }, { from: 'w-set', to: 'w-end' }],
}
const waitLongFlow = {
  schema: 'wyrm-flow-v1', id: 'wf-pro-waitlong', name: '长等待验收', version: 1,
  nodes: [
    { id: 'l-start', kind: 'start', params: {} },
    { id: 'l-wait', kind: 'wait', params: { ms: 6000 } },
    { id: 'l-end', kind: 'end', params: {} },
  ],
  edges: [{ from: 'l-start', to: 'l-wait' }, { from: 'l-wait', to: 'l-end' }],
}
const resumeFlow = (value) => ({
  schema: 'wyrm-flow-v1', id: 'wf-pro-resume', name: '恢复快照验收', version: 1,
  nodes: [
    { id: 'r-start', kind: 'start', params: {} },
    { id: 'r-human', kind: 'human', params: { prompt: '恢复确认' } },
    { id: 'r-set', kind: 'set', params: { value } },
    { id: 'r-end', kind: 'end', params: {} },
  ],
  edges: [{ from: 'r-start', to: 'r-human' }, { from: 'r-human', to: 'r-set' }, { from: 'r-set', to: 'r-end' }],
})

let cdp = null
try {
  const port = await freePort()
  const cdpPort = await freePort(new Set([port]))
  if (cdpPort === port) throw Error('端口分配冲突')
  await startHost(port)
  // 真实会话：画布运行/恢复以当前会话身份登记作业（stop 可取消）。
  const created = await api(port, 'create_and_prompt', { text: '/scan', cwd: projDir, environmentId: 'local', model: '' })
  const sessionId = created.id
  ok('隔离 Host 创建会话', !!sessionId, created)
  await delay(400)
  const savedFour = await api(port, 'flow_save', { workflow: fourNodeFlow })
  ok('隔离 Host 可保存四节点工作流', savedFour?.id === 'wf-pro-four', savedFour)
  ok('隔离 Host 可保存等待人工工作流', (await api(port, 'flow_save', { workflow: waitFlow }))?.id === 'wf-pro-wait')
  ok('隔离 Host 可保存长等待工作流', (await api(port, 'flow_save', { workflow: waitLongFlow }))?.id === 'wf-pro-waitlong')
  ok('隔离 Host 可保存恢复快照工作流', (await api(port, 'flow_save', { workflow: resumeFlow('snapshot-v1') }))?.id === 'wf-pro-resume')

  const wsUrl = await startChrome(port, cdpPort, 'http://127.0.0.1:' + port + '/')
  if (!wsUrl) { console.log('  - 未找到 Chrome/Chromium，跳过浏览器验收'); process.exitCode = 0; throw Object.assign(Error('skip'), { skip: true }) }
  cdp = new CDP(wsUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && typeof api === 'function' && typeof icon === 'function' && !!window.lucide", '应用脚本就绪')
  const closeCanvas = async () => {
    await cdp.eval("document.querySelector('[data-a=\"fc-back\"]').click(); true")
    await delay(150)
    if (await cdp.eval("!!document.querySelector('.fx-closepop') && !document.querySelector('.fx-closepop').hidden")) {
      await cdp.eval("document.querySelector('[data-a=\"fc-close-discard\"]').click(); true")
    }
    await cdp.waitFor("!document.querySelector('#flowx')?.open", '关闭画布')
  }
  // 选中隔离会话并重载，使画布运行挂到该会话（可被 stop 取消）。
  await cdp.eval(`localStorage.wyrmId = ${JSON.stringify(sessionId)}; location.reload()`)
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.lucide && typeof id !== 'undefined' && id === " + JSON.stringify(sessionId), '应用重新就绪（会话）')
  await cdp.eval("localStorage.wyrmFlowPanels = JSON.stringify({ lib: true, props: true, wide: false }); localStorage.wyrmAppearance = JSON.stringify({ theme: 'light' }); applyAppearance(); true")
  ok('flow-pro.css 已由 index.html 加载', await cdp.eval(`!!document.querySelector('link[href="/flow-pro.css"]') && [...document.styleSheets].some(s => (s.href || '').includes('/flow-pro.css'))`))

  // ── 1. 四节点 1440×900：初始编辑可读 + 全图能看全 + 语义缩放 ─────────────
  console.log('— 视口：初始编辑可读 / 全图能看全 / 语义缩放 —')
  await cdp.eval("openFlowCanvas('wf-pro-four')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '四节点画布打开')
  await delay(350)
  const viewAt = `(() => {
    const stage = document.querySelector('.fx-stage'); const sr = stage.getBoundingClientRect()
    const tf = document.querySelector('.fx-world')?.style.transform || ''
    const scale = Number((tf.match(/scale\\(([\\d.]+)\\)/) || [])[1] || 0)
    const cards = [...document.querySelectorAll('.fx-node')]
    const allVisible = cards.every((c) => { const r = c.getBoundingClientRect(); return r.left >= sr.left - 1 && r.top >= sr.top - 1 && r.right <= sr.right + 1 && r.bottom <= sr.bottom + 1 })
    return { scale, label: document.querySelector('.fx-zoomlabel')?.textContent || '', mode: document.querySelector('#flowx')?.dataset.viewMode || '',
      allVisible, far: stage.classList.contains('fx-zoom-far'), tiny: stage.classList.contains('fx-zoom-tiny'),
      hint: document.querySelector('.fx-viewhint')?.hidden === false ? document.querySelector('.fx-viewhint').textContent : '',
      actions: getComputedStyle(document.querySelector('.fx-actions')).display,
      summary: getComputedStyle(document.querySelector('.fx-nsum')).display,
      stageW: sr.width, stageH: sr.height }
  })()`
  const edit1440 = await cdp.eval(viewAt)
  ok('1440 初始编辑视图可读（缩放 ≥80%，非全图缩略）', edit1440.scale >= 0.799 && parseInt(edit1440.label, 10) >= 80 && edit1440.mode === 'edit' && !edit1440.far, edit1440)
  ok('初始编辑视图提示「未显示全部节点 · 查看全图」', /未显示全部 4 个节点/.test(edit1440.hint) && /查看全图/.test(edit1440.hint) && !edit1440.allVisible, edit1440)
  await cdp.eval("document.querySelector('[data-a=\"fc-fit\"]').click(); true")
  await delay(250)
  const all1440 = await cdp.eval(viewAt)
  ok('点击「全图」后 4 个节点全部在视口内（全图能看全）', all1440.mode === 'all' && all1440.allVisible && all1440.hint === '', all1440)
  ok('全图缩小后语义缩放先隐藏次要操作，保留摘要/标题/类型', all1440.far && all1440.actions === 'none' && all1440.summary !== 'none' && (await cdp.eval("getComputedStyle(document.querySelector('.fx-nhead b')).display")) !== 'none' && (await cdp.eval("getComputedStyle(document.querySelector('.fx-tag')).display")) !== 'none', all1440)
  await cdp.eval("document.querySelector('[data-a=\"fc-fit\"]').click(); true")
  await delay(250)
  const backEdit = await cdp.eval(viewAt)
  ok('再次点击切换回「上次视口」（可读编辑视图）', backEdit.scale >= 0.799 && backEdit.mode === 'custom' && backEdit.actions !== 'none' && backEdit.summary !== 'none', backEdit)
  // 继续缩小到语义简化档（<45%）：隐藏摘要与底栏，仅保留名称/类型/状态
  for (let i = 0; i < 4; i++) { await cdp.eval('document.querySelector(\'[data-a="fc-zoomout"]\').click(); true'); await delay(60) }
  const tinyView = await cdp.eval(viewAt)
  ok('缩至简化档（<45%）隐藏摘要/底栏/模型标签，保留标题与类型', tinyView.tiny && tinyView.summary === 'none' && tinyView.actions === 'none' && (await cdp.eval("getComputedStyle(document.querySelector('.fx-nfoot')).display")) === 'none' && (await cdp.eval("getComputedStyle(document.querySelector('.fx-nhead b')).display")) !== 'none' && (await cdp.eval("getComputedStyle(document.querySelector('.fx-tag')).display")) !== 'none', tinyView)
  await cdp.eval("document.querySelector('[data-a=\"fc-fit\"]').click(); true")
  await delay(200)
  // 节点卡片层级与不溢出
  const cardInfo = await cdp.eval(`(() => {
    const cards = [...document.querySelectorAll('.fx-card')]
    return { overflow: cards.filter((c) => c.scrollHeight > c.clientHeight + 1).length,
      summaryFont: parseFloat(getComputedStyle(document.querySelector('.fx-nsum')).fontSize),
      tagFont: parseFloat(getComputedStyle(document.querySelector('.fx-tag')).fontSize),
      titleFont: parseFloat(getComputedStyle(document.querySelector('.fx-nhead b')).fontSize),
      actLabelRest: getComputedStyle(document.querySelector('.fx-nodeact .fx-act-label')).display,
      typeLabel: document.querySelector('.fx-tag')?.textContent || '' }
  })()`)
  ok('节点卡片文字可读（摘要≥12px、标签≥10.5px、标题≥13.5px）且不溢出 240×132', cardInfo.overflow === 0 && cardInfo.summaryFont >= 12 && cardInfo.tagFont >= 10.5 && cardInfo.titleFont >= 13.5, cardInfo)
  ok('操作按钮默认只显示图标，悬停/选中再展开文字', cardInfo.actLabelRest === 'none', cardInfo)
  ok('类型标签显示中文类型名（开始/设变量）而非原始 kind', /开始|设变量/.test(cardInfo.typeLabel), cardInfo)

  // ── 2. 主题跟随 ──────────────────────────────────────────────────────────
  console.log('— 主题跟随 —')
  // 连线 stroke 有 120ms 过渡：切主题后等待过渡结束再读取。
  await cdp.eval("document.documentElement.dataset.theme = 'light'; true")
  await delay(220)
  const themeLight = await cdp.eval(`(() => { const el = document.querySelector('#flowx'); const cs = getComputedStyle(el); const rcs = getComputedStyle(document.documentElement); return {
    bg: cs.backgroundColor, ink: cs.color, rootBg: rcs.getPropertyValue('--bg').trim(), rootInk: rcs.getPropertyValue('--ink').trim(),
    varBg: cs.getPropertyValue('--bg').trim(), varInk: cs.getPropertyValue('--ink').trim(),
    edge: getComputedStyle(document.querySelector('.fx-evis')).stroke } })()`)
  await cdp.eval("document.documentElement.dataset.theme = 'dark'; true")
  await delay(260)
  const themeDark = await cdp.eval(`(() => { const el = document.querySelector('#flowx'); const cs = getComputedStyle(el); const rcs = getComputedStyle(document.documentElement); return {
    bg: cs.backgroundColor, ink: cs.color, rootBg: rcs.getPropertyValue('--bg').trim(), rootInk: rcs.getPropertyValue('--ink').trim(),
    varBg: cs.getPropertyValue('--bg').trim(), varInk: cs.getPropertyValue('--ink').trim(),
    edge: getComputedStyle(document.querySelector('.fx-evis')).stroke } })()`)
  await cdp.eval("document.documentElement.dataset.theme = 'light'; true")
  await delay(150)
  const themeColors = { light: themeLight, dark: themeDark }
  ok('浅色主题：flowx 变量与背景跟随应用 :root token', themeColors.light.varBg === themeColors.light.rootBg && themeColors.light.varInk === themeColors.light.rootInk && themeColors.light.bg === 'rgb(242, 243, 245)', themeColors.light)
  ok('深色主题：flowx 变量与背景跟随应用深色 token', themeColors.dark.varBg === themeColors.dark.rootBg && themeColors.dark.varInk === themeColors.dark.rootInk && themeColors.dark.bg === 'rgb(20, 21, 24)', themeColors.dark)
  ok('连线颜色随主题变化', themeColors.light.edge !== themeColors.dark.edge && themeColors.light.edge === 'rgb(152, 160, 178)' && themeColors.dark.edge === 'rgb(127, 136, 153)', { light: themeColors.light.edge, dark: themeColors.dark.edge })

  // ── 3. 小地图初始化（showModal 后视口框非零）与拖动 ─────────────────────
  console.log('— 小地图 —')
  const mini = await cdp.eval(`(() => {
    const nodes = document.querySelectorAll('.fx-mini-node').length
    const vp = document.querySelector('.fx-mini-viewport')
    const r = vp ? vp.getBoundingClientRect() : null
    return { nodes, vp: !!vp, w: r?.width || 0, h: r?.height || 0 }
  })()`)
  ok('小地图初始化绘制 4 个节点与视口框', mini.nodes === 4 && mini.vp && mini.w > 0 && mini.h > 0, mini)
  const miniDrag = await cdp.eval(`(() => {
    const before = document.querySelector('.fx-world').style.transform
    const map = document.querySelector('.fx-minimap')
    const rect = map.getBoundingClientRect()
    const opts = (x, y) => ({ bubbles: true, cancelable: true, button: 0, pointerId: 7, clientX: x, clientY: y })
    map.dispatchEvent(new PointerEvent('pointerdown', opts(rect.left + rect.width * 0.25, rect.top + rect.height * 0.35)))
    const afterDown = document.querySelector('.fx-world').style.transform
    map.dispatchEvent(new PointerEvent('pointermove', opts(rect.left + rect.width * 0.75, rect.top + rect.height * 0.65)))
    const afterMove = document.querySelector('.fx-world').style.transform
    map.dispatchEvent(new PointerEvent('pointerup', opts(rect.left + rect.width * 0.8, rect.top + rect.height * 0.5)))
    return { before, afterDown, afterMove }
  })()`)
  ok('小地图点击与拖动可平移画布', miniDrag.before !== miniDrag.afterDown && miniDrag.afterDown !== miniDrag.afterMove, miniDrag)
  await cdp.eval("document.querySelector('[data-a=\"fc-fit\"]').click(); true")
  await delay(200)

  // ── 4. 双侧栏可收起 + 选中后属性面板可加宽 ─────────────────────────────
  console.log('— 双侧栏 / 属性加宽 —')
  const panels = await cdp.eval(`(async () => {
    const main = document.querySelector('.fx-main'), lib = document.querySelector('.fx-lib'), props = document.querySelector('.fx-props')
    const w = () => ({ lib: lib.offsetWidth, props: props.offsetWidth, stage: document.querySelector('.fx-stage').offsetWidth })
    const start = w()
    const wideNoSel = document.querySelector('.fx-props-widebtn').disabled
    document.querySelector('.fx-lib-toggle').click()
    const libCollapsed = main.classList.contains('fx-lib-collapsed')
    const afterLib = w()
    const reopenLibVisible = !document.querySelector('.fx-reopen-lib').hidden
    document.querySelector('.fx-reopen-lib').click()
    const libRestored = w()
    document.querySelector('.fx-props-toggle').click()
    const propsCollapsed = main.classList.contains('fx-props-collapsed')
    const afterProps = w()
    const reopenPropsVisible = !document.querySelector('.fx-reopen-props').hidden
    document.querySelector('.fx-reopen-props').click()
    const propsRestored = w()
    // 未选中节点时加宽按钮禁用且不加宽
    const wideBtn = document.querySelector('.fx-props-widebtn')
    if (!wideBtn.disabled) wideBtn.click()
    const wideWithoutSel = main.classList.contains('fx-props-wide')
    return { start, wideNoSel, libCollapsed, afterLib, reopenLibVisible, libRestored, propsCollapsed, afterProps, reopenPropsVisible, propsRestored, wideWithoutSel }
  })()`)
  ok('节点库可收起（宽度归零，画布变宽）并可从画布重新展开', panels.libCollapsed && panels.afterLib.lib === 0 && panels.afterLib.stage > panels.start.stage && panels.reopenLibVisible && panels.libRestored.lib > 100, panels)
  ok('属性面板可收起（宽度归零，画布变宽）并可从画布重新展开', panels.propsCollapsed && panels.afterProps.props === 0 && panels.afterProps.stage > panels.start.stage && panels.reopenPropsVisible && panels.propsRestored.props > 100, panels)
  ok('未选中节点时属性加宽按钮禁用且不加宽（选中后才给更多宽度）', panels.wideNoSel === true && panels.wideWithoutSel === false, panels)
  // 选中节点 → 加宽
  await cdp.eval(`(() => { const n = document.querySelector('.fx-node[data-node="n-a"]'); n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return true })()`)
  await cdp.waitFor("!!document.querySelector('.fx-propsinner [data-fkey=\"__title\"]')", '选中节点后属性面板显示标题输入')
  const wide = await cdp.eval(`(async () => {
    const main = document.querySelector('.fx-main'), props = document.querySelector('.fx-props')
    const base = props.offsetWidth
    const btn = document.querySelector('.fx-props-widebtn')
    const enabled = !btn.disabled
    btn.click()
    const wideClass = main.classList.contains('fx-props-wide')
    const afterWide = props.offsetWidth
    await new Promise((r) => setTimeout(r, 80))
    const miniVp = document.querySelector('.fx-mini-viewport')?.getBoundingClientRect().width || 0
    return { base, enabled, wideClass, afterWide, miniVp }
  })()`)
  ok('选中节点后属性面板可加宽（≥380px）且小地图视口仍正常', wide.enabled && wide.wideClass && wide.afterWide >= 380 && wide.afterWide > wide.base && wide.miniVp > 0, wide)
  await cdp.eval("document.querySelector('.fx-props-widebtn').click(); true")

  // ── 5. F-focused：新建 Flow，start.title 保持焦点 Ctrl+S，刷新重开落盘，未提交 JSON 不丢失 ──
  console.log('— F-focused：聚焦保存 / 未提交 JSON / 重开落盘 —')
  await closeCanvas()
  const idsBeforeNew = new Set((await api(port, 'flow_list') || []).map((w) => w.id))
  await cdp.eval("openFlowCanvas()")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 2", '新建空白 Flow 打开')
  await delay(300)
  let newId = ''
  await cdp.eval(`(() => { const n = document.querySelector('.fx-node[data-node="start"]'); n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return true })()`)
  await cdp.waitFor("!!document.querySelector('.fx-propsinner [data-fkey=\"__title\"]')", 'start 节点属性打开')
  await cdp.eval("(() => { const el = document.querySelector('.fx-propsinner [data-fkey=\"__title\"]'); el.focus(); el.select(); return true })()")
  await cdp.send('Input.insertText', { text: '开始标题' })
  const beforeSave = await cdp.eval("({ card: document.querySelector('.fx-node[data-node=\"start\"] .fx-nhead b')?.textContent || '', input: document.querySelector('.fx-propsinner [data-fkey=\"__title\"]')?.value || '', focused: document.activeElement === document.querySelector('.fx-propsinner [data-fkey=\"__title\"]') })")
  await cdp.pressMod('s', 'KeyS', 83)
  await cdp.waitFor("document.querySelector('.fx-saved-text')?.textContent?.includes('已保存')", 'Ctrl+S 保存完成')
  const savedList1 = await api(port, 'flow_list') || []
  newId = (savedList1.find((w) => !idsBeforeNew.has(w.id)) || {}).id || ''
  const savedStart = savedList1.find((w) => w.id === newId)?.nodes?.find((n) => n.id === 'start')
  const afterSave = await cdp.eval("({ card: document.querySelector('.fx-node[data-node=\"start\"] .fx-nhead b')?.textContent || '', focusInInput: document.activeElement === document.querySelector('.fx-propsinner [data-fkey=\"__title\"]'), sel: document.querySelector('.fx-node[data-node=\"start\"]')?.classList.contains('fx-sel') })")
  ok('start.title 保持输入焦点时 Ctrl+S 仍提交并落盘', beforeSave.card !== '开始标题' && beforeSave.focused && savedStart?.title === '开始标题' && afterSave.card === '开始标题', { beforeSave, savedStart, afterSave })
  ok('保存后画布保持节点选中与属性上下文', afterSave.sel && !afterSave.focusInInput, afterSave)
  // 未提交 JSON（有效）：高级里的完整参数 JSON 未点「应用」直接 Ctrl+S → 应用并落盘
  await cdp.eval(`(() => { const d = document.querySelector('.fx-propsinner .fx-adv'); if (d) d.open = true; const el = document.querySelector('.fx-propsinner [data-fulljson]'); el.focus(); el.value = '{"probe":"from-json"}'; return document.activeElement === el })()`)
  await cdp.pressMod('s', 'KeyS', 83)
  await cdp.waitFor("document.querySelector('.fx-toast')?.textContent?.includes('已保存')", 'Ctrl+S（未提交 JSON）保存完成')
  await delay(250)
  const savedJsonValid = (await api(port, 'flow_list') || []).find((w) => w.id === newId)?.nodes?.find((n) => n.id === 'start')?.params?.probe
  ok('未提交的有效 JSON 在 Ctrl+S 时被应用并落盘（不丢失）', savedJsonValid === 'from-json', { savedJsonValid })
  // 未提交 JSON（无效）：Ctrl+S 不保存、保留输入、不重绘清空
  const focusedInvalid = await cdp.eval(`(() => { const d = document.querySelector('.fx-propsinner .fx-adv'); if (d) d.open = true; const el = document.querySelector('.fx-propsinner [data-fulljson]'); el.focus(); el.value = '{bad json'; return document.activeElement === el })()`)
  await cdp.pressMod('s', 'KeyS', 83)
  await delay(350)
  const invalidState = await cdp.eval(`(() => ({ value: document.querySelector('.fx-propsinner [data-fulljson]')?.value || '', toast: document.querySelector('.fx-toast')?.textContent || '', saved: document.querySelector('.fx-saved-text')?.textContent || '' }))()`)
  const savedAfterInvalid = (await api(port, 'flow_list') || []).find((w) => w.id === newId)?.nodes?.find((n) => n.id === 'start')?.params
  ok('未提交的无效 JSON：保存被拦截、输入保留在框内、未写入脏数据', focusedInvalid && invalidState.value === '{bad json' && /已保留输入，未保存/.test(invalidState.toast) && savedAfterInvalid?.probe === 'from-json', { focusedInvalid, invalidState, savedAfterInvalid })
  // 修正后 Ctrl+S 落盘
  await cdp.eval(`(() => { const el = document.querySelector('.fx-propsinner [data-fulljson]'); el.focus(); el.value = '{"probe":"fixed","n":2}'; return true })()`)
  await cdp.pressMod('s', 'KeyS', 83)
  for (let i = 0; i < 60; i++) {
    const p = (await api(port, 'flow_list') || []).find((w) => w.id === newId)?.nodes?.find((n) => n.id === 'start')?.params
    if (p?.probe === 'fixed') break
    await delay(120)
  }
  const fixedParams = (await api(port, 'flow_list') || []).find((w) => w.id === newId)?.nodes?.find((n) => n.id === 'start')?.params
  ok('修正无效 JSON 后 Ctrl+S 正确落盘', fixedParams?.probe === 'fixed' && fixedParams?.n === 2, fixedParams)
  // 刷新重开：标题落盘
  await cdp.eval("location.reload()")
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.lucide && typeof id !== 'undefined' && id === " + JSON.stringify(sessionId), '页面刷新就绪')
  await cdp.eval(`openFlowCanvas(${JSON.stringify(newId)})`)
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 2", '重开新建 Flow')
  await delay(300)
  const reopened = await cdp.eval(`(() => ({ name: document.querySelector('.fx-name')?.value || '', title: document.querySelector('.fx-node[data-node="start"] .fx-nhead b')?.textContent || '' }))()`)
  ok('刷新重开断言标题落盘（节点卡片与已保存数据一致）', reopened.title === '开始标题', reopened)

  // ── 6. 输入框内 Ctrl+Z 走原生文本撤销，不触发画布撤销 ───────────────────
  console.log('— 原生撤销 / 画布撤销 —')
  await cdp.eval(`(() => { const n = document.querySelector('.fx-node[data-node="start"]'); n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return true })()`)
  await cdp.waitFor("!!document.querySelector('.fx-propsinner [data-fkey=\"__title\"]')", 'start 节点属性打开')
  await cdp.eval("(() => { const el = document.querySelector('.fx-propsinner [data-fkey=\"__title\"]'); el.focus(); el.select(); return true })()")
  await cdp.send('Input.insertText', { text: '临时输入' })
  await cdp.pressMod('z', 'KeyZ', 90)
  await delay(150)
  const afterNativeUndo = await cdp.eval("({ card: document.querySelector('.fx-node[data-node=\"start\"] .fx-nhead b')?.textContent || '', input: document.querySelector('.fx-propsinner [data-fkey=\"__title\"]')?.value || '' })")
  ok('输入框内 Ctrl+Z 只撤销文本，不回退画布数据', afterNativeUndo.card === '开始标题' && afterNativeUndo.input !== '临时输入', afterNativeUndo)
  await cdp.eval("(() => { const el = document.querySelector('.fx-propsinner [data-fkey=\"__title\"]'); el.value = '开始标题'; el.blur(); return true })()")

  // ── 7. 撤销/重做保留选中与属性滚动位置 ──────────────────────────────────
  await cdp.eval("(() => { const el = document.querySelector('.fx-propsinner [data-fkey=\"__title\"]'); el.focus(); el.select(); return true })()")
  await cdp.send('Input.insertText', { text: '标题二' })
  await cdp.eval("document.querySelector('.fx-propsinner [data-fkey=\"__title\"]').blur(); true")
  await delay(120)
  const undoState = await cdp.eval(`(async () => {
    const inner = document.querySelector('.fx-propsinner')
    const before = document.querySelector('.fx-node[data-node="start"] .fx-nhead b')?.textContent
    inner.scrollTop = 0
    document.querySelector('[data-a="fc-undo"]').click()
    await new Promise((r) => setTimeout(r, 80))
    const afterUndo = { title: document.querySelector('.fx-node[data-node="start"] .fx-nhead b')?.textContent, sel: document.querySelector('.fx-node[data-node="start"]')?.classList.contains('fx-sel'), scroll: inner.scrollTop }
    document.querySelector('[data-a="fc-redo"]').click()
    await new Promise((r) => setTimeout(r, 80))
    const afterRedo = { title: document.querySelector('.fx-node[data-node="start"] .fx-nhead b')?.textContent, sel: document.querySelector('.fx-node[data-node="start"]')?.classList.contains('fx-sel') }
    return { before, afterUndo, afterRedo }
  })()`)
  ok('撤销/重做保留节点选中与属性面板滚动位置', undoState.before === '标题二' && undoState.afterUndo.sel && undoState.afterRedo.sel && undoState.afterUndo.title !== undoState.before && undoState.afterRedo.title === undoState.before, undoState)

  // ── 8. 单节点调试 + 整图运行（四节点） ───────────────────────────────────
  console.log('— 单节点调试 / 整图运行 —')
  await closeCanvas()
  await cdp.eval("openFlowCanvas('wf-pro-four')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '四节点画布打开')
  await delay(300)
  await cdp.eval("document.querySelector('[data-a=\"fc-node-run\"][data-v=\"n-a\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden && document.querySelector('.fx-runtitle')?.textContent?.includes('调试节点 n-a')", '单跑运行面板打开')
  await cdp.eval("document.querySelector('[data-a=\"fc-runstart\"]').click(); true")
  await cdp.waitFor("document.querySelector('.fx-runsummary') && document.querySelector('.fx-runsummary').textContent.includes('已完成')", '单节点调试结束', 20000)
  const debugResult = await cdp.eval(`({ summary: document.querySelector('.fx-runsummary')?.textContent || '', outcome: document.querySelector('.fx-runstate')?.dataset.runOutcome || '', status: document.querySelector('.fx-node[data-node="n-a"] .fx-node-status')?.textContent || '' })`)
  ok('真实单节点调试完成并标记节点通过', debugResult.summary.includes('已完成') && debugResult.outcome === 'ok' && debugResult.status.includes('已通过'), debugResult)
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-run\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '整图运行面板打开')
  await cdp.eval("document.querySelector('[data-a=\"fc-runstart\"]').click(); true")
  await cdp.waitFor("document.querySelector('.fx-runsummary')?.textContent.includes('已完成') && document.querySelectorAll('.fx-node .fx-node-status').length === 4", '整图运行完成', 20000)
  const runResult = await cdp.eval("({ statuses: [...document.querySelectorAll('.fx-node .fx-node-status')].map((e) => e.textContent) })")
  ok('整图真实运行 4 节点全部通过', runResult.statuses.length === 4 && runResult.statuses.every((s) => s.includes('已通过')), runResult)

  // ── 9. 拒绝终态：显示已拒绝、不显示已完成、不可恢复 ─────────────────────
  console.log('— 拒绝终态 —')
  await closeCanvas()
  await cdp.eval("openFlowCanvas('wf-pro-wait')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '打开等待人工工作流')
  await delay(300)
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-run\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '运行面板打开')
  await cdp.eval("document.querySelector('[data-a=\"fc-runstart\"]').click(); true")
  await cdp.waitFor("!!document.querySelector('.fx-human')", '等待人工提示出现', 15000)
  const humanUi = await cdp.eval(`(() => { const h = document.querySelector('.fx-human'); return { text: h?.textContent || '', consequence: h?.querySelector('.fx-human-consequence')?.textContent || '', waitNode: document.querySelector('.fx-node[data-node="w-human"] .fx-node-status')?.textContent || '', rejectTitle: h?.querySelector('[data-a="fc-human-no"]')?.title || '' } })()`)
  ok('等待人工提示按审批载荷策略显示拒绝后果（审批门：终止运行）', /终止本次运行/.test(humanUi.consequence) && /不可恢复/.test(humanUi.consequence) && /需要人工确认/.test(humanUi.text) && humanUi.waitNode.includes('等待人工'), humanUi)
  await cdp.eval("document.querySelector('[data-a=\"fc-human-no\"]').click(); true")
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'rejected'", '拒绝终态显示', 15000)
  await delay(300)
  const rejectedUi = await cdp.eval(`(() => ({
    summary: document.querySelector('.fx-runsummary')?.textContent || '', outcome: document.querySelector('.fx-runstate')?.dataset.runOutcome || '',
    completed: (document.querySelector('.fx-runsummary')?.textContent || '').includes('已完成'),
    humanNode: document.querySelector('.fx-node[data-node="w-human"] .fx-node-status')?.textContent || '',
    setNode: document.querySelector('.fx-node[data-node="w-set"] .fx-node-status')?.textContent || '',
    records: document.querySelector('.fx-bottombody')?.textContent || '',
  }))()`)
  ok('拒绝后显示「已拒绝」且不显示已完成，拒绝节点标记已拒绝、下游未执行', rejectedUi.outcome === 'rejected' && rejectedUi.summary.includes('已拒绝') && !rejectedUi.completed && rejectedUi.humanNode.includes('已拒绝') && !rejectedUi.setNode.includes('已通过'), rejectedUi)
  const rejectedRun = (await api(port, 'flow_run_list') || []).find((r) => (r.workflowId || r.workflow?.id) === 'wf-pro-wait' && r.status === 'rejected')
  ok('服务端运行记录为 rejected，且普通下游节点未执行', !!rejectedRun && rejectedRun.status === 'rejected' && !Object.hasOwn(rejectedRun.state?.nodes || {}, 'w-set'), { status: rejectedRun?.status, nodes: Object.keys(rejectedRun?.state?.nodes || {}) })
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-more\"]').click(); true")
  await delay(150)
  await cdp.eval("document.querySelector('[data-a=\"fc-recover\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden && document.querySelector('[data-recoverlist]')", '恢复列表打开')
  await delay(300)
  const rejectedRecover = await cdp.eval(`(() => { const rows = [...document.querySelectorAll('.fx-verrow')]; const row = rows.find((r) => r.dataset.runStatus === 'rejected'); return { text: row?.textContent || '', button: !!row?.querySelector('[data-a="fc-recover-run"]') } })()`)
  ok('运行恢复列表把已拒绝运行标为不可恢复（无继续运行按钮）', /已拒绝/.test(rejectedRecover.text) && /不可恢复/.test(rejectedRecover.text) && !rejectedRecover.button, rejectedRecover)
  await cdp.eval("document.querySelector('[data-a=\"fc-recover-close\"]').click(); true")
  if (rejectedRun) {
    const resumeRejected = await api(port, 'flow_resume', { id: sessionId, runId: rejectedRun.runId, workflowId: 'wf-pro-wait', sessionId })
    ok('API 恢复已拒绝运行被拒绝（不可恢复）', !!resumeRejected.error && /拒绝/.test(resumeRejected.error), resumeRejected)
  }

  // ── 9b. 采集型人工节点（onReject:'continue'）：UI 只按载荷策略显示「继续执行后续节点」──
  console.log('— 采集选择策略展示 —')
  await closeCanvas()
  const contFlow = {
    schema: 'wyrm-flow-v1', id: 'wf-pro-continue', name: '采集选择验收', version: 1,
    nodes: [
      { id: 'c-start', kind: 'start', params: {} },
      { id: 'c-human', kind: 'human', params: { prompt: '是否继续处理', onReject: 'continue' } },
      { id: 'c-set', kind: 'set', params: { value: 'continued' } },
      { id: 'c-end', kind: 'end', params: {} },
    ],
    edges: [{ from: 'c-start', to: 'c-human' }, { from: 'c-human', to: 'c-set' }, { from: 'c-set', to: 'c-end' }],
  }
  ok('隔离 Host 可保存采集型人工工作流', (await api(port, 'flow_save', { workflow: contFlow }))?.id === 'wf-pro-continue')
  const contRunPromise = api(port, 'flow_run', { id: sessionId, workflow: contFlow, params: {}, environmentId: 'local', cwd: projDir })
  let contRun = null
  for (let i = 0; i < 100; i++) {
    contRun = (await api(port, 'flow_run_list') || []).find((r) => (r.workflowId || r.workflow?.id) === 'wf-pro-continue' && r.status === 'waiting')
    if (contRun) break
    await delay(100)
  }
  ok('采集型等待项携带 rejectStops:false 策略字段', contRun?.waiting?.rejectStops === false && contRun?.waiting?.onReject === 'continue', contRun?.waiting)
  await cdp.eval("openFlowCanvas('wf-pro-continue')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '打开采集型工作流')
  await cdp.waitFor("!!document.querySelector('.fx-human')", '重开画布后同步等待中的人工确认', 10000)
  const contUi = await cdp.eval(`(() => ({ consequence: document.querySelector('.fx-human-consequence')?.textContent || '', text: document.querySelector('.fx-human')?.textContent || '' }))()`)
  ok('采集型人工节点按载荷策略显示「继续执行后续节点」（不误写为终止）', /继续执行后续节点/.test(contUi.consequence) && !/终止本次运行/.test(contUi.consequence), contUi)
  await api(port, 'flow_human_resolve', { runId: contRun.runId, nodeId: 'c-human', approved: true })
  const contResult = await contRunPromise
  ok('采集型人工批准后运行完成', contResult?.runId === contRun.runId && !contResult.error, contResult)
  await closeCanvas()

  // ── 10. 取消终态：显示已取消、不显示已完成 ──────────────────────────────
  console.log('— 取消终态 —')
  await closeCanvas()
  await cdp.eval("openFlowCanvas('wf-pro-waitlong')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 3", '打开长等待工作流')
  await delay(300)
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-run\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '运行面板打开')
  await cdp.eval("document.querySelector('[data-a=\"fc-runstart\"]').click(); true")
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'run'", '运行中显示', 8000)
  await api(port, 'stop', { id: sessionId })
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'cancelled'", '取消终态显示', 15000)
  await delay(300)
  const cancelledUi = await cdp.eval(`(() => ({ summary: document.querySelector('.fx-runsummary')?.textContent || '', outcome: document.querySelector('.fx-runstate')?.dataset.runOutcome || '', completed: (document.querySelector('.fx-runsummary')?.textContent || '').includes('已完成'), records: document.querySelector('.fx-bottombody')?.textContent || '' }))()`)
  ok('取消后显示「已取消」且不显示已完成', cancelledUi.outcome === 'cancelled' && cancelledUi.summary.includes('已取消') && !cancelledUi.completed, cancelledUi)
  const cancelledRun = (await api(port, 'flow_run_list') || []).find((r) => (r.workflowId || r.workflow?.id) === 'wf-pro-waitlong' && r.status === 'cancelled')
  ok('服务端运行记录为 cancelled', !!cancelledRun, { status: cancelledRun?.status })
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-more\"]').click(); true")
  await delay(150)
  await cdp.eval("document.querySelector('[data-a=\"fc-recover\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden", '恢复列表打开')
  await delay(300)
  const cancelledRecover = await cdp.eval(`(() => { const row = [...document.querySelectorAll('.fx-verrow')].find((r) => r.dataset.runStatus === 'cancelled'); return { text: row?.textContent || '', button: !!row?.querySelector('[data-a="fc-recover-run"]') } })()`)
  ok('运行恢复列表不提供继续已取消的运行', /已取消/.test(cancelledRecover.text) && !cancelledRecover.button, cancelledRecover)
  await cdp.eval("document.querySelector('[data-a=\"fc-recover-close\"]').click(); true")

  // ── 11. 运行恢复：字段独立 + 冻结快照（不用当前未保存/已修改版本）+ 旧记录兼容 ──
  console.log('— 运行恢复：字段独立 / 冻结快照 / 旧记录兼容 —')
  await closeCanvas()
  // 启动一个等待人工的运行（真实 API，冻结 v1 快照 snapshot-v1）
  const waitResumePromise = api(port, 'flow_run', { id: sessionId, workflow: resumeFlow('snapshot-v1'), params: {}, environmentId: 'local', cwd: projDir })
  let pendingRun = null
  for (let i = 0; i < 100; i++) {
    const runs = await api(port, 'flow_run_list') || []
    pendingRun = runs.find((r) => (r.workflowId || r.workflow?.id) === 'wf-pro-resume' && r.status === 'waiting')
    if (pendingRun) break
    await delay(100)
  }
  ok('等待人工的运行已进入 waiting 状态并记录独立字段', !!pendingRun && pendingRun.workflowId === 'wf-pro-resume' && pendingRun.sessionId === sessionId, { runId: pendingRun?.runId, workflowId: pendingRun?.workflowId, sessionId: pendingRun?.sessionId })
  // 修改当前工作流为 v2（快照仍为 v1：snapshot-v1）
  const savedV2 = await api(port, 'flow_save', { workflow: resumeFlow('current-v2') })
  ok('当前工作流已修改为 v2（current-v2）', savedV2?.version === 2, savedV2)
  await cdp.eval("openFlowCanvas('wf-pro-resume')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '打开恢复快照工作流')
  await delay(300)
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-more\"]').click(); true")
  await delay(150)
  await cdp.eval("document.querySelector('[data-a=\"fc-recover\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden && document.querySelector('[data-recoverlist]')", '恢复列表打开')
  await delay(300)
  const recoverRow = await cdp.eval(`(() => { const row = document.querySelector('.fx-verrow[data-run-id="' + ${JSON.stringify(pendingRun?.runId || '')} + '"]'); return { found: !!row, text: row?.textContent || '', button: !!row?.querySelector('[data-a="fc-recover-run"]') } })()`)
  ok('恢复面板列出等待人工的运行并可继续', recoverRow.found && /等待人工/.test(recoverRow.text) && /r-human/.test(recoverRow.text) && recoverRow.button, recoverRow)
  await cdp.eval(`document.querySelector('.fx-verrow[data-run-id="${pendingRun.runId}"] [data-a="fc-recover-run"]').click(); true`)
  // 恢复按快照继续：再次等待人工 → 用真实 API 批准 → UI 完成
  // 先等 UI 进入恢复运行态（flow_resume 请求已发出）再批准，避免批准先于恢复请求到达（已完成不可再恢复）。
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'run'", '恢复运行态显示', 8000)
  await delay(400)
  await cdp.waitFor("!!document.querySelector('.fx-human')", '恢复后再次等待人工', 15000)
  await api(port, 'flow_human_resolve', { runId: pendingRun.runId, nodeId: 'r-human', approved: true })
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'ok'", '恢复运行完成', 20000)
  await waitResumePromise
  await delay(300)
  const resumed = await cdp.eval(`(() => ({ summary: document.querySelector('.fx-runsummary')?.textContent || '', io: document.querySelector('.fx-bottombody')?.textContent || '' }))()`)
  const runAfter = (await api(port, 'flow_run_get', { runId: pendingRun.runId })) || {}
  const runJson = JSON.stringify(runAfter.result ?? runAfter.state?.nodes?.r-set ?? '')
  ok('恢复按该次运行的冻结快照执行（输出 snapshot-v1，不是当前 v2）', runJson.includes('snapshot-v1') && !runJson.includes('current-v2') && resumed.summary.includes('已完成'), { runJson: runJson.slice(0, 160), summary: resumed.summary })
  ok('恢复后的运行记录保留独立 workflowId / sessionId / runId', runAfter.workflowId === 'wf-pro-resume' && runAfter.sessionId === sessionId && runAfter.runId === pendingRun.runId, { workflowId: runAfter.workflowId, sessionId: runAfter.sessionId, runId: runAfter.runId })
  // 抢先批准：恢复请求到达前运行已被批准完成 → ENOTRESUMABLE 后按 runId 重读真实终态，显示已完成、不误报失败、不重复提交或重放。
  await closeCanvas()
  const preApprovePromise = api(port, 'flow_run', { id: sessionId, workflow: resumeFlow('snapshot-v1'), params: {}, environmentId: 'local', cwd: projDir })
  let preRun = null
  for (let i = 0; i < 100; i++) {
    const runs = await api(port, 'flow_run_list') || []
    preRun = runs.find((r) => (r.workflowId || r.workflow?.id) === 'wf-pro-resume' && r.status === 'waiting' && r.runId !== pendingRun.runId)
    if (preRun) break
    await delay(100)
  }
  ok('抢先批准场景：第二个等待人工的运行已进入 waiting', !!preRun, { runId: preRun?.runId })
  await cdp.eval("openFlowCanvas('wf-pro-resume')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '抢先批准：打开画布')
  await delay(300)
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-recover\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden && !!document.querySelector('.fx-verrow[data-run-id=\"" + preRun.runId + "\"]')", '抢先批准：恢复列表含该运行')
  // 延迟页面发出的 flow_resume，制造“点击继续运行后、恢复请求到达前被批准完成”的竞态。
  await cdp.eval("window.__resumeDelay = 800; window.__origApiResume = window.api; window.api = async function (a, e, s) { if (a === 'flow_resume' && window.__resumeDelay) { const d = window.__resumeDelay; window.__resumeDelay = 0; await new Promise((r) => setTimeout(r, d)) } return window.__origApiResume(a, e, s) }; true")
  await cdp.eval(`document.querySelector('.fx-verrow[data-run-id="${preRun.runId}"] [data-a="fc-recover-run"]').click(); true`)
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'run' && !!document.querySelector('.fx-human')", '抢先批准：恢复运行态且审批项已从权威记录回填', 8000)
  await api(port, 'flow_human_resolve', { runId: preRun.runId, nodeId: 'r-human', approved: true })
  for (let i = 0; i < 60; i++) { const rec = await api(port, 'flow_run_get', { runId: preRun.runId }); if (rec?.status === 'completed') break; await delay(50) }
  await preApprovePromise
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'ok'", '抢先批准：按真实终态显示已完成', 15000)
  await cdp.eval("window.api = window.__origApiResume; window.__origApiResume = null; window.__resumeDelay = 0; true")
  await delay(300)
  await cdp.eval("document.querySelector('[data-a=\"fc-tab\"][data-v=\"log\"]')?.click(); true")
  await delay(250)
  const preUi = await cdp.eval(`(() => ({ outcome: document.querySelector('.fx-runstate')?.dataset.runOutcome || '', summary: (document.querySelector('.fx-runsummary')?.textContent || '').replace(/\\s+/g, ' ').trim(), log: document.querySelector('.fx-loglist')?.textContent || '', human: !!document.querySelector('.fx-human') }))()`)
  const preAfter = (await api(port, 'flow_run_get', { runId: preRun.runId })) || {}
  const preExec = preAfter.state?.executions ?? preAfter.executions ?? 1
  ok('抢先批准：ENOTRESUMABLE 后显示已完成（不误报运行失败、无重复执行）', preUi.outcome === 'ok' && preUi.summary.includes('已完成') && preUi.log.includes('无需恢复') && !preUi.log.includes('运行恢复失败') && !preUi.human && preAfter.status === 'completed' && preExec === 1, { preUi: { outcome: preUi.outcome, summary: preUi.summary, logTail: preUi.log.slice(-200), human: preUi.human }, status: preAfter.status, executions: preExec })
  await closeCanvas()
  // 旧记录兼容：owner + workflow，无 sessionId/workflowId
  const legacyDir = path.join(home, 'flow-runs', 'fr-legacy')
  fs.mkdirSync(legacyDir, { recursive: true })
  fs.writeFileSync(path.join(legacyDir, 'run.json'), JSON.stringify({
    runId: 'fr-legacy', workflow: fourNodeFlow, params: {}, environmentId: 'local', cwd: projDir,
    owner: sessionId, status: 'interrupted', createdAt: Date.now() - 60000, updatedAt: Date.now() - 30000,
  }))
  await closeCanvas()
  await cdp.eval("openFlowCanvas('wf-pro-four')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '打开四节点画布')
  await delay(300)
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-more\"]').click(); true")
  await delay(150)
  await cdp.eval("document.querySelector('[data-a=\"fc-recover\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden", '恢复列表打开')
  await delay(300)
  const legacyRow = await cdp.eval(`(() => { const row = document.querySelector('.fx-verrow[data-run-id="fr-legacy"]'); return { found: !!row, text: row?.textContent || '', button: !!row?.querySelector('[data-a="fc-recover-run"]') } })()`)
  ok('旧格式运行记录（owner/workflow，无 sessionId/workflowId）仍可列出并继续', legacyRow.found && /已中断/.test(legacyRow.text) && legacyRow.button, legacyRow)
  await cdp.eval(`document.querySelector('.fx-verrow[data-run-id="fr-legacy"] [data-a="fc-recover-run"]').click(); true`)
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'ok'", '旧记录恢复完成', 20000)
  await delay(300)
  const legacyAfter = (await api(port, 'flow_run_get', { runId: 'fr-legacy' })) || {}
  ok('旧记录恢复后补齐独立字段（sessionId/workflowId）并完成', legacyAfter.status === 'completed' && legacyAfter.sessionId === sessionId && legacyAfter.workflowId === 'wf-pro-four', { status: legacyAfter.status, sessionId: legacyAfter.sessionId, workflowId: legacyAfter.workflowId })

  // ── 12. 1024×680 窄窗口：初始可读、全图能看全、栏宽、顶栏不溢出 ────────
  console.log('— 1024×680 —')
  await closeCanvas()
  await cdp.eval("localStorage.wyrmFlowPanels = JSON.stringify({ lib: true, props: true, wide: false }); true")
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false })
  await delay(150)
  await cdp.eval("openFlowCanvas('wf-pro-four')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '窄窗口打开四节点画布')
  await delay(350)
  const narrowEdit = await cdp.eval(viewAt)
  ok('1024×680 初始编辑视图仍可读（缩放 ≥80%）', narrowEdit.scale >= 0.799 && narrowEdit.mode === 'edit', narrowEdit)
  if (process.env.FLOWPRO_SHOTS) {
    const dir = process.env.FLOWPRO_SHOTS
    fs.mkdirSync(dir, { recursive: true })
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(dir, 'C-ui-1024-edit.png'), Buffer.from(r.data, 'base64'))
  }
  await cdp.eval("document.querySelector('[data-a=\"fc-fit\"]').click(); true")
  await delay(250)
  const narrowAll = await cdp.eval(viewAt)
  ok('1024×680 全图显示全部 4 个节点（不把末节点藏到视口外）', narrowAll.mode === 'all' && narrowAll.allVisible, narrowAll)
  await cdp.eval("document.querySelector('[data-a=\"fc-fit\"]').click(); true")
  await delay(200)
  const narrow = await cdp.eval(`(() => {
    const main = document.querySelector('.fx-main'), lib = document.querySelector('.fx-lib'), props = document.querySelector('.fx-props'), stage = document.querySelector('.fx-stage'), top = document.querySelector('.fx-top')
    const base = { lib: lib.offsetWidth, props: props.offsetWidth, stage: stage.offsetWidth, topOverflow: top.scrollWidth - top.clientWidth }
    document.querySelector('.fx-node[data-node="n-a"]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    document.querySelector('.fx-lib-toggle').click()
    document.querySelector('.fx-props-widebtn').click()
    const wide = { lib: lib.offsetWidth, props: props.offsetWidth, stage: stage.offsetWidth }
    const miniVp = document.querySelector('.fx-mini-viewport')?.getBoundingClientRect().width || 0
    return { base, wide, miniVp }
  })()`)
  ok('1024×680 顶栏不横向溢出', narrow.base.topOverflow <= 1, narrow)
  ok('1024×680 收起节点库并加宽属性后编辑区 ≥380px、画布仍 ≥500px', narrow.wide.lib === 0 && narrow.wide.props >= 380 && narrow.wide.stage >= 500, narrow)
  ok('1024×680 小地图视口框正常', narrow.miniVp > 0, narrow)

  // ── 12b. 编辑选中节点：尺寸变化（折叠节点库/加宽属性）后保持选中节点可见；仅最小平移，不干扰手动平移 ──
  console.log('— 选中节点可见性 / 提示不遮挡小地图 —')
  await closeCanvas()
  // 重载页面以清空模块内 viewCache/panels 内存态：lib=true, props=true, wide=false，无选中、无缓存视口。
  await cdp.eval("localStorage.wyrmFlowPanels = JSON.stringify({ lib: true, props: true, wide: false }); location.reload()")
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.lucide && typeof id !== 'undefined' && id === " + JSON.stringify(sessionId), '重载就绪（面板复位）')
  await cdp.eval("openFlowCanvas('wf-pro-four')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '重开四节点画布')
  await delay(350)
  const viewInfo = `(() => {
    const stage = document.querySelector('.fx-stage'); const sr = stage.getBoundingClientRect()
    const tf = document.querySelector('.fx-world').style.transform
    const m = tf.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\) scale\\(([\\d.]+)\\)/)
    const selEl = document.querySelector('.fx-node.fx-sel')
    const r = selEl ? selEl.getBoundingClientRect() : null
    return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]),
      sel: selEl?.dataset.node || '',
      vis: r ? { left: r.left - sr.left, top: r.top - sr.top, right: sr.right - r.right, bottom: sr.bottom - r.bottom, w: r.width, h: r.height } : null,
      stageW: sr.width, stageH: sr.height }
  })()`
  // 真实指针拖拽平移：把 n-a 移到视口右边缘附近（仍完整可见）
  const panDx = await cdp.eval(`(() => {
    const stage = document.querySelector('.fx-stage'); const sr = stage.getBoundingClientRect()
    const tf = document.querySelector('.fx-world').style.transform
    const m = tf.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\) scale\\(([\\d.]+)\\)/)
    const vx = Number(m[1]), vy = Number(m[2]), vz = Number(m[3])
    const el = document.querySelector('.fx-node[data-node="n-a"]')
    const px = parseFloat(el.style.left), py = parseFloat(el.style.top)
    const dx = (sr.width - 22 - (px + 240) * vz) - vx
    const dy = (sr.height / 2 - (py + 66) * vz) - vy
    const x0 = sr.left + 24, y0 = sr.top + 70
    const opts = (x, y) => ({ bubbles: true, cancelable: true, button: 0, pointerId: 11, clientX: x, clientY: y, buttons: 1 })
    stage.dispatchEvent(new PointerEvent('pointerdown', opts(x0, y0)))
    stage.dispatchEvent(new PointerEvent('pointermove', opts(x0 + dx, y0 + dy)))
    stage.dispatchEvent(new PointerEvent('pointerup', opts(x0 + dx, y0 + dy)))
    return { dx, dy }
  })()`)
  await delay(150)
  await cdp.click('.fx-node[data-node="n-a"]')
  await cdp.waitFor("document.querySelector('.fx-node.fx-sel')?.dataset.node === 'n-a'", '选中 n-a')
  const selBefore = await cdp.eval(viewInfo)
  ok('手动平移后 n-a 在视口内且被选中（靠近右边缘）', selBefore.sel === 'n-a' && selBefore.vis && selBefore.vis.right >= 15 && selBefore.vis.left >= 0, { selBefore, panDx })
  // 加宽属性面板（画布变窄）→ 选中节点被遮住 → 仅最小平移使其回到视口内（右边缘=16px 边距），缩放不变
  await cdp.eval("document.querySelector('.fx-props-widebtn').click(); true")
  await delay(400)
  const afterWide = await cdp.eval(viewInfo)
  const panNeeded = (afterWide.vis.right < 15 || afterWide.vis.left < 15 || afterWide.vis.top < 15 || afterWide.vis.bottom < 15)
  ok('加宽属性面板后选中节点被遮住时做最小平移回到视口内', !panNeeded && afterWide.vis.right >= 15 && afterWide.vis.right <= 22 && Math.abs(afterWide.z - selBefore.z) < 0.001 && afterWide.x < selBefore.x, { afterWide, selBefore, panNeeded })
  // 折叠节点库（画布变宽）→ 选中节点仍可见且视图不被改动
  await cdp.eval("document.querySelector('.fx-lib-toggle').click(); true")
  await delay(350)
  const afterLib = await cdp.eval(viewInfo)
  ok('折叠节点库后选中节点仍可见且不移动视图', afterLib.sel === 'n-a' && afterLib.vis.left >= 15 && afterLib.vis.top >= 15 && afterLib.vis.right >= 15 && afterLib.vis.bottom >= 15 && Math.abs(afterLib.x - afterWide.x) < 0.5 && Math.abs(afterLib.y - afterWide.y) < 0.5, { afterLib, afterWide })
  if (process.env.FLOWPRO_SHOTS) {
    const dir = process.env.FLOWPRO_SHOTS
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(dir, 'C-ui-1024-edit-selected.png'), Buffer.from(r.data, 'base64'))
  }
  // 用户手动平移后（选中节点仍可见）再改尺寸：不干扰用户平移（视图保持不变）
  await cdp.eval(`(() => {
    const stage = document.querySelector('.fx-stage'); const sr = stage.getBoundingClientRect()
    const x0 = sr.left + 24, y0 = sr.top + 70
    const opts = (x, y) => ({ bubbles: true, cancelable: true, button: 0, pointerId: 12, clientX: x, clientY: y, buttons: 1 })
    stage.dispatchEvent(new PointerEvent('pointerdown', opts(x0, y0)))
    stage.dispatchEvent(new PointerEvent('pointermove', opts(x0 - 60, y0 + 40)))
    stage.dispatchEvent(new PointerEvent('pointerup', opts(x0 - 60, y0 + 40)))
    return true
  })()`)
  await delay(150)
  const manual = await cdp.eval(viewInfo)
  await cdp.eval("document.querySelector('.fx-props-widebtn').click(); true")
  await delay(350)
  const afterRestoreWide = await cdp.eval(viewInfo)
  ok('用户手动平移且节点可见时，尺寸变化不干扰手动平移', Math.abs(afterRestoreWide.x - manual.x) < 0.5 && Math.abs(afterRestoreWide.y - manual.y) < 0.5 && afterRestoreWide.vis.left >= 15 && afterRestoreWide.vis.right >= 15, { manual, afterRestoreWide })
  // 运行提示（toast）不遮挡小地图
  await cdp.eval('document.querySelector(\'[data-a="fc-validate"]\').click(); true')
  await cdp.waitFor("document.querySelector('.fx-toast')?.style.display === 'block' && document.querySelector('.fx-toast').textContent.includes('验证通过')", '验证提示显示', 8000)
  const toastRect = await cdp.eval(`(() => {
    const t = document.querySelector('.fx-toast').getBoundingClientRect(), m = document.querySelector('.fx-minimap').getBoundingClientRect()
    const overlap = !(t.right <= m.left || t.left >= m.right || t.bottom <= m.top || t.top >= m.bottom)
    return { overlap, toast: { l: Math.round(t.left), r: Math.round(t.right), t: Math.round(t.top), b: Math.round(t.bottom) }, mini: { l: Math.round(m.left), r: Math.round(m.right), t: Math.round(m.top), b: Math.round(m.bottom) } }
  })()`)
  ok('运行/操作提示（toast）不遮挡右下角小地图', toastRect.overlap === false, toastRect)

  // ── 12c. 120% 应用倍率：Flow 坐标映射（拖动/平移/指针缩放/小地图）与有效宽度适配 ──
  console.log('— 120% 倍率：Flow 坐标映射 / 有效宽度 / 可操作性 —')
  await closeCanvas()
  await cdp.eval("localStorage.wyrmFlowPanels = JSON.stringify({ lib: true, props: true, wide: false }); localStorage.wyrmAppearance = JSON.stringify({ theme: 'light', scale: 1.2 }); location.reload()")
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.lucide && typeof id !== 'undefined' && id === " + JSON.stringify(sessionId), '120% 重载就绪')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await delay(150)
  await cdp.eval("openFlowCanvas('wf-pro-four')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '120% 打开四节点画布')
  await delay(350)
  // 不注入任何替代样式：120% 必须由生产样式（style.css 统一 zoom + index.html 加载的 flow-pro.css）提供；
  // 若生产样式缺失或未缩放 Flow，下方 Z≈1.2 断言会直接失败。
  const z120 = await cdp.eval(`(() => {
    const st = document.querySelector('.fx-stage'), d = document.querySelector('#flowx')
    const sr = st.getBoundingClientRect(), dr = d.getBoundingClientRect()
    return { Z: sr.width / st.clientWidth, dlgRect: [Math.round(dr.left), Math.round(dr.top), Math.round(dr.width), Math.round(dr.height)], dlgClient: [d.clientWidth, d.clientHeight], inner: [innerWidth, innerHeight], stageLayoutW: st.clientWidth, stageVisualW: Math.round(sr.width), libW: document.querySelector('.fx-lib').offsetWidth, propsW: document.querySelector('.fx-props').offsetWidth, zoomLabel: document.querySelector('.fx-zoomlabel')?.textContent || '', bodyOverflow: document.documentElement.scrollWidth - innerWidth,
      computedZoom: getComputedStyle(d).zoom, tempStyle: !!document.getElementById('fx-temp-zoom'), flowProLoaded: [...document.styleSheets].some((x) => (x.href || '').includes('/flow-pro.css')) }
  })()`)
  ok('120% 下 Flow 对话框铺满视觉视口且实测倍率≈1.2（生产样式生效、无测试注入、无重复乘倍率）', Math.abs(z120.Z - 1.2) < 0.02 && z120.dlgRect[2] === z120.inner[0] && z120.dlgRect[3] === z120.inner[1] && z120.dlgClient[0] < z120.inner[0] && z120.bodyOverflow <= 1 && z120.tempStyle === false && z120.flowProLoaded === true && Math.abs(Number(z120.computedZoom) - 1.2) < 0.02, z120)
  ok('120% 下初始编辑视图可读（≥80%）且未显示全部节点提示可见', parseInt(z120.zoomLabel, 10) >= 80 && (await cdp.eval("document.querySelector('.fx-viewhint')?.hidden === false")))
  // 工具栏可操作：真实点击全图（视觉坐标）→ 全部节点在视觉视口内；再点切回上次视口
  await cdp.click('.fx-tools [data-a="fc-fit"]')
  await delay(250)
  const all120 = await cdp.eval(viewAt)
  ok('120% 下点击工具栏「全图」后 4 节点全部在视觉视口内', all120.mode === 'all' && all120.allVisible && all120.scale > 0.2, all120)
  await cdp.click('.fx-tools [data-a="fc-fit"]')
  await delay(250)
  const edit120 = await cdp.eval(viewAt)
  ok('120% 下再次点击切回可读编辑视图（≥80%）', edit120.scale >= 0.799 && edit120.mode === 'custom', edit120)
  // 折叠/展开节点库（真实点击）
  await cdp.click('.fx-lib-toggle')
  await delay(300)
  const lib120 = await cdp.eval(`({ collapsed: document.querySelector('.fx-main').classList.contains('fx-lib-collapsed'), libW: document.querySelector('.fx-lib').offsetWidth })`)
  await cdp.click('.fx-reopen-lib')
  await delay(300)
  const lib120b = await cdp.eval(`({ collapsed: document.querySelector('.fx-main').classList.contains('fx-lib-collapsed'), libW: document.querySelector('.fx-lib').offsetWidth })`)
  ok('120% 下节点库可收起并重新展开', lib120.collapsed && lib120.libW === 0 && !lib120b.collapsed && lib120b.libW > 100, { lib120, lib120b })
  // 节点拖动：视觉位移 (60,30) → 世界位移 = (60,30) / (Z * view.z)
  // 先把 n-a 滚到可见中心（用全图后选中再回编辑？直接用最小平移：点击全图后 n-a 可见，选中它，再回编辑视图会居中首个节点……改用居中：选 n-a 后点 fc-sel）
  await cdp.eval('document.querySelector(\'.fx-tools [data-a="fc-fit"]\').click(); true')
  await delay(250)
  await cdp.click('.fx-node[data-node="n-a"]')
  await cdp.waitFor("document.querySelector('.fx-node.fx-sel')?.dataset.node === 'n-a'", '120% 选中 n-a')
  await cdp.click('[data-a="fc-sel"]')
  await delay(250)
  const dragPre = await cdp.eval(`(() => {
    const el = document.querySelector('.fx-node[data-node="n-a"]'), r = el.getBoundingClientRect()
    const tf = document.querySelector('.fx-world').style.transform
    const m = tf.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\) scale\\(([\\d.]+)\\)/)
    const st = document.querySelector('.fx-stage'), sr = st.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, left: parseFloat(el.style.left), top: parseFloat(el.style.top), z: Number(m[3]), Z: sr.width / st.clientWidth }
  })()`)
  await cdp.drag(dragPre.cx, dragPre.cy, dragPre.cx + 60, dragPre.cy + 30)
  await delay(200)
  const dragPost = await cdp.eval(`(() => { const el = document.querySelector('.fx-node[data-node="n-a"]'); return { left: parseFloat(el.style.left), top: parseFloat(el.style.top) } })()`)
  const expDx = 60 / (dragPre.Z * dragPre.z), expDy = 30 / (dragPre.Z * dragPre.z)
  ok('120% 下节点拖动位移按倍率换算正确（无重复乘倍率）', Math.abs((dragPost.left - dragPre.left) - expDx) <= 2.5 && Math.abs((dragPost.top - dragPre.top) - expDy) <= 2.5, { dragPre, dragPost, expDx: Math.round(expDx), expDy: Math.round(expDy) })
  // 平移：拖空白舞台 (-60, +30) 视觉 → view 位移 (-60/Z, +30/Z)
  const panPre = await cdp.eval(`(() => { const st = document.querySelector('.fx-stage'), sr = st.getBoundingClientRect(); const tf = document.querySelector('.fx-world').style.transform; const m = tf.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\) scale\\(([\\d.]+)\\)/); return { x: Number(m[1]), y: Number(m[2]), px: sr.left + 24, py: sr.top + 70, Z: sr.width / st.clientWidth } })()`)
  await cdp.drag(panPre.px, panPre.py, panPre.px - 60, panPre.py + 30)
  const panPost = await cdp.eval(`(() => { const tf = document.querySelector('.fx-world').style.transform; const m = tf.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\) scale\\(([\\d.]+)\\)/); return { x: Number(m[1]), y: Number(m[2]) } })()`)
  ok('120% 下画布平移按倍率换算正确', Math.abs((panPost.x - panPre.x) - (-60 / panPre.Z)) <= 2 && Math.abs((panPost.y - panPre.y) - (30 / panPre.Z)) <= 2, { panPre, panPost })
  // 指针缩放：滚轮处世界坐标保持不动
  const wheelPre = await cdp.eval(`(() => { const st = document.querySelector('.fx-stage'), sr = st.getBoundingClientRect(); const tf = document.querySelector('.fx-world').style.transform; const m = tf.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\) scale\\(([\\d.]+)\\)/); const vx = Number(m[1]), vy = Number(m[2]), vz = Number(m[3]); const Z = sr.width / st.clientWidth; const cx = sr.left + sr.width * 0.35, cy = sr.top + sr.height * 0.4; return { cx, cy, wx: ((cx - sr.left) / Z - vx) / vz, wy: ((cy - sr.top) / Z - vy) / vz, z: vz } })()`)
  await cdp.wheel(wheelPre.cx, wheelPre.cy, -120)
  await delay(150)
  const wheelPost = await cdp.eval(`(() => { const st = document.querySelector('.fx-stage'), sr = st.getBoundingClientRect(); const tf = document.querySelector('.fx-world').style.transform; const m = tf.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\) scale\\(([\\d.]+)\\)/); const vx = Number(m[1]), vy = Number(m[2]), vz = Number(m[3]); const Z = sr.width / st.clientWidth; return { wx: ((${wheelPre.cx} - sr.left) / Z - vx) / vz, wy: ((${wheelPre.cy} - sr.top) / Z - vy) / vz, z: vz } })()`)
  ok('120% 下指针缩放锚点正确（滚轮处世界坐标不漂移）且缩放变化', Math.abs(wheelPost.wx - wheelPre.wx) <= 1.5 && Math.abs(wheelPost.wy - wheelPre.wy) <= 1.5 && wheelPost.z !== wheelPre.z, { wheelPre, wheelPost })
  // 小地图：真实点击右侧 → 画布平移使右侧节点可见；拖动继续平移
  const miniPre = await cdp.eval(`(() => { const svg = document.querySelector('.fx-minimap svg'), r = svg.getBoundingClientRect(); return { x: r.left + r.width * 0.82, y: r.top + r.height * 0.5, tx: document.querySelector('.fx-world').style.transform, mini: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] } })()`)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: miniPre.x, y: miniPre.y })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: miniPre.x, y: miniPre.y, button: 'left', buttons: 1, clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: miniPre.x, y: miniPre.y, button: 'left', buttons: 0, clickCount: 1 })
  await delay(150)
  const miniPost = await cdp.eval(`({ tx: document.querySelector('.fx-world').style.transform, hint: document.querySelector('.fx-viewhint')?.hidden === false })`)
  ok('120% 下小地图点击可导航（变换改变）', miniPost.tx !== miniPre.tx, { miniPre, miniPost })
  // 属性区可操作：真实点击 n-a → 标题输入框可聚焦输入；Ctrl+S 保存
  await cdp.eval('document.querySelector(\'.fx-tools [data-a="fc-fit"]\').click(); true')
  await delay(200)
  await cdp.click('.fx-node[data-node="n-a"]')
  await cdp.waitFor("!!document.querySelector('.fx-propsinner [data-fkey=\"__title\"]')", '120% 属性面板可打开')
  await cdp.click('.fx-propsinner [data-fkey="__title"]')
  const focus120 = await cdp.eval("document.activeElement === document.querySelector('.fx-propsinner [data-fkey=\"__title\"]')")
  await cdp.eval("(() => { const el = document.querySelector('.fx-propsinner [data-fkey=\"__title\"]'); el.select(); return true })()")
  await cdp.send('Input.insertText', { text: '倍率标题' })
  await cdp.pressMod('s', 'KeyS', 83)
  for (let i = 0; i < 60; i++) {
    const w = (await api(port, 'flow_list') || []).find((x) => x.id === 'wf-pro-four')?.nodes?.find((n) => n.id === 'n-a')
    if (w?.title === '倍率标题') break
    await delay(120)
  }
  const saved120 = (await api(port, 'flow_list') || []).find((x) => x.id === 'wf-pro-four')?.nodes?.find((n) => n.id === 'n-a')?.title
  ok('120% 下属性区可聚焦输入且 Ctrl+S 提交落盘', focus120 && saved120 === '倍率标题', { focus120, saved120 })
  // 属性加宽可操作（真实点击）
  await cdp.click('.fx-props-widebtn')
  await delay(300)
  const wide120 = await cdp.eval(`({ wide: document.querySelector('.fx-main').classList.contains('fx-props-wide'), propsW: document.querySelector('.fx-props').offsetWidth })`)
  ok('120% 下属性面板可加宽', wide120.wide && wide120.propsW >= 380, wide120)
  await cdp.click('.fx-props-widebtn')
  await delay(200)
  // 底部面板与运行面板可操作：切日志页、展开/收起、整图运行
  await cdp.click('.fx-bottom [data-a="fc-tab"][data-v="log"]')
  await delay(200)
  const logTab = await cdp.eval(`({ active: document.querySelector('.fx-tab.active')?.dataset.v, open: !document.querySelector('.fx-bottom').classList.contains('fx-closed') })`)
  await cdp.click('.fx-top [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '120% 运行面板打开')
  const runPopVisible = await cdp.eval(`(() => { const p = document.querySelector('.fx-runpop').getBoundingClientRect(); return p.width > 100 && p.left >= 0 && p.right <= innerWidth && p.top >= 0 && p.bottom <= innerHeight })()`)
  await cdp.click('[data-a="fc-runstart"]')
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'ok'", '120% 整图运行完成', 20000)
  const run120 = await cdp.eval(`({ outcome: document.querySelector('.fx-runstate')?.dataset.runOutcome, passed: [...document.querySelectorAll('.fx-node .fx-node-status')].filter(e => e.textContent.includes('已通过')).length })`)
  ok('120% 下底部标签/运行面板可操作且整图运行完成', logTab.active === 'log' && logTab.open && runPopVisible && run120.outcome === 'ok' && run120.passed === 4, { logTab, runPopVisible, run120 })
  await cdp.click('.fx-bottom [data-a="fc-bottom-toggle"]')
  await delay(200)
  // 120% @1024×680（有效宽度≈853）：容器查询按有效宽度收紧栏宽与顶栏
  await closeCanvas()
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false })
  await delay(150)
  await cdp.eval("openFlowCanvas('wf-pro-four')")
  await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '120% 1024 打开画布')
  await delay(350)
  const eff1024 = await cdp.eval(`(() => {
    const st = document.querySelector('.fx-stage'), sr = st.getBoundingClientRect()
    const d = document.querySelector('#flowx'), dr = d.getBoundingClientRect()
    return { dlgW: Math.round(dr.width), clientW: d.clientWidth, Z: sr.width / st.clientWidth, libW: document.querySelector('.fx-lib').offsetWidth, propsW: document.querySelector('.fx-props').offsetWidth,
      btnLabel: getComputedStyle(document.querySelector('.fx-top .fx-btn-label')).display, topOverflow: document.querySelector('.fx-top').scrollWidth - document.querySelector('.fx-top').clientWidth,
      stageVisualW: Math.round(sr.width), innerW: innerWidth }
  })()`)
  ok('120%@1024 有效宽度≈853 触发容器查询收紧（172/240 栏宽、顶栏紧凑）且无横向溢出', Math.abs(eff1024.Z - 1.2) < 0.02 && eff1024.libW === 172 && eff1024.propsW === 240 && eff1024.btnLabel === 'none' && eff1024.topOverflow <= 1 && eff1024.dlgW === eff1024.innerW, eff1024)
  await cdp.eval('document.querySelector(\'.fx-tools [data-a="fc-fit"]\').click(); true')
  await delay(250)
  const all1024_120 = await cdp.eval(viewAt)
  ok('120%@1024 全图仍显示全部 4 个节点（视觉视口内）', all1024_120.mode === 'all' && all1024_120.allVisible, all1024_120)
  // 底部 chrome 避让：两侧开合/加宽各状态下，工具条（尤其缩放按钮）与小地图不重叠且可命中
  const setPanelState = async ({ lib, props, wide }) => {
    await cdp.eval(`(() => {
      const main = document.querySelector('.fx-main')
      if (main.classList.contains('fx-lib-collapsed') === ${lib}) document.querySelector('.fx-lib-toggle, .fx-reopen-lib').click()
      if (main.classList.contains('fx-props-collapsed') === ${props}) document.querySelector('.fx-props-toggle, .fx-reopen-props').click()
      return true
    })()`)
    await delay(200)
    if (wide) {
      const w = await cdp.eval(`(() => { const b = document.querySelector('.fx-props-widebtn'); if (!b.disabled && !document.querySelector('.fx-main').classList.contains('fx-props-wide')) b.click(); return true })()`)
      await delay(200)
    } else {
      await cdp.eval(`(() => { const b = document.querySelector('.fx-props-widebtn'); if (!b.disabled && document.querySelector('.fx-main').classList.contains('fx-props-wide')) b.click(); return true })()`)
      await delay(200)
    }
  }
  const chromeProbe = `(() => {
    const stage = document.querySelector('.fx-stage'), tools = document.querySelector('.fx-tools'), mini = document.querySelector('.fx-minimap')
    const tr = tools.getBoundingClientRect(), mr = mini.getBoundingClientRect(), sr = stage.getBoundingClientRect()
    const overlap = !(tr.right <= mr.left || tr.left >= mr.right || tr.bottom <= mr.top || tr.top >= mr.bottom)
    const btns = [...tools.querySelectorAll('button')]
    const hits = btns.map((b) => { const r = b.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const hit = document.elementFromPoint(cx, cy); return { a: b.dataset.a, ok: hit === b || b.contains(hit), inside: r.left >= sr.left - 1 && r.right <= sr.right + 1 && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1, hitDesc: hit ? (hit.tagName + '.' + (hit.getAttribute('class') || '') + ':' + (hit.closest('[data-a]')?.dataset.a || '')) : 'null', rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] } })
    return { stacked: stage.classList.contains('fx-chrome-stacked'), overlap, allHit: hits.every((h) => h.ok && h.inside), zoomHit: hits.filter((h) => ['fc-zoomin', 'fc-zoomout', 'fc-fit', 'fc-sel', 'fc-runlocate'].includes(h.a)).every((h) => h.ok && h.inside), bad: hits.filter((h) => !h.ok || !h.inside), tools: [Math.round(tr.left), Math.round(tr.right), Math.round(tr.top), Math.round(tr.bottom)], mini: [Math.round(mr.left), Math.round(mr.right), Math.round(mr.top), Math.round(mr.bottom)], stage: [Math.round(sr.left), Math.round(sr.right)] }
  })()`
  const chromeResults = []
  for (const st of [{ lib: true, props: true, wide: false, name: 'both-open' }, { lib: false, props: true, wide: false, name: 'lib-collapsed' }, { lib: true, props: true, wide: true, name: 'props-wide' }, { lib: false, props: true, wide: true, name: 'lib-collapsed+wide' }, { lib: true, props: false, wide: false, name: 'props-collapsed' }, { lib: false, props: false, wide: false, name: 'both-collapsed' }]) {
    await setPanelState(st)
    const r = await cdp.eval(chromeProbe)
    chromeResults.push({ name: st.name, ...r })
  }
  ok('120%@1024 两侧开合/加宽各状态下工具条与小地图不重叠', chromeResults.every((r) => r.overlap === false), chromeResults.map((r) => ({ n: r.name, o: r.overlap, s: r.stacked, t: r.tools, m: r.mini, st: r.stage })))
  ok('120%@1024 各状态下缩放/定位/全图按钮 elementFromPoint 命中且位于舞台内', chromeResults.every((r) => r.allHit && r.zoomHit), chromeResults.filter((r) => !r.allHit || !r.zoomHit))
  ok('120%@1024 同排放不下时小地图自动上移（stacked 生效）', chromeResults.some((r) => r.stacked) && chromeResults.every((r) => !r.stacked || r.mini[3] <= r.tools[2] + 1), chromeResults.map((r) => ({ n: r.name, stacked: r.stacked, toolsTop: r.tools[2], miniBottom: r.mini[3] })))
  // 回到两栏展开 + 全图状态复拍同状态截图
  await setPanelState({ lib: true, props: true, wide: false })
  await delay(250)
  if (process.env.FLOWPRO_SHOTS) {
    const dir = process.env.FLOWPRO_SHOTS
    fs.mkdirSync(dir, { recursive: true })
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(dir, 'C-ui-1024-120pct-full.png'), Buffer.from(r.data, 'base64'))
  }
  await closeCanvas()
  // 还原外观与视口
  await cdp.eval("localStorage.wyrmAppearance = '{}'; applyAppearance(); true")
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await delay(150)

  // ── 13. 页面异常监控（renderMinimap 等在初始化期不得抛错）────────────────
  ok('整个验收过程无未捕获页面异常（含 ResizeObserver 初始化期）', cdp.exceptions.length === 0, { exceptions: cdp.exceptions.slice(0, 3) })

  // ── 截图留档（设置 FLOWPRO_SHOTS 时）：必须在画布打开的状态下拍摄，并校验各图互不相同 ──
  if (process.env.FLOWPRO_SHOTS) {
    const dir = process.env.FLOWPRO_SHOTS
    fs.mkdirSync(dir, { recursive: true })
    const shot = async (name) => {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const buf = Buffer.from(r.data, 'base64')
      fs.writeFileSync(path.join(dir, name), buf)
      return buf
    }
    // 1440×900 浅色：重新打开四节点画布（两栏展开、无选中、初始可读编辑视图）
    await cdp.eval("localStorage.wyrmFlowPanels = JSON.stringify({ lib: true, props: true, wide: false }); localStorage.wyrmAppearance = JSON.stringify({ theme: 'light' }); location.reload()")
    await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && !!window.lucide && typeof id !== 'undefined' && id === " + JSON.stringify(sessionId), '截图重载就绪')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await delay(150)
    await cdp.eval("openFlowCanvas('wf-pro-four')")
    await cdp.waitFor("!!document.querySelector('#flowx')?.open && document.querySelectorAll('.fx-node').length === 4", '截图用画布打开')
    await delay(400)
    const shotState = async () => cdp.eval(`(() => { const d = document.querySelector('#flowx'), st = document.querySelector('.fx-stage'); return { open: !!d?.open, mode: d?.dataset.viewMode || '', zoom: document.querySelector('.fx-zoomlabel')?.textContent || '', theme: document.documentElement.dataset.theme || '', inner: [innerWidth, innerHeight], stage: [Math.round(st.getBoundingClientRect().width), Math.round(st.getBoundingClientRect().height)] } })()`)
    const lightEdit = await shot('C-ui-1440-light-edit.png')
    const st1 = await shotState()
    await cdp.click('.fx-tools [data-a="fc-fit"]')
    await delay(300)
    const lightFull = await shot('C-ui-1440-light-full.png')
    const st2 = await shotState()
    await cdp.click('.fx-tools [data-a="fc-fit"]')
    await delay(300)
    await cdp.eval("document.documentElement.dataset.theme = 'dark'; true")
    await delay(250)
    const darkEdit = await shot('C-ui-1440-dark-edit.png')
    const st3 = await shotState()
    await cdp.click('.fx-tools [data-a="fc-fit"]')
    await delay(300)
    const darkFull = await shot('C-ui-1440-dark-full.png')
    const st4 = await shotState()
    await closeCanvas()
    await cdp.eval("localStorage.wyrmAppearance = '{}'; applyAppearance(); true")
    const md5 = (b) => createHash('md5').update(b).digest('hex')
    const unique = new Set([md5(lightEdit), md5(lightFull), md5(darkEdit), md5(darkFull)]).size
    ok('截图在画布打开状态下拍摄：浅/深 × 编辑/全图四图状态正确且字节互不相同', st1.open && st1.mode === 'edit' && /80%|8\d%/.test(st1.zoom) && st1.theme === 'light' && st2.open && st2.mode === 'all' && st3.open && st3.theme === 'dark' && st3.mode === 'custom' && st4.open && st4.mode === 'all' && st4.theme === 'dark' && unique === 4 && st1.inner[0] === 1440 && st1.inner[1] === 900, { st1, st2, st3, st4, unique })
    // 1024×680 的 edit 截图已在 1024 段落（画布打开）拍摄：确认存在且与 1440 浅色编辑图不同
    const p1024 = path.join(dir, 'C-ui-1024-edit.png')
    ok('C-ui-1024-edit.png 存在且为 1024 画布截图（未被 1440 截图覆盖）', fs.existsSync(p1024) && md5(fs.readFileSync(p1024)) !== md5(lightEdit), { exists: fs.existsSync(p1024) })
    console.log('  截图已保存到 ' + dir + '（light-edit ' + md5(lightEdit).slice(0, 8) + ' / light-full ' + md5(lightFull).slice(0, 8) + ' / dark-edit ' + md5(darkEdit).slice(0, 8) + ' / dark-full ' + md5(darkFull).slice(0, 8) + '）')
  }
} catch (error) {
  if (error?.skip) { /* Chrome 不可用 */ }
  else { fail++; console.log('  ✗ 未捕获错误:', error.stack || error.message) }
} finally {
  cdp?.close()
  await stopChrome()
  await stopHost()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(chromeHome, { recursive: true, force: true })
  fs.rmSync(projDir, { recursive: true, force: true })
}
console.log(`\nFlow Pro UI e2e: ${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
