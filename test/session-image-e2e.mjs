// 受控位图读取回归（第二阶段图片闭环）：session_image（workspace / tool-result / resource 三类来源）
// 与 preview_file 的 workspaceOnly。随机端口、隔离临时 HOME/工作区、本地文件，不依赖/不重建 dist。
import { register } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

register('./hooks.mjs', import.meta.url)
const { SessionManager } = await import('../packages/coding-agent/src/core/session-manager.ts')
const { MANAGEMENT_DENIED, MANAGEMENT_CATALOG, createManagementService } = await import('../packages/coding-agent/src/core/workbench/management.mjs')

const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(ROOT)
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG = Buffer.from(PNG_B64, 'base64')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-session-image-'))
const home = path.join(tmp, 'home')
const ws = path.join(tmp, 'ws')
const outside = path.join(tmp, 'outside')
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(path.join(ws, 'sub'), { recursive: true }); fs.mkdirSync(outside, { recursive: true })
fs.writeFileSync(path.join(ws, 'img.png'), PNG)
fs.writeFileSync(path.join(ws, 'sub', 'nested.jpg'), PNG)
fs.writeFileSync(path.join(ws, 'note.txt'), 'not an image')
fs.writeFileSync(path.join(ws, 'vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
fs.writeFileSync(path.join(ws, 'big.png'), Buffer.alloc(9 * 1024 * 1024, 1))
fs.writeFileSync(path.join(outside, 'secret.png'), PNG)
fs.writeFileSync(path.join(home, 'models-dev.json'), '{}')

const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
let port = 0, base = '', child = null, childLog = ''
const startServer = async () => {
  childLog = ''
  child = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: ROOTP, env: { ...process.env, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (c) => { childLog += c }); child.stderr.on('data', (c) => { childLog += c })
  for (let i = 0; i < 600; i++) {
    if (child.exitCode != null) throw Error('server exited: ' + childLog)
    try { if ((await fetch(base + '/state')).ok) return } catch {}
    await delay(50)
  }
  throw Error('server not ready: ' + childLog)
}
const stopServer = async () => { if (!child || child.exitCode != null) return; child.kill('SIGTERM'); await Promise.race([once(child, 'exit'), delay(3000)]); if (child.exitCode == null) { child.kill('SIGKILL'); await once(child, 'exit').catch(() => {}) } }
const api = async (action, params = {}) => {
  const r = await fetch(base + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (j.type === 'error') throw Object.assign(Error(j.payload?.error || 'HTTP ' + r.status), { code: j.payload?.code })
  return j.payload
}
const expectError = async (action, params, re) => {
  try { const v = await api(action, params); throw Error('预期失败但成功: ' + JSON.stringify(v).slice(0, 120)) }
  catch (e) { if (re && !re.test(e.message)) throw Error('错误信息不符: ' + e.message); return e }
}
let pass = 0, fail = 0
const ok = (cond, msg) => { if (!cond) throw Error(msg); pass++; console.log('  ✓', msg) }
const runCase = async (name, fn) => { try { await fn() } catch (e) { fail++; console.log('  ✗', name, e.stack || e.message) } }

try {
  // 预置：一份带工具结果图片的 SDK 会话 JSONL（模拟 read 工具返回 image 块），写入 workspace.json。
  const mgr = SessionManager.create(ws, path.join(home, 'sessions'))
  mgr.appendMessage({ role: 'user', content: [{ type: 'text', text: '看图' }], timestamp: Date.now() })
  mgr.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'call-img-1', name: 'read', arguments: { path: 'img.png' } }], api: 'anthropic-messages', provider: 'mock', model: 'm', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'toolUse', timestamp: Date.now() })
  mgr.appendMessage({ role: 'toolResult', toolCallId: 'call-img-1', toolName: 'read', content: [{ type: 'text', text: 'Read image file img.png [image/png]' }, { type: 'image', data: PNG_B64, mimeType: 'image/png' }], isError: false, timestamp: Date.now() })
  mgr.appendMessage({ role: 'toolResult', toolCallId: 'call-svg-1', toolName: 'read', content: [{ type: 'image', data: Buffer.from('<svg/>').toString('base64'), mimeType: 'image/svg+xml' }], isError: false, timestamp: Date.now() })
  const sdkFile = mgr.getSessionFile()
  const sid = mgr.getSessionId()
  const now = Date.now()
  const sess = {
    id: sid, title: '图片会话', cwd: ws, updated: now, messages: [
      { id: 'm1', role: 'user', text: '看图', time: now, turnId: 't1' },
      { id: 'm2', role: 'assistant', text: '', time: now, turnId: 't1', tools: [
        { id: 'call-img-1', name: 'read', args: { path: 'img.png' }, output: 'Read image file img.png [image/png]', done: true, images: [{ index: 0, mimeType: 'image/png', size: PNG.length }] },
        { id: 'call-svg-1', name: 'read', args: { path: 'vector.svg' }, output: 'svg', done: true },
      ] },
    ], plan: [], children: [], runs: [], preferences: {}, file: sdkFile,
  }
  const fullSess = { ...structuredClone(sess), id: 'sess-full-1', title: '全权限会话', file: undefined, messages: [], preferences: { permissionMode: 'full' } }
  const otherSess = { ...structuredClone(sess), id: 'sess-other-1', title: '其他会话', file: undefined, messages: [], preferences: {} }
  fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({ sessions: [sess, fullSess, otherSess], config: { mode: 'ask', write: false, shell: false }, projects: [{ cwd: ws, name: 'ws' }] }))
  port = await freePort(); base = 'http://127.0.0.1:' + port
  await startServer()

  await runCase('UI 专用契约：session_image 对 UI 可用、不暴露为 Agent 管理操作', async () => {
    ok(MANAGEMENT_DENIED.has('session_image'), 'MANAGEMENT_DENIED 应含 session_image')
    ok(!MANAGEMENT_CATALOG.some((e) => e.name === 'session_image'), 'MANAGEMENT_CATALOG 不应收录 session_image（Agent 管理目录不可见）')
    const st = await (await fetch(base + '/state')).json()
    ok(st.payload.actions.includes('session_image'), 'data.actions 应声明 session_image（UI 动作表可用）')
    // UI 经 HTTP /api 可实际调用（返回位图 data URL）
    const viaHttp = await api('session_image', { id: sid, source: { type: 'workspace', path: 'img.png' } })
    ok(viaHttp.image === 'data:image/png;base64,' + PNG_B64, 'UI HTTP 调用应返回位图 data URL')
    // Agent 管理入口（wyrm_manage 同源 createManagementService.call）必须拒绝且不触发 invoke
    let invoked = 0
    const service = createManagementService({ invoke: async () => { invoked++; return { ok: true } }, listSessions: () => st.payload.sessions })
    const err = await service.call('session_image', { source: { type: 'workspace', path: 'img.png' } }, { sessionId: sid }).then(() => null, (e) => e)
    ok(!!err && /仅限用户在界面执行/.test(err.message), 'Agent 经 management 调用应被拒: ' + (err?.message || 'no error'))
    ok(invoked === 0, '被拒的 Agent 调用不得触发 invoke，实际 ' + invoked)
  })

  await runCase('workspace 来源：会话工作区内位图可读（含子目录）；full 模式仍拒绝外部/绝对/越界/file:/~/非位图/超限', async () => {
    const r1 = await api('session_image', { id: sid, source: { type: 'workspace', path: 'img.png' } })
    ok(r1.mime === 'image/png' && r1.size === PNG.length && r1.image === 'data:image/png;base64,' + PNG_B64, '根目录 png 应返回 data URL: ' + JSON.stringify({ m: r1.mime, s: r1.size }))
    const r2 = await api('session_image', { id: sid, source: { type: 'workspace', path: 'sub/nested.jpg' } })
    ok(r2.mime === 'image/jpeg' && r2.path === 'sub/nested.jpg', '子目录 jpg 应可读: ' + JSON.stringify(r2.path))
    // full 模式会话：外部文件也不得自动渲染
    await expectError('session_image', { id: 'sess-full-1', source: { type: 'workspace', path: path.join(outside, 'secret.png') } }, /仅支持会话工作区内的相对路径/)
    await expectError('session_image', { id: 'sess-full-1', source: { type: 'workspace', path: '../outside/secret.png' } }, /路径越出工作区|仅支持/)
    await expectError('session_image', { id: 'sess-full-1', source: { type: 'workspace', path: 'file://' + path.join(ws, 'img.png') } }, /仅支持会话工作区内的相对路径/)
    await expectError('session_image', { id: 'sess-full-1', source: { type: 'workspace', path: 'https://example.com/a.png' } }, /仅支持会话工作区内的相对路径/)
    await expectError('session_image', { id: 'sess-full-1', source: { type: 'workspace', path: '~/img.png' } }, /仅支持会话工作区内的相对路径/)
    // 工作区内：非位图 / svg / 超 8MB / 不存在
    await expectError('session_image', { id: sid, source: { type: 'workspace', path: 'note.txt' } }, /仅支持位图/)
    await expectError('session_image', { id: sid, source: { type: 'workspace', path: 'vector.svg' } }, /仅支持位图/)
    await expectError('session_image', { id: sid, source: { type: 'workspace', path: 'big.png' } }, /超过 8MB/)
    await expectError('session_image', { id: sid, source: { type: 'workspace', path: 'missing.png' } }, /ENOENT|不存在|no such/i)
    // 链接逃逸：工作区内符号链接指向外部 → realpath 校验拒绝
    try { fs.symlinkSync(path.join(outside, 'secret.png'), path.join(ws, 'link.png')) } catch {}
    await expectError('session_image', { id: 'sess-full-1', source: { type: 'workspace', path: 'link.png' } }, /路径越出工作区/)
  })

  await runCase('preview_file workspaceOnly：full 模式仍限工作区相对路径；不带该标记保持原行为', async () => {
    await expectError('preview_file', { id: 'sess-full-1', relativePath: path.join(outside, 'secret.png'), workspaceOnly: true }, /仅支持会话工作区内的相对路径/)
    await expectError('preview_file', { id: 'sess-full-1', relativePath: '../outside/secret.png', workspaceOnly: true }, /路径越出工作区/)
    const r = await api('preview_file', { id: 'sess-full-1', relativePath: 'img.png', workspaceOnly: true })
    ok(r.image === 'data:image/png;base64,' + PNG_B64, 'workspaceOnly 相对路径应返回 image data URI')
    const legacy = await api('preview_file', { id: 'sess-full-1', relativePath: path.join(outside, 'secret.png') })
    ok(legacy.image && legacy.binary === true, '不带 workspaceOnly 时 full 模式原有预览行为不变（显式用户操作）')
  })

  await runCase('tool-result 来源：按结构化 toolCallId 读会话记录中的图片块；无归属/非位图/越界索引拒绝', async () => {
    const r = await api('session_image', { id: sid, source: { type: 'tool-result', toolCallId: 'call-img-1' } })
    ok(r.mime === 'image/png' && r.size === PNG.length && r.image === 'data:image/png;base64,' + PNG_B64, '工具结果图片应可读: ' + JSON.stringify({ m: r.mime, s: r.size }))
    await expectError('session_image', { id: sid, source: { type: 'tool-result', toolCallId: 'call-unknown' } }, /不属于当前会话/)
    await expectError('session_image', { id: 'sess-full-1', source: { type: 'tool-result', toolCallId: 'call-img-1' } }, /不属于当前会话/)
    await expectError('session_image', { id: sid, source: { type: 'tool-result', toolCallId: 'call-img-1', index: 3 } }, /没有对应的图片/)
    await expectError('session_image', { id: sid, source: { type: 'tool-result', toolCallId: 'call-svg-1' } }, /不属于当前会话|仅支持位图/)
  })

  await runCase('resource 来源：仅当前会话 runs/消息拥有的 res-* 位图可读；其他会话/无归属资源拒绝', async () => {
    await api('flow_save', { workflow: { schema: 'wyrm-flow-v1', id: 'wf-img-mock', name: 'img-mock', nodes: [{ id: 'im', kind: 'image', params: { prompt: 'p', config: { mode: 'mock' } } }], edges: [] } })
    const run = await api('flow_run', { id: 'wf-img-mock', callerSessionId: sid, params: {} })
    const meta = run.outputs?.images?.[0]
    ok(meta && /^res-/.test(meta.id) && meta.mimeType === 'image/png', 'mock 图片节点应产出 res-* 资源: ' + JSON.stringify(meta && { id: meta.id, m: meta.mimeType }))
    const r = await api('session_image', { id: sid, source: { type: 'resource', id: meta.id } })
    ok(r.mime === 'image/png' && r.size === meta.size && /^data:image\/png;base64,/.test(r.image), '会话所属资源应可读: ' + JSON.stringify({ m: r.mime, s: r.size, expect: meta.size }))
    await expectError('session_image', { id: 'sess-other-1', source: { type: 'resource', id: meta.id } }, /不属于当前会话/)
    const loose = await api('media_image', { prompt: 'loose', config: { mode: 'mock' } })
    const looseMeta = loose.images?.[0]
    ok(looseMeta && /^res-/.test(looseMeta.id), 'media_image 应返回 res-*')
    await expectError('session_image', { id: sid, source: { type: 'resource', id: looseMeta.id } }, /不属于当前会话/)
    await expectError('session_image', { id: sid, source: { type: 'resource', id: 'res-not-exist' } }, /不属于当前会话/)
  })

  await runCase('不持久化 base64：session_image 不改写 workspace.json，状态中无 data:image/图片 base64', async () => {
    const wf = path.join(home, 'workspace.json')
    await delay(600) // 等上一条用例触发的 250ms 防抖保存落盘
    const before = fs.readFileSync(wf, 'utf8')
    await api('session_image', { id: sid, source: { type: 'workspace', path: 'img.png' } })
    await api('session_image', { id: sid, source: { type: 'tool-result', toolCallId: 'call-img-1' } })
    await delay(300)
    const after = fs.readFileSync(wf, 'utf8')
    ok(before === after, 'session_image 不应触发/改变 workspace.json')
    ok(!after.includes('data:image') && !after.includes(PNG_B64.slice(0, 40)), 'workspace.json 中不应出现图片 data URL/base64')
  })
} finally {
  await stopServer()
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
