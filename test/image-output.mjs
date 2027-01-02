// A 线（图片闭环）回归：受控 Markdown 占位、session_image 受控读取、解析边界、失败态、
// 跨会话同名与 A→B→A 迟到响应、工具结果结构化图片、统一命令（ImageActions/ImageViewer）与模块缺失报错。
// 隔离：临时 WYRM_HOME/HOME/仓库、动态空闲端口（4610–4619）、源码启动后端（不重建 dist）。
// 运行：node test/image-output.mjs（缺 Chrome 时明确跳过浏览器部分）
import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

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

// 合成位图（纯本地；不声称模型生成/理解）
function crc32(buf) {
  let c, crc = 0xffffffff
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0)
  return Buffer.concat([len, td, crc])
}
function png(w, h, rgb) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3
      raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2]
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-img-home-'))
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-img-fakehome-'))
const repoA = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-img-repoA-'))
const repoB = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-img-repoB-'))
fs.mkdirSync(path.join(repoA, '中文 目录'), { recursive: true })
const imgSameA = png(96, 64, [105, 81, 223])
const imgSameB = png(80, 80, [224, 72, 144])
const imgCn = png(80, 60, [32, 150, 107])
const imgOk = png(64, 48, [45, 120, 220])
const imgLate = png(40, 30, [230, 150, 40])
const imgEsc = png(48, 48, [200, 60, 60])
fs.writeFileSync(path.join(repoA, 'same.png'), imgSameA)
fs.writeFileSync(path.join(repoA, '中文 目录', '成果 图.png'), imgCn)
fs.writeFileSync(path.join(repoA, 'ok.png'), imgOk)
fs.writeFileSync(path.join(repoA, 'late.png'), imgLate)
fs.writeFileSync(path.join(repoA, 'escaped.png'), imgEsc)
fs.writeFileSync(path.join(repoA, 'broken.png'), Buffer.from('not a png!!'))
fs.writeFileSync(path.join(repoA, 'big.png'), Buffer.concat([imgOk, Buffer.alloc(9 * 1024 * 1024, 0)]))
fs.writeFileSync(path.join(repoA, 'img.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')
fs.writeFileSync(path.join(repoA, 'doc.pdf'), '%PDF-1.4\n')
fs.writeFileSync(path.join(repoA, 'package.json'), JSON.stringify({ name: 'img-a', type: 'module' }) + '\n')
fs.writeFileSync(path.join(repoB, 'same.png'), imgSameB)
fs.writeFileSync(path.join(repoB, 'package.json'), JSON.stringify({ name: 'img-b', type: 'module' }) + '\n')

const now = Date.now()
const baseSession = (id, title, cwd, extra = {}) => ({
  id, title, cwd, updated: now, activityAt: now, createdAt: now - 60000,
  deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null,
  resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages: [], plan: [], planRevision: 0, children: [], runs: [],
  ...extra,
})
const idA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const idB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
// 工具结果会话记录（SDK JSONL）：session_image(tool-result) 按 toolCallId/index 读取真实图片块
const sessionFile = path.join(home, 'sessions', 'image-a.jsonl')
fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
fs.writeFileSync(sessionFile, [
  JSON.stringify({ type: 'session', version: 3, id: idA, timestamp: new Date(now).toISOString(), cwd: repoA }),
  JSON.stringify({
    type: 'message', id: 'tr1', parentId: null, timestamp: new Date(now).toISOString(),
    message: {
      role: 'toolResult', toolCallId: 'call_img_1', toolName: 'read',
      content: [{ type: 'text', text: 'Read image file ok.png [image/png]' }, { type: 'image', data: imgOk.toString('base64'), mimeType: 'image/png' }],
    },
  }),
].join('\n') + '\n')

const mdMain = [
  '本地图：![同图](same.png) 和 ![中文样图](<中文 目录/成果 图.png>)。',
  '',
  '迟到图：![迟到](late.png)',
].join('\n')
const mdEdge = [
  '```md',
  '![围栏内](escaped.png)',
  '```',
  '',
  '行内 `![行内](escaped.png)` 代码。',
  '',
  '转义：\\![转义](escaped.png)',
  '',
  '缺失：![缺失](missing.png)',
  '',
  '损坏：![损坏](broken.png)',
  '',
  '伪损坏：![伪损坏](fake.png)',
  '',
  '超大：![超大](big.png)',
  '',
  'SVG：![矢量](img.svg)',
  '',
  '远程：![远程](https://example.invalid/x.png)',
  '',
  'file：![file](file:///etc/hosts)',
  '',
  '越界：![越界](../x.png)',
  '',
  '非图片：![文档](doc.pdf)',
  '',
  '未闭合：![未闭合](ok.png',
].join('\n')
const sessionA = baseSession(idA, '图片回归 A', repoA, {
  file: sessionFile,
  messages: [
    { id: 'u1', role: 'user', text: '看图' },
    { id: 'm1', role: 'assistant', text: mdMain },
    { id: 'm2', role: 'assistant', text: mdEdge },
    {
      id: 'm3', role: 'assistant', text: '', tools: [
        { id: 'call_img_1', name: 'read', args: { path: 'ok.png' }, output: 'Read image file ok.png [image/png]\n[Image: 64x48]', done: true, images: [{ index: 0, mimeType: 'image/png', size: imgOk.length }] },
        { id: 'call_old', name: 'read', args: { path: 'ok.png' }, output: 'Read image file ok.png [image/png]', done: true },
      ],
    },
  ],
})
const sessionB = baseSession(idB, '图片回归 B', repoB, {
  messages: [
    { id: 'bu1', role: 'user', text: 'B 的图' },
    { id: 'bm1', role: 'assistant', text: 'B 同图：![同图](same.png)' },
  ],
})
fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({
  sessions: [sessionA, sessionB],
  config: { mode: 'ask', write: false, shell: false },
  projects: [{ cwd: repoA, name: 'img-a' }, { cwd: repoB, name: 'img-b' }],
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
  for (const d of [home, fakeHome, repoA, repoB]) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}
process.on('exit', () => { try { chrome?.child?.kill('SIGKILL') } catch {} })

try {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-img-chrome-'))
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
  // 记录所有 /api 调用；可暂停真实 session_image 响应（不伪造数据）
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      window.__apiCalls = []
      window.__holdRule = null
      try {
        if (sessionStorage.getItem('__holdLate') === '1') {
          let release
          const promise = new Promise((r) => { release = r })
          window.__holdRule = { action: 'session_image', id: ${JSON.stringify(idA)}, path: 'late.png', promise, release, hit: false, done: false }
        }
      } catch {}
      const origFetch = window.fetch.bind(window)
      window.fetch = async (url, opts) => {
        let body = null
        if (String(url) === '/api' && opts && opts.body) {
          try {
            body = JSON.parse(opts.body)
            window.__apiCalls.push({ action: body.action, id: body.id, source: body.source || null })
          } catch {}
        }
        if (body && body.action === 'session_image' && body.source && body.source.type === 'workspace' && body.source.path === 'fake.png') {
          return new Response(JSON.stringify({ payload: { source: 'workspace', mime: 'image/png', size: 3, image: 'data:image/png;base64,AAAA' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        const res = await origFetch(url, opts)
        const rule = window.__holdRule
        if (body && rule && !rule.done && rule.action === body.action && (rule.id === undefined || rule.id === body.id) && (!rule.path || (body.source && body.source.path === rule.path))) {
          rule.done = true
          rule.hit = true
          await rule.promise
        }
        return res
      }
    })()`,
  })
  await send('Page.navigate', { url: BASE + '/' })
  await sleep(1200)
  await evaluate(`localStorage.clear(); localStorage.wyrmId = ${JSON.stringify(idA)}`)
  // 初始加载即挂起 A 的 late.png 响应（其余图片正常完成）；hold 规则经 sessionStorage 在新文档生效
  await evaluate(`sessionStorage.setItem('__holdLate', '1')`)
  await send('Page.reload', {})
  await waitFor(async () => (await evaluate(`document.querySelectorAll('#messages .out-image-fig').length`)) >= 4, 12000)
  await sleep(600)

  // ── 1. 受控 Markdown 与 session_image ────────────────────────────────────
  console.log('— 受控 Markdown 占位与 session_image 读取 —')
  const stateA = await evaluate(`(() => {
    const md = document.querySelector('#messages [data-message="1"] .md')
    const figs = [...md.querySelectorAll('.out-image-fig')].map((el) => ({
      alt: el.querySelector('.out-image-alt')?.textContent || '', w: el.querySelector('img')?.naturalWidth || 0,
      h: el.querySelector('img')?.naturalHeight || 0, src: (el.querySelector('img')?.getAttribute('src') || '').slice(0, 22),
      actions: [...el.querySelectorAll('[data-a]')].map((b) => b.dataset.a),
    }))
    const pending = md.querySelectorAll('.out-image.is-pending').length
    return { figs, pending, text: md.innerText }
  })()`)
  console.log('  figs:', JSON.stringify(stateA.figs))
  ok('本地图与中文空格尖括号路径图实际解码显示（96×64 与 80×60，保序）', stateA.figs.length === 2 && stateA.figs[0].alt === '同图' && stateA.figs[0].w === 96 && stateA.figs[0].h === 64 &&
    stateA.figs[1].alt === '中文样图' && stateA.figs[1].w === 80 && stateA.figs[1].h === 60 && stateA.figs.every((f) => f.src.startsWith('data:image/png;base64')), JSON.stringify(stateA.figs))
  ok('图片块保留 alt 与动作（打开/加入输入/复制）', stateA.figs.every((f) => ['outimgopen', 'imageattach', 'imagecopy'].every((a) => f.actions.includes(a))), JSON.stringify(stateA.figs.map((f) => f.actions)))
  ok('迟到图在响应挂起期间保持 pending', stateA.pending === 1 && !/迟到/.test(stateA.figs.map((f) => f.alt).join(',')), JSON.stringify({ pending: stateA.pending }))
  const callsA = await evaluate(`window.__apiCalls`)
  const pvCalls = callsA.filter((c) => c.action === 'preview_file')
  ok('自动图片加载只走 session_image，不调用普通 preview_file', pvCalls.length === 0 && callsA.some((c) => c.action === 'session_image' && c.id === idA && c.source?.type === 'workspace' && c.source?.path === '中文 目录/成果 图.png'), JSON.stringify(callsA.filter((c) => /image|preview/.test(c.action))))
  ok('中文带空格路径确实发出 workspace 请求并带 owner 会话', callsA.some((c) => c.action === 'session_image' && c.id === idA && c.source?.type === 'workspace' && c.source?.path === '中文 目录/成果 图.png'), JSON.stringify(callsA))

  // ── 2. 解析边界与失败态 ───────────────────────────────────────────────────
  console.log('— 解析边界、转义与失败态 —')
  const edge = await evaluate(`(() => {
    const md = document.querySelector('#messages [data-message="2"] .md')
    const blocked = [...md.querySelectorAll('.out-image.is-blocked')].map((el) => ({ alt: el.querySelector('.out-image-alt')?.textContent || '', reason: el.querySelector('small')?.textContent || '' }))
    const figs = [...md.querySelectorAll('.out-image-fig')].map((el) => el.querySelector('.out-image-alt')?.textContent || '')
    const text = md.innerText
    const html = md.innerHTML
    return {
      blocked, figs, text,
      hasEscapedText: text.includes('![转义](escaped.png)'),
      hasFenceText: html.includes('<pre') && text.includes('![围栏内](escaped.png)'),
      hasInlineCode: text.includes('![行内](escaped.png)'),
      hasPdfText: text.includes('![文档](doc.pdf)'),
      hasUnclosed: text.includes('![未闭合](ok.png'),
      leaksPath: text.includes(${JSON.stringify(repoA)}) || /ENOENT|no such file/.test(text),
    }
  })()`)
  const byAlt = Object.fromEntries(edge.blocked.map((b) => [b.alt, b.reason]))
  console.log('  blocked:', JSON.stringify(byAlt))
  ok('转义 \\![...] 不请求不占位，保留文字；escaped.png 无请求', edge.hasEscapedText && !edge.figs.includes('转义') && !(await evaluate(`window.__apiCalls.some((c) => c.source?.path === 'escaped.png')`)), JSON.stringify({ figs: edge.figs }))
  ok('围栏代码块与行内代码保留且不加载', edge.hasFenceText && edge.hasInlineCode && !edge.blocked.some((b) => /围栏内|行内/.test(b.alt)), '')
  ok('缺失图显示受控原因、不透出绝对路径或 ENOENT', byAlt['缺失'] && !/ENOENT|\/tmp|no such file/i.test(byAlt['缺失']) && !edge.leaksPath, JSON.stringify(byAlt['缺失']))
  ok('损坏图（12 字节）不标 ready，显示失败原因并保留 alt', !edge.figs.includes('损坏') && byAlt['损坏'] && /仅支持位图|无法解码/.test(byAlt['损坏']), JSON.stringify(byAlt['损坏']))
  ok('解码失败（伪损坏 data URI）显示无法解码并保留 alt', byAlt['伪损坏'] === '图片无法解码（文件可能已损坏）', JSON.stringify(byAlt['伪损坏']))
  ok('超大图（>8MB）显示上限原因', byAlt['超大'] === '图片超过 8MB 上限', JSON.stringify(byAlt['超大']))
  ok('SVG 不进内嵌图片（提示用文件预览）', byAlt['矢量'] === 'SVG 请用文件预览打开', JSON.stringify(byAlt['矢量']))
  ok('远程/file/越界不请求并给出原因', byAlt['远程'] === '远程图片不自动加载' && byAlt['file'] === '不支持 file:// 路径' && byAlt['越界'] === '路径不能越出会话工作区' &&
    !(await evaluate(`window.__apiCalls.some((c) => /example\\.invalid|etc\\/hosts|\\.\\.\\/x/.test(JSON.stringify(c.source || {})))`)), JSON.stringify(byAlt))
  ok('非图片引用与未闭合语法保留文字，不产生图片占位', edge.hasPdfText && edge.hasUnclosed && !edge.blocked.some((b) => /文档|未闭合/.test(b.alt)), '')

  // ── 3. 工具结果图片（结构化 t.images + session_image tool-result）──────────
  console.log('— 工具结果图片 —')
  const tool = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('#messages .tool')]
    const figs = rows.flatMap((row) => [...row.querySelectorAll('.out-image-fig')]).map((el) => ({ alt: el.querySelector('.out-image-alt')?.textContent || '', w: el.querySelector('img')?.naturalWidth || 0, h: el.querySelector('img')?.naturalHeight || 0 }))
    const blocked = rows.flatMap((row) => [...row.querySelectorAll('.out-image.is-blocked')]).map((el) => ({ alt: el.querySelector('.out-image-alt')?.textContent || '', reason: el.querySelector('small')?.textContent || '' }))
    const text = rows.map((r) => r.textContent || '').join('\\n')
    return { figs, blocked, textKept: text.includes('Read image file ok.png'), oldPlaceholders: rows[1] ? rows[1].querySelectorAll('[data-out-image]').length : -1 }
  })()`)
  const toolCalls = await evaluate(`window.__apiCalls.filter((c) => c.source && c.source.type === 'tool-result')`)
  console.log('  tool:', JSON.stringify(tool), JSON.stringify(toolCalls))
  ok('工具结果图片经 session_image(tool-result, toolCallId, index) 读取并实际解码（64×48）', tool.figs.length === 1 && tool.figs[0].w === 64 && tool.figs[0].h === 48 &&
    toolCalls.length === 1 && toolCalls[0].source.toolCallId === 'call_img_1' && toolCalls[0].source.index === 0 && toolCalls[0].id === idA, JSON.stringify(tool.figs))
  ok('旧工具记录（无 t.images）不展示不请求；工具文本保留', tool.oldPlaceholders === 0 && tool.textKept && !toolCalls.some((c) => c.source.toolCallId === 'call_old'), JSON.stringify({ old: tool.oldPlaceholders, calls: toolCalls }))

  // ── 4. 跨会话同名、A→B→A 迟到响应 ─────────────────────────────────────────
  console.log('— 跨会话同名与迟到响应 —')
  await evaluate(`document.querySelector('#sidebar .session-row[data-session-id="${idB}"] [data-a="switch"]').click()`)
  await waitFor(async () => (await evaluate(`document.querySelectorAll('#messages [data-message="1"] .out-image-fig').length`)) >= 1, 8000)
  await sleep(500)
  const bState = await evaluate(`(() => {
    const fig = document.querySelector('#messages [data-message="1"] .out-image-fig')
    const img = fig?.querySelector('img')
    return { alt: fig?.querySelector('.out-image-alt')?.textContent || '', w: img?.naturalWidth || 0, h: img?.naturalHeight || 0, pending: document.querySelectorAll('#messages .out-image.is-pending').length, figs: document.querySelectorAll('#messages .out-image-fig').length }
  })()`)
  const bCalls = await evaluate(`window.__apiCalls.filter((c) => c.action === 'session_image' && c.id === ${JSON.stringify(idB)})`)
  console.log('  B:', JSON.stringify(bState), JSON.stringify(bCalls))
  ok('切到 B 后同名 same.png 发起自己的 session_image 请求并解码（80×80，不串 A 的 96×64）', bState.figs === 1 && bState.alt === '同图' && bState.w === 80 && bState.h === 80 && bState.pending === 0 &&
    bCalls.length >= 1 && bCalls.every((c) => c.id === idB) && bCalls.some((c) => c.source?.type === 'workspace' && c.source?.path === 'same.png'), JSON.stringify(bState))
  ok('B 页面无 A 的图片残留', bState.figs === 1 && !(await evaluate(`document.querySelector('#messages').innerText.includes('迟到')`)), '')
  // 切回 A（late.png 仍挂起）→ 释放迟到响应
  await evaluate(`document.querySelector('#sidebar .session-row[data-session-id="${idA}"] [data-a="switch"]').click()`)
  await sleep(700)
  const aBackPending = await evaluate(`({ pending: document.querySelectorAll('#messages .out-image.is-pending').length, figs: document.querySelectorAll('#messages .out-image-fig').length })`)
  ok('A→B→A 切回后迟到图仍 pending（不丢占位），其余图正常', aBackPending.pending === 1 && aBackPending.figs >= 3, JSON.stringify(aBackPending))
  const holdHit = await evaluate(`window.__holdRule?.hit === true`)
  ok('迟到用例确实挂起了真实响应', holdHit, String(holdHit))
  await evaluate(`sessionStorage.removeItem('__holdLate'); window.__holdRule?.release?.(); window.__holdRule = null`)
  await waitFor(async () => (await evaluate(`document.querySelectorAll('#messages [data-message="1"] .out-image-fig').length`)) >= 3, 8000)
  await sleep(400)
  const aBack = await evaluate(`(() => {
    const md = document.querySelector('#messages [data-message="1"] .md')
    const figs = [...md.querySelectorAll('.out-image-fig')].map((el) => ({ alt: el.querySelector('.out-image-alt')?.textContent || '', w: el.querySelector('img')?.naturalWidth || 0, h: el.querySelector('img')?.naturalHeight || 0 }))
    return { figs, pending: md.querySelectorAll('.out-image.is-pending').length }
  })()`)
  console.log('  A back:', JSON.stringify(aBack))
  ok('释放后迟到图正确回写 A（40×30，无残留 pending）', aBack.figs.length === 3 && aBack.figs[2].alt === '迟到' && aBack.figs[2].w === 40 && aBack.figs[2].h === 30 && aBack.pending === 0, JSON.stringify(aBack))
  ok('全流程无 preview_file 调用', (await evaluate(`window.__apiCalls.filter((c) => c.action === 'preview_file').length`)) === 0, '')

  // ── 5. 统一命令：ImageActions / ImageViewer 与模块缺失报错 ─────────────────
  console.log('— 统一命令与模块缺失 —')
  // 加入输入：真实 D addToInput
  await evaluate(`document.querySelector('#messages [data-message="1"] .md .out-image-fig [data-a="imageattach"]').click()`)
  await sleep(1200)
  const att = await evaluate(`(() => { const list = (typeof attList === 'function' ? attList() : []) || []; return { n: list.length, items: list.map((x) => ({ name: x.name, mimeType: x.mimeType, source: x.source, status: x.status })), chips: document.querySelectorAll('#attachments .att-chip').length } })()`)
  ok('加入输入经 D 的 ImageActions.addToInput 生成附件 chip', att.n === 1 && att.items[0].name === 'same.png' && att.items[0].status === 'ready' && att.chips >= 1, JSON.stringify(att))
  await evaluate(`document.querySelector('#messages [data-message="1"] .md .out-image-fig [data-a="imageattach"]').click()`)
  await sleep(700)
  const dup = await evaluate(`({ n: (typeof attList === 'function' ? attList() : []).length, toast: document.querySelector('#toast')?.textContent || '' })`)
  ok('重复加入去重（不产生第二个附件）', dup.n === 1 && /已在待发送附件中/.test(dup.toast), JSON.stringify(dup))
  // 复制：真实 D copyImage（成功或明确失败反馈）
  await evaluate(`document.querySelector('#messages [data-message="1"] .md .out-image-fig [data-a="imagecopy"]').click()`)
  await sleep(900)
  const cp = await evaluate(`document.querySelector('#toast')?.textContent || ''`)
  ok('复制图片给出真实反馈（成功或明确失败原因）', /已复制图片|复制图片失败/.test(cp), cp)
  // 模块缺失：明确报错、不落回退
  const missing = await evaluate(`(async () => {
    const saved = window.ImageActions; window.ImageActions = undefined
    const r1 = await window.OutputUI.addImage(document.querySelector('#messages [data-message="1"] .md .out-image-fig').dataset.outImage)
    const t1 = document.querySelector('#toast')?.textContent || ''
    window.ImageActions = saved
    const savedV = window.ImageViewer; window.ImageViewer = undefined
    const r2 = await window.OutputUI.openImage(document.querySelector('#messages [data-message="1"] .md .out-image-fig').dataset.outImage)
    const t2 = document.querySelector('#toast')?.textContent || ''
    window.ImageViewer = savedV
    return { r1, t1, r2, t2, n: (typeof attList === 'function' ? attList() : []).length }
  })()`)
  ok('ImageActions 缺失时明确报错且不重复写入附件', missing.r1?.ok === false && /图片操作组件未加载/.test(missing.t1) && missing.n === 1, JSON.stringify(missing))
  ok('ImageViewer 缺失时明确报错', missing.r2?.ok === false && /图片查看器未加载/.test(missing.t2), JSON.stringify(missing))
  // 资源来源：session_image(resource)，失败原因不透出路径
  const res = await evaluate(`(async () => {
    const r = window.OutputUI.resourceFromResource({ id: 'res-notowned', mimeType: 'image/png', name: 'r.png' }, ${JSON.stringify(idA)})
    const before = window.__apiCalls.length
    const out = await window.OutputUI.openImage(r)
    return { source: r?.source, key: r?.key, out, toast: document.querySelector('#toast')?.textContent || '', calls: window.__apiCalls.slice(before).filter((c) => c.action === 'session_image' || c.action === 'preview_file') }
  })()`)
  ok('资源型图片走 session_image(resource)，拒绝时不降级 preview_file', res.source === 'resource' && res.key.startsWith(idA + '|') &&
    res.calls.some((c) => c.action === 'session_image' && c.source?.type === 'resource' && c.source?.id === 'res-notowned') && !res.calls.some((c) => c.action === 'preview_file') && !/ENOENT|\/tmp/.test(res.toast), JSON.stringify(res))
  // 右栏查看器（真实 B ImageViewer）
  await evaluate(`document.querySelector('#messages [data-message="1"] .md .out-image-fig [data-a="outimgopen"]').click()`)
  await sleep(1000)
  const viewer = await evaluate(`(() => { const st = window.ImageViewer?.getState?.(); const img = document.querySelector('#inspector .pv-image-mode img'); return { shell: !!document.querySelector('#inspector .pv-shell.pv-image-mode'), n: st?.images?.length, index: st?.index, owner: st?.ownerSessionId, w: img?.naturalWidth || 0, panel: panelMode } })()`)
  ok('点击图片在右栏 ImageViewer 打开（同正文 3 张成组、owner 正确、主图已解码）', viewer.shell && viewer.panel === 'files' && viewer.n === 3 && viewer.index === 0 && viewer.owner === idA && viewer.w === 96, JSON.stringify(viewer))
  await evaluate(`window.wyrmClosePreview?.()`); await sleep(300)

  // ── 6. 刷新 A 可恢复 ──────────────────────────────────────────────────────
  console.log('— 刷新恢复 —')
  await send('Page.reload', {})
  await waitFor(async () => (await evaluate(`document.querySelectorAll('#messages [data-message="1"] .out-image-fig').length`)) >= 3, 10000)
  await sleep(500)
  const reloaded = await evaluate(`(() => { const md = document.querySelector('#messages [data-message="1"] .md'); return { figs: [...md.querySelectorAll('.out-image-fig')].map((el) => el.querySelector('img')?.naturalWidth || 0), pending: md.querySelectorAll('.out-image.is-pending').length } })()`)
  ok('刷新 A 后图片恢复（96/80/40 全部解码，无 pending）', JSON.stringify(reloaded.figs) === '[96,80,40]' && reloaded.pending === 0, JSON.stringify(reloaded))

  const realErrors = pageErrors.filter((e) => !/Failed to load resource/.test(e))
  ok('无页面脚本异常', realErrors.length === 0, JSON.stringify(realErrors))
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
} finally {
  await cleanup()
}
process.exit(fail ? 1 : 0)
