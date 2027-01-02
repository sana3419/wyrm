// E 线（侧栏：项目/会话/归档/分支 + 高级创建分支对话框）行为与视觉验收。
// 隔离 HOME/WYRM_HOME/临时 Git 项目/临时 Chrome profile；E 端口 4850–4851；不接触真实数据与网络。
// 运行：node test/sidebar-branch-sweep.mjs   截图目录：WYRM_SWEEP_SHOTS_DIR=<dir>
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { requireBrowserOrSkip, freePorts } from './browser-bin.mjs'

const chromeBin = requireBrowserOrSkip('sidebar-branch-sweep.mjs')
const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-sb-sweep-'))
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-sb-sweep-proj-'))
const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-sb-sweep-chrome-'))
const shotsDir = process.env.WYRM_SWEEP_SHOTS_DIR ? path.resolve(process.env.WYRM_SWEEP_SHOTS_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-sb-sweep-shots-'))
fs.mkdirSync(shotsDir, { recursive: true })
const [port, debugPort] = await freePorts(2)
let server = null
let chrome = null
let cdp = null
let pass = 0
let fail = 0
let serverLog = ''
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 400)) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(fn, timeout = 15000, interval = 50) {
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
async function setAppearance(theme, scale) {
  await cdp.eval(`(() => { const a = JSON.parse(localStorage.wyrmAppearance || '{}'); a.theme = ${JSON.stringify(theme)}; a.scale = ${JSON.stringify(String(scale))}; localStorage.wyrmAppearance = JSON.stringify(a); applyAppearance(); updateUiMetrics(); applyPaneWidths() })()`)
  await sleep(220)
}
async function pressKey(key) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: key === 'Escape' ? 27 : key === 'Enter' ? 13 : 0 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: key === 'Escape' ? 27 : key === 'Enter' ? 13 : 0 })
  await sleep(180)
}
const setSelect = (name, value) => cdp.eval(`(() => { const el = document.querySelector('#modal [name="${name}"]'); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
const submitModal = () => cdp.eval(`(() => { const b = document.querySelector('#modal form button.primary'); if (!b) return false; b.click(); return true })()`)

try {
  console.log('— 准备隔离项目与真实状态 —')
  const git = (...args) => { const r = spawnSync('git', args, { cwd: project, encoding: 'utf8' }); if (r.status !== 0) throw Error('git ' + args[0] + ': ' + r.stderr); return r.stdout }
  git('init', '-q'); git('config', 'user.email', 'e@example.test'); git('config', 'user.name', 'E')
  fs.writeFileSync(path.join(project, 'README.md'), '# sweep\n')
  git('add', '.'); git('commit', '-qm', 'init'); git('branch', 'feature/sidebar-check')

  server = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, env: { ...process.env, HOME: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', WYRM_BACKEND_BUNDLE: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', (chunk) => { serverLog += chunk }); server.stderr.on('data', (chunk) => { serverLog += chunk })
  await waitHttp(`http://127.0.0.1:${port}/state`)

  const LONG_TITLE = ('超长会话标题用于验证侧栏省略、悬停完整名称与键盘焦点：' + '很长的会话名称'.repeat(8)).slice(0, 96)
  const LONG_BRANCH = ('超长分支标题用于验证嵌套行省略与悬停：' + '分支名称'.repeat(8)).slice(0, 90)
  const LONG_SECTION = '长期跟踪的分区名称很长用于验证省略与悬停：' + '分区'.repeat(10)
  const LONG_WORKSPACE = '很长的项目工作区名称用于验证侧栏工作区标题省略与悬停：' + '项目'.repeat(10)

  await api('project', { path: project, environmentId: 'local' })
  const s1 = await api('new', { cwd: project, environmentId: 'local' })
  await api('rename', { id: s1, title: LONG_TITLE })
  await api('prompt', { id: s1, text: '请检查这个项目的主要结构和测试入口，并说明现有测试覆盖情况、潜在缺口以及还需要补充哪些测试用例与文档说明' })
  await sleep(400)
  const s2 = await api('new', { cwd: project, environmentId: 'local' })
  await api('rename', { id: s2, title: '日常会话 · 项目检查' })
  const s3 = await api('new', { cwd: project, environmentId: 'local' })
  await api('rename', { id: s3, title: '今天的工作' })
  const b1 = await api('fork', { id: s1, mode: 'full' })
  await api('rename', { id: b1, title: LONG_BRANCH })
  const b2 = await api('fork', { id: s1, mode: 'full' })
  await api('pin', { id: s1, value: true })
  await api('archive', { id: s2, value: true })
  const sec = await api('section_create', { name: LONG_SECTION })
  await api('move_session', { id: b1, sectionId: sec.id })
  await api('project_rename', { cwd: project, name: LONG_WORKSPACE, environmentId: 'local' })
  // 让 s1 处于运行中（wait 节点），验证侧栏冲突提示与分支弹窗的共享目录冲突提醒。
  await api('flow_save', { workflow: { schema: 'wyrm-flow-v1', id: 'wf-sweep-wait', name: 'wait', nodes: [{ id: 'w', kind: 'wait', params: { ms: 30000 } }], edges: [] } })
  const busyRun = api('flow_run', { id: 'wf-sweep-wait', callerSessionId: s1, params: {} }).catch(() => null)
  await sleep(350)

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
  await waitFor(async () => cdp.eval(`document.readyState === 'complete' && typeof data !== 'undefined' && !!data && data.sessions.length >= 5 && typeof renderSidebar === 'function'`), 20000)
  await cdp.eval(`window.__errs = []; window.addEventListener('error', (e) => __errs.push(String(e.message || e.error))); window.addEventListener('unhandledrejection', (e) => __errs.push(String((e.reason && e.reason.message) || e.reason))); 0`)
  await cdp.eval(`switchTo(${JSON.stringify(s1)})`)
  await sleep(350)

  console.log('— 侧栏：长名省略/悬停完整名/分支嵌套/无横向溢出（浅深 × 1440/1024 × 100%/120%）—')
  for (const [w, h, theme, scale] of [[1440, 900, 'light', 1], [1440, 900, 'dark', 1], [1024, 680, 'light', 1.2], [1024, 680, 'dark', 1.2]]) {
    const tag = `${w}x${h}-${theme}-${Math.round(scale * 100)}`
    await setViewport(w, h)
    await setAppearance(theme, scale)
    const m = await cdp.eval(`(() => {
      const side = document.querySelector('#sidebar .projectList')
      const wsLabel = document.querySelector('#sidebar .workspace-label')
      const sec = document.querySelector('#sidebar .custom-section .sectionLabel > span')
      const row = document.querySelector('#sidebar [data-session-id="${s1}"]')
      const rowTitle = row?.querySelector('.session')
      const rowEllipsis = row?.querySelector('.session .ellipsis')
      const branchRow = document.querySelector('#sidebar .branch-list [data-session-id="${b1}"]')
      const branchTitle = branchRow?.querySelector('.session')
      const branchEllipsis = branchRow?.querySelector('.session .ellipsis')
      const head = document.querySelector('#sidebar [data-session-id="${s1}"] .family-toggle')
      return {
        docOverflow: document.documentElement.scrollWidth - innerWidth,
        sideOverflow: side ? side.scrollWidth - side.clientWidth : -999,
        wsTitle: wsLabel?.title || '', wsEllipsis: !!wsLabel?.querySelector('.ellipsis'),
        secTitle: sec?.title || '', secClass: sec?.className || '', secText: sec?.textContent || '',
        rowTitle: rowTitle?.title || '', rowEllipsis: !!rowEllipsis, rowOverflow: row ? row.scrollWidth - row.clientWidth : -999,
        branchTitle: branchTitle?.title || '', branchEllipsis: !!branchEllipsis, branchInList: !!branchRow,
        headExpanded: head?.getAttribute('aria-expanded'),
        archivedToggle: document.querySelector('#sidebar .archivedToggle')?.textContent || '',
        uiScale: window.wyrmUiScale(),
      }
    })()`)
    ok(`${tag}: 页面/侧栏无横向溢出`, m.docOverflow <= 1 && m.sideOverflow <= 1, JSON.stringify({ doc: m.docOverflow, side: m.sideOverflow }))
    ok(`${tag}: 工作区标题省略且 title 为完整长名`, m.wsEllipsis && m.wsTitle === LONG_WORKSPACE, JSON.stringify({ t: m.wsTitle.slice(0, 20), e: m.wsEllipsis }))
    ok(`${tag}: 自定义分区标题省略且 title 完整`, m.secClass.includes('ellipsis') && m.secTitle === LONG_SECTION && m.secText.includes(LONG_SECTION), JSON.stringify({ c: m.secClass, t: m.secTitle.slice(0, 20) }))
    ok(`${tag}: 长会话标题省略不溢出且 title 完整`, m.rowTitle === LONG_TITLE && m.rowEllipsis && m.rowOverflow <= 1, JSON.stringify({ t: m.rowTitle.length, e: m.rowEllipsis, o: m.rowOverflow }))
    ok(`${tag}: 分支嵌套在分支列表内、长标题 title 完整`, m.branchInList && m.branchEllipsis && m.branchTitle === LONG_BRANCH && m.headExpanded === 'true', JSON.stringify({ in: m.branchInList, e: m.branchEllipsis, t: m.branchTitle.length, exp: m.headExpanded }))
    ok(`${tag}: 归档入口显示数量`, /已归档\s*1/.test(m.archivedToggle), m.archivedToggle)
    ok(`${tag}: 界面缩放与设置一致`, Math.abs(m.uiScale - scale) < 0.001, String(m.uiScale))
    await shot('E-sidebar-' + tag)
  }

  console.log('— 侧栏交互：归档展开/折叠、工作区折叠后焦点保留、会话菜单 Escape 与焦点归还 —')
  await setViewport(1440, 900); await setAppearance('light', 1)
  await cdp.eval(`document.querySelector('#sidebar [data-a="archived"]').click()`)
  await sleep(250)
  const archShown = await cdp.eval(`!!document.querySelector('#sidebar [data-session-id="${s2}"]') && /隐藏归档/.test(document.querySelector('#sidebar .archivedToggle')?.textContent || '')`)
  ok('点击归档入口展开已归档会话（含长归档行）', archShown)
  await shot('E-sidebar-archived-1440-light')
  await cdp.eval(`document.querySelector('#sidebar [data-a="archived"]').click()`)
  await sleep(250)
  ok('再次点击收起已归档会话', await cdp.eval(`!document.querySelector('#sidebar [data-session-id="${s2}"]')`))

  const wsKey = 'local::' + project
  await cdp.eval(`(() => { const b = document.querySelector('#sidebar [data-a="fold"][data-v="${wsKey.replace(/"/g, '\\"')}"]'); b.focus(); b.click() })()`)
  await sleep(250)
  const foldState = await cdp.eval(`(() => { const a = document.activeElement; return { a: a?.dataset?.a || '', v: a?.dataset?.v || '', hidden: !document.querySelector('#sidebar [data-session-id="${s3}"]') } })()`)
  ok('折叠工作区后焦点回到折叠按钮', foldState.a === 'fold' && foldState.v === wsKey, JSON.stringify(foldState))
  ok('折叠后该工作区会话隐藏', foldState.hidden === true)
  await cdp.eval(`document.querySelector('#sidebar [data-a="fold"][data-v="${wsKey.replace(/"/g, '\\"')}"]').click()`)
  await sleep(250)

  await cdp.eval(`document.querySelector('#sidebar [data-a="sessionmenu"][data-v="${s1}"]').click()`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu')`))
  const menu = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.ctx-menu button.menu-item')].map((el) => ({
      label: el.querySelector('.menu-copy > span')?.textContent || '',
      action: el.dataset.a || '', value: el.dataset.v || '', target: el.dataset.target || '', disabled: el.disabled === true,
      ariaDisabled: el.getAttribute('aria-disabled') === 'true', danger: el.classList.contains('danger'),
      detail: el.querySelector('.menu-copy small')?.textContent || '',
      children: el.getAttribute('aria-haspopup') === 'menu',
    }))
    const blocked = rows.filter((r) => ['归档', '清空对话…', '移入回收站', '永久删除…'].includes(r.label))
    return {
      items: rows.filter((r) => r.action).map((r) => r.action), rows, blocked,
      sep: document.querySelectorAll('.ctx-menu .menu-divider').length,
      focus: document.activeElement?.dataset?.a || '',
      archiveCount: rows.filter((r) => r.label === '归档').length, delCount: rows.filter((r) => r.label === '永久删除…').length,
      hasFork: rows.some((r) => r.label === '创建会话分支' && r.children), hasSection: rows.some((r) => r.label === '移动到分区' && r.children),
    }
  })()`)
  const runningActions = menu.rows.filter((r) => r.action && !r.disabled)
  const expectedRunning = ['renamesession', 'pinsession', 'copysessionid', 'exportsession', 'remoteshare']
  const runningNames = runningActions.map((r) => r.action)
  ok('运行中会话菜单：归档/清空/回收站/删除保持可见但禁用并说明原因，删除标 danger 且有分隔线',
    menu.blocked.length === 4 && menu.blocked.every((r) => r.disabled && r.ariaDisabled && r.target === s1 && r.detail === '会话运行中，暂不可操作') &&
    menu.blocked.find((r) => r.label === '永久删除…')?.danger === true && menu.sep >= 2 && menu.focus === 'renamesession' &&
    runningActions.length === expectedRunning.length && new Set(runningNames).size === runningNames.length &&
    expectedRunning.every((a) => runningNames.includes(a)) && runningNames.every((a) => expectedRunning.includes(a)) &&
    runningActions.every((r) => r.value === s1 && !r.disabled) &&
    runningActions.find((r) => r.action === 'remoteshare')?.label === '分享到手机…', JSON.stringify({ blocked: menu.blocked, runningActions, sep: menu.sep, focus: menu.focus }))
  ok('运行中会话菜单：无重复归档/删除入口，分支与分区为子菜单入口，可用项仍可操作',
    menu.archiveCount === 1 && menu.delCount === 1 && menu.hasFork && menu.hasSection &&
    ['renamesession', 'pinsession', 'copysessionid', 'exportsession'].every((a) => menu.items.includes(a)) &&
    !menu.items.some((a) => ['archivesession', 'clearsession', 'trashsession', 'deletesession'].includes(a)), JSON.stringify(menu))
  await pressKey('Escape')
  await waitFor(async () => cdp.eval(`!document.querySelector('.ctx-menu')`), 3000).catch(() => {})
  const menuClosed = await cdp.eval(`({ open: !!document.querySelector('.ctx-menu'), focus: document.activeElement?.dataset?.a || '', v: document.activeElement?.dataset?.v || '' })`)
  ok('Escape 关闭会话菜单并归还焦点到触发按钮', !menuClosed.open && menuClosed.focus === 'sessionmenu' && menuClosed.v === s1, JSON.stringify(menuClosed))

  console.log('— 高级创建分支对话框：入口分层/标签关联/长消息省略/联动/校验/截图 —')
  await cdp.eval(`document.querySelector('#top [data-a="fork"]').click()`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu.branch-picker')`))
  const picker = await cdp.eval(`[...document.querySelectorAll('.ctx-menu.branch-picker [data-a]')].map((el) => el.dataset.a)`)
  ok('顶部创建分支菜单含 空白/继承/高级创建 三层入口', picker.includes('forksession') && picker.includes('advbranch') && picker.filter((a) => a === 'forksession').length === 2, JSON.stringify(picker))
  await cdp.eval(`document.querySelector('.ctx-menu.branch-picker [data-a="advbranch"]').click()`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#modal[open] .branch-advanced')`))
  const dlg = await cdp.eval(`(() => {
    const form = document.querySelector('#modal form')
    const labels = [...form.querySelectorAll('.branch-advanced label[for]')]
    const orphan = labels.filter((l) => !document.getElementById(l.getAttribute('for'))).map((l) => l.getAttribute('for'))
    const opt = form.querySelector('#branch-f-fromMessage option')?.textContent || ''
    const maxes = Object.fromEntries(['title', 'branchName', 'baseRef', 'dirPath'].map((n) => [n, form.querySelector('[name="' + n + '"]')?.getAttribute('maxlength') || '']))
    const conflict = form.querySelector('[data-branch-conflict]')
    const wsSel = form.querySelector('[name="workspace"]')
    return { labelCount: labels.length, orphan, opt, maxes, conflictVisible: conflict ? !conflict.hidden : false,
      sharedLabel: [...wsSel.options].find((o) => o.value === 'shared')?.textContent || '',
      overflow: document.querySelector('#modal').scrollWidth - document.querySelector('#modal').clientWidth }
  })()`)
  ok('对话框字段标签均关联到控件（label[for] → id）', dlg.labelCount >= 8 && dlg.orphan.length === 0, JSON.stringify({ n: dlg.labelCount, o: dlg.orphan }))
  ok('起点消息选项长文本省略（…）', dlg.opt.includes('…') && dlg.opt.length <= 64, JSON.stringify(dlg.opt))
  ok('输入长度上限与后端规则一致', dlg.maxes.title === '100' && dlg.maxes.branchName === '81' && dlg.maxes.baseRef === '200' && dlg.maxes.dirPath === '1024', JSON.stringify(dlg.maxes))
  ok('源会话运行中：共享目录选项与冲突提醒可见', dlg.conflictVisible && /有 Agent 运行中/.test(dlg.sharedLabel), JSON.stringify({ c: dlg.conflictVisible, l: dlg.sharedLabel }))
  ok('对话框无横向溢出', dlg.overflow <= 1, String(dlg.overflow))
  await sleep(700)
  await shot('E-branch-1440-light')

  // 联动：from → worktree/环境禁用；worktree → 代码起点块；ref → 输入框
  await setSelect('context', 'from'); await sleep(120)
  const fromState = await cdp.eval(`(() => { const f = document.querySelector('#modal form'); return { fromVisible: !f.querySelector('[data-branch-when="context:from"]').hidden, wtDisabled: [...f.querySelector('[name=workspace]').options].filter((o) => ['worktree','existing-worktree'].includes(o.value)).every((o) => o.disabled), envDisabled: f.querySelector('[name=environmentId]').disabled, envVal: f.querySelector('[name=environmentId]').value } })()`)
  ok('选择「从指定消息」：起点可见、Worktree 禁用、环境锁定继承', fromState.fromVisible && fromState.wtDisabled && fromState.envDisabled && fromState.envVal === 'inherit', JSON.stringify(fromState))
  await setSelect('context', 'full'); await setSelect('workspace', 'worktree'); await sleep(120)
  await setSelect('base', 'ref'); await sleep(120)
  const gitState = await cdp.eval(`(() => { const f = document.querySelector('#modal form'); return { gitVisible: !f.querySelector('[data-branch-git]').hidden, refVisible: !f.querySelector('[data-branch-when="base:ref"]').hidden } })()`)
  ok('选择独立 Worktree + 指定提交：代码起点与 ref 输入可见', gitState.gitVisible && gitState.refVisible, JSON.stringify(gitState))

  // 校验：非法分支名 / 立即执行缺任务 / 未选模型
  await setSelect('base', 'HEAD'); await sleep(120)
  await cdp.eval(`(() => { const el = document.querySelector('#modal [name="branchName"]'); el.value = 'bad name!'; el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await submitModal(); await sleep(250)
  ok('非法 Git 分支名在创建前被拒绝（不产生分支）', /Git 分支名无效/.test(await cdp.eval(`document.querySelector('#problem')?.textContent || ''`)), await cdp.eval(`document.querySelector('#problem')?.textContent || ''`))
  await cdp.eval(`(() => { const el = document.querySelector('#modal [name="branchName"]'); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); const c = document.querySelector('#modal [name="startNow"]'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await submitModal(); await sleep(250)
  ok('勾选立即执行但未填任务：提示补任务', /请填写要执行的任务/.test(await cdp.eval(`document.querySelector('#problem')?.textContent || ''`)))
  await cdp.eval(`(() => { const el = document.querySelector('#modal [name="task"]'); el.value = '做点事'; el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await submitModal(); await sleep(250)
  ok('当前会话无模型时拒绝立即执行', /当前会话未选择模型，无法立即执行/.test(await cdp.eval(`document.querySelector('#problem')?.textContent || ''`)))
  await cdp.eval(`(() => { const c = document.querySelector('#modal [name="startNow"]'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); const t = document.querySelector('#modal [name="task"]'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`)

  // 深色 / 1024×680 @120% 截图与溢出
  await setViewport(1440, 900); await setAppearance('dark', 1); await sleep(150)
  ok('对话框深色 1440 无横向溢出', (await cdp.eval(`document.querySelector('#modal').scrollWidth - document.querySelector('#modal').clientWidth`)) <= 1)
  await sleep(500)
  await shot('E-branch-1440-dark')
  await setViewport(1024, 680); await setAppearance('dark', 1.2); await sleep(150)
  const small = await cdp.eval(`(() => { const m = document.querySelector('#modal'); const p = document.querySelector('#modal #problem'); const b = document.querySelector('#modal .dialog-body'); return { overflow: m.scrollWidth - m.clientWidth, fits: m.getBoundingClientRect().height <= innerHeight + 1, bodyScroll: b?.scrollHeight > b?.clientHeight, problem: p ? { text: (p.textContent || '').slice(0, 20), client: p.clientHeight, scroll: p.scrollHeight, rect: Math.round(p.getBoundingClientRect().height) } : null } })()`)
  console.log('  [measure]', JSON.stringify(small))
  ok('对话框 1024×680@120% 无横向溢出且不超出视口（内容可滚动）', small.overflow <= 1 && small.fits, JSON.stringify(small))
  await sleep(500)
  await shot('E-branch-1024x680-dark-120')

  // Escape 关闭并归还焦点
  await setViewport(1440, 900); await setAppearance('light', 1)
  await pressKey('Escape')
  await waitFor(async () => cdp.eval(`!document.querySelector('#modal').open`), 3000)
  const afterEsc = await cdp.eval(`({ open: document.querySelector('#modal').open, focus: document.activeElement?.dataset?.a || '' })`)
  ok('Escape 关闭分支对话框', afterEsc.open === false, JSON.stringify(afterEsc))

  // from 模式部分失败：分支已创建但目录设置失败 → 不重复 fork，切到新分支并提示未生效项
  await api('stop', { id: s1 })
  await busyRun
  await waitFor(async () => !(await getState()).busy.includes(s1), 5000)
  await cdp.eval(`document.querySelector('#sidebar [data-a="sessionmenu"][data-v="${s1}"]').click()`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu')`))
  const idleMenu = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.ctx-menu button.menu-item')].map((el) => ({
      label: el.querySelector('.menu-copy > span')?.textContent || '', action: el.dataset.a || '',
      disabled: el.disabled === true, danger: el.classList.contains('danger'), value: el.dataset.v || '', target: el.dataset.target || '',
    }))
    return { rows, actions: rows.filter((r) => r.action).map((r) => r.action), sep: document.querySelectorAll('.ctx-menu .menu-divider').length,
      focus: document.activeElement?.dataset?.a || '', archiveCount: rows.filter((r) => r.label === '归档').length, delCount: rows.filter((r) => r.label === '永久删除…').length }
  })()`)
  const idleDanger = idleMenu.rows.filter((r) => ['archivesession', 'clearsession', 'trashsession', 'deletesession'].includes(r.action))
  ok('停止后会话菜单归档/清空/回收站/删除恢复可用、目标正确、无重复且焦点可用',
    idleDanger.length === 4 && idleDanger.every((r) => !r.disabled && r.value === s1 && r.target === s1) && idleDanger.find((r) => r.action === 'deletesession')?.danger === true &&
    idleMenu.archiveCount === 1 && idleMenu.delCount === 1 && idleMenu.sep >= 2 && idleMenu.focus === 'renamesession', JSON.stringify(idleMenu))
  await pressKey('Escape')
  await waitFor(async () => cdp.eval(`!document.querySelector('.ctx-menu')`), 3000).catch(() => {})
  const idleClosed = await cdp.eval(`({ open: !!document.querySelector('.ctx-menu'), focus: document.activeElement?.dataset?.a || '', v: document.activeElement?.dataset?.v || '' })`)
  ok('停止后 Escape 归还焦点到会话菜单按钮', !idleClosed.open && idleClosed.focus === 'sessionmenu' && idleClosed.v === s1, JSON.stringify(idleClosed))
  const before = await getState()
  const beforeBranches = before.sessions.filter((x) => x.parent === s1).length
  await cdp.eval(`document.querySelector('#top [data-a="fork"]').click()`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('.ctx-menu.branch-picker')`))
  await cdp.eval(`document.querySelector('.ctx-menu.branch-picker [data-a="advbranch"]').click()`)
  await waitFor(async () => cdp.eval(`!!document.querySelector('#modal[open] .branch-advanced')`))
  await setSelect('context', 'from')
  await setSelect('workspace', 'directory')
  await sleep(120)
  await cdp.eval(`(() => { const el = document.querySelector('#modal [name="dirPath"]'); el.value = '/nonexistent/wyrm-sweep-dir-${Date.now()}'; el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await submitModal()
  await waitFor(async () => cdp.eval(`!document.querySelector('#modal').open`), 5000)
  await sleep(500)
  const after = await getState()
  const newBranches = after.sessions.filter((x) => x.parent === s1)
  const toast = await cdp.eval(`(() => { const t = document.querySelector('#toast'); return { text: t?.textContent || '', visible: t ? t.style.display !== 'none' : false } })()`)
  ok('部分失败后只创建 1 个分支（不重复 fork）', newBranches.length === beforeBranches + 1, `${beforeBranches} -> ${newBranches.length}`)
  ok('提示分支已创建但工作目录设置未生效', /分支已创建，但以下设置未生效/.test(toast.text) && /工作目录/.test(toast.text) && toast.visible, JSON.stringify(toast))
  ok('已切换到新建分支', await cdp.eval(`id === ${JSON.stringify(newBranches.map((x) => x.id).find((x) => !before.sessions.some((y) => y.id === x)) || '')}`), await cdp.eval(`String(id)`))

  ok('流程：全部断言执行完毕', true)
} catch (error) {
  fail++
  console.log('  ✗ 套件异常', error.stack || error.message)
  try { console.log('  page errors:', JSON.stringify(await cdp.eval(`window.__errs || []`))) } catch {}
} finally {
  cdp?.close()
  try { chrome?.kill('SIGKILL') } catch {}
  try { server?.kill('SIGTERM') } catch {}
  await sleep(300)
  try { server?.kill('SIGKILL') } catch {}
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
  fs.rmSync(chromeProfile, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
console.log('截图目录: ' + shotsDir)
process.exit(fail ? 1 : 0)
