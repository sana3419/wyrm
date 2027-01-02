// A 线（轮次视图 / 过程摘要 / 行内 diff / 放大弹窗 / 独立产物 / turn-actions）行为回归。
// 隔离：临时 WYRM_HOME/HOME/仓库、动态空闲端口（4610–4619）、源码启动后端（不重建 dist）。
// 运行：node test/turn-ui.mjs（缺 Chrome 时明确跳过浏览器部分）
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

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-turn-home-'))
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-turn-fakehome-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-turn-repo-'))
fs.writeFileSync(path.join(repo, 'README.md'), '# turn ui\n')
const now = Date.now()
const turnChanges = (turnId, file) => ({
  version: 1, turnId, status: 'complete', complete: true, totals: { files: 1, added: 1, removed: 0 },
  files: [{ path: file, status: 'modified', stats: 'exact', added: 1, removed: 0, netZero: false, ops: 1, toolCallIds: ['x'], diffMessageIds: [], diff: [['-', 'a'], ['+', 'b']] }],
  ops: [],
})
const lines = [[' ', 'function a() {'], ['-', '  return 1'], ['+', '  return 2'], ['+', '  // done'], [' ', '}']]
const messages = [
  // Turn 1：多工具 + 中间文字 + 独立产物 + 最终回答（usage 0，有重复查看变更 → 整栏收起）
  { id: 'u1', role: 'user', turnId: 't1', text: '修复 a.js', time: now - 60000, turnChanges: turnChanges('t1', 'a.js'), actions: [{ action: 'panel', value: 'changes', label: '查看变更' }] },
  { id: 'a1', role: 'assistant', turnId: 't1', text: '先检查现有实现。' },
  { id: 'a2', role: 'assistant', turnId: 't1', text: '', tools: [
    { id: 'c-read', name: 'read', args: { path: 'a.js' }, output: 'RAW_TOOL_OUTPUT_READ', done: true },
    { id: 'c-edit', name: 'edit', args: { path: 'a.js' }, output: 'Updated a.js', done: true },
    { id: 'c-write', name: 'write', args: { path: 'long-implementation-with-a-very-long-name-for-narrow-layout.ts' }, output: 'Wrote', done: true },
    { id: 'c-test', name: 'bash', args: { command: 'node --test' }, output: 'ok 3 tests', done: true },
  ] },
  { id: 'd1', role: 'diff', turnId: 't1', file: 'a.js', path: 'a.js', toolCallId: 'c-edit', lines },
  { id: 'a-art', role: 'assistant', turnId: 't1', text: '已生成结果文件。', artifact: { id: 'art-1', type: 'text/markdown', meta: { name: '结果.md' }, content: '# 结果\n\n完成' } },
  { id: 'a-final', role: 'assistant', turnId: 't1', text: '完成修复。', usage: { totalTokens: 0 } },
  // Turn 2：有汇总 + 有意义动作 + usage 0 → 显示动作与 tokens 0，过滤查看变更
  { id: 'u2', role: 'user', turnId: 't2', text: '第二步', time: now - 40000, turnChanges: turnChanges('t2', 'b.js'), actions: [{ action: 'panel', value: 'changes', label: '查看变更' }, { action: 'flows', label: '运行工作流', value: 'wf-x' }] },
  { id: 'a2f', role: 'assistant', turnId: 't2', text: '第二步完成。', usage: { totalTokens: 0 } },
  // Turn 3：无汇总 + 查看变更 + 无用量 → 保留查看变更与用量未知
  { id: 'u3', role: 'user', turnId: 't3', text: '第三步', time: now - 30000, actions: [{ action: 'panel', value: 'changes', label: '查看变更' }] },
  { id: 'a3f', role: 'assistant', turnId: 't3', text: '普通回答。' },
  // Turn 4：无动作 + 有意义用量 → 仅用量
  { id: 'u4', role: 'user', turnId: 't4', text: '第四步', time: now - 20000 },
  { id: 'a4f', role: 'assistant', turnId: 't4', text: '仅用量。', usage: { totalTokens: 42 } },
  // Turn 5：无动作 + usage 0 → 整栏不显示
  { id: 'u5', role: 'user', turnId: 't5', text: '第五步', time: now - 10000 },
  { id: 'a5f', role: 'assistant', turnId: 't5', text: '零用量。', usage: { totalTokens: 0 } },
]
const session = {
  id: '55555555-aaaa-4aaa-8aaa-555555555555', title: '轮次回归', cwd: repo, updated: now, activityAt: now, createdAt: now - 120000,
  deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null,
  resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages, plan: [], planRevision: 0, children: [], runs: [],
}
fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({
  sessions: [session], config: { mode: 'ask', write: false, shell: false }, projects: [{ cwd: repo, name: 'turn-repo' }],
}, null, 2))

const port = await freePort(4610, 4617)
const debugPort = await freePort(4611, 4619, [port])
process.env.WYRM_HOME = home
process.env.HOME = fakeHome
process.env.PORT = String(port)
process.env.WYRM_DEMO = '0'
const BASE = 'http://127.0.0.1:' + port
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
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-turn-chrome-'))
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
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Page.navigate', { url: BASE + '/' })
  await sleep(1200)
  await evaluate(`localStorage.clear(); localStorage.wyrmId = ${JSON.stringify(session.id)}`)
  await send('Page.reload', {})
  await waitFor(async () => (await evaluate(`document.querySelectorAll('#messages .turn').length`)) === 5, 10000)
  await sleep(500)

  console.log('— 轮次结构、紧凑摘要、独立产物 —')
  const t1 = await evaluate(`(() => {
    const turns = [...document.querySelectorAll('#messages .turn')]
    const turn = turns[0]
    const proc = turn.querySelector('.turn-process')
    const head = proc?.querySelector('summary .tools-head')
    const finalMd = turn.querySelector('.turn-final .md')?.innerText || ''
    const art = turn.querySelector('.turn-artifact')
    const artEl = art?.querySelector('.art')
    const r = artEl?.getBoundingClientRect()
    return {
      turns: turns.length,
      procOpen: proc?.open, summary: head?.textContent || '', title: head?.getAttribute('title') || '',
      finalText: finalMd, procText: proc?.textContent || '',
      artOutside: turn.querySelectorAll(':scope > .turn-artifact .art').length, artInProc: proc?.querySelectorAll('.art').length || 0,
      artMsg: art?.dataset.message || '', artVisible: !!(artEl && r && r.width > 0 && r.height > 0 && !art.closest('details:not([open])')),
      artText: art?.innerText || '', totalArt: turn.querySelectorAll('.art').length,
      toolRaw: (proc?.querySelector('.tool-body')?.textContent || '').includes('RAW_TOOL_OUTPUT_READ'),
    }
  })()`)
  console.log('  t1:', JSON.stringify({ summary: t1.summary, title: t1.title }))
  ok('同一轮一个过程摘要 + 一个最终回答；收起态紧凑概括，title 保留完整内容', t1.turns === 5 && t1.procOpen === false && t1.summary === '修改、写入并运行测试等 · 4 步' && /读取并修改 a\.js/.test(t1.title) && /long-implementation/.test(t1.title) && t1.finalText.includes('完成修复') && !t1.finalText.includes('先检查'), JSON.stringify(t1.summary))
  ok('独立 artifact 默认在过程之外可见、只出现一次、保留消息锚点；过程内不复制原文', t1.artOutside === 1 && t1.artInProc === 0 && t1.totalArt === 1 && t1.artVisible && t1.artMsg === '4' && /结果\.md/.test(t1.artText) && t1.procText.includes('已生成结果文件') && !t1.artText.includes('已生成结果文件'), JSON.stringify({ out: t1.artOutside, proc: t1.artInProc, vis: t1.artVisible, msg: t1.artMsg }))
  ok('工具原始输出仍归工具行', t1.toolRaw)

  console.log('— 行内 diff 展开与放大 —')
  await evaluate(`document.querySelector('#messages .turn .turn-process > summary').click()`); await sleep(250)
  await evaluate(`document.querySelectorAll('#messages .turn .turn-process .tool')[1].querySelector('summary').click()`); await sleep(250)
  const inline = await evaluate(`(() => { const row = document.querySelectorAll('#messages .turn .turn-process .tool')[1]; return { open: row.open, stat: row.querySelector('.tool-stat')?.textContent.replace(/\\s+/g, ' ').trim() || '', btns: [...row.querySelectorAll('.tool-diff [data-a]')].map((b) => b.dataset.a) } })()`)
  ok('编辑行显示 +N −N 并展开行内 diff（含复制/打开/评论/放大）', inline.open && /\+2/.test(inline.stat) && /−1/.test(inline.stat) && ['copy', 'openfile', 'diffcomment', 'expand'].every((a) => inline.btns.includes(a)), JSON.stringify(inline))
  await evaluate(`document.querySelectorAll('#messages .turn .turn-process .tool')[1].querySelector('.tool-diff [data-a="expand"]').click()`); await sleep(350)
  const modal = await evaluate(`({ open: modal.open, btns: [...modal.querySelectorAll('[data-a]')].map((b) => b.dataset.a), diff: !!modal.querySelector('.diff') })`)
  ok('放大弹窗保留复制/打开/评论，且不再嵌套「展开差异」', modal.open && modal.diff && ['copy', 'openfile', 'diffcomment'].every((a) => modal.btns.includes(a)) && !modal.btns.includes('expand'), JSON.stringify(modal))
  await evaluate(`modal.close()`); await sleep(200)
  const diffChecks = await evaluate(`(() => {
    const net = window.diff({ file: 'net.js', lines: [['+', 'a'], ['-', 'b']] }, null)
    const zero = window.diff({ file: 'z.js', lines: [['+', 'a']] }, 0)
    return {
      net: { copy: net.includes('data-a="copy"'), expand: net.includes('data-a="expand"'), openfile: net.includes('data-a="openfile"'), comment: net.includes('data-a="diffcomment"') },
      zero: { copy: zero.includes('data-a="copy"'), expand: zero.includes('data-a="expand"') },
      idx: [window.parseIndex('0'), window.parseIndex('2'), window.parseIndex(''), window.parseIndex(null), window.parseIndex(undefined), window.parseIndex('2x'), window.parseIndex('-1'), window.parseIndex(3), window.parseIndex(' 4 ')],
    }
  })()`)
  ok('净差异 diff(m,null) 省略 copy/expand 保留 openfile/comment；索引 0 有效', !diffChecks.net.copy && !diffChecks.net.expand && diffChecks.net.openfile && diffChecks.net.comment && diffChecks.zero.copy && diffChecks.zero.expand, JSON.stringify(diffChecks))
  ok('索引严格解析：0/正整数有效，null/空串/非数字/负数 → null', JSON.stringify(diffChecks.idx) === JSON.stringify([0, 2, null, null, null, null, null, 3, 4]), JSON.stringify(diffChecks.idx))

  console.log('— turn-actions 显示条件（0 / 缺失 / 正值 / 有动作）—')
  const bars = await evaluate(`(() => {
    const turns = [...document.querySelectorAll('#messages .turn')]
    const bar = (t) => { const el = t.querySelector('.turn-actions'); return el ? { text: el.innerText.replace(/\\s+/g, ' ').trim(), btns: [...el.querySelectorAll('[data-a]')].map((b) => b.dataset.a) } : null }
    return { t1: bar(turns[0]), t2: bar(turns[1]), t3: bar(turns[2]), t4: bar(turns[3]), t5: bar(turns[4]) }
  })()`)
  console.log('  bars:', JSON.stringify(bars))
  ok('有汇总 + 仅重复查看变更 + usage 0 → 不显示空栏', bars.t1 === null, JSON.stringify(bars.t1))
  ok('有汇总 + 有意义动作 + usage 0 → 显示动作与 tokens 0，过滤查看变更', bars.t2 && bars.t2.btns.includes('flows') && !bars.t2.btns.includes('panel') && /tokens 0/.test(bars.t2.text), JSON.stringify(bars.t2))
  ok('无汇总 + 查看变更 + 用量缺失 → 保留查看变更与用量未知', bars.t3 && bars.t3.btns.includes('panel') && /用量未知/.test(bars.t3.text), JSON.stringify(bars.t3))
  ok('无动作 + 有意义用量 42 → 仅显示 tokens 42', bars.t4 && /tokens 42/.test(bars.t4.text) && !bars.t4.btns.includes('flows') && !bars.t4.btns.includes('panel'), JSON.stringify(bars.t4))
  ok('无动作 + usage 0 → 不显示空栏', bars.t5 === null, JSON.stringify(bars.t5))

  const realErrors = pageErrors.filter((e) => !/Failed to load resource/.test(e))
  ok('无页面脚本异常', realErrors.length === 0, JSON.stringify(realErrors))
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
} finally {
  await cleanup()
}
process.exit(fail ? 1 : 0)
