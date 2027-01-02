// A 线（全局布局 / 分栏与状态 / 导航与输入）真实交互回归：
// 分栏拖拽/复位/持久化、草稿权限栏开关、切会话恢复（滚动/details/输入高度/预览/焦点）、
// 预览跨标签保留与关闭恢复目录、真实 UI 派生（flow_derive）与失败不二次写。
// 隔离：临时 WYRM_HOME/HOME/仓库、动态空闲端口（4610–4619）、源码启动后端（不重建 dist）。
// 运行：node test/workspace-interaction.mjs（缺 Chrome 时明确跳过浏览器部分）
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = async (from, to, skip = []) => {
  for (let p = from; p <= to; p++) {
    if (skip.includes(p)) continue
    const free = await new Promise((resolve) => {
      const s = net.createServer()
      s.once('error', () => resolve(false))
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (free) return p
  }
  throw new Error(`端口 ${from}–${to} 均被占用`)
}

const chromeBin = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((bin) => spawnSync('which', [bin]).status === 0)
if (!chromeBin) {
  console.log('未找到 Chrome/Chromium，跳过浏览器行为回归（未执行任何交互断言）。')
  console.log('\n结果: 0 通过 / 0 失败（跳过）')
  process.exit(0)
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-a-home-'))
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-a-fakehome-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-a-repo-'))
fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'demo-app', type: 'module' }, null, 2) + '\n')
fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n')

const now = Date.now()
const baseSession = (id, title, cwd, extra = {}) => ({
  id, title, cwd, updated: now, activityAt: now, createdAt: now - 60000,
  deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null,
  resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages: [], plan: [], planRevision: 0, children: [], runs: [],
  ...extra,
})
const longMsgs = []
for (let i = 0; i < 10; i++) {
  longMsgs.push({ id: 'u' + i, role: 'user', text: '问题 ' + i + '：检查第 ' + i + ' 项' })
  longMsgs.push({ id: 'a' + i, role: 'assistant', text: '回答 ' + i + '：' + '这是用于撑开滚动区域的正文内容。'.repeat(12) })
}
longMsgs.push({ id: 'tools-msg', role: 'assistant', text: '', tools: [{ id: 't1', name: 'read', args: { path: 'package.json' }, output: '{"name":"demo-app"}', done: true }] })
longMsgs.push({ id: 'a-last', role: 'assistant', text: '最终结论：一切正常。' })
const sessionA = baseSession('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '交互回归会话 A', repo, { messages: longMsgs })
const sessionB = baseSession('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '交互回归会话 B', repo, {
  messages: [{ id: 'b1', role: 'user', text: '会话 B 的问题' }, { id: 'b2', role: 'assistant', text: '会话 B 的回答' }],
})
fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({
  sessions: [sessionA, sessionB],
  config: { mode: 'ask', write: false, shell: false },
  projects: [{ cwd: repo, name: 'interaction-repo' }],
}, null, 2))

const port = await freePort(4610, 4617)
const debugPort = await freePort(4611, 4619, [port])
process.env.WYRM_HOME = home
process.env.HOME = fakeHome
process.env.PORT = String(port)
process.env.WYRM_DEMO = '0'
const BASE = 'http://127.0.0.1:' + port
const getState = async () => (await (await fetch(BASE + '/state')).json()).payload
async function waitFor(fn, ms = 12000, step = 120) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try { const v = await fn(); if (v) return v } catch {}
    await sleep(step)
  }
  return null
}

await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
const ready = await waitFor(async () => (await fetch(BASE + '/state')).ok, 15000)
if (!ready) { console.log('  ✗ 后端未就绪'); process.exit(1) }

let chrome = null
const cleanup = async () => {
  try { chrome?.child?.kill('SIGTERM') } catch {}
  for (const d of [home, fakeHome, repo]) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.on('exit', () => { try { chrome?.child?.kill('SIGKILL') } catch {} })

try {
  // ── 无头 Chrome + CDP ──────────────────────────────────────────────────
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-a-chrome-'))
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
  const pageErrors = []
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result)
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'exception')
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
  const mouse = (type, x, y, buttons = 0, clickCount = 1) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount })
  const clickAt = async (x, y) => {
    await mouse('mouseMoved', x, y)
    await mouse('mousePressed', x, y, 1)
    await mouse('mouseReleased', x, y, 0)
    await sleep(140)
  }
  const drag = async (x1, y1, x2, y2, steps = 6) => {
    await mouse('mouseMoved', x1, y1)
    await mouse('mousePressed', x1, y1, 1)
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, 1)
      await sleep(16)
    }
    await mouse('mouseReleased', x2, y2, 0)
    await sleep(150)
  }
  const click = async (selector) => {
    const rect = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    if (!rect) throw new Error('未找到元素: ' + selector)
    await clickAt(rect.x, rect.y)
  }
  const press = async (key, code, vk, modifiers = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(120)
  }
  const resize = async (w, h) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
    await sleep(240)
  }
  const reload = async () => {
    await send('Page.reload', {})
    await waitFor(async () => (await evaluate('document.readyState')) === 'complete' && (await evaluate('!!document.querySelector("#sidebar .session-row")')), 12000)
    await sleep(500)
  }
  const clickSession = async (sid) => {
    await evaluate(`document.querySelector('#sidebar .session-row[data-session-id="${sid}"] [data-a="switch"]').click()`)
    await sleep(450)
  }
  const geom = () => evaluate(`(() => {
    const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) } }
    const btn = (sel) => { const b = document.querySelector(sel); return b ? { title: b.title, pressed: b.getAttribute('aria-pressed'), label: b.innerText.trim(), display: getComputedStyle(b).display } : null }
    return { cls: layout.className, sidebar: r('#sidebar'), main: r('main'), inspector: r('#inspector'), splitL: r('#splitLeft'), splitR: r('#splitRight'),
      right: btn('#top [data-a="right"]'), prefs: localStorage.wyrmPaneLayout || null }
  })()`)

  await send('Page.enable')
  await send('Runtime.enable')
  await resize(1440, 900)
  await send('Page.navigate', { url: BASE + '/' })
  await waitFor(async () => (await evaluate('document.readyState')) === 'complete', 12000)
  await sleep(400)
  await evaluate(`localStorage.clear(); localStorage.wyrmId = ${JSON.stringify(sessionA.id)}; location.reload()`)
  await waitFor(async () => (await evaluate('!!document.querySelector("#sidebar .session-row")')), 12000)
  await sleep(600)

  // ── 1. 分栏：拖拽 / 持久化 / 复位 / 键盘 ────────────────────────────────
  console.log('— 分栏拖拽、持久化与复位 —')
  let g = await geom()
  ok('1440 默认分栏 240 / ~820 / 380', Math.abs(g.sidebar.w - 240) <= 2 && Math.abs(g.inspector.w - 380) <= 2 && Math.abs(g.main.w - 820) <= 3, JSON.stringify([g.sidebar, g.main, g.inspector]))
  ok('左右分隔条可见（7px 命中区）', g.splitL?.w === 7 && g.splitR?.w === 7, JSON.stringify([g.splitL, g.splitR]))
  let sx = g.splitL.x + 3
  await drag(sx, 450, sx + 60, 450)
  g = await geom()
  ok('拖左分隔条 +60 → 左栏 300 并持久化', g.sidebar.w === 300 && JSON.parse(g.prefs || '{}').nav === 300, JSON.stringify({ w: g.sidebar.w, prefs: g.prefs }))
  sx = g.splitR.x + 3
  await drag(sx, 450, sx - 40, 450)
  g = await geom()
  ok('拖右分隔条 -40 → 右栏 420 并持久化', g.inspector.w === 420 && JSON.parse(g.prefs || '{}').inspect === 420, JSON.stringify({ w: g.inspector.w, prefs: g.prefs }))
  await reload()
  g = await geom()
  ok('刷新后恢复 300 / 420', g.sidebar.w === 300 && g.inspector.w === 420, JSON.stringify([g.sidebar.w, g.inspector.w]))
  await evaluate(`document.querySelector('#splitLeft').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await sleep(200)
  g = await geom()
  ok('双击左分隔条恢复默认 240', Math.abs(g.sidebar.w - 240) <= 2, String(g.sidebar.w))
  await evaluate(`document.querySelector('#splitRight').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  await sleep(200)
  g = await geom()
  ok('双击右分隔条恢复默认 380', Math.abs(g.inspector.w - 380) <= 2, String(g.inspector.w))
  await evaluate(`document.querySelector('#splitLeft').focus()`)
  await press('ArrowRight', 'ArrowRight', 39)
  g = await geom()
  ok('键盘 → 左栏 +8 = 248', g.sidebar.w === 248, String(g.sidebar.w))
  await press('Enter', 'Enter', 13)
  g = await geom()
  ok('Enter 复位 240', Math.abs(g.sidebar.w - 240) <= 2, String(g.sidebar.w))

  // ── 2. 草稿视图权限右栏开关（F03）────────────────────────────────────────
  console.log('— 草稿视图权限右栏开关 —')
  await evaluate(`document.querySelector('#sidebar [data-a="new"]').click()`)
  await sleep(450)
  g = await geom()
  ok('草稿视图「权限」按钮可见', g.cls.includes('draft-view') && g.right?.display !== 'none' && g.right.label.includes('权限'), JSON.stringify(g.right))
  await click('#top [data-a="right"]')
  g = await geom()
  ok('打开权限右栏后按钮仍可见且改标签为「收起」', g.cls.includes('draftInspector') && g.right.display !== 'none' && g.right.label.includes('收起') && g.right.pressed === 'true', JSON.stringify(g.right))
  await click('#top [data-a="right"]')
  g = await geom()
  ok('再次点击收起，标签回到「权限」', !g.cls.includes('draftInspector') && g.right.label.includes('权限') && g.right.pressed === 'false', JSON.stringify(g.right))
  await clickSession(sessionA.id)

  // ── 3. 预览：跨标签保留 + 关闭恢复所在目录 + 切会话保留文件预览 ──────────
  console.log('— 预览跨标签保留与关闭恢复目录 —')
  await click('#inspector [data-a="panel"][data-v="files"]')
  await sleep(600)
  const opened = await evaluate(`(() => { const row = [...document.querySelectorAll('#inspector .file-row')].find((b) => /package\\.json/.test(b.textContent)); if (!row) return false; row.click(); return true })()`)
  await sleep(800)
  let pv = await evaluate(`({ preview: !!previewData, filePreview: !!filePreview, tmax: terminalMax, shell: !!document.querySelector('#inspector .pv-shell') })`)
  ok('打开文件预览并进入 terminal-max', opened && pv.preview && pv.shell && pv.tmax, JSON.stringify(pv))
  await click('#inspector [data-a="panel"][data-v="overview"]')
  await sleep(350)
  pv = await evaluate(`({ preview: !!previewData, tmax: terminalMax, cls: layout.className })`)
  ok('B22 切到概览标签保留预览数据与扩展宽度', pv.preview && pv.tmax && pv.cls.includes('terminal-max'), JSON.stringify(pv))
  await click('#inspector [data-a="panel"][data-v="files"]')
  await sleep(500)
  pv = await evaluate(`({ preview: !!previewData, shell: !!document.querySelector('#inspector .pv-shell') })`)
  ok('B22 切回文件标签仍是原预览', pv.preview && pv.shell, JSON.stringify(pv))
  // 关闭预览：恢复所在目录并回到文件列表（不是「目标不是目录」）
  await click('#inspector [data-pv-action="close"]')
  await sleep(600)
  pv = await evaluate(`({ preview: !!previewData, filePreview: !!filePreview, filePath, rows: document.querySelectorAll('#inspector .file-row').length, text: document.querySelector('#inspector .panel-content')?.innerText.slice(0, 40) })`)
  ok('关闭预览恢复所在目录并回到文件列表', !pv.preview && !pv.filePreview && pv.filePath !== 'package.json' && pv.rows > 0 && !/目标不是目录/.test(pv.text || ''), JSON.stringify(pv))
  // 再次打开预览 → 切会话清空 → 切回恢复文件预览（A-F03）
  await evaluate(`(() => { const row = [...document.querySelectorAll('#inspector .file-row')].find((b) => /package\\.json/.test(b.textContent)); row?.click() })()`)
  await sleep(800)
  await clickSession(sessionB.id)
  pv = await evaluate(`({ preview: !!previewData, filePreview: !!filePreview })`)
  ok('切会话清空预览', !pv.preview && !pv.filePreview, JSON.stringify(pv))
  await clickSession(sessionA.id)
  await sleep(500)
  pv = await evaluate(`({ panel: panelMode, filePreview: !!filePreview, text: document.querySelector('#inspector .panel-content')?.innerText.slice(0, 30) })`)
  ok('切回原会话保留文件预览（A-F03）', pv.panel === 'files' && pv.filePreview && !/目标不是目录/.test(pv.text || ''), JSON.stringify(pv))

  // ── 4. 切会话恢复：滚动 / details / 输入高度与光标 / 焦点 / 发送在途草稿 ──
  console.log('— 切会话恢复阅读与输入状态 —')
  await resize(1440, 420)
  await evaluate(`document.querySelector('#feed').scrollTop = 100`)
  await evaluate(`(() => { const d = document.querySelector('#feed details[data-detail]'); if (d) d.open = true })()`)
  await evaluate(`(() => { const i = document.querySelector('#input'); i.value = '第一行\\n第二行\\n第三行\\n第四行'; i.dispatchEvent(new Event('input', { bubbles: true })); i.focus(); i.setSelectionRange(5, 5) })()`)
  await sleep(200)
  const before = await evaluate(`({ scroll: Math.round(document.querySelector('#feed').scrollTop), h: Math.round(document.querySelector('#input').getBoundingClientRect().height), open: [...document.querySelectorAll('#feed details[open][data-detail]')].map((x) => x.dataset.detail) })`)
  await clickSession(sessionB.id)
  await clickSession(sessionA.id)
  await sleep(500)
  const after = await evaluate(`({ scroll: Math.round(document.querySelector('#feed').scrollTop), h: Math.round(document.querySelector('#input').getBoundingClientRect().height), caret: [document.querySelector('#input').selectionStart, document.querySelector('#input').selectionEnd], value: document.querySelector('#input').value.slice(0, 6), open: [...document.querySelectorAll('#feed details[open][data-detail]')].map((x) => x.dataset.detail) })`)
  ok('切回恢复滚动位置', Math.abs(after.scroll - before.scroll) <= 2, JSON.stringify({ before: before.scroll, after: after.scroll }))
  ok('切回恢复展开的 details', before.open.length > 0 && before.open.every((k) => after.open.includes(k)), JSON.stringify({ before: before.open, after: after.open }))
  ok('切回恢复输入高度与光标', after.h === before.h && after.h > 80 && after.caret[0] === 5 && after.value.startsWith('第一行'), JSON.stringify(after))
  // 焦点保持：侧栏按钮在切会话重建后仍保持焦点
  await evaluate(`document.querySelector('#sidebar [data-a="search"]').focus(); document.querySelector('#sidebar .session-row[data-session-id="${sessionB.id}"] [data-a="switch"]').click()`)
  await sleep(450)
  const focus = await evaluate(`({ a: document.activeElement?.dataset?.a || null, inside: !!document.activeElement?.closest?.('#sidebar') })`)
  ok('切会话后侧栏焦点保留', focus.a === 'search' && focus.inside, JSON.stringify(focus))
  await clickSession(sessionA.id)
  await resize(1440, 900)
  // 发送在途切走：已发送文本不残留为草稿（A-F04）
  await evaluate(`(() => { const orig = window.fetch.bind(window); window.fetch = async (u, o) => { if (String(o?.body || '').includes('"action":"prompt"')) { await new Promise((r) => setTimeout(r, 700)); return new Response(JSON.stringify({ payload: { ok: true } }), { status: 200, headers: { 'content-type': 'application/json' } }) } return orig(u, o) }; const i = document.querySelector('#input'); i.value = '发送中的文本'; i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await sleep(100)
  await click('#actions [data-a="send"]')
  await sleep(100)
  await clickSession(sessionB.id)
  await sleep(900)
  await clickSession(sessionA.id)
  await sleep(500)
  const stale = await evaluate(`({ input: document.querySelector('#input').value, draft: drafts.get(${JSON.stringify(sessionA.id)}) || '' })`)
  ok('发送在途切走再切回：已发送文本不残留为草稿', stale.input === '' && stale.draft === '', JSON.stringify(stale))

  // ── 5. 真实 UI 派生（flow_derive）与失败不二次写 ─────────────────────────
  console.log('— 真实 UI 派生与失败不二次写 —')
  const beforeState = await getState()
  ok('后端已声明 flow_derive', Array.isArray(beforeState.actions) && beforeState.actions.includes('flow_derive'))
  const srcBefore = beforeState.workflows.find((w) => w.id === 'deep-research')
  await evaluate(`document.querySelector('#sidebar [data-a="flows"]').click()`)
  await waitFor(async () => (await evaluate(`!!document.querySelector('#inspector [data-a="flowmore"]')`)), 8000)
  const countBefore = (await getState()).workflows.length
  await click('#inspector [data-a="flowmore"]')
  await waitFor(async () => (await evaluate(`!!document.querySelector('body > .ctx-menu [data-a="derive"]')`)), 4000)
  await click('body > .ctx-menu [data-a="derive"]')
  const derived = await waitFor(async () => {
    const st = await getState()
    const list = st.workflows.filter((w) => w.name === '深度研究 副本')
    return list.length === 1 ? { st, copy: list[0] } : null
  }, 10000)
  ok('UI 派生成功生成合法独立副本', !!derived && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(derived.copy.id) && derived.copy.id !== 'deep-research', JSON.stringify(derived?.copy?.id))
  ok('副本 version=1，源工作流版本/更新时间未变', derived?.copy?.version === 1 && derived.st.workflows.find((w) => w.id === 'deep-research').updatedAt === srcBefore.updatedAt, JSON.stringify({ v: derived?.copy?.version }))
  const canvasOpen = await waitFor(async () => evaluate(`(() => { const d = [...document.querySelectorAll('dialog')].find((x) => x.open && x.querySelector('.fx-name')); return d ? d.querySelector('.fx-name')?.value || '' : null })()`), 6000)
  ok('派生后画布打开副本', canvasOpen === '深度研究 副本', String(canvasOpen))
  await evaluate(`(() => { const d = [...document.querySelectorAll('dialog')].find((x) => x.open && x.querySelector('.fx-name')); if (d) d.close() })()`)
  await sleep(250)
  const listed = await evaluate(`[...document.querySelectorAll('#directory [data-a="flowedit"], #directory .catalog-item')].some((el) => /深度研究 副本/.test(el.textContent || ''))`)
  ok('工作流目录同步出现副本', listed, '')
  // 失败路径：服务端报错时不回退客户端 flow_save 二次写入
  const count2 = (await getState()).workflows.length
  await evaluate(`(() => { const orig = window.fetch.bind(window); window.fetch = async (u, o) => { if (String(o?.body || '').includes('"action":"flow_derive"')) return new Response(JSON.stringify({ payload: { error: '模拟派生失败' } }), { status: 400, headers: { 'content-type': 'application/json' } }); return orig(u, o) } })()`)
  await click('#inspector [data-a="flowmore"]')
  await waitFor(async () => (await evaluate(`!!document.querySelector('body > .ctx-menu [data-a="derive"]')`)), 4000)
  await click('body > .ctx-menu [data-a="derive"]')
  await sleep(900)
  const afterFail = await getState()
  const toastText = await evaluate(`document.querySelector('#toast')?.textContent || ''`)
  ok('派生失败不回退客户端写入（工作流数量不变）', afterFail.workflows.length === count2, JSON.stringify([count2, afterFail.workflows.length]))
  ok('派生失败给出明确提示', /派生工作流失败/.test(toastText), toastText)

  const realErrors = pageErrors.filter((e) => !/模拟派生失败|Failed to load resource/.test(e))
  ok('页面无未捕获脚本错误', realErrors.length === 0, JSON.stringify(realErrors.slice(0, 2)))
} catch (error) {
  fail++
  console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  await cleanup()
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
