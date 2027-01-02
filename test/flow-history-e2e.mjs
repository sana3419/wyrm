// Flow 停止（UI 专用 flow_cancel 按 runId）与历史只读查看验收：真实 Host + 无头 Chrome（CDP）+ 隔离 HOME/端口 4720–4729。
// 覆盖：会话画布首次启动即得真实 runId；运行中直接可见「停止」；等待对账期间显示「正在停止…」不谎报已停止；
// 完成竞态以真实结果为准；历史运行只读查看冻结快照与产物（不覆盖未保存编辑）；已取消/拒绝/完成仅查看不提供继续运行；
// 以及无会话画布（wyrmFlowContext()=null）按 runId 停止与只读查看。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const ROOTP = path.resolve(import.meta.dirname, '..')
const PORT_RANGE = [4720, 4721, 4722, 4723, 4724, 4725, 4726, 4727, 4728, 4729]
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let pass = 0, fail = 0
const ok = (name, condition, detail = {}) => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, JSON.stringify(detail).slice(0, 800)) }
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
  throw Error('4720–4729 端口均被占用')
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
class Env {
  constructor(name) {
    this.name = name
    this.home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fh-' + name + '-'))
    this.chromeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fh-chrome-'))
    this.projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fh-proj-'))
    fs.writeFileSync(path.join(this.home, 'models-dev.json'), '{}')
    this.host = null; this.hostLog = ''; this.chrome = null; this.cdp = null; this.port = 0; this.cdpPort = 0
  }
  async start(sessions) {
    fs.writeFileSync(path.join(this.home, 'workspace.json'), JSON.stringify({
      sessions, config: { mode: 'ask', write: false, shell: false }, projects: [{ cwd: this.projDir, name: 'fh-proj' }],
    }, null, 2))
    this.port = await freePort()
    this.cdpPort = await freePort(new Set([this.port]))
    this.host = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
      cwd: ROOTP,
      env: { ...process.env, HOME: this.home, USERPROFILE: this.home, WYRM_HOME: this.home, PORT: String(this.port), WYRM_DEMO: '0', WYRM_MEDIA_MOCK: '1', SHELL: '/bin/bash' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.host.stdout.on('data', (c) => { this.hostLog += c })
    this.host.stderr.on('data', (c) => { this.hostLog += c })
    for (let i = 0; i < 300; i++) {
      if (this.host.exitCode != null) throw Error('Host 提前退出: ' + this.hostLog.slice(-1500))
      try { const r = await fetch('http://127.0.0.1:' + this.port + '/state'); if (r.ok) break } catch {}
      await delay(100)
    }
    const bin = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((n) => { try { return fs.existsSync('/usr/bin/' + n) || fs.existsSync('/usr/local/bin/' + n) } catch { return false } })
    if (!bin) return false
    this.chrome = spawn(bin, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1440,900', '--user-data-dir=' + path.join(this.chromeHome, 'profile'), '--remote-debugging-port=' + this.cdpPort, 'http://127.0.0.1:' + this.port + '/'], { env: { ...process.env, HOME: this.chromeHome, USERPROFILE: this.chromeHome }, stdio: ['ignore', 'ignore', 'pipe'] })
    this.chrome.stderr.on('data', () => {})
    let wsUrl = ''
    for (let i = 0; i < 150 && !wsUrl; i++) {
      try {
        const r = await fetch('http://127.0.0.1:' + this.cdpPort + '/json/list')
        if (r.ok) { const page = (await r.json()).find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:' + this.port)); if (page?.webSocketDebuggerUrl) wsUrl = page.webSocketDebuggerUrl }
      } catch {}
      if (!wsUrl) await delay(100)
    }
    if (!wsUrl) throw Error('Chrome CDP 未就绪')
    this.cdp = new CDP(wsUrl)
    await this.cdp.open()
    await this.cdp.send('Runtime.enable'); await this.cdp.send('Page.enable')
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    return true
  }
  async stop() {
    try { this.cdp?.close() } catch {}
    for (const proc of [this.chrome, this.host]) {
      if (!proc || proc.exitCode != null) continue
      proc.kill('SIGTERM')
      await Promise.race([once(proc, 'exit'), delay(3000)])
      if (proc.exitCode == null) { proc.kill('SIGKILL'); await once(proc, 'exit').catch(() => {}) }
    }
    for (const dir of [this.home, this.chromeHome, this.projDir]) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
  }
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
  async press(key, code, vk) {
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
    await delay(180)
  }
  close() { try { this.ws.close() } catch {} }
}

const installApiSpy = `(() => {
  window.__calls = []
  window.__cancelGate = null
  window.__cancelStub = null
  const orig = window.api
  window.__origApi = orig
  window.api = async function (action, extra, sid) {
    if (['flow_run', 'flow_debug', 'flow_resume', 'flow_cancel', 'flow_run_get'].includes(action)) {
      window.__calls.push({ action, runId: (extra && extra.runId) || '', workflowId: (extra && extra.workflow && extra.workflow.id) || (extra && extra.workflowId) || '', id: (extra && extra.id) || sid || '' })
    }
    if (action === 'flow_cancel') {
      if (window.__cancelGate) await window.__cancelGate
      if (window.__cancelStub) return window.__cancelStub(orig, extra, sid)
    }
    return orig(action, extra, sid)
  }
  return true
})()`
const statusInfo = `(() => {
  const stopTop = document.querySelector('.fx-top .fx-stopbtn')
  const sum = document.querySelector('.fx-runsummary')
  const stateEl = document.querySelector('.fx-runstate')
  const runBtn = document.querySelector('.fx-top [data-a="fc-run"]')
  return {
    dialogOpen: !!document.querySelector('.flowx')?.open,
    runningLabel: runBtn?.textContent?.trim() || '', runDisabled: !!runBtn?.disabled,
    stopExists: !!stopTop, stopHidden: stopTop ? stopTop.hidden : true, stopDisabled: stopTop ? stopTop.disabled : true,
    stopText: stopTop?.textContent?.trim() || '', stopTitle: stopTop?.title || '',
    summaryStop: !!sum?.querySelector('[data-a="fc-stop"]'),
    summaryText: (sum?.textContent || '').replace(/\\s+/g, ' ').trim(),
    outcome: stateEl?.dataset.runOutcome || '', stateText: stateEl?.textContent?.trim() || '',
  }
})()`

let env = null
try {
  // ══ 阶段 1：真实会话画布 ═══════════════════════════════════════════════════
  console.log('— 阶段 1：会话画布（启动 runId / 停止 / 对账 / 历史只读）—')
  env = new Env('session')
  const sessionA = '11111111-1111-4111-8111-111111111111'
  const sessionB = '22222222-2222-4222-8222-222222222222'
  const now = Date.now()
  const mkSession = (id, title, offset) => ({
    id, title, cwd: env.projDir, updated: now - offset, activityAt: now - offset, createdAt: now - 60000 - offset,
    deletedAt: null, sectionId: null, pinOrder: null, sortOrder: offset, manualTitle: false, pinnedAt: null, archivedAt: null,
    resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages: [{ role: 'user', text: '运行工作流' }], plan: [], planRevision: 0, children: [], runs: [],
  })
  const ready = await env.start([mkSession(sessionA, 'Flow停止验收', 0), mkSession(sessionB, '另一会话', 1000)])
  if (!ready) { console.log('  - 未找到 Chrome/Chromium，跳过浏览器验收'); process.exitCode = 0; throw Object.assign(Error('skip'), { skip: true }) }
  const cdp = env.cdp
  const port = env.port
  for (const wf of [
    { schema: 'wyrm-flow-v1', id: 'wf-wait', name: '长等待流程', nodes: [{ id: 'w', kind: 'wait', params: { ms: 9000 } }], edges: [] },
    { schema: 'wyrm-flow-v1', id: 'wf-quick', name: '短等待流程', nodes: [{ id: 'q', kind: 'wait', params: { ms: 1200 } }], edges: [] },
    { schema: 'wyrm-flow-v1', id: 'wf-human', name: '人工确认流程', nodes: [{ id: 'h', kind: 'human', params: { prompt: '请确认继续', onReject: 'stop' } }], edges: [] },
    { schema: 'wyrm-flow-v1', id: 'wf-img', name: '图片产物流程', nodes: [{ id: 'img', kind: 'image', params: { prompt: '测试图', n: 1, size: '64x64' } }], edges: [] },
  ]) {
    const saved = await api(port, 'flow_save', { workflow: wf })
    if (saved.error) throw Error('保存工作流失败: ' + JSON.stringify(saved))
  }
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && typeof id !== 'undefined'", '应用就绪')
  await cdp.eval(`localStorage.wyrmId = ${JSON.stringify(sessionA)}; localStorage.wyrmAppearance = JSON.stringify({ theme: 'light' }); localStorage.wyrmFlowPanels = JSON.stringify({ lib: true, props: true, wide: false }); location.reload()`)
  await cdp.waitFor(`document.readyState === 'complete' && typeof id !== 'undefined' && id === ${JSON.stringify(sessionA)} && typeof openFlowCanvas === 'function'`, '会话就绪')
  await cdp.eval("window.openFlowCanvas('wf-wait'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && !!document.querySelector('.fx-node')", '长等待画布打开')
  await cdp.eval(installApiSpy)

  // 启动：首次启动即生成真实 runId，运行中直接可见「停止」
  await cdp.click('.flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '运行弹层')
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("!!document.querySelector('.fx-top .fx-stopbtn') && !document.querySelector('.fx-top .fx-stopbtn').hidden", '运行中显示停止按钮')
  await cdp.waitFor("window.__calls.some((c) => c.action === 'flow_run' && c.runId)", 'flow_run 携带 runId')
  const startInfo = await cdp.eval(statusInfo)
  const runCall = await cdp.eval("window.__calls.find((c) => c.action === 'flow_run')")
  const runsNow = await api(port, 'flow_run_list')
  const activeRec = runsNow.find((r) => r.workflowId === 'wf-wait' && r.runId === runCall.runId)
  ok('首次启动即取得真实 runId（客户端生成 fr-… 并随 flow_run 传入，服务端记录同 runId 且 running）', /^fr-/.test(runCall.runId) && activeRec?.status === 'running' && activeRec.sessionId === sessionA, { runCall, activeRec })
  ok('运行中顶栏与运行摘要直接可见「停止」，运行按钮禁用显示运行中', startInfo.stopExists && !startInfo.stopHidden && !startInfo.stopDisabled && startInfo.stopText.includes('停止') && startInfo.summaryStop && startInfo.runDisabled && startInfo.runningLabel.includes('运行中'), startInfo)

  // 等待对账：flow_cancel 响应被延迟期间必须显示「正在停止…」，不得提前宣告已取消
  await cdp.eval("window.__cancelGate = new Promise((r) => { window.__releaseCancel = r }); true")
  await cdp.click('.fx-top .fx-stopbtn')
  await delay(450)
  const pendingInfo = await cdp.eval(statusInfo)
  const recPending = (await api(port, 'flow_run_list')).find((r) => r.runId === runCall.runId)
  ok('点击停止后等待对账：按钮变「正在停止…」禁用，摘要仍为运行中且不出现已取消/已停止字样', pendingInfo.stopText.includes('正在停止') && pendingInfo.stopDisabled && pendingInfo.stopTitle.includes('尚未停止') && pendingInfo.outcome === 'run' && pendingInfo.summaryText.includes('运行中') && !pendingInfo.summaryText.includes('已取消') && !pendingInfo.summaryText.includes('已停止') && recPending?.status === 'running', { pendingInfo, recPending })
  await cdp.eval("window.__releaseCancel(); window.__cancelGate = null; true")
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'cancelled'", '取消收尾：已取消', 15000)
  await delay(250)
  const cancelledInfo = await cdp.eval(statusInfo)
  const cancelCall = await cdp.eval("window.__calls.find((c) => c.action === 'flow_cancel')")
  const recCancelled = (await api(port, 'flow_run_list')).find((r) => r.runId === runCall.runId)
  ok('取消收尾后才显示「已取消 · 不视为完成」，停止按钮隐藏、运行恢复可用', cancelledInfo.outcome === 'cancelled' && cancelledInfo.summaryText.includes('已取消') && cancelledInfo.summaryText.includes('不视为完成') && cancelledInfo.stopHidden && !cancelledInfo.runDisabled && recCancelled?.status === 'cancelled' && recCancelled.cancelledAt > 0, { cancelledInfo, recCancelled })
  ok('flow_cancel 使用首次启动的同一 runId（按 runId 精确取消）', cancelCall?.runId === runCall.runId, { cancelCall, runCall })

  // 运行中切换会话：停止仍按开始时固定的 owner（会话 A）与 runId 精确取消，不用切换后的新会话代替。
  await cdp.click('.flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '切换会话场景：运行弹层')
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("!!document.querySelector('.fx-top .fx-stopbtn') && !document.querySelector('.fx-top .fx-stopbtn').hidden", '切换会话场景：运行中')
  await cdp.waitFor("window.__calls.filter((c) => c.action === 'flow_run').length === 2", '切换会话场景：flow_run 已发出')
  const runCallSwitch = await cdp.eval("window.__calls.filter((c) => c.action === 'flow_run').pop()")
  // 画布是顶层 modal，侧栏不可点；真实可用的切换路径是应用快捷键 Ctrl+K（新建草稿/会话，切换当前会话上下文）。
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75 })
  await cdp.waitFor(`!!window.wyrmFlowContext && (window.wyrmFlowContext()?.sessionId || '') !== "${sessionA}"`, '运行中切换会话上下文（Ctrl+K 草稿）', 10000)
  await delay(300)
  const switchedCtx = await cdp.eval("({ ctx: window.wyrmFlowContext(), dialogOpen: !!document.querySelector('.flowx')?.open, stopHidden: document.querySelector('.fx-top .fx-stopbtn')?.hidden, stopDisabled: document.querySelector('.fx-top .fx-stopbtn')?.disabled })")
  const stopVisibleAfterSwitch = switchedCtx
  await cdp.click('.fx-top .fx-stopbtn')
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'cancelled'", '切会话后仍能精确停止', 15000)
  await delay(250)
  const cancelSwitch = await cdp.eval("window.__calls.filter((c) => c.action === 'flow_cancel').pop()")
  const recSwitch = (await api(port, 'flow_run_list')).find((r) => r.runId === runCallSwitch.runId)
  ok('运行中切换会话后：停止仍带开始时固定的 owner（会话 A）+ 同 runId，运行记录 cancelled（不用新会话代替）', stopVisibleAfterSwitch.dialogOpen && stopVisibleAfterSwitch.stopHidden === false && stopVisibleAfterSwitch.stopDisabled === false && (switchedCtx.ctx?.sessionId || '') !== sessionA && cancelSwitch?.runId === runCallSwitch.runId && cancelSwitch?.id === sessionA && recSwitch?.status === 'cancelled' && recSwitch?.sessionId === sessionA, { stopVisibleAfterSwitch, cancelSwitch, recSwitch: { status: recSwitch?.status, sessionId: recSwitch?.sessionId } })
  // 关闭画布（未修改）并回到会话 A 继续后续场景。
  await cdp.eval("document.querySelector('.fx-top [data-a=\"fc-back\"]').click(); true")
  await cdp.waitFor("!document.querySelector('.flowx')?.open", '切换场景后关闭画布')
  await cdp.eval(`document.querySelector('#sidebar .session-row[data-session-id="${sessionA}"]').scrollIntoView({ block: 'center' }); true`)
  await cdp.click(`#sidebar .session-row[data-session-id="${sessionA}"]`)
  await cdp.waitFor(`typeof id !== 'undefined' && id === "${sessionA}"`, '切回会话 A', 10000)
  await delay(250)

  // 完成竞态：flow_cancel 晚到（运行已完成）→ 以真实结果为准，不谎报已停止
  await cdp.eval("if (document.querySelector('.flowx')?.open) document.querySelector('.fx-top [data-a=\"fc-back\"]')?.click(); true")
  await delay(200)
  await cdp.waitFor("!document.querySelector('.flowx')?.open", '关闭长等待画布')
  await cdp.eval("window.openFlowCanvas('wf-quick'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && document.querySelector('.fx-name')?.value === '短等待流程'", '短等待画布打开')
  await cdp.click('.flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '短等待运行弹层')
  await cdp.eval("window.__cancelGate = new Promise((r) => { window.__releaseCancel = r }); true")
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("!!document.querySelector('.fx-top .fx-stopbtn') && !document.querySelector('.fx-top .fx-stopbtn').hidden", '短等待运行中')
  await cdp.click('.fx-top .fx-stopbtn')
  await delay(300)
  const racePending = await cdp.eval(statusInfo)
  ok('完成竞态：停止请求在途时仍显示「正在停止…」，不提前宣告已取消', racePending.stopText.includes('正在停止') && racePending.outcome === 'run' && !racePending.summaryText.includes('已取消'), racePending)
  await delay(1500)
  if (process.env.FH_DEBUG) console.log('  · race before release', JSON.stringify(await cdp.eval(statusInfo)), JSON.stringify((await api(port, 'flow_run_list')).filter((r) => r.workflowId === 'wf-quick')))
  await cdp.eval("window.__releaseCancel(); window.__cancelGate = null; true")
  if (process.env.FH_DEBUG) { await delay(1500); console.log('  · race after release', JSON.stringify(await cdp.eval(statusInfo)), JSON.stringify(await cdp.eval('window.__calls')), JSON.stringify((await api(port, 'flow_run_list')).filter((r) => r.workflowId === 'wf-quick'))) }
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'ok'", '竞态以已完成收尾', 15000)
  await delay(300)
  const raceDone = await cdp.eval(statusInfo)
  ok('完成竞态以真实结果为准：显示已完成（非已取消），停止按钮隐藏', raceDone.outcome === 'ok' && raceDone.stateText.includes('已完成') && !raceDone.summaryText.includes('已取消') && raceDone.stopHidden, raceDone)

  // 历史只读查看 + 不覆盖未保存编辑
  await cdp.click('.fx-top [data-a="fc-back"]')
  await delay(200)
  await cdp.waitFor("!document.querySelector('.flowx')?.open", '关闭短等待画布')
  await cdp.eval("window.openFlowCanvas('wf-wait'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && document.querySelector('.fx-name')?.value === '长等待流程'", '长等待画布重开')
  // 制造未保存编辑：改名 + 选中节点
  await cdp.eval(`(() => { const n = document.querySelector('.fx-name'); n.value = '未保存的名称'; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  await cdp.click('.fx-node .fx-nhead b')
  await delay(250)
  const beforeHist = await cdp.eval("({ name: document.querySelector('.fx-name').value, saved: document.querySelector('.fx-saved')?.textContent || '', selId: document.querySelector('.fx-node.fx-sel')?.dataset.node || '', props: (document.querySelector('.fx-propsinner')?.textContent || '').slice(0, 60), undoDisabled: !!document.querySelector('.fx-tools [data-a=\"fc-undo\"]')?.disabled })")
  ok('历史查看前：画布有未保存编辑（改名/选中节点）', beforeHist.name === '未保存的名称' && beforeHist.saved.includes('未保存更改') && beforeHist.selId === 'w', beforeHist)
  await cdp.click('.fx-top [data-a="fc-recover"]')
  if (process.env.FH_DEBUG) { await delay(900); console.log('  · recover state', JSON.stringify(await cdp.eval("({ popHidden: document.querySelector('.fx-recoverpop')?.hidden, list: document.querySelector('[data-recoverlist]')?.textContent?.slice(0, 200), rows: document.querySelectorAll('.fx-recoverpop .fx-verrow').length, focus: document.activeElement?.className || '' })"))) }
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden && document.querySelectorAll('.fx-recoverpop .fx-verrow').length >= 1", '运行恢复列表')
  const rowsWait = await cdp.eval("[...document.querySelectorAll('.fx-recoverpop .fx-verrow')].map((r) => ({ runId: r.dataset.runId, status: r.dataset.runStatus, view: !!r.querySelector('[data-a=\"fc-run-view\"]'), resume: !!r.querySelector('[data-a=\"fc-recover-run\"]'), text: r.textContent.replace(/\\s+/g, ' ').trim() }))")
  ok('恢复列表：已取消行只提供「查看」，不提供「继续运行」（仅列当前工作流 wf-wait 的已取消运行）', rowsWait.length >= 1 && rowsWait.some((r) => r.runId === runCall.runId) && rowsWait.every((r) => r.status === 'cancelled' && r.view && !r.resume), rowsWait)
  await cdp.click(`.fx-recoverpop .fx-verrow[data-run-id="${runCall.runId}"] [data-a="fc-run-view"]`)
  await cdp.waitFor("!!document.querySelector('.fx-histview:not([hidden])') && document.querySelector('.fx-histview')?.textContent.includes(" + JSON.stringify(runCall.runId) + ")", '历史只读查看打开')
  const hist1 = await cdp.eval("(() => { const el = document.querySelector('.fx-histview'); const t = el.textContent.replace(/\\s+/g, ' '); return { text: t.slice(0, 600), resumeBtn: !!el.querySelector('[data-a=\"fc-recover-run\"]'), runBtns: el.querySelectorAll('[data-a^=\"fc-run\"]').length, imgview: !!document.querySelector('.fx-imgview:not([hidden])') } })()")
  ok('历史查看显示已取消运行：冻结快照（节点）与运行信息、只读说明，不含继续运行入口', hist1.text.includes('已取消') && hist1.text.includes('只读查看') && hist1.text.includes('1 个节点') && hist1.text.includes('该运行已结束（已取消），仅可查看，不提供继续运行') && !hist1.resumeBtn && hist1.runBtns === 0, hist1)
  await cdp.press('Escape', 'Escape', 27)
  await delay(250)
  const afterHist = await cdp.eval("({ histOpen: !!document.querySelector('.fx-histview:not([hidden])'), dialogOpen: !!document.querySelector('.flowx')?.open, name: document.querySelector('.fx-name').value, saved: document.querySelector('.fx-saved')?.textContent || '', selId: document.querySelector('.fx-node.fx-sel')?.dataset.node || '', props: (document.querySelector('.fx-propsinner')?.textContent || '').slice(0, 60) })")
  ok('Esc 关闭历史查看返回画布：未保存编辑（名称/脏标记/选中/属性）保持不变', !afterHist.histOpen && afterHist.dialogOpen && afterHist.name === beforeHist.name && afterHist.saved === beforeHist.saved && afterHist.selId === beforeHist.selId && afterHist.props === beforeHist.props, { beforeHist, afterHist })
  // 放弃未保存修改后关闭画布
  await cdp.click('.fx-top [data-a="fc-back"]')
  await cdp.waitFor("!document.querySelector('.fx-closepop').hidden", '关闭确认弹层')
  await cdp.click('.fx-closepop [data-a="fc-close-discard"]')
  await cdp.waitFor("!document.querySelector('.flowx')?.open", '放弃更改并关闭')

  // 拒绝运行：仅查看，不提供继续运行
  await cdp.eval("window.openFlowCanvas('wf-human'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && document.querySelector('.fx-name')?.value === '人工确认流程'", '人工确认画布打开')
  await cdp.click('.flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '人工运行弹层')
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("window.__calls.some((c) => c.action === 'flow_run' && c.workflowId === 'wf-human')", '人工运行已发起')
  const humanRun = await cdp.eval("window.__calls.filter((c) => c.action === 'flow_run').pop()")
  await cdp.waitFor("!!document.querySelector('.fx-human')", '等待人工审批', 15000)
  const rejectedResolve = await api(port, 'flow_human_resolve', { runId: humanRun.runId, nodeId: 'h', approved: false })
  if (process.env.FH_DEBUG) { await delay(1200); console.log('  · reject debug', JSON.stringify(rejectedResolve), JSON.stringify(await cdp.eval(statusInfo)), JSON.stringify((await api(port, 'flow_run_list')).find((r) => r.runId === humanRun.runId)?.status)) }
  await cdp.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'rejected'", '人工拒绝收尾', 15000)
  await delay(300)
  const rejInfo = await cdp.eval(statusInfo)
  ok('人工拒绝：摘要显示已拒绝，停止按钮隐藏', rejInfo.outcome === 'rejected' && rejInfo.summaryText.includes('已拒绝') && rejInfo.stopHidden, { rejectedResolve, rejInfo })
  await cdp.click('.fx-top [data-a="fc-recover"]')
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden && document.querySelectorAll('.fx-recoverpop .fx-verrow').length >= 1", '拒绝后恢复列表')
  const rejRow = await cdp.eval("[...document.querySelectorAll('.fx-recoverpop .fx-verrow')].map((r) => ({ runId: r.dataset.runId, status: r.dataset.runStatus, view: !!r.querySelector('[data-a=\"fc-run-view\"]'), resume: !!r.querySelector('[data-a=\"fc-recover-run\"]'), text: r.textContent.replace(/\\s+/g, ' ').trim() }))")
  ok('已拒绝行只提供「查看」并标注不可恢复，无「继续运行」', rejRow.length === 1 && rejRow[0].status === 'rejected' && rejRow[0].view && !rejRow[0].resume && rejRow[0].text.includes('已拒绝，不可恢复'), rejRow)
  await cdp.click(`.fx-recoverpop .fx-verrow[data-run-id="${humanRun.runId}"] [data-a="fc-run-view"]`)
  await cdp.waitFor("!!document.querySelector('.fx-histview:not([hidden])') && document.querySelector('.fx-histview')?.textContent.includes('已拒绝')", '已拒绝运行只读查看')
  const histRej = await cdp.eval("(() => { const el = document.querySelector('.fx-histview'); return { text: el.textContent.replace(/\\s+/g, ' ').slice(0, 400), resumeBtn: !!el.querySelector('[data-a=\"fc-recover-run\"]') } })()")
  ok('已拒绝历史查看：只读、标注仅可查看不提供继续运行', histRej.text.includes('该运行已结束（已拒绝），仅可查看，不提供继续运行') && !histRej.resumeBtn, histRej)
  await cdp.press('Escape', 'Escape', 27)
  await delay(200)
  await cdp.click('.fx-top [data-a="fc-back"]')
  await delay(250)
  await cdp.waitFor("!document.querySelector('.flowx')?.open", '关闭人工流程画布')

  // 完成运行（含资源产物）：历史查看快照 + 产物图片（只读）
  await cdp.eval("window.openFlowCanvas('wf-img'); true")
  await cdp.waitFor("!!document.querySelector('.flowx')?.open && document.querySelector('.fx-name')?.value === '图片产物流程'", '图片流程画布打开')
  await cdp.click('.flowx [data-a="fc-run"]')
  await cdp.waitFor("!document.querySelector('.fx-runpop').hidden", '图片流程运行弹层')
  await cdp.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp.waitFor("document.querySelector('[data-tabcount=\"art\"]')?.textContent === '1' && document.querySelector('.fx-runstate')?.dataset.runOutcome === 'ok'", '图片流程完成', 20000)
  const imgRun = await cdp.eval("window.__calls.filter((c) => c.action === 'flow_run').pop()")
  await cdp.click('.fx-top [data-a="fc-recover"]')
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden && document.querySelectorAll('.fx-recoverpop .fx-verrow').length === 1", '图片流程恢复列表')
  await cdp.click(`.fx-recoverpop .fx-verrow[data-run-id="${imgRun.runId}"] [data-a="fc-run-view"]`)
  await cdp.waitFor("!!document.querySelector('.fx-histview:not([hidden])') && document.querySelector('.fx-histview')?.textContent.includes('image-0.png')", '已完成运行只读查看（含产物）')
  const histImg = await cdp.eval("(() => { const el = document.querySelector('.fx-histview'); return { text: el.textContent.replace(/\\s+/g, ' ').slice(0, 700), viewBtns: el.querySelectorAll('[data-a=\"fc-hist-res-view\"]').length, dlBtns: el.querySelectorAll('[data-a=\"fc-hist-res-download\"]').length, resumeBtn: !!el.querySelector('[data-a=\"fc-recover-run\"]') } })()")
  ok('已完成历史查看：只读标注 + 产物与资源（image-0.png，查看/下载），无继续运行', histImg.text.includes('该运行已结束（已完成），仅可查看，不提供继续运行') && histImg.text.includes('产物与资源（1）') && histImg.viewBtns === 1 && histImg.dlBtns === 1 && !histImg.resumeBtn, histImg)
  await cdp.click('.fx-histview [data-a="fc-hist-res-view"]')
  await cdp.waitFor("!!document.querySelector('.fx-imgview:not([hidden]) .iv-image') && document.querySelector('.fx-imgview .iv-image').naturalWidth === 1", '历史产物图片在只读查看上打开（真实 resource_read）', 15000)
  const histOverImg = await cdp.eval("({ hist: !!document.querySelector('.fx-histview:not([hidden])'), img: !!document.querySelector('.fx-imgview:not([hidden]) .iv-image'), histTop: (() => { const r = document.querySelector('.fx-imgview .iv-viewport').getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!el && !!el.closest('.fx-imgview') })() })")
  ok('历史产物图片预览叠在历史查看之上且可见', histOverImg.hist && histOverImg.img && histOverImg.histTop, histOverImg)
  await cdp.press('Escape', 'Escape', 27)
  await delay(250)
  const afterImgEsc = await cdp.eval("({ hist: !!document.querySelector('.fx-histview:not([hidden])'), img: !!document.querySelector('.fx-imgview:not([hidden])'), dialogOpen: !!document.querySelector('.flowx')?.open })")
  ok('Esc 先关图片预览回到历史查看（历史查看仍在）', !afterImgEsc.img && afterImgEsc.hist && afterImgEsc.dialogOpen, afterImgEsc)
  await cdp.press('Escape', 'Escape', 27)
  await delay(250)
  const afterHistEsc = await cdp.eval("({ hist: !!document.querySelector('.fx-histview:not([hidden])'), dialogOpen: !!document.querySelector('.flowx')?.open })")
  ok('再 Esc 关闭历史查看回到画布', !afterHistEsc.hist && afterHistEsc.dialogOpen, afterHistEsc)

  // 画布入口扩展：openFlowCanvas(workflowId, { recovery, runId })
  await cdp.eval("window.openFlowCanvas('wf-img', { recovery: true }); true")
  await cdp.waitFor("!document.querySelector('.fx-recoverpop').hidden", '{recovery:true} 打开运行恢复')
  await cdp.eval("document.querySelector('.fx-recoverpop').hidden = true; true")
  await cdp.eval(`window.openFlowCanvas('wf-img', { recovery: true, runId: ${JSON.stringify(imgRun.runId)} }); true`)
  await cdp.waitFor("!!document.querySelector('.fx-histview:not([hidden])') && document.querySelector('.fx-histview')?.textContent.includes(" + JSON.stringify(imgRun.runId) + ")", '{recovery:true, runId} 直接打开历史只读查看')
  ok('openFlowCanvas({recovery:true}) 打开恢复列表；{recovery:true, runId} 直接打开该运行只读查看', true)
  await cdp.press('Escape', 'Escape', 27)
  await delay(200)
  await cdp.click('.fx-top [data-a="fc-back"]')
  await delay(250)
  ok('阶段 1 页面无未捕获异常', cdp.exceptions.length === 0, cdp.exceptions.slice(0, 5))
  await env.stop(); env = null

  // ══ 阶段 2：无会话画布（wyrmFlowContext() = null；运行无会话归属）════════════
  console.log('— 阶段 2：无会话画布（按 runId 停止与只读查看）—')
  env = new Env('nosession')
  const ready2 = await env.start([])
  if (!ready2) { console.log('  - 未找到 Chrome/Chromium，跳过浏览器验收'); process.exitCode = 0; throw Object.assign(Error('skip'), { skip: true }) }
  const cdp2 = env.cdp
  const port2 = env.port
  const saved2 = await api(port2, 'flow_save', { workflow: { schema: 'wyrm-flow-v1', id: 'wf-wait2', name: '无会话等待流程', nodes: [{ id: 'w', kind: 'wait', params: { ms: 9000 } }], edges: [] } })
  if (saved2.error) throw Error('保存无会话工作流失败: ' + JSON.stringify(saved2))
  await cdp2.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function' && typeof window.wyrmFlowContext === 'function' && typeof window.api === 'function'", '无会话应用就绪')
  const noSessCtx = await cdp2.eval("({ ctx: window.wyrmFlowContext(), idType: typeof id === 'undefined' ? 'undefined' : (id === null ? 'null' : (id ? 'value' : 'empty')), draft: typeof draft !== 'undefined' ? !!draft : null })")
  ok('无会话（草稿）画布：wyrmFlowContext() 为 null 或草稿（sessionId=draft），不归属真实会话', noSessCtx.ctx === null || noSessCtx.ctx?.sessionId === 'draft' || noSessCtx.ctx?.sessionId === '', noSessCtx)
  await cdp2.eval("window.openFlowCanvas('wf-wait2'); true")
  await cdp2.waitFor("!!document.querySelector('.flowx')?.open && !!document.querySelector('.fx-node')", '无会话画布打开')
  await cdp2.eval(installApiSpy)
  await cdp2.click('.flowx [data-a="fc-run"]')
  await cdp2.waitFor("!document.querySelector('.fx-runpop').hidden", '无会话运行弹层')
  await cdp2.click('.fx-runpop [data-a="fc-runstart"]')
  await cdp2.waitFor("!!document.querySelector('.fx-top .fx-stopbtn') && !document.querySelector('.fx-top .fx-stopbtn').hidden", '无会话运行中显示停止')
  await cdp2.waitFor("window.__calls.some((c) => c.action === 'flow_run' && c.runId)", '无会话 flow_run 携带 runId')
  const runCall2 = await cdp2.eval("window.__calls.find((c) => c.action === 'flow_run')")
  const rec2 = (await api(port2, 'flow_run_list')).find((r) => r.runId === runCall2.runId)
  ok('无会话画布首次启动即得真实 runId，运行记录 sessionId/owner 为空', /^fr-/.test(runCall2.runId) && rec2?.status === 'running' && (rec2.sessionId ?? null) === null && (rec2.owner ?? null) === null, { runCall2, rec2 })
  const nsStart = await cdp2.eval(statusInfo)
  ok('无会话运行中同样直接可见「停止」', nsStart.stopExists && !nsStart.stopHidden && !nsStart.stopDisabled && nsStart.stopText.includes('停止') && nsStart.summaryStop, nsStart)
  await cdp2.click('.fx-top .fx-stopbtn')
  await cdp2.waitFor("document.querySelector('.fx-runstate')?.dataset.runOutcome === 'cancelled'", '无会话运行已取消', 15000)
  await delay(250)
  const nsCancelled = await cdp2.eval(statusInfo)
  const cancelCall2 = await cdp2.eval("window.__calls.find((c) => c.action === 'flow_cancel')")
  const rec2c = (await api(port2, 'flow_run_list')).find((r) => r.runId === runCall2.runId)
  ok('无会话画布按 runId 精确停止：flow_cancel 同 runId，记录 cancelled，界面显示已取消不视为完成', cancelCall2?.runId === runCall2.runId && rec2c?.status === 'cancelled' && nsCancelled.outcome === 'cancelled' && nsCancelled.summaryText.includes('不视为完成') && nsCancelled.stopHidden, { cancelCall2, rec2c, nsCancelled })
  await cdp2.click('.fx-top [data-a="fc-recover"]')
  await cdp2.waitFor("!document.querySelector('.fx-recoverpop').hidden && document.querySelectorAll('.fx-recoverpop .fx-verrow').length >= 1", '无会话恢复列表')
  const nsRows = await cdp2.eval("[...document.querySelectorAll('.fx-recoverpop .fx-verrow')].map((r) => ({ runId: r.dataset.runId, status: r.dataset.runStatus, view: !!r.querySelector('[data-a=\"fc-run-view\"]'), resume: !!r.querySelector('[data-a=\"fc-recover-run\"]') }))")
  ok('无会话恢复列表：已取消运行只提供「查看」，不提供「继续运行」', nsRows.some((r) => r.runId === runCall2.runId && r.status === 'cancelled' && r.view && !r.resume), nsRows)
  await cdp2.click(`.fx-recoverpop .fx-verrow[data-run-id="${runCall2.runId}"] [data-a="fc-run-view"]`)
  await cdp2.waitFor("!!document.querySelector('.fx-histview:not([hidden])') && document.querySelector('.fx-histview')?.textContent.includes('已取消')", '无会话历史只读查看')
  const nsHist = await cdp2.eval("(() => { const el = document.querySelector('.fx-histview'); const t = el.textContent.replace(/\\s+/g, ' '); return { text: t.slice(0, 500), resumeBtn: !!el.querySelector('[data-a=\"fc-recover-run\"]') } })()")
  ok('无会话历史查看：标注无会话运行（画布草稿）与已取消只读，无继续运行', nsHist.text.includes('无会话运行（画布草稿）') && nsHist.text.includes('该运行已结束（已取消），仅可查看，不提供继续运行') && !nsHist.resumeBtn, nsHist)
  await cdp2.press('Escape', 'Escape', 27)
  await delay(250)
  await cdp2.eval(`window.openFlowCanvas('wf-wait2', { recovery: true, runId: ${JSON.stringify(runCall2.runId)} }); true`)
  await cdp2.waitFor("!!document.querySelector('.fx-histview:not([hidden])') && document.querySelector('.fx-histview')?.textContent.includes(" + JSON.stringify(runCall2.runId) + ")", '无会话 {recovery, runId} 入口')
  ok('无会话画布 openFlowCanvas({recovery:true, runId}) 直接打开该运行只读查看', true)
  await cdp2.press('Escape', 'Escape', 27)
  await delay(200)
  // 画布关闭后从历史入口直接打开选中运行：打开画布并直接进入该运行的只读历史视图（不只跳恢复列表）。
  await cdp2.click('.fx-top [data-a="fc-back"]')
  await cdp2.waitFor("!document.querySelector('.flowx')?.open", '关闭无会话画布')
  await cdp2.eval(`window.openFlowCanvas('wf-wait2', { recovery: true, runId: ${JSON.stringify(runCall2.runId)} }); true`)
  await cdp2.waitFor("!!document.querySelector('.flowx')?.open && !!document.querySelector('.fx-histview:not([hidden])') && document.querySelector('.fx-histview')?.textContent.includes(" + JSON.stringify(runCall2.runId) + ")", '关闭后从历史入口直接查看选中运行', 10000)
  ok('画布关闭后 openFlowCanvas({recovery:true, runId}) 打开画布并直接进入该运行只读历史视图', true)
  await cdp2.press('Escape', 'Escape', 27)
  await delay(200)
  ok('阶段 2 页面无未捕获异常', cdp2.exceptions.length === 0, cdp2.exceptions.slice(0, 5))
} catch (error) {
  if (!error?.skip) { fail++; console.log('  ✗ 致命错误:', error?.stack || error) }
} finally {
  try { await env?.stop() } catch {}
  console.log('Flow history e2e: ' + pass + ' passed, ' + fail + ' failed')
  if (fail > 0) process.exitCode = 1
}
