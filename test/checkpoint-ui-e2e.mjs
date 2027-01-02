// v1.0 第一波 · B：Review + 检查点真实浏览器使用流程（真实 Host(src) + 无头 Chrome，隔离 HOME/临时项目/端口 5120–5129）。
// 覆盖：A 接线的入口（审阅本轮 / 检查点…）→ 行内/并排切换 → 新建命名检查点 → 恢复预览 → 确认恢复（只恢复快照对应文件，保留外部文件）→ 外部编辑后冲突禁止 → 二次预览 → 重命名/删除。
import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const ROOT = new URL('..', import.meta.url).href
const ROOTDIR = new URL('..', import.meta.url).pathname
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const net = await import('node:net')
const fh = await import(ROOT + 'packages/coding-agent/src/core/tools/file-history.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cpui-'))
const chromeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cpui-chrome-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cpui-proj-'))
let pass = 0, fail = 0
const ok = (n, c, x = {}) => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, JSON.stringify(x).slice(0, 600)) } }
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const read = (rel) => fs.existsSync(path.join(proj, rel)) ? fs.readFileSync(path.join(proj, rel), 'utf8') : null
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const sA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
let host = null, log = '', chrome = null, port = 0, cdpPort = 0
class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.seq = 0; this.pending = new Map(); this.exceptions = [] }
  open() { return new Promise((res, rej) => { this.ws.onopen = () => res(); this.ws.onerror = () => rej(Error('ws')); this.ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.method === 'Runtime.exceptionThrown') this.exceptions.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.rej(Error(m.error.message)) : p.res(m.result) } } }) }
  send(method, params = {}) { return new Promise((res, rej) => { const id = ++this.seq; this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })) }) }
  async eval(e) { const r = await this.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value }
  async waitFor(e, label, ms = 15000) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await this.eval(e); if (last) return last } catch (err) { last = err.message } await delay(120) } throw Error('等待超时: ' + label + ' — ' + JSON.stringify(last)) }
  async click(sel) { const r = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`); if (!r) throw Error('未找到 ' + sel); await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y }); await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 }); await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 }); await delay(200) }
  async press(key, code, vk) { await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk }); await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }); await delay(200) }
  close() { try { this.ws.close() } catch {} }
}
let cdp = null
try {
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v0\n')
  const mkTurn = async (n, files) => {
    const msg = { id: uid(n), role: 'user', text: '第 ' + n + ' 轮修改文件', turnId: 'turn-' + n, fileHistory: { cwd: proj, environmentId: 'local', files: [] } }
    await fh.withFileHistory(home, msg, async () => { for (const [rel, c] of Object.entries(files)) await fh.recordedWrite(path.join(proj, rel), c) }, undefined)
    msg.turnChanges = fh.finishTurnChanges(home, msg, [])
    return msg
  }
  // 真实多行 80–120 字符代码、增删不等、同名文件（src/a.js 与 tests/a.js）
  const L = (tag, i) => `  const ${tag}Value${i} = computeSomethingImportant(${tag}Input, ${tag}Options, ${tag}Context, ${tag}Callbacks, ${tag}Timeout) // 行 ${i}`
  const v1 = (tag) => Array.from({ length: 10 }, (_, i) => L(tag, i + 1)).join('\n') + '\n'
  const v2 = (tag) => [L(tag, 1), L(tag, 2), L(tag, 3), L(tag, 4), '  const addedAlpha = 1 // 新增行 A', '  const addedBeta = 2 // 新增行 B', '  const addedGamma = 3 // 新增行 C', L(tag, 5), L(tag, 6), L(tag, 7), L(tag, 10)].join('\n') + '\n' // 删 2 行（8、9）增 3 行：增删不等
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true }); fs.mkdirSync(path.join(proj, 'tests'), { recursive: true })
  const m1 = await mkTurn(1, { 'src/a.js': v1('src'), 'tests/a.js': v1('test') })
  const m2 = await mkTurn(2, { 'src/a.js': v2('src'), 'tests/a.js': v2('test'), 'b.txt': 'new\n' })
  const asst = (n) => ({ id: uid(n), role: 'assistant', text: '完成第 ' + n + ' 轮' })
  fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({ sessions: [{ id: sA, title: '检查点浏览器验收', cwd: proj, updated: Date.now(), activityAt: Date.now(), createdAt: Date.now() - 60000, deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null, resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages: [m1, asst(101), m2, asst(102)], plan: [], planRevision: 0, children: [], runs: [] }], config: { mode: 'ask', write: false, shell: false }, projects: [{ cwd: proj, name: 'cp-ui' }] }, null, 2))
  port = await new Promise((resolve, reject) => { const tryPort = (p) => { const s = net.createServer(); s.once('error', () => p < 5129 ? tryPort(p + 1) : reject(Error('端口占用'))); s.listen(p, '127.0.0.1', () => s.close(() => resolve(p))) }; tryPort(5120) })
  cdpPort = await new Promise((resolve, reject) => { const tryPort = (p) => { const s = net.createServer(); s.once('error', () => p < 5129 ? tryPort(p + 1) : reject(Error('端口占用'))); s.listen(p, '127.0.0.1', () => s.close(() => resolve(p))) }; tryPort(5121) })
  host = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], { cwd: ROOTDIR, env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', SHELL: '/bin/bash' }, stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', (c) => { log += c }); host.stderr.on('data', (c) => { log += c })
  for (let i = 0; i < 300; i++) { if (host.exitCode != null) throw Error('Host 提前退出: ' + log.slice(-1200)); try { if ((await fetch('http://127.0.0.1:' + port + '/state')).ok) break } catch {} ; await delay(100) }
  const bin = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((n) => fs.existsSync('/usr/bin/' + n) || fs.existsSync('/usr/local/bin/' + n))
  if (!bin) throw Object.assign(Error('skip'), { skip: true })
  chrome = spawn(bin, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1440,900', '--user-data-dir=' + path.join(chromeHome, 'p'), '--remote-debugging-port=' + cdpPort, 'http://127.0.0.1:' + port + '/'], { env: { ...process.env, HOME: chromeHome, USERPROFILE: chromeHome }, stdio: ['ignore', 'ignore', 'pipe'] })
  chrome.stderr.on('data', () => {})
  let wsUrl = ''
  for (let i = 0; i < 150 && !wsUrl; i++) { try { const r = await fetch('http://127.0.0.1:' + cdpPort + '/json/list'); if (r.ok) { const page = (await r.json()).find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:' + port)); if (page?.webSocketDebuggerUrl) wsUrl = page.webSocketDebuggerUrl } } catch {} ; if (!wsUrl) await delay(100) }
  cdp = new CDP(wsUrl); await cdp.open(); await cdp.send('Runtime.enable'); await cdp.send('Page.enable'); await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp.waitFor("document.readyState === 'complete' && typeof openFlowCanvas === 'function'", '应用就绪')
  await cdp.eval(`localStorage.wyrmId = ${JSON.stringify(sA)}; localStorage.wyrmAppearance = JSON.stringify({ theme: 'light' }); location.reload()`)
  await cdp.waitFor(`document.readyState === 'complete' && typeof id !== 'undefined' && id === ${JSON.stringify(sA)} && !!window.ReviewUI && document.querySelectorAll('[data-a="turnreview"]').length >= 2`, '会话与轮次审阅入口就绪')

  const shotDir = process.env.CPUI_SHOTS || ''
  const shot = async (name) => {
    if (!shotDir) return
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(shotDir, name), Buffer.from(r.data, 'base64'))
  }

  console.log('— 本轮文件审阅（A 入口 + ReviewUI：行内/并排切换）—')
  if (process.env.CPUI_DEBUG) console.log('  · turnreview btns', JSON.stringify(await cdp.eval("[...document.querySelectorAll('[data-a=\"turnreview\"]')].map((b) => ({ v: b.dataset.v, hidden: b.hidden, rect: b.getBoundingClientRect().width }))")))
  await cdp.click('[data-a="turnreview"][data-v="2"]')
  if (process.env.CPUI_DEBUG) { await delay(800); console.log('  · after click', JSON.stringify(await cdp.eval("({ modalOpen: document.querySelector('#modal')?.open, root: (document.querySelector('#reviewRoot')?.textContent || '').slice(0, 200), rv: !!document.querySelector('#reviewRoot .rv-review'), files: document.querySelectorAll('#reviewRoot .rv-file').length, toast: document.querySelector('#toast')?.textContent || '' })"))) }
  await cdp.waitFor("!!document.querySelector('#modal #reviewRoot .rv-review') && document.querySelectorAll('#reviewRoot .rv-file').length === 3", '审阅面板打开（3 个文件）')
  const reviewInline = await cdp.eval(`(() => {
    const modal = document.querySelector('#modal'); const mr = modal.getBoundingClientRect(); const rr = document.querySelector('#reviewRoot .rv-review').getBoundingClientRect()
    const btn = document.querySelector('#reviewRoot [data-rv-cp-form] button')
    return { files: [...document.querySelectorAll('#reviewRoot .rv-file .rv-name')].map((x) => x.textContent), inline: !!document.querySelector('#reviewRoot .rv-diff.rv-inline'),
      wide: modal.classList.contains('review-wide'), modalW: Math.round(mr.width), vw: innerWidth, reviewShare: Math.round(rr.width / mr.width * 100),
      fold: !!document.querySelector('#reviewRoot .rv-checkpoints details.rv-cp-fold'), scopeCount: (modal.textContent.match(/不包含任意 Git 操作或 shell 命令/g) || []).length,
      saveBtnH: Math.round(btn.getBoundingClientRect().height), saveBtnW: Math.round(btn.getBoundingClientRect().width) }
  })()`)
  ok('审阅入口显示本轮 3 个文件（同名 src/a.js、tests/a.js 与 b.txt），默认行内；弹窗复用 review-wide 宽屏（≥80vw）且代码主区占主导（≥60%），说明仅出现一次，检查点可折叠，保存按钮单行不换行', reviewInline.files.join(',') === 'src/a.js,tests/a.js,b.txt' && reviewInline.inline && reviewInline.wide && reviewInline.modalW >= reviewInline.vw * 0.8 && reviewInline.reviewShare >= 60 && reviewInline.fold && reviewInline.scopeCount === 1 && reviewInline.saveBtnH <= 40 && reviewInline.saveBtnW >= 70, reviewInline)
  await cdp.click('#reviewRoot [data-rv-mode="split"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot .rv-split2')", '并排视图')
  const splitOk = await cdp.eval(`(() => {
    const heads = [...document.querySelectorAll('#reviewRoot .rv-col-head')].map((h) => h.textContent)
    const bodies = [...document.querySelectorAll('#reviewRoot .rv-col-body')]
    const oldBody = bodies[0]
    oldBody.scrollLeft = 80
    const scrolled = oldBody.scrollLeft > 0
    oldBody.scrollLeft = 0
    return { split: !!document.querySelector('#reviewRoot .rv-split2'), pressed: document.querySelector('#reviewRoot [data-rv-mode="split"]')?.getAttribute('aria-pressed'),
      cols: document.querySelectorAll('#reviewRoot .rv-split-col').length, heads,
      del: document.querySelectorAll('#reviewRoot .rv-sline.rv-del').length, add: document.querySelectorAll('#reviewRoot .rv-sline.rv-add').length,
      ph: document.querySelectorAll('#reviewRoot .rv-sline.rv-ph').length, perRowScroll: document.querySelectorAll('#reviewRoot .rv-cell').length,
      bodies: bodies.length, hScrollReachable: oldBody.scrollWidth > oldBody.clientWidth && scrolled,
      lnAdds: [...document.querySelectorAll('#reviewRoot .rv-sline.rv-add .rv-ln')].map((x) => x.textContent), phNeutral: getComputedStyle(document.querySelector('#reviewRoot .rv-sline.rv-ph')).backgroundColor !== getComputedStyle(document.querySelector('#reviewRoot .rv-sline.rv-add')).backgroundColor }
  })()`)
  ok('切换并排：左右整列（修改前/修改后 + 片段序号），2 删 3 增不等，对侧中性占位 5 个（左 3 对应纯新增、右 2 对应纯删除），每侧仅一个滚动容器（无逐行滚动条），长行可横向滚动可达', splitOk.split && splitOk.pressed === 'true' && splitOk.cols === 2 && splitOk.heads[0].includes('修改前') && splitOk.heads[0].includes('差异片段序号') && splitOk.heads[1].includes('修改后') && splitOk.del === 2 && splitOk.add === 3 && splitOk.ph === 5 && splitOk.perRowScroll === 0 && splitOk.bodies === 2 && splitOk.hScrollReachable && splitOk.lnAdds.length === 3 && splitOk.phNeutral, splitOk)
  await delay(250)
  await shot('B-review-split-1440.png')
  await cdp.click('#reviewRoot [data-rv-mode="inline"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot .rv-diff.rv-inline')", '切回行内')
  await cdp.press('Escape', 'Escape', 27)
  await delay(300)
  const closedClean = await cdp.eval("({ cls: document.querySelector('#modal').classList.contains('review-wide'), mode: document.querySelector('#modal').dataset.reviewMode || '' })")
  ok('关闭后移除 review-wide 与 reviewMode（不污染其他弹窗）', !closedClean.cls && closedClean.mode === '', closedClean)

  console.log('— 命名检查点：新建 → 恢复预览 → 确认恢复（只恢复快照文件，保留外部文件）—')
  fs.writeFileSync(path.join(proj, 'c.txt'), 'keep-me\n')
  await cdp.click('[data-a="checkpoints"][data-v="0"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot .rv-checkpoints') && !!document.querySelector('#reviewRoot [data-rv-cpname]')", '检查点面板打开')
  await cdp.eval(`(() => { const i = document.querySelector('#reviewRoot [data-rv-cpname]'); i.focus(); i.value = '第一轮后'; i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await cdp.click('#reviewRoot [data-rv-cp-form] button[type="submit"]')
  await cdp.waitFor("document.querySelectorAll('#reviewRoot .rv-cp').length === 1 && document.querySelector('#reviewRoot .rv-cp b')?.textContent === '第一轮后'", '新建检查点出现在列表')
  const cpRow = await cdp.eval("(() => { const li = document.querySelector('#reviewRoot .rv-cp'); return { text: li.textContent.replace(/\\s+/g, ' ').trim(), preview: !!li.querySelector('[data-rv-cp=\"preview\"]'), rename: !!li.querySelector('[data-rv-cp=\"rename\"]'), del: !!li.querySelector('[data-rv-cp=\"delete\"]') } })()")
  ok('列表显示名称/轮次/覆盖范围（轮次 turn-1 · 覆盖 3 个文件，含同名 src/a.js 与 tests/a.js）与预览/重命名/删除动作', cpRow.text.includes('第一轮后') && cpRow.text.includes('turn-1') && cpRow.text.includes('覆盖 3 个文件') && cpRow.text.includes('src/a.js') && cpRow.text.includes('tests/a.js') && cpRow.preview && cpRow.rename && cpRow.del, cpRow)
  await delay(250)
  await shot('B-checkpoint-named-1440.png')
  await cdp.click('#reviewRoot [data-rv-cp="preview"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot [data-rv-cp-preview]:not([hidden]) [data-rv-cp=\"restore\"]')", '恢复预览出现确认按钮')
  const pv = await cdp.eval("(() => { const p = document.querySelector('#reviewRoot [data-rv-cp-preview]'); return { text: p.textContent.replace(/\\s+/g, ' ').trim(), files: [...p.querySelectorAll('.rv-pf')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()) } })()")
  ok('恢复预览：src/a.js 与 tests/a.js 恢复为命名时版本、b.txt 删除（命名后新增），可确认', pv.files.some((x) => x.includes('src/a.js') && x.includes('恢复为命名时版本')) && pv.files.some((x) => x.includes('tests/a.js') && x.includes('恢复为命名时版本')) && pv.files.some((x) => x.includes('b.txt') && x.includes('删除（命名后新增）')), pv)
  await cdp.click('#reviewRoot [data-rv-cp="restore"]')
  await cdp.waitFor("!document.querySelector('#reviewRoot [data-rv-cp-preview]:not([hidden])')", '恢复完成并清空预览', 10000)
  await delay(400)
  ok('确认恢复（真实文件）：src/a.js 与 tests/a.js 回到命名时版本 v1、b.txt 删除、未记录的外部 c.txt 保留', read('src/a.js') === v1('src') && read('tests/a.js') === v1('test') && read('b.txt') === null && read('c.txt') === 'keep-me\n', { a: (read('src/a.js') || '').slice(0, 40), b: read('b.txt'), c: read('c.txt') })
  await cdp.click('#reviewRoot [data-rv-cp="preview"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot [data-rv-cp-preview]:not([hidden])')", '二次预览')
  const pv2 = await cdp.eval("(() => { const p = document.querySelector('#reviewRoot [data-rv-cp-preview]'); return { text: p.textContent.replace(/\\s+/g, ' ').trim(), restore: !!p.querySelector('[data-rv-cp=\"restore\"]') } })()")
  ok('恢复后二次预览：无需恢复、不出现确认按钮', !pv2.restore && pv2.text.includes('无需恢复'), pv2)
  await cdp.click('#reviewRoot [data-rv-cp="cancel-preview"]')
  await delay(200)
  await cdp.press('Escape', 'Escape', 27)
  await delay(300)

  console.log('— 使用命名点后再次编辑：外部修改阻止覆盖，不覆盖后续外部内容 —')
  fs.writeFileSync(path.join(proj, 'src/a.js'), 'external-after-checkpoint\n')
  fs.writeFileSync(path.join(proj, 'd.txt'), 'new-external\n')
  await cdp.click('[data-a="checkpoints"][data-v="0"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot .rv-checkpoints') && document.querySelectorAll('#reviewRoot .rv-cp').length === 1", '重开检查点面板')
  await cdp.click('#reviewRoot [data-rv-cp="preview"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot [data-rv-cp-preview]:not([hidden])')", '冲突预览')
  const pvBad = await cdp.eval("(() => { const p = document.querySelector('#reviewRoot [data-rv-cp-preview]'); return { text: p.textContent.replace(/\\s+/g, ' ').trim(), restore: !!p.querySelector('[data-rv-cp=\"restore\"]'), conflict: !!p.querySelector('.rv-pf.conflict') } })()")
  ok('再次编辑后预览：src/a.js 冲突高亮、明确已阻止覆盖（仅一次）、不出现确认按钮', pvBad.conflict && pvBad.text.includes('已阻止覆盖') && pvBad.text.includes('禁止覆盖') && (pvBad.text.match(/已阻止覆盖/g) || []).length === 1 && !pvBad.restore, pvBad)
  await delay(250)
  await shot('B-checkpoint-conflict-blocked-1440.png')
  ok('外部内容未被覆盖：src/a.js 外部内容、c/d 外部文件均保留，tests/a.js 未被外部修改以外内容触碰', read('src/a.js') === 'external-after-checkpoint\n' && read('c.txt') === 'keep-me\n' && read('d.txt') === 'new-external\n' && read('tests/a.js') === v1('test'), { a: read('src/a.js'), c: read('c.txt'), d: read('d.txt') })
  await cdp.click('#reviewRoot [data-rv-cp="cancel-preview"]')
  await delay(200)

  console.log('— 重命名 / 删除（真实动作）—')
  await cdp.eval("window.prompt = () => '第一轮后（改名）'; true")
  await cdp.click('#reviewRoot [data-rv-cp="rename"]')
  await cdp.waitFor("document.querySelector('#reviewRoot .rv-cp b')?.textContent === '第一轮后（改名）'", '重命名生效')
  await cdp.eval("window.confirm = () => true; true")
  await cdp.click('#reviewRoot [data-rv-cp="delete"]')
  await cdp.waitFor("document.querySelectorAll('#reviewRoot .rv-cp').length === 0 && (document.querySelector('#reviewRoot .rv-checkpoints')?.textContent || '').includes('还没有命名检查点')", '删除后列表为空')
  ok('重命名与删除（真实 checkpoint_rename/delete）生效，列表显示空态', true)
  await cdp.press('Escape', 'Escape', 27)
  await delay(200)
  // 1024×680 @120% 深色：窄屏默认行内、可手动并排；弹窗不溢出、按钮可达、关闭清理
  await cdp.eval("localStorage.wyrmAppearance = JSON.stringify({ theme: 'dark', scale: 1.2 }); location.reload(); true")
  await cdp.waitFor(`document.readyState === 'complete' && typeof id !== 'undefined' && id === ${JSON.stringify(sA)} && !!window.ReviewUI && Math.abs((window.wyrmUiScale?.() || 1) - 1.2) < 0.001 && document.querySelectorAll('[data-a="turnreview"]').length >= 2`, '1024/120% 深色会话就绪', 15000)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false })
  await delay(400); await cdp.eval("window.dispatchEvent(new Event('resize')); true"); await delay(300)
  await cdp.click('[data-a="turnreview"][data-v="2"]')
  await cdp.waitFor("!!document.querySelector('#modal #reviewRoot .rv-review')", '1024/120% 审阅打开')
  await delay(300)
  const narrow = await cdp.eval(`(() => { const m = document.querySelector('#modal'); const mr = m.getBoundingClientRect(); const rv = document.querySelector('#reviewRoot .rv-review'); const rr = rv.getBoundingClientRect(); const active = document.querySelector('#reviewRoot .rv-file.active'); const splitBtn = document.querySelector('#reviewRoot [data-rv-mode="split"]'); const hit = (el) => { const b = el.getBoundingClientRect(); const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!top && (top === el || el.contains(top)) }; return { wide: m.classList.contains('review-wide'), inline: !!document.querySelector('#reviewRoot .rv-diff.rv-inline'), modalW: Math.round(mr.width), inWin: mr.left >= -1 && mr.right <= innerWidth + 1, codeW: Math.round(rr.width), scrollable: rv.scrollHeight >= rv.clientHeight, splitHit: !!splitBtn && hit(splitBtn), focusOk: !!active && (document.activeElement === active || rv.contains(document.activeElement)), dark: document.documentElement.dataset.theme === 'dark', cpVisible: !!document.querySelector('#reviewRoot .rv-checkpoints') } })()`)
  ok('1024×680@120% 深色：宽屏布局在窗口内、默认行内、代码主区可用宽（>420px）、并排按钮命中、焦点在审阅区、检查点区可见', narrow.wide && narrow.inline && narrow.inWin && narrow.codeW > 420 && narrow.splitHit && narrow.focusOk && narrow.dark && narrow.cpVisible, narrow)
  await cdp.click('#reviewRoot [data-rv-mode="split"]')
  await cdp.waitFor("!!document.querySelector('#reviewRoot .rv-split2')", '1024/120% 手动并排')
  await delay(250)
  await shot('B-review-split-1024-120pct-dark.png')
  await cdp.press('Escape', 'Escape', 27)
  await delay(250)
  const narrowClosed = await cdp.eval("({ cls: document.querySelector('#modal').classList.contains('review-wide'), modalOpen: !!document.querySelector('#modal')?.open })")
  ok('1024/120% 关闭后 review-wide 已清理', !narrowClosed.cls && !narrowClosed.modalOpen, narrowClosed)
  ok('页面无未捕获异常', cdp.exceptions.length === 0, cdp.exceptions.slice(0, 5))
} catch (error) {
  if (error?.message !== 'skip') { fail++; console.log('  ✗ 异常:', error.stack || error.message) } else { console.log('  - 未找到 Chrome，跳过'); process.exitCode = 0 }
} finally {
  try { cdp?.close() } catch {}
  for (const proc of [chrome, host]) { if (proc && proc.exitCode == null) { proc.kill('SIGTERM'); await Promise.race([once(proc, 'exit'), delay(3000)]); if (proc.exitCode == null) { proc.kill('SIGKILL'); await once(proc, 'exit').catch(() => {}) } } }
  for (const d of [home, chromeHome, proj]) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}
console.log('结果: ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
