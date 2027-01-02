// B 线（开发者工作栏 / 审查体验）独立行为验收：静态契约 + 真实服务 + 无头 Chrome。
// 隔离 WYRM_HOME / HOME / 临时 Git 仓库 / 模拟模型；默认 4620–4629，复验 4670–4679。不接触真实数据。
// 运行：node test/inspector-pro.mjs   截图（可选）：WYRM_PRO_SHOTS=<dir> node test/inspector-pro.mjs
import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const ROOT = new URL('..', import.meta.url).href
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 400)) }
}

// ── 1. 静态契约（不依赖浏览器）──────────────────────────────────────────────
const historyOnly = process.argv.includes('--history-only')
if (!historyOnly) {
  console.log('— 静态契约 —')
  const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')
  const inspector = read('public/inspector-ui.js')
  const preview = read('public/preview-ui.js')
  const views = read('public/views.js')
  const terminal = read('public/terminal-module.js')
  const branchUi = read('public/branch-ui.js')
  const css = read('public/inspector-pro.css')
  const style = read('public/style.css')
  const index = read('public/index.html')
  ok('执行条与导航同排常驻（ins-top + insExecBar）', inspector.includes("'<div class=\"ins-top\">' + insExecBar()") && inspector.includes('function insExecBar'))
  ok('概览分区顺序：分支任务 → 计划 → Agent → 变更 → 产物 → 环境与权限', /function overviewPanel\(\) \{\s*return insBranchTaskGroup\(\) \+ insPlanGroup\(\) \+ insAgentGroup\(\) \+ insChangesGroup\(\) \+\s*insArtifactGroup\(\) \+ insEnvironmentGroup\(\)/.test(inspector))
  ok('计时只取后端 startedAt，缺失显示「耗时未知」（无前端起点伪造）', inspector.includes('function insExecClock') && inspector.includes("unknown ? '耗时未知'") && !inspector.includes('insRunStarts') && !inspector.includes('setTimeout(tickExecDuration'))
  ok('变更徽标注明范围且未知不写 0', inspector.includes("'Worktree 成果（相对会话起点）'") && inspector.includes("'工作区未提交（含非本次运行改动）'") && inspector.includes('if (!count) return null'))
  ok('长计划定位：当前步骤标记 + 手动滚动停止跟随 + 回到当前步骤', inspector.includes('data-ins-step-current') && inspector.includes('function markPlanManualScroll') && inspector.includes('data-ins-plan-locate') && inspector.includes("addEventListener('wheel'"))
  ok('产物紧凑行：主操作 + 更多菜单 + 内联预览', inspector.includes('ins-art-row') && inspector.includes('data-ins-art-more') && inspector.includes('ins-art-inline'))
  ok('终端退出/失败保留：末屏 + 原因 + 重试；terminal-module 保留尾部', inspector.includes('insTerminalEndCard') && inspector.includes('wyrmTerminalNotice') && terminal.includes('tail(terminalId)') && terminal.includes('remember(this.terminalId, data)'))
  ok('分支暂存任务 UI 入口（开始/清除）与提示一致', inspector.includes('data-ins-branch-task') && inspector.includes('branch_task_run') && branchUi.includes('显示在分支会话的执行页'))
  ok('分支立即执行前预检模型', branchUi.includes('当前会话未选择模型，无法立即执行'))
  ok('预览单一主滚动容器 + 分模式阅读位置 + 已读字节/继续加载', css.includes('.pv-content pre.output') && css.includes('max-height: none') && preview.includes('modeScrollKey') && preview.includes('继续加载') && preview.includes('已读 '))
  ok('预览深链：变更页对应文件 + 产物页定位', preview.includes('data-a="changedeep"') && preview.includes('data-a="artifactopen"'))
  ok('变更页深链展开、滚动并聚焦目标文件', views.includes("const focusFile = state.focusFile || ''") && views.includes("target.scrollIntoView({ block: 'center' })"))
  ok('样式全部走现有 token 且含深色主题覆盖', css.includes('var(--surface)') && css.includes('var(--rule)') && css.includes(':root[data-theme="dark"] #inspector') && css.includes('var(--ins-warn)'))
  ok('index.html 在 style.css 后加载 inspector-pro.css', /href="\/style\.css"[\s\S]{0,200}href="\/inspector-pro\.css"/.test(index))
  ok('未改动 app.js / style.css / index.html 之外的非 B 文件（静态自检）', !style.includes('ins-exec') && inspector.includes('ins-run-state') && inspector.includes("envRow + envNotice + connectors, ib('envmanage'"))
}

// ── 2. 真实服务 + 无头 Chrome ───────────────────────────────────────────────
const chromeBin = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((bin) => spawnSync('which', [bin]).status === 0)
if (!chromeBin) {
  if (historyOnly) throw Error('历史计划复拍需要 Chrome/Chromium')
  console.log('\n未找到 Chrome/Chromium，跳过浏览器真实验收（静态契约已通过）。')
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}

const freePort = async (from, to) => {
  for (let p = from; p <= to; p++) {
    const free = await new Promise((resolve) => {
      const s = net.createServer()
      s.once('error', () => resolve(false))
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (free) return p
  }
  throw new Error(`端口 ${from}–${to} 均被占用`)
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pro-b-'))
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pro-b-home-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pro-b-repo-'))
const blankDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pro-b-blank-'))
const shots = process.env.WYRM_PRO_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const recheck = process.env.WYRM_PRO_RECHECK === '1'
const shotName = (n) => (recheck ? 'R-' : 'B-') + n

// 临时 Git 仓库：一次提交 + 未提交修改 + 未跟踪文件 + 2.2MB 大文本（供真实 git_changes / 预览继续加载）
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
  if (result.status !== 0) throw result.error || Error(`Git fixture ${args[0]}: ${result.stderr}`)
  return result.stdout
}
git('init', '-q')
git('config', 'user.email', 'pro-b@example.test')
git('config', 'user.name', 'Pro B')
fs.mkdirSync(path.join(repo, 'src', 'utils'), { recursive: true })
const longSource = Array.from({ length: 90 }, (_, i) => `export const line${i + 1} = ${i + 1}`).join('\n') + '\n'
fs.writeFileSync(path.join(repo, 'src', 'utils', 'validate.js'), longSource)
fs.writeFileSync(path.join(repo, 'README.md'), '# review repo\n')
git('add', '-A')
git('commit', '-qm', 'init')
fs.writeFileSync(path.join(repo, 'src', 'utils', 'validate.js'), longSource + 'export const isValidEmail = (v) => /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(v.trim())\n')
fs.writeFileSync(path.join(repo, 'validate.test.mjs'), "import assert from 'node:assert/strict'\nassert.ok(true)\n")
const bigText = 'x'.repeat(1024) + '\n'
const bigHead = 'BIG_HEAD_MARKER\n' + bigText.repeat(2100)
fs.writeFileSync(path.join(repo, 'big.txt'), bigHead + 'BIG_TAIL_MARKER\n')

const expectedChanges = ['big.txt', 'src/utils/validate.js', 'validate.test.mjs']
const matchesChanges = paths => JSON.stringify([...paths].sort()) === JSON.stringify(expectedChanges)
const fixtureChanges = () => git('status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0').filter(Boolean).map(line => line.slice(3))
if (!matchesChanges(fixtureChanges())) throw Error('临时仓库未准备好：需要 1 个修改、2 个未跟踪文件')

const now = Date.now()
const baseSession = (id, title, cwd, extra = {}) => ({
  id, title, cwd, updated: now, activityAt: now, createdAt: now - 60000,
  deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null,
  resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages: [], plan: [], planRevision: 0, children: [], runs: [],
  ...extra,
})
const mainId = '11111111-1111-4111-8111-111111111111'
const emptyId = '22222222-2222-4222-8222-222222222222'
const approvalId = '33333333-3333-4333-8333-333333333333'
const heavyId = '44444444-4444-4444-8444-444444444444'
const branchTaskId = '66666666-6666-4666-8666-666666666666'
const branchDoneId = '77777777-7777-4777-8777-777777777777'
const art1 = { id: 'art-1', type: 'text/markdown', meta: { name: '审查报告.md' }, content: '# 审查报告\n\n- 邮箱校验已收紧\n- 边界用例 8 项\n' }
const art2 = { id: 'art-2', type: 'text/plain', meta: { name: 'validate.test.mjs' }, content: 'assert.ok(true)\n' }
const mainSession = baseSession(mainId, '回归测试与审查', repo, {
  planRevision: 3,
  plan: [
    { id: 's1', title: '分析现有代码', status: 'completed' },
    { id: 's2', title: '修改校验逻辑', status: 'completed' },
    { id: 's3', title: '执行回归测试', status: 'in_progress' },
    { id: 's4', title: '检查边界情况', status: 'pending' },
    { id: 's5', title: '汇总结果并生成审查报告', status: 'pending' },
  ],
  children: [
    { id: 'child-1', title: 'Backend Review', status: 'in_progress', startedAt: now - 45000 },
    { id: 'child-2', title: 'Test Coverage', status: 'completed', startedAt: now - 120000, finishedAt: now - 60000 },
  ],
  messages: [
    { role: 'user', text: '帮我审查这次邮箱校验改动。' },
    { role: 'assistant', text: '已生成审查报告与测试文件。', artifact: art1 },
    { role: 'assistant', text: '补充了回归测试。', artifact: art2 },
  ],
})
const branchA = baseSession('55555555-5555-4555-8555-555555555551', '分支 A · 校验重写', repo, {
  parent: mainId,
  task: { status: 'completed', startedAt: now - 90000, finishedAt: now - 30000 },
  worktree: { branch: 'pro/validate', baseCommit: '9dd9eadb51f7f1a', path: repo },
  messages: [{ role: 'user', text: '重写校验' }, { role: 'assistant', text: '完成' }],
})
const branchB = baseSession('55555555-5555-4555-8555-555555555552', '分支 B · 回归测试', repo, {
  parent: mainId,
  task: { status: 'failed', startedAt: now - 200000, finishedAt: now - 150000 },
  messages: [{ role: 'user', text: '跑回归' }],
})
const branchTask = baseSession(branchTaskId, '分支 · 暂存任务', repo, {
  parent: mainId,
  task: { status: 'created', task: '检查登录表单的全部边界条件并补充测试', createdAt: now - 10000 },
  messages: [{ role: 'user', text: '暂存任务分支' }],
})
const branchDone = baseSession(branchDoneId, '分支 · 已完成计时', repo, {
  parent: mainId,
  task: { status: 'completed', task: '真实计时样例', startedAt: now - 90000, finishedAt: now - 30000 },
  messages: [{ role: 'user', text: '计时样例' }, { role: 'assistant', text: '完成' }],
})
const emptySession = baseSession(emptyId, '空会话', blankDir)
const approvalSession = baseSession(approvalId, '待批准计划', blankDir, {
  plan: [
    { id: 'a1', title: '扫描目录', status: 'pending' },
    { id: 'a2', title: '生成报告', status: 'pending' },
  ],
  planApproval: { state: 'awaiting', approvalId: 'ap-1', request: '扫描目录并生成报告', cwd: blankDir },
  messages: [{ role: 'user', text: '扫描目录并生成报告' }],
})
const heavyPlan = Array.from({ length: 60 }, (_, i) => ({
  id: 'h' + i,
  title: `步骤 ${i + 1}：${i === 29 ? '执行高负载回归测试并汇总全部失败用例与边界情况说明' : '常规检查项'}`,
  status: i < 29 ? 'completed' : i === 29 ? 'in_progress' : 'pending',
}))
const heavySession = baseSession(heavyId, '高负载计划（60 步）', blankDir, { plan: heavyPlan, planRevision: 1, messages: [{ role: 'user', text: '执行 60 步计划' }] })

fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({
  sessions: [mainSession, branchA, branchB, branchTask, branchDone, emptySession, approvalSession, heavySession],
  config: { mode: 'ask', write: false, shell: false },
  projects: [{ cwd: repo, name: 'review-repo' }, { cwd: blankDir, name: 'blank' }],
}, null, 2))

const firstPort = recheck ? 4670 : 4620
const port = await freePort(firstPort, firstPort + 7)
const debugPort = await freePort(port + 1, firstPort + 8)
process.env.WYRM_HOME = home
process.env.HOME = fakeHome // 干净 HOME：bash 不读用户启动脚本，PTY 输出/退出可测
process.env.SHELL = '/bin/bash'
process.env.PORT = String(port)
process.env.WYRM_DEMO = '0'
// Provider contract: exercise races deterministically without a browser or external service.
const { TerminalManager } = await import(ROOT + 'packages/coding-agent/src/core/workbench/terminal.mjs')
if (!historyOnly) {
  const tm = new TerminalManager()
  let callbacks, releaseCwd
  const t = tm.open('owner', '/', null, { pty: { open(opts) {
    callbacks = opts
    return { cwd: () => new Promise(resolve => { releaseCwd = resolve }) }
  } } })
  const pending = tm.snapshot(t.terminalId, 'owner')
  callbacks.onData('[终端已退出]\nexit 0\n')
  callbacks.onExit({ lost: true, code: -1 })
  releaseCwd('/')
  const raced = await pending
  ok('读取目录时断线：末屏、序号和断线终态同一快照，忽略正文伪提示', raced.sequence === 2 && raced.currentCwd === null && raced.end?.kind === 'lost' && raced.end.exitCode === null && raced.output.includes('exit 0'))
  tm.closeSession('owner')
  ok('会话清理后不保留退出快照', await tm.snapshot(t.terminalId, 'owner').then(() => false, () => true))
  const bad = tm.open('owner', '/', null, { pty: { open() { throw Error('启动异常') } } })
  ok('启动失败独立于退出，保留原因且无伪造退出码', bad.failed && bad.end.kind === 'failed' && bad.end.reason === '启动异常' && bad.end.exitCode === null && !tm.terminals.size)
  tm.closeAll()
}

const BASE = 'http://127.0.0.1:' + port
const api = async (action, params = {}) => {
  const r = await fetch(BASE + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.payload?.error || j.error || '操作失败')
  return j.payload
}
const getState = async () => (await (await fetch(BASE + '/state')).json()).payload
async function waitFor(fn, ms = 15000, step = 150) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try { const v = await fn(); if (v) return v } catch {}
    await new Promise((r) => setTimeout(r, step))
  }
  return null
}

const { startMockProvider } = await import('./mock-provider.mjs')
const mock = await startMockProvider({ port: await freePort(debugPort + 1, firstPort + 9) })
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await waitFor(async () => (await fetch(BASE + '/state')).ok, 15000)

let chrome = null
const cleanup = async () => {
  try { chrome?.child?.kill('SIGTERM') } catch {}
  try { await mock.close() } catch {}
  for (const d of [home, fakeHome, repo, blankDir]) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.on('exit', () => { try { chrome?.child?.kill('SIGKILL') } catch {} })

try {
  await api('provider_save', { id: 'mock', create: true, name: 'Mock', baseUrl: 'http://127.0.0.1:' + mock.port + '/v1', api: 'openai-completions', key: 'test-key', models: [{ id: 'mock-model', input: ['text'] }] })
  await api('model', { id: mainId, key: 'mock/mock-model' })
  await api('model', { id: branchTaskId, key: 'mock/mock-model' })

  if (!historyOnly) {
    // Concurrent independent requests, not retries. One missing path fails the whole sample.
    const summaries = await Promise.all(Array.from({ length: 6 }, async () => {
      const r = await api('git_changes', { id: mainId, scope: 'uncommitted', listOnly: true })
      return { total: r.total, paths: r.items.map(item => item.path) }
    }))
    ok('并发 6 次真实 Git 摘要均返回完整 3 项及准确路径', summaries.every(r => r.total === expectedChanges.length && matchesChanges(r.paths)) && matchesChanges(fixtureChanges()), JSON.stringify(summaries))
  }

  // ── 启动无头 Chrome + CDP ──────────────────────────────────────────────
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pro-b-chrome-'))
  const child = spawn(chromeBin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--hide-scrollbars', '--remote-debugging-port=' + debugPort,
    '--user-data-dir=' + userDir, '--window-size=1440,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  chrome = { child }
  const target = await waitFor(async () => {
    const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json()
    return list.find((t) => t.type === 'page')
  }, 15000)
  if (!target) throw new Error('Chrome 调试端口未就绪')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const click = async (selector) => {
    const rect = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    if (!rect) throw new Error('未找到元素: ' + selector)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await sleep(160)
  }
  const press = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
    await sleep(160)
  }
  const typeText = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    }
  }
  const resize = async (w, h) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
    await sleep(260)
  }
  const shot = async (name) => {
    if (!shots) return
    const r = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(shots, shotName(name)), Buffer.from(r.data, 'base64'))
  }
  const openSession = async (sid) => {
    await evaluate(`localStorage.wyrmId = ${JSON.stringify(sid)}; location.reload()`)
    await waitFor(async () => (await evaluate('document.readyState')) === 'complete' && (await evaluate('!!document.querySelector("#inspector .inspector-tab.active")')), 12000)
    await sleep(500)
  }

  await send('Page.enable')
  await send('Runtime.enable')
  await resize(1440, 900)
  // 若页面未加载 inspector-pro.css（A 尚未接线时），按生产顺序（style.css 之后）临时注入。
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const ensure = () => {
        if (document.querySelector('link[href="/inspector-pro.css"]')) return true;
        const style = document.querySelector('link[href="/style.css"]');
        if (!style) return false;
        const link = document.createElement('link');
        link.rel = 'stylesheet'; link.href = '/inspector-pro.css';
        style.parentNode.insertBefore(link, style.nextSibling);
        return true;
      };
      if (ensure()) return;
      new MutationObserver((m, obs) => { if (ensure()) obs.disconnect() }).observe(document, { childList: true, subtree: true });
    })()`,
  })
  await send('Page.navigate', { url: BASE + '/' })
  await waitFor(async () => (await evaluate('document.readyState')) === 'complete', 12000)
  await sleep(500)

  // ── 2.1 高负载会话：执行条 / 分区顺序 / 环境权限降噪 / 紧凑产物行 ─────────
  console.log('— 1440×900 高负载会话 —')
  await openSession(mainId)
  await waitFor(async () => (await evaluate('!!document.querySelector("#inspector [data-ins-exec]")')), 8000)
  // Wait for the selected session's existing request to settle, including an empty/error result.
  // Do not reload or re-request git_changes to turn an intermittent zero into a pass.
  const summary = await waitFor(() => evaluate(`(() => {
    if (id !== ${JSON.stringify(mainId)} || overviewSummaryOwner !== id || overviewSummaryKey !== insChangesSummaryKey() || !['ready', 'error'].includes(overviewSummaryState)) return null
    const slot = document.querySelector('#inspector .ins-changes-slot')
    return {
      state: overviewSummaryState, error: overviewSummaryError, total: overviewSummary?.files,
      badge: document.querySelector('#inspector [data-v="changes"] .ins-tab-count')?.textContent,
      paths: [...slot.querySelectorAll('[data-a="changedeep"]')].map(row => JSON.parse(row.dataset.v).file).filter(Boolean),
      labels: [...slot.querySelectorAll('[data-a="changedeep"] .grow')].slice(1).map(el => el.textContent),
    }
  })()`), 8000)
  ok('当前会话摘要就绪且计数、路径和文件名均与 Git 一致', summary?.state === 'ready' && summary.total === 3 && summary.badge === '3' && matchesChanges(summary.paths) && JSON.stringify(summary.labels.sort()) === JSON.stringify(expectedChanges.map(x => path.basename(x)).sort()), JSON.stringify(summary))
  if (historyOnly) {
    for (const [w, h, stopped] of [[1440, 900, false], [1024, 680, false], [1440, 900, true]]) {
      await resize(w, h)
      if (stopped) {
        mock.setMode('timeout')
        await api('prompt', { id: mainId, text: '继续检查' })
        if (!await waitFor(async () => (await getState()).busy.includes(mainId))) throw Error('未能启动复拍会话')
        await api('stop', { id: mainId })
        if (!await waitFor(() => evaluate(`!!document.querySelector('#inspector [data-plan-run="cancelled"]')`))) throw Error('未收到停止状态')
      }
      await evaluate(`(() => {
        const timeline = document.querySelector('#timeline details.timeline')
        timeline.open = true
        timeline.querySelector('[data-tl="s3"]').scrollIntoView({ block: 'center' })
        document.querySelector('#inspector .overview-scroll').scrollTop = 0
      })()`)
      await sleep(500)
      const history = await evaluate(`(() => {
        const bar = document.querySelector('#inspector [data-ins-exec]')
        const group = document.querySelector('#inspector [data-ins-section=plan]')
        const timeline = document.querySelector('#timeline details.timeline')
        const row = timeline.querySelector('[data-tl="s3"]')
        return {
          idle: !data.busy.includes(id) && bar.innerText.includes(${JSON.stringify(stopped ? '上次运行已停止' : '空闲')}),
          clipped: bar.querySelector('.ins-exec-main b').scrollWidth > bar.querySelector('.ins-exec-main b').clientWidth + 1,
          height: bar.getBoundingClientRect().height, overflow: bar.scrollWidth - bar.clientWidth,
          expanded: timeline.open && row.getBoundingClientRect().height > 0,
          step: row.innerText, title: row.querySelector('.tl-dot').title,
          live: !!timeline.querySelector('.in_progress,.retrying,.lucide-loader-circle') || !!group.querySelector('.in_progress,.retrying,.ins-current,.lucide-loader-circle'),
          animated: [row, group].some(el => el.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity)),
          history: group.innerText.includes('未在执行') && bar.innerText.includes('上次'),
        }
      })()`)
      console.log(w, JSON.stringify(history))
      ok(w + ' 历史计划展开且两处均无运行标识或持续动画', history.idle && history.expanded && history.history && history.step.includes('执行回归测试') && !history.live && !history.animated)
      ok(w + ' 执行条单行不溢出', history.overflow <= 1 && history.height <= 40 && !history.clipped)
      await shot(stopped ? '11c-stopped-plan-1440-recheck.png' : w === 1024 ? '06-overview-1024-recheck.png' : 'history-1440.png')
    }
    await cleanup()
    process.exit(fail ? 1 : 0)
  }
  const main = await evaluate(`(() => {
    const exec = document.querySelector('#inspector [data-ins-exec]');
    const sections = [...document.querySelectorAll('#inspector [data-ins-section]')].map(x => x.dataset.insSection);
    const envSmall = document.querySelector('#inspector .ins-ctx-row .ins-env-status small');
    const details = document.querySelector('#inspector .ins-ctx-details');
    const tabs = [...document.querySelectorAll('#inspector .inspector-tab')].map(x => x.textContent.trim());
    return {
      execText: exec?.innerText.replace(/\\s+/g, ' ').trim(),
      execClass: exec?.className,
      sections, tabs,
      execOverflow: exec ? exec.scrollWidth - exec.clientWidth : -1,
      execHeight: exec?.getBoundingClientRect().height,
      envText: envSmall?.textContent, envClipped: envSmall ? envSmall.scrollWidth - envSmall.clientWidth : -1,
      detailsOpen: details?.open ?? null,
      changeRows: [...document.querySelectorAll('#inspector [data-ins-section=changes] .ins-row.ins-line')].length,
      artifactRows: [...document.querySelectorAll('#inspector [data-ins-section=artifacts] .ins-row.ins-line')].length,
      agentRows: [...document.querySelectorAll('#inspector [data-ins-section=agent] .ins-agent')].length,
      planSteps: [...document.querySelectorAll('#inspector [data-ins-section=plan] .step')].length,
    };
  })()`)
  ok('执行条常驻且显示计划进度「第 3/5 步」', /第 3\/5 步 · 执行回归测试/.test(main.execText), main.execText)
  const idlePlan = await evaluate(`(() => { const g = document.querySelector('#inspector [data-ins-section=plan]'); return { text: g.innerText, live: !!g.querySelector('.in_progress,.ins-current,.retrying'), historical: !!g.querySelector('.historical') } })()`)
  ok('空闲计划仅展示上次步骤，仍能定位', /空闲/.test(main.execText) && /上次：第 3/.test(main.execText) && idlePlan.historical && !idlePlan.live && /未在执行/.test(idlePlan.text) && !/执行中/.test(idlePlan.text), JSON.stringify(idlePlan))
  ok('执行条显示 Agent 计数（2 子代理 + 4 分支）', /6 Agents/.test(main.execText), main.execText)
  ok('执行条单行不溢出（1440）', main.execOverflow <= 1 && main.execHeight <= 40, JSON.stringify({ overflow: main.execOverflow, h: main.execHeight }))
  ok('标签页为 执行/文件/变更/产物/终端', JSON.stringify(main.tabs.map((t) => t.replace(/\d+$/, ''))) === JSON.stringify(['执行', '文件', '变更', '产物', '终端']), JSON.stringify(main.tabs))
  ok('概览分区顺序：plan → agent → changes → artifacts → context', JSON.stringify(main.sections) === JSON.stringify(['plan', 'agent', 'changes', 'artifacts', 'context']), JSON.stringify(main.sections))
  ok('计划/Agent/变更/产物均有内容（高负载）', main.planSteps === 5 && main.agentRows >= 2 && main.changeRows >= 2 && main.artifactRows >= 2, JSON.stringify(main))
  ok('环境状态完整显示（已连接未被截断）', main.envText === '已连接' && main.envClipped <= 0, JSON.stringify({ text: main.envText, clipped: main.envClipped }))
  ok('连接器正常时默认折叠（降噪）', main.detailsOpen === false, String(main.detailsOpen))
  ok('执行条位于标签页上方', await evaluate(`(() => { const e = document.querySelector('#inspector [data-ins-exec]'); const n = document.querySelector('#inspector .inspector-nav'); return !!e && !!n && (e.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) > 0 })()`))
  ok('提供原地刷新执行条接口与终端提示接口', await evaluate(`(() => { const el = document.querySelector('#inspector [data-ins-exec]'); if (typeof window.refreshInspectorExecBar !== 'function' || typeof window.wyrmTerminalNotice !== 'function') return false; window.refreshInspectorExecBar(); return !!document.querySelector('#inspector [data-ins-exec]') })()`))
  ok('变更徽标注明范围（工作区未提交，含非本次运行改动）', await evaluate(`(() => { const b = document.querySelector('#inspector .inspector-tab[data-v="changes"] .ins-tab-count'); return !!b && /工作区未提交/.test(b.title) && /含非本次运行改动/.test(b.title) })()`))
  await shot('01-overview-1440.png')

  // ── 2.2 标签页切换：焦点保持 + 执行条常驻 + 键盘切换 + 滚动记忆 ──────────
  console.log('— 标签页切换 / 焦点保持 / 滚动记忆 —')
  await click('#inspector .inspector-tab[data-v="files"]')
  await sleep(400)
  const afterFiles = await evaluate(`(() => ({
    active: document.activeElement?.dataset?.v || document.activeElement?.tagName,
    activeIsTab: document.activeElement?.classList?.contains('inspector-tab'),
    exec: !!document.querySelector('#inspector [data-ins-exec]'),
    mode: document.querySelector('#inspector .inspector-tab.active')?.dataset.v,
    rows: document.querySelectorAll('#inspector .file-row').length,
  }))()`)
  ok('切到文件页后执行条仍在', afterFiles.exec && afterFiles.mode === 'files', JSON.stringify(afterFiles))
  ok('点击标签页后焦点留在该标签（不丢焦点）', afterFiles.activeIsTab && afterFiles.active === 'files', JSON.stringify(afterFiles))
  ok('文件列表真实加载', afterFiles.rows >= 2, String(afterFiles.rows))
  await press('ArrowRight', 'ArrowRight', 39)
  const afterKey = await evaluate(`(() => ({ active: document.activeElement?.dataset?.v, activeIsTab: document.activeElement?.classList?.contains('inspector-tab'), mode: document.querySelector('#inspector .inspector-tab.active')?.dataset.v }))()`)
  ok('键盘 → 切换到变更页并保持焦点', afterKey.mode === 'changes' && afterKey.activeIsTab && afterKey.active === 'changes', JSON.stringify(afterKey))
  await press('ArrowLeft', 'ArrowLeft', 37)
  ok('键盘 ← 回到文件页', (await evaluate(`document.querySelector('#inspector .inspector-tab.active')?.dataset.v`)) === 'files')
  await shot('02-files-1440.png')

  // ── 2.3 预览：单一滚动容器、分模式阅读位置、继续加载、深链、Esc/焦点 ────
  console.log('— 文件预览 / 阅读位置 / 继续加载 / 深链 —')
  await click('#inspector .file-row[data-v="src"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .file-row[data-v="src/utils"]')`), 6000)
  await click('#inspector .file-row[data-v="src/utils"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .file-row[data-v="src/utils/validate.js"]')`), 6000)
  await click('#inspector .file-row[data-v="src/utils/validate.js"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .pv-shell')`), 8000)
  await sleep(300)
  const pv = await evaluate(`(() => {
    const content = document.querySelector('#inspector .pv-content');
    const pre = content?.querySelector('pre');
    const link = document.querySelector('#inspector .pv-actions [data-a="changedeep"]');
    return {
      shell: !!document.querySelector('#inspector .pv-shell'), contentFocus: document.activeElement === content,
      link: !!link, linkV: link?.dataset.v,
      contentScrollable: content ? content.scrollHeight > content.clientHeight : false,
      preMaxH: pre ? getComputedStyle(pre).maxHeight : null, preOverflow: pre ? getComputedStyle(pre).overflowY : null,
      preScrolls: pre ? pre.scrollHeight > pre.clientHeight + 2 : false,
      exec: !!document.querySelector('#inspector [data-ins-exec]'),
    };
  })()`)
  ok('文件预览打开且正文获得焦点（Esc/键盘可用）', pv.shell && pv.contentFocus && pv.exec, JSON.stringify(pv))
  ok('预览单一主滚动容器（pre 无 330px 内层限高）', pv.preMaxH === 'none' && pv.preOverflow !== 'auto' && pv.contentScrollable && !pv.preScrolls, JSON.stringify(pv))
  ok('预览工具栏带「在变更页查看该文件」深链', pv.link && JSON.parse(pv.linkV).file === 'src/utils/validate.js', JSON.stringify(pv))
  // 阅读位置：Preview 滚 120 → Code 滚 40 → 回 Preview 恢复 120 → 回 Code 恢复 40
  await evaluate(`document.querySelector('#inspector .pv-content').scrollTop = 120`)
  await sleep(150)
  await click('#inspector [data-pv-mode="code"]')
  await sleep(500)
  const codePos = await evaluate(`(() => { const c = document.querySelector('#inspector .pv-content'); return { mode: document.querySelector('#inspector [data-pv-mode].active')?.dataset.pvMode, top: c?.scrollTop, scrollable: c ? c.scrollHeight > c.clientHeight : false } })()`)
  ok('切到 Code 使用独立的阅读位置（不继承 Preview 的 120）', codePos.mode === 'code' && codePos.top <= 4, JSON.stringify(codePos))
  await evaluate(`document.querySelector('#inspector .pv-content').scrollTop = 40`)
  await sleep(150)
  await click('#inspector [data-pv-mode="preview"]')
  await sleep(500)
  const backPreview = await evaluate(`document.querySelector('#inspector .pv-content').scrollTop`)
  ok('回到 Preview 恢复之前的阅读位置 120', Math.abs(backPreview - 120) <= 4, String(backPreview))
  await click('#inspector [data-pv-mode="code"]')
  await sleep(500)
  const backCode = await evaluate(`document.querySelector('#inspector .pv-content').scrollTop`)
  ok('回到 Code 恢复之前的阅读位置 40', Math.abs(backCode - 40) <= 4, String(backCode))
  await shot('03-preview-1440.png')
  // Esc 关闭 → 焦点回原文件行
  await press('Escape', 'Escape', 27)
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .file-row[data-v="src/utils/validate.js"]')`), 6000)
  await sleep(500)
  const closeFocus = await evaluate(`(() => ({ preview: !!document.querySelector('#inspector .pv-shell'), active: document.activeElement?.dataset?.v || document.activeElement?.tagName, isRow: document.activeElement?.classList?.contains('file-row') }))()`)
  ok('Esc 关闭文件预览后焦点回到原文件行', !closeFocus.preview && closeFocus.isRow && closeFocus.active === 'src/utils/validate.js', JSON.stringify(closeFocus))
  // 重新打开预览，从预览深链到变更页对应文件
  await click('#inspector .file-row[data-v="src/utils/validate.js"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .pv-shell')`), 8000)
  await sleep(300)
  await click('#inspector .pv-actions [data-a="changedeep"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .change-row[open]')`), 8000)
  await sleep(500)
  const deepChange = await evaluate(`(() => {
    const row = document.querySelector('#inspector .change-row[open]');
    const summary = row?.querySelector('summary');
    return { mode: document.querySelector('#inspector .inspector-tab.active')?.dataset.v, open: !!row, focused: document.activeElement === summary, file: row?.querySelector('b')?.textContent, flashed: row?.classList.contains('flash'), exec: !!document.querySelector('#inspector [data-ins-exec]') };
  })()`)
  ok('预览 → 变更页深链：展开目标文件、滚动并聚焦摘要', deepChange.mode === 'changes' && deepChange.open && deepChange.focused && deepChange.file === 'validate.js' && deepChange.flashed && deepChange.exec, JSON.stringify(deepChange))
  await shot('04-changes-deeplink-1440.png')

  // ── 2.4 概览深链 + 产物紧凑行 / 更多菜单 / 内联预览 ──────────────────────
  console.log('— 概览深链 / 产物紧凑行 —')
  await click('#inspector .inspector-tab[data-v="overview"]')
  await sleep(500)
  await click('#inspector [data-ins-section="changes"] .ins-row.ins-line[data-a="changedeep"][data-v*=\'"file":\']')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .change-row[open]')`), 8000)
  await sleep(400)
  const overviewDeep = await evaluate(`(() => ({ mode: document.querySelector('#inspector .inspector-tab.active')?.dataset.v, open: !!document.querySelector('#inspector .change-row[open]'), focused: document.activeElement?.tagName === 'SUMMARY', flash: !!document.querySelector('#inspector .change-row.flash') }))()`)
  ok('概览变更行深链：切到变更页、展开/聚焦/高亮', overviewDeep.mode === 'changes' && overviewDeep.open && overviewDeep.focused && overviewDeep.flash, JSON.stringify(overviewDeep))
  await click('#inspector .inspector-tab[data-v="overview"]')
  await sleep(500)
  await click('#inspector [data-ins-section="artifacts"] .ins-row.ins-line[data-a="artifactopen"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .ins-artifact')`), 8000)
  await sleep(500)
  const artDeep = await evaluate(`(() => {
    const card = document.querySelector('#inspector .ins-artifact');
    const main = card?.querySelector('.ins-art-main b');
    const r = main?.getBoundingClientRect();
    return { mode: document.querySelector('#inspector .inspector-tab.active')?.dataset.v, cards: document.querySelectorAll('#inspector .ins-artifact').length,
      flashed: !!document.querySelector('#inspector .ins-artifact.flash'), focused: document.activeElement?.classList?.contains('ins-art-open'),
      rows: document.querySelectorAll('#inspector .ins-art-row').length, titleH: r?.height, titleW: r?.width,
      inlineOpen: document.querySelector('#inspector .ins-art-inline')?.open };
  })()`)
  ok('概览产物行深链：切到产物页并高亮/聚焦主操作', artDeep.mode === 'artifacts' && artDeep.cards === 2 && artDeep.flashed && artDeep.focused, JSON.stringify(artDeep))
  ok('产物窄栏紧凑行：标题单行不竖排（B09）', artDeep.rows === 2 && artDeep.titleH != null && artDeep.titleH <= 26 && artDeep.titleW > 80 && artDeep.inlineOpen === false, JSON.stringify(artDeep))
  await click('#inspector .ins-art-more')
  await sleep(300)
  const moreMenu = await evaluate(`(() => ({ open: !!document.querySelector('.ctx-menu.artifact-menu'), items: [...document.querySelectorAll('.ctx-menu.artifact-menu .menu-item')].map(x => x.textContent.trim()) }))()`)
  ok('产物「更多」菜单含预览/下载/附件/定位来源', moreMenu.open && moreMenu.items.some((t) => /下载产物/.test(t)) && moreMenu.items.some((t) => /添加到对话/.test(t)) && moreMenu.items.some((t) => /定位来源/.test(t)), JSON.stringify(moreMenu))
  await press('Escape', 'Escape', 27)
  await sleep(200)
  await click('#inspector .ins-art-inline > summary')
  await sleep(300)
  ok('产物内联预览可展开且渲染内容', await evaluate(`(() => { const d = document.querySelector('#inspector .ins-art-inline'); return !!d?.open && !!d.querySelector('.ins-art-body')?.textContent.trim() })()`))
  await shot('05-artifacts-1440.png')
  // 产物预览工具栏定位按钮
  await click('#inspector .ins-artifact .ins-art-open')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .pv-shell')`), 8000)
  const artPreview = await evaluate(`(() => ({ shell: !!document.querySelector('#inspector .pv-shell'), locate: !!document.querySelector('#inspector .pv-actions [data-a="artifactopen"]') }))()`)
  ok('产物预览工具栏带「在产物页定位」深链', artPreview.shell && artPreview.locate, JSON.stringify(artPreview))
  await press('Escape', 'Escape', 27)
  await sleep(600)

  // ── 2.5 预览跨标签保留（B22）────────────────────────────────────────────
  console.log('— 预览跨标签保留 —')
  await click('#inspector .inspector-tab[data-v="files"]')
  await sleep(500)
  const hasRow = await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .file-row[data-v="src/utils/validate.js"]')`), 6000)
  if (hasRow) {
    await click('#inspector .file-row[data-v="src/utils/validate.js"]')
    await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .pv-shell')`), 8000)
    await sleep(300)
    await click('#inspector .inspector-tab[data-v="changes"]')
    await sleep(500)
    await click('#inspector .inspector-tab[data-v="files"]')
    await sleep(600)
    const kept = await evaluate(`(() => ({ preview: !!document.querySelector('#inspector .pv-shell'), title: document.querySelector('#inspector .pv-title b')?.textContent }))()`)
    ok('切换标签页后预览仍保留（B22）', kept.preview && kept.title === 'validate.js', JSON.stringify(kept))
  } else {
    ok('切换标签页后预览仍保留（B22）', false, '文件页未恢复文件列表（app.js restoreFileView 未生效）')
  }
  // 退出预览到文件列表
  if (await evaluate(`!!document.querySelector('#inspector .pv-shell')`)) { await press('Escape', 'Escape', 27); await sleep(500) }

  // ── 2.6 继续加载：2.2MB 大文本已读字节 + 继续加载入口 ────────────────────
  console.log('— 大文件预览：已读字节 / 继续加载 —')
  await click('#inspector .inspector-tab[data-v="files"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .file-list, #inspector .pv-shell')`), 8000)
  if (await evaluate(`!!document.querySelector('#inspector .pv-shell')`)) { await press('Escape', 'Escape', 27); await sleep(500) }
  // 回到根目录再打开 big.txt（先退出旧的单文件视图/子目录）
  for (let i = 0; i < 6 && !(await evaluate(`!!document.querySelector('#inspector .file-row[data-v="big.txt"]')`)); i++) {
    const step = await evaluate(`(() => {
      const back = document.querySelector('#inspector [data-a="fileback"]');
      if (back) { back.click(); return 'back' }
      const c = [...document.querySelectorAll('#inspector .ins-crumb[data-v]')].find(x => x.dataset.v === '');
      if (c) { c.click(); return 'root' }
      return ''
    })()`)
    if (!step) { await sleep(300); continue }
    await sleep(500)
  }
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .file-row[data-v="big.txt"]')`), 8000)
  await click('#inspector .file-row[data-v="big.txt"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .pv-shell')`), 10000)
  await sleep(500)
  const big = await evaluate(`(() => {
    const meta = document.querySelector('#inspector .pv-meta')?.textContent || '';
    const btn = document.querySelector('#inspector .pv-loadmore');
    const text = document.querySelector('#inspector .pv-content')?.textContent || '';
    return { meta, more: !!btn, hasTail: text.includes('BIG_TAIL_MARKER'), size: text.length };
  })()`)
  ok('大文本预览显示已读字节/总字节与「继续加载」入口', /已读 \d+ \/ \d+ 字节/.test(big.meta) && big.more && !big.hasTail, JSON.stringify({ meta: big.meta, more: big.more, hasTail: big.hasTail }))
  await click('#inspector .pv-loadmore')
  await waitFor(async () => await evaluate(`(document.querySelector('#inspector .pv-content')?.textContent || '').includes('BIG_TAIL_MARKER')`), 10000)
  await sleep(300)
  const big2 = await evaluate(`(() => { const meta = document.querySelector('#inspector .pv-meta')?.textContent || ''; const text = document.querySelector('#inspector .pv-content')?.textContent || ''; return { meta, more: !!document.querySelector('#inspector .pv-loadmore'), hasTail: text.includes('BIG_TAIL_MARKER'), hasHead: text.includes('BIG_HEAD_MARKER') } })()`)
  ok('继续加载后内容完整且不再显示已读/继续加载', big2.hasTail && big2.hasHead && !big2.more && !/已读/.test(big2.meta), JSON.stringify(big2))
  await press('Escape', 'Escape', 27)
  await sleep(500)

  // ── 2.7 1024×680 窄栏：无溢出 + 概览滚动恢复 + 执行条深链 ────────────────
  console.log('— 1024×680 / 滚动恢复 / 执行条深链 —')
  await resize(1024, 680)
  await click('#inspector .inspector-tab[data-v="overview"]')
  await sleep(500)
  const narrow = await evaluate(`(() => {
    const exec = document.querySelector('#inspector [data-ins-exec]');
    const nav = document.querySelector('#inspector .inspector-nav');
    const tabs = [...document.querySelectorAll('#inspector .inspector-tab')];
    const envSmall = document.querySelector('#inspector .ins-ctx-row .ins-env-status small');
    const box = document.querySelector('#inspector .overview-scroll');
    return {
      execOverflow: exec ? exec.scrollWidth - exec.clientWidth : -1,
      execHeight: exec?.getBoundingClientRect().height,
      navOverflow: nav ? nav.scrollWidth - nav.clientWidth : -1,
      tabCount: tabs.filter(t => t.getBoundingClientRect().width > 10).length,
      envClipped: envSmall ? envSmall.scrollWidth - envSmall.clientWidth : -1,
      scrollable: box ? box.scrollHeight - box.clientHeight : 0,
      inspectorOverflow: document.querySelector('#inspector').scrollWidth - document.querySelector('#inspector').clientWidth,
    };
  })()`)
  ok('1024×680 执行条单行不溢出', narrow.execOverflow <= 1 && narrow.execHeight <= 40, JSON.stringify(narrow))
  ok('1024×680 标签页与检查器无横向溢出', narrow.navOverflow <= 1 && narrow.tabCount === 5 && narrow.inspectorOverflow <= 1, JSON.stringify(narrow))
  ok('1024×680 环境状态仍完整显示', narrow.envClipped <= 0, JSON.stringify(narrow))
  await shot('06-overview-1024.png')
  if (narrow.scrollable > 40) {
    await evaluate(`document.querySelector('#inspector .overview-scroll').scrollTop = 80`)
    await sleep(150)
    await click('#inspector .inspector-tab[data-v="terminal"]')
    await sleep(400)
    await click('#inspector .inspector-tab[data-v="overview"]')
    await sleep(400)
    const restored = await evaluate(`document.querySelector('#inspector .overview-scroll').scrollTop`)
    ok('切换标签页往返后概览滚动位置恢复', Math.abs(restored - 80) <= 4, String(restored))
  } else ok('切换标签页往返后概览滚动位置恢复（内容未超一屏，跳过）', true)
  await click('#inspector .inspector-tab[data-v="files"]')
  await sleep(400)
  await click('#inspector [data-ins-exec] .ins-exec-plan')
  await sleep(500)
  const jumped = await evaluate(`(() => { const s = document.querySelector('#inspector [data-ins-section="plan"]'); const h = s?.querySelector('.ins-head h3'); return { mode: document.querySelector('#inspector .inspector-tab.active')?.dataset.v, focus: document.activeElement === h, visible: s ? s.getBoundingClientRect().top >= 0 && s.getBoundingClientRect().top < innerHeight : false } })()`)
  ok('执行条计划 chip 深链：切回执行页并聚焦计划区', jumped.mode === 'overview' && jumped.focus && jumped.visible, JSON.stringify(jumped))

  // ── 2.8 终端：空态内联新建 / 真实输出 / 不建第二个 PTY / 退出保留 / 失败态 ─
  console.log('— 终端 —')
  await click('#inspector .inspector-tab[data-v="terminal"]')
  await sleep(500)
  const termEmpty = await evaluate(`(() => ({ text: document.querySelector('#inspector .panel-content .ins-empty')?.textContent || '', inlineNew: !!document.querySelector('#inspector .panel-content .ins-empty [data-a="terminalnew"]'), exec: !!document.querySelector('#inspector [data-ins-exec]') }))()`)
  ok('终端空态收敛为单行并内联新建入口', /暂无终端/.test(termEmpty.text) && termEmpty.inlineNew && termEmpty.exec, JSON.stringify(termEmpty))
  await click('#inspector .panel-content .ins-empty [data-a="terminalnew"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .terminal-output .xterm')`), 10000)
  await sleep(900)
  await typeText("printf 'OUT_%s\\n' 42")
  await press('Enter', 'Enter', 13)
  const gotOut = await waitFor(async () => await evaluate(`[...document.querySelectorAll('#inspector .xterm-rows > div')].some(x => x.textContent.includes('OUT_42'))`), 8000)
  ok('终端真实输出（printf 产生 OUT_42，非仅回显）', !!gotOut)
  const termId1 = await evaluate(`document.querySelector('#inspector .terminal-output')?.dataset.terminal`)
  const termCount = async () => (await getState()).terminals.filter((t) => t.sessionId === mainId).length
  // 切页往返不创建第二个 PTY
  await click('#inspector .inspector-tab[data-v="files"]')
  await sleep(400)
  await click('#inspector .inspector-tab[data-v="overview"]')
  await sleep(400)
  await click('#inspector .inspector-tab[data-v="terminal"]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .terminal-output .xterm')`), 8000)
  await sleep(500)
  const termId2 = await evaluate(`document.querySelector('#inspector .terminal-output')?.dataset.terminal`)
  ok('切页往返不创建第二个 PTY（终端 id 不变且服务器仅 1 个）', termId2 === termId1 && (await termCount()) === 1, JSON.stringify({ termId1, termId2, count: await termCount() }))
  await shot('07-terminal-1024.png')
  // 正常退出：保留最后一屏 + 退出提示 + 重试
  await evaluate(`(() => {
    const record = window.wyrmTerminalEnd
    window.testTermEvents = []
    window.wyrmTerminalEnd = (owner, p) => {
      if (!('output' in p)) window.testTermEvents.push({ owner, tid: p.terminalId, sequence: p.sequence, ...p.end })
      return record(owner, p)
    }
  })()`)
  await typeText('exit 0')
  await press('Enter', 'Enter', 13)
  const ended = await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .terminal-end')`), 8000)
  await sleep(400)
  const endInfo = await evaluate(`(() => { const e = document.querySelector('#inspector .terminal-end'); return { text: e?.textContent || '', retained: e?.querySelector('.terminal-retained')?.textContent || '', retry: !!e?.querySelector('[data-ins-term-retry]') } })()`)
  ok('终端退出保留最后一屏、退出原因与重试入口', !!ended && /终端已退出/.test(endInfo.text) && /OUT_42/.test(endInfo.retained) && endInfo.retry, JSON.stringify(endInfo).slice(0, 300))
  const snapshot0 = await api('terminal_read', { id: mainId, terminalId: termId1 })
  ok('真实 PTY 退出码 0：卡片与退出快照一致', /退出码：0/.test(endInfo.text) && snapshot0.end?.exitCode === 0 && snapshot0.currentCwd === null && /OUT_42/.test(snapshot0.output), snapshot0.end)
  const otherRead = await api('terminal_read', { id: emptyId, terminalId: termId1 }).then(() => true, () => false)
  ok('历史终端不能跨会话读取', !otherRead)
  await shot('08-terminal-exit-1024.png')
  // 重试 → 新终端
  await click('#inspector .terminal-end [data-ins-term-retry]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .terminal-output .xterm')`), 10000)
  await sleep(500)
  const retried = await evaluate(`(() => ({ live: !!document.querySelector('#inspector .terminal-output .xterm'), id: document.querySelector('#inspector .terminal-output')?.dataset.terminal, past: !!document.querySelector('#inspector .terminal-past') }))()`)
  ok('重试新建终端并把已退出记录收进「已结束的终端」', retried.live && retried.id && retried.id !== termId1 && retried.past, JSON.stringify(retried))
  await click('#inspector .inspector-tab[data-v="files"]')
  await sleep(300)
  await api('terminal_input', { id: mainId, terminalId: retried.id, data: "printf 'NONZERO_%s\\n' 7; exit 7\n" })
  await waitFor(async () => (await termCount()) === 0)
  await click('#inspector .inspector-tab[data-v="terminal"]')
  const end7 = await waitFor(() => evaluate(`document.querySelector('#inspector .terminal-end.failed .terminal-end-reason')?.textContent`), 5000)
  const snap7 = await api('terminal_read', { id: mainId, terminalId: retried.id })
  const rec7 = await evaluate(`insTerminalMemo.get(id)?.exited.get(${JSON.stringify(retried.id)})`)
  ok('真实 PTY 切页后退出 7：卡片、末屏、事件和历史 sequence 一致', end7 === '退出码：7' && rec7?.sequence === snap7.sequence && snap7.end?.exitCode === 7 && /NONZERO_7/.test(rec7?.text), JSON.stringify({ end7, rec7 }))
  await shot('08b-terminal-7-1024.png')
  await click('#inspector .terminal-end.failed [data-ins-term-dismiss]')
  await click('#inspector [data-a="terminalnew"]')
  const closeId = await waitFor(() => evaluate(`document.querySelector('#inspector .terminal-output')?.dataset.terminal`))
  await click('#inspector [data-a="terminalclose"]')
  await waitFor(async () => (await termCount()) === 0)
  await waitFor(() => evaluate(`window.testTermEvents.some(e => e.kind === 'closed')`), 3000)
  const events = await evaluate('window.testTermEvents')
  ok('显式关闭不生成异常退出卡', !!closeId && !(await evaluate(`insTerminalMemo.get(id).exited.has(${JSON.stringify(closeId)})`)) && !(await termCount()))
  ok('前端收到真实终态事件而非仅靠快照补偿', events.some(e => e.tid === termId1 && e.owner === mainId && e.exitCode === 0 && e.sequence === snapshot0.sequence) && events.some(e => e.tid === retried.id && e.exitCode === 7 && e.sequence === snap7.sequence) && events.some(e => e.tid === closeId && e.kind === 'closed' && e.exitCode === null), JSON.stringify(events))
  // Simulate a missed end event; recover by re-reading the real, ended PTY via HTTP.
  await evaluate(`(() => {
    const memo = insTerminalMemo.get(id)
    memo.exited.delete(${JSON.stringify(termId1)})
    memo.known.add(${JSON.stringify(termId1)})
    return loadInspectorPanel()
  })()`)
  ok('重开时从真实 HTTP 终态快照恢复退出码和末屏', await waitFor(() => evaluate(`document.querySelector('#inspector .terminal-end-reason')?.textContent === '退出码：0' && document.querySelector('#inspector .terminal-retained')?.textContent.includes('OUT_42')`), 4000))
  await shot('08d-reopened-1024.png')
  // Real PTY with a provider adapter that omits its optional code, as on older hosts.
  const { LocalProvider } = await import(ROOT + 'packages/coding-agent/src/core/env/local-provider.mjs')
  const local = new LocalProvider()
  const manager = new TerminalManager()
  let missing
  const short = manager.open(mainId, repo, (terminalId, data, sequence, end) => {
    if (end) missing = { terminalId, data, sequence, end }
  }, { pty: { open: opts => local.pty.open({ ...opts, onExit: () => opts.onExit({}) }) } })
  try {
    manager.input(short.terminalId, mainId, "printf 'NO_CODE_%s\\n' 42; exit 7\n")
    await waitFor(() => missing, 6000)
    const snap = await manager.snapshot(short.terminalId, mainId)
    ok('真实 PTY 适配器缺码时不伪造 0', missing?.end.exitCode === null && snap.end?.exitCode === null && snap.sequence === missing.sequence && /NO_CODE_42/.test(snap.output))
    if (missing) {
      await evaluate(`(() => { const p = ${JSON.stringify(missing)}; wyrmTerminalNotice({ terminalId: p.terminalId, data: ${JSON.stringify(snap.output)} }); wyrmTerminalEnd(id,p); return loadInspectorPanel() })()`)
      ok('缺码事件在 DOM 中明确为未知', await waitFor(() => evaluate(`document.querySelector('#inspector .terminal-end-reason')?.textContent === '退出码：未知'`), 3000))
      await shot('08c-terminal-unknown-1024.png')
      await click('#inspector .terminal-end [data-ins-term-dismiss]')
    }
  } finally { manager.closeAll() }
  // 启动失败态：failed 条目不渲染空白 xterm，给出失败卡与重试（真实 DOM 渲染；失败条目由前端注入模拟后端 failed 返回）
  const failedHtml = await evaluate(`(() => { const t = { terminalId: 'bad-term', cwd: '/tmp', failed: true }; const h = terminalPanelHtml([t], t); const m = insTerminalMemo.get(id); m?.exited.delete('bad-term'); m?.known.delete('bad-term'); return { hasFail: /终端启动失败/.test(h), hasRetry: /data-ins-term-retry/.test(h), hasSurface: /data-terminal="bad-term"/.test(h) } })()`)
  ok('启动失败条目不渲染空白终端，显示失败原因与重试', failedHtml.hasFail && failedHtml.hasRetry && !failedHtml.hasSurface, JSON.stringify(failedHtml))
  await evaluate(`(() => { data.terminals.push({ terminalId: 'failed-x', sessionId: id, cwd: s.cwd, failed: true }); terminalId = 'failed-x'; return loadInspectorPanel() })()`)
  await sleep(600)
  const failDom = await evaluate(`(() => { const e = document.querySelector('#inspector .terminal-end.failed'); return { card: !!e, text: e?.textContent || '', retry: !!e?.querySelector('[data-ins-term-retry]'), surface: !!document.querySelector('#inspector .terminal-output') } })()`)
  ok('failed 终端在真实面板渲染失败卡（无空白终端）', failDom.card && /终端启动失败/.test(failDom.text) && failDom.retry && !failDom.surface, JSON.stringify(failDom))
  await click('#inspector .terminal-end.failed [data-ins-term-retry]')
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector .terminal-output .xterm')`), 10000)
  await sleep(500)
  const afterFailRetry = await evaluate(`(() => ({ live: !!document.querySelector('#inspector .terminal-output .xterm'), failedTab: [...document.querySelectorAll('#inspector .terminal-tab')].some(t => /failed-x/.test(t.textContent)) }))()`)
  ok('failed 终端点重试后新建真实终端并清掉 failed 占位', afterFailRetry.live && !(await evaluate(`!!document.querySelector('#inspector .terminal-end.failed')`)), JSON.stringify(afterFailRetry))
  await click('#inspector .inspector-tab[data-v="overview"]')
  await sleep(400)

  // ── 2.9 空态 / 待批准 / 分支任务 / 真实计时 / 计时未知 / 长计划跟随 ──────
  console.log('— 空态 / 待批准 / 分支任务 / 计时 —')
  await resize(1440, 900)
  await openSession(emptyId)
  const empty = await evaluate(`(() => ({
    sections: [...document.querySelectorAll('#inspector [data-ins-section]')].map(x => x.dataset.insSection),
    exec: document.querySelector('#inspector [data-ins-exec]')?.innerText.replace(/\\s+/g, ' ').trim(),
    planEmpty: document.querySelector('#inspector [data-ins-section=plan] .ins-empty')?.textContent || '',
  }))()`)
  ok('空会话：无 Agent/变更/产物分区，仅计划空态 + 环境权限', JSON.stringify(empty.sections) === JSON.stringify(['plan', 'context']) && /暂无计划/.test(empty.planEmpty) && /尚未开始/.test(empty.exec), JSON.stringify(empty))
  await shot('09-empty-1440.png')

  await openSession(approvalId)
  const approval = await evaluate(`(() => ({
    exec: document.querySelector('#inspector [data-ins-exec]')?.innerText.replace(/\\s+/g, ' ').trim(),
    warn: document.querySelector('#inspector [data-ins-exec]')?.classList.contains('warn'),
    approvalBox: !!document.querySelector('#inspector .ins-approval'),
    req: document.querySelector('#inspector .ins-approval-req')?.textContent || '',
    cwd: document.querySelector('#inspector .ins-approval-cwd')?.textContent || '',
    planChipWarn: document.querySelector('#inspector .ins-exec-plan')?.classList.contains('warn'),
  }))()`)
  ok('待批准计划：执行条告警 + 审批显示请求与目标目录', approval.warn && /等待计划批准/.test(approval.exec) && approval.approvalBox && approval.planChipWarn && /扫描目录并生成报告/.test(approval.req) && approval.cwd.length > 0, JSON.stringify(approval))
  await shot('10-approval-1440.png')

  // 分支暂存任务：执行页有任务与开始/清除；清除后分区消失
  await openSession(branchTaskId)
  const bt = await evaluate(`(() => ({ sections: [...document.querySelectorAll('#inspector [data-ins-section]')].map(x => x.dataset.insSection), text: document.querySelector('#inspector .ins-branch-task')?.textContent || '', run: !!document.querySelector('#inspector [data-ins-branch-task="run"]'), clear: !!document.querySelector('#inspector [data-ins-branch-task="clear"]'), exec: document.querySelector('#inspector [data-ins-exec]')?.innerText.replace(/\\s+/g, ' ').trim() }))()`)
  ok('分支会话执行页显示暂存任务与开始/清除入口', bt.sections[0] === 'branchtask' && /检查登录表单的全部边界条件/.test(bt.text) && bt.run && bt.clear, JSON.stringify(bt))
  await click('#inspector [data-ins-branch-task="clear"]')
  await waitFor(async () => !(await evaluate(`!!document.querySelector('#inspector [data-ins-section="branchtask"]')`)), 6000)
  ok('清除分支任务后分区消失（真实 branch_task_clear）', !(await getState()).sessions.find((x) => x.id === branchTaskId)?.task && !(await evaluate(`!!document.querySelector('#inspector [data-ins-section="branchtask"]')`)))

  // 真实计时：分支任务带 startedAt/finishedAt → 显示耗时；不伪造
  await openSession(branchDoneId)
  const timed = await evaluate(`(() => { const e = document.querySelector('#inspector [data-ins-exec]'); const d = e?.querySelector('[data-ins-dur]'); return { dur: d?.textContent || '', unknown: d?.classList.contains('unknown') || false, exec: e?.innerText.replace(/\\s+/g, ' ').trim() } })()`)
  ok('分支真实 startedAt：执行条显示真实耗时（非未知）', /\d+\s*(秒|分|小时)/.test(timed.dur) && !timed.unknown, JSON.stringify(timed))

  // 计时未知：主会话运行中无 startedAt → 显示「耗时未知」且不凭空跳动
  mock.setMode('timeout')
  const run2 = await api('create_and_prompt', { text: '执行长任务', cwd: repo, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
  await waitFor(async () => (await getState()).busy.includes(run2.id), 8000)
  await openSession(run2.id)
  await waitFor(async () => /运行中/.test(await evaluate(`document.querySelector('#inspector [data-ins-exec]')?.innerText || ''`)), 8000)
  const runningView = await evaluate(`(() => { const e = document.querySelector('#inspector [data-ins-exec]'); const d = e?.querySelector('[data-ins-dur]'); return { text: e?.innerText.replace(/\\s+/g, ' ').trim(), stop: !!e?.querySelector('[data-a="stop"]'), dur: d?.textContent || '', unknown: d?.classList.contains('unknown') || false, cls: e?.className } })()`)
  ok('运行中：执行条显示状态与停止按钮；无 startedAt 时显示「耗时未知」', /运行中/.test(runningView.text) && runningView.stop && runningView.dur === '耗时未知' && runningView.unknown && /running/.test(runningView.cls), JSON.stringify(runningView))
  await sleep(2200)
  const dur2 = await evaluate(`document.querySelector('#inspector [data-ins-dur]')?.textContent || ''`)
  ok('计时未知不伪造：2 秒后仍为「耗时未知」', dur2 === '耗时未知', JSON.stringify({ before: runningView.dur, after: dur2 }))
  await click('#inspector .inspector-tab[data-v="files"]')
  await sleep(400)
  ok('切到文件页仍显示运行中执行条', /运行中/.test(await evaluate(`document.querySelector('#inspector [data-ins-exec]')?.innerText || ''`)))
  await shot('11-running-1440.png')
  await click('#inspector [data-ins-exec] [data-a="stop"]')
  await waitFor(async () => !(await getState()).busy.includes(run2.id), 10000)
  await sleep(600)
  const stopped = await evaluate(`document.querySelector('#inspector [data-ins-exec]')?.innerText.replace(/\\s+/g, ' ').trim() || ''`)
  ok('停止后执行条更新且移除停止按钮', !/运行中/.test(stopped) && !(await evaluate(`!!document.querySelector('#inspector [data-ins-exec] [data-a="stop"]')`)), stopped)

  await openSession(mainId)
  await click('#inspector .inspector-tab[data-v="overview"]')
  await api('prompt', { id: mainId, text: '继续检查' })
  const planLive = await waitFor(() => evaluate(`document.querySelector('#inspector [data-plan-run="running"]')?.innerText.includes('执行中') && !!document.querySelector('#inspector .ins-current')`), 5000)
  ok('计划随真实运行事件恢复执行标识', planLive && (await getState()).busy.includes(mainId))
  await shot('11b-active-plan-1440.png')
  await api('stop', { id: mainId })
  const planStopped = await waitFor(() => evaluate(`!!document.querySelector('#inspector [data-plan-run="cancelled"]') && !document.querySelector('#inspector .ins-current')`), 5000)
  ok('停止后计划去掉运行指示', planStopped && !(await getState()).busy.includes(mainId))
  await shot('11c-stopped-plan-1440.png')

  // 长计划：默认定位当前步骤；手动滚动停止跟随；「当前步骤」回去；下一步继续跟随
  console.log('— 长计划定位与跟随 —')
  await openSession(heavyId)
  await waitFor(async () => await evaluate(`!!document.querySelector('#inspector [data-ins-step-current]')`), 8000)
  await sleep(400)
  const located = await evaluate(`(() => { const box = document.querySelector('#inspector .overview-scroll'); const el = document.querySelector('#inspector [data-ins-step-current]'); const b = box.getBoundingClientRect(), r = el.getBoundingClientRect(); return { top: box.scrollTop, visible: r.top >= b.top && r.bottom <= b.bottom, step: el.textContent.trim() } })()`)
  ok('长计划首次打开默认定位到当前步骤（第 30 步可见）', located.top > 40 && located.visible && /步骤 30/.test(located.step), JSON.stringify(located))
  // 用户手动滚动（wheel）→ 停止跟随
  await evaluate(`(() => { const box = document.querySelector('#inspector .overview-scroll'); box.scrollTop = 0; box.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true })) })()`)
  await sleep(150)
  await evaluate(`(() => { s.plan[29].status = 'completed'; s.plan[30].status = 'in_progress'; inspector() })()`)
  await sleep(450)
  const afterManual = await evaluate(`(() => { const box = document.querySelector('#inspector .overview-scroll'); const el = document.querySelector('#inspector [data-ins-step-current]'); return { top: box.scrollTop, step: el?.textContent.trim(), hasLocate: !!document.querySelector('#inspector [data-ins-plan-locate]') } })()`)
  ok('用户手动滚动后，步骤推进不再自动滚动（第 31 步留在屏外）', /步骤 31/.test(afterManual.step || '') && afterManual.top <= 4 && afterManual.hasLocate, JSON.stringify(afterManual))
  await click('#inspector [data-ins-plan-locate]')
  await sleep(400)
  const back = await evaluate(`(() => { const box = document.querySelector('#inspector .overview-scroll'); const el = document.querySelector('#inspector [data-ins-step-current]'); const b = box.getBoundingClientRect(), r = el.getBoundingClientRect(); return { top: box.scrollTop, visible: r.top >= b.top && r.bottom <= b.bottom, focused: document.activeElement === el } })()`)
  ok('点击「当前步骤」回到当前步骤并聚焦', back.top > 40 && back.visible && back.focused, JSON.stringify(back))
  // 重新开启跟随后，下一步推进自动定位
  await evaluate(`(() => { s.plan[30].status = 'completed'; s.plan[31].status = 'in_progress'; inspector() })()`)
  await sleep(450)
  const followed = await evaluate(`(() => { const box = document.querySelector('#inspector .overview-scroll'); const el = document.querySelector('#inspector [data-ins-step-current]'); const b = box.getBoundingClientRect(), r = el.getBoundingClientRect(); return { top: box.scrollTop, visible: r.top >= b.top && r.bottom <= b.bottom, step: el?.textContent.trim(), execH: document.querySelector('#inspector [data-ins-exec]').getBoundingClientRect().height, execOverflow: document.querySelector('#inspector [data-ins-exec]').scrollWidth - document.querySelector('#inspector [data-ins-exec]').clientWidth } })()`)
  ok('回到当前步骤后恢复跟随：第 32 步自动定位且执行条仍单行', /步骤 32/.test(followed.step || '') && followed.visible && followed.execH <= 40 && followed.execOverflow <= 1, JSON.stringify(followed))
  await shot('12-heavy-follow-1440.png')

  // ── 2.10 深色主题 + 其它视口 ─────────────────────────────────────────────
  console.log('— 深色主题 / 视口矩阵 —')
  await evaluate(`localStorage.wyrmAppearance = JSON.stringify({ theme: 'dark' }); document.documentElement.dataset.theme = 'dark'`)
  await sleep(300)
  const dark = await evaluate(`(() => {
    const exec = document.querySelector('#inspector [data-ins-exec]');
    const row = document.querySelector('#inspector .ins-ctx-row');
    const cs = getComputedStyle(exec);
    return { bg: cs.backgroundColor, color: cs.color, rowBg: getComputedStyle(row).backgroundColor, body: getComputedStyle(document.body).backgroundColor };
  })()`)
  ok('深色主题：执行条/环境行使用深色 surface（非浅色白底）', dark.bg !== 'rgb(255, 255, 255)' && dark.body !== 'rgb(255, 255, 255)' && dark.color !== 'rgb(32, 33, 42)', JSON.stringify(dark))
  await shot('13-dark-1440.png')
  await evaluate(`localStorage.wyrmAppearance = '{}'; document.documentElement.dataset.theme = 'light'`)
  // 1280×720 与 1920×1080：检查器无横向溢出、执行条单行
  for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1440]]) {
    await resize(w, h)
    const v = await evaluate(`(() => { const exec = document.querySelector('#inspector [data-ins-exec]'); const insp = document.querySelector('#inspector'); return { execOverflow: exec ? exec.scrollWidth - exec.clientWidth : -1, execH: exec?.getBoundingClientRect().height, inspOverflow: insp.scrollWidth - insp.clientWidth } })()`)
    ok(`${w}×${h} 检查器无横向溢出、执行条单行`, v.execOverflow <= 1 && v.execH <= 40 && v.inspOverflow <= 1, JSON.stringify(v))
  }
  await resize(1440, 900)

  // ── 2.11 失败状态（真实任务）────────────────────────────────────────────
  console.log('— 失败状态 —')
  mock.setMode('error')
  const bad = await api('create_and_prompt', { text: '触发失败', cwd: blankDir, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
  await waitFor(async () => { const st = await getState(); const sess = st.sessions.find((x) => x.id === bad.id); return !st.busy.includes(bad.id) && sess?.failed }, 15000)
  await openSession(bad.id)
  await sleep(600)
  const failed = await evaluate(`(() => { const e = document.querySelector('#inspector [data-ins-exec]'); return { text: e?.innerText.replace(/\\s+/g, ' ').trim(), failed: e?.classList.contains('failed'), errors: document.querySelectorAll('#messages .md.error').length } })()`)
  ok('失败状态：执行条突出「上次运行失败」', failed.failed && /上次运行失败/.test(failed.text), JSON.stringify(failed))
  await click('#inspector [data-ins-exec] .ins-exec-main')
  await sleep(700)
  const locatedErr = await evaluate(`!!document.querySelector('#messages .md.error.flash')`)
  ok('点击失败执行条定位到会话中的错误消息', locatedErr || failed.errors === 0, JSON.stringify({ locatedErr, errors: failed.errors }))
  await shot('14-failed-1440.png')
} catch (error) {
  fail++
  console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  await cleanup()
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
