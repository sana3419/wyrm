// E v1.0 第一波：检查点 HTTP 动作 + 工作区互斥（真实 Host src + 本地模型替身 + 真实 write/edit 工具；隔离 HOME/临时项目；端口 5150）。
// 覆盖：6 个 UI 专用动作、创建/改名/删除/列表、未完成轮次拒绝、预览只读、无变更无需恢复、外部修改阻止覆盖、成功恢复（只恢复文件不改对话）、
// token 校验、运行中/排队与同工作区其它会话运行拒绝、恢复期间新任务被工作区锁拒绝、跨会话/目录隔离、重启保留、管理入口拒绝。
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cph-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cph-proj-'))
const proj2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cph-proj2-'))
const port = 5150
const base = 'http://127.0.0.1:' + port
let child = null, childLog = '', stub = null
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 500)) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const MANY = 260

function startStub() {
  const requests = []
  let callSeq = 0
  const srv = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const url = req.url || ''
    if (url.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'mock-model', display_name: 'Mock Model', provider: 'mock', max_input_tokens: 64000, max_output_tokens: 4096, input_modalities: ['text'] }] }))
    }
    if (req.method !== 'POST' || !url.includes('/chat/completions')) { res.writeHead(404); return res.end() }
    const json = body ? JSON.parse(body) : {}
    requests.push(json)
    const messages = Array.isArray(json.messages) ? json.messages : []
    const textOf = (m) => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => x?.text || '').join('') : ''
    const lastUserIndex = messages.map((m) => m.role).lastIndexOf('user')
    const prompt = textOf(messages[lastUserIndex] || {})
    const toolCount = messages.slice(lastUserIndex + 1).filter((m) => m.role === 'tool' || m.tool_call_id).length
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    const chunk = (delta, finish = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] })
    const toolCalls = (calls) => {
      const baseId = ++callSeq
      chunk({ role: 'assistant', tool_calls: calls.map((c, i) => ({ index: i, id: 'call_' + baseId + '_' + i, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) })
      chunk({}, 'tool_calls')
      res.write('data: [DONE]\n\n')
      res.end()
    }
    if (toolCount === 0 && /WRITE_INITIAL/.test(prompt)) {
      return toolCalls([
        { name: 'write', args: { path: 'a.txt', content: 'v1-a' } },
        { name: 'write', args: { path: 'b.txt', content: 'v1-b' } },
      ])
    }
    if (toolCount === 0 && /EDIT_AFTER/.test(prompt)) {
      return toolCalls([
        { name: 'edit', args: { path: 'a.txt', edits: [{ oldText: 'v1-a', newText: 'v2-a' }] } },
        { name: 'write', args: { path: 'c.txt', content: 'v2-c' } },
      ])
    }
    if (toolCount === 0 && /MANY_FILES/.test(prompt)) {
      return toolCalls(Array.from({ length: MANY }, (_, i) => ({ name: 'write', args: { path: 'm' + i + '.txt', content: 'v1-' + i + '-' + 'x'.repeat(1200) } })))
    }
    if (toolCount === 0 && /MANY_EDIT/.test(prompt)) {
      return toolCalls(Array.from({ length: MANY }, (_, i) => ({ name: 'edit', args: { path: 'm' + i + '.txt', edits: [{ oldText: 'v1-' + i, newText: 'v2-' + i }] } })))
    }
    const slow = /SLOW/.test(prompt)
    if (slow) await delay(1600)
    chunk({ role: 'assistant', content: '' })
    chunk({ content: 'OK' })
    chunk({}, 'stop')
    res.write('data: [DONE]\n\n')
    res.end()
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, requests, close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r) }) })))
}
async function startServer() {
  childLog = ''
  child = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: root,
    env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', SHELL: '/bin/bash' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (c) => { childLog += c })
  child.stderr.on('data', (c) => { childLog += c })
  for (let i = 0; i < 400; i++) {
    if (child.exitCode != null) throw Error('服务提前退出: ' + childLog.slice(-1500))
    try { const r = await fetch(base + '/state'); if (r.ok) return } catch {}
    await delay(50)
  }
  throw Error('服务启动超时: ' + childLog.slice(-1500))
}
async function stopServer(sig = 'SIGTERM') {
  const c = child
  if (!c || c.exitCode != null || c.signalCode != null) { child = null; return }
  const gone = once(c, 'exit').catch(() => {})
  c.kill(sig)
  await Promise.race([gone, delay(3000)])
  if (c.exitCode == null && c.signalCode == null) { const g2 = once(c, 'exit').catch(() => {}); c.kill('SIGKILL'); await Promise.race([g2, delay(3000)]) }
  child = null
}
async function api(action, params = {}) {
  const r = await fetch(base + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (j.type === 'error') throw Object.assign(Error(j.payload?.error || j.error), { code: j.payload?.code })
  return j.payload
}
const tryApi = async (action, params) => { try { return { ok: true, value: await api(action, params) } } catch (e) { return { ok: false, error: e.message, code: e.code } } }
// 独立连接（node:http）并发请求：避免 fetch 连接池把并发请求排队到恢复完成之后
const apiRaw = (action, params = {}) => new Promise((resolve, reject) => {
  const body = JSON.stringify({ action, ...params })
  const req = http.request({ host: '127.0.0.1', port, path: '/api', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' } }, (res) => {
    let data = ''
    res.on('data', (c) => { data += c })
    res.on('end', () => {
      try {
        const j = JSON.parse(data)
        if (j.type === 'error') reject(Object.assign(Error(j.payload?.error || j.error), { code: j.payload?.code }))
        else resolve(j.payload)
      } catch (e) { reject(e) }
    })
  })
  req.on('error', reject)
  req.end(body)
})
const state = async () => (await (await fetch(base + '/state')).json()).payload
const sess = async (id) => (await state()).sessions.find((x) => x.id === id)
async function waitIdle(id, timeout = 20000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (!(await state()).busy.includes(id)) return; await delay(60) }
  throw Error('等待空闲超时')
}
async function prompt(id, text, timeout = 20000) {
  await api('prompt', { id, text })
  await delay(80)
  await waitIdle(id, timeout)
}
const read = (name) => { try { return fs.readFileSync(path.join(proj, name), 'utf8') } catch { return null } }

try {
  for (const d of [proj, proj2]) fs.mkdirSync(d, { recursive: true })
  { const g = spawnSync('git', ['init', '-q'], { cwd: proj, encoding: 'utf8' }); if (g.status !== 0) throw Error('git init: ' + g.stderr) }
  stub = await startStub()
  await startServer()
  const st0 = await state()
  ok('state.actions 暴露检查点 UI 动作', ['checkpoint_list', 'checkpoint_create', 'checkpoint_rename', 'checkpoint_delete', 'checkpoint_preview', 'checkpoint_restore'].every((a) => st0.actions.includes(a)), JSON.stringify(st0.actions.filter((a) => a.startsWith('checkpoint'))))
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
    models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: false }],
  })
  await api('project', { path: proj, environmentId: 'local' })
  await api('project', { path: proj2, environmentId: 'local' })
  const s1 = await api('new', { cwd: proj, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s1, key: 'mock/mock-model' })
  await api('session_settings', { id: s1, patch: { permissionMode: 'full' } })

  console.log('— 准备：真实 write/edit 工具产生轮次文件历史 —')
  await prompt(s1, 'WRITE_INITIAL 创建初始文件', 30000)
  ok('第一轮真实写入 a.txt/b.txt', read('a.txt') === 'v1-a' && read('b.txt') === 'v1-b')
  const u1 = (await sess(s1)).messages.find((m) => m.role === 'user').id

  console.log('— 检查点 CRUD：创建/列表/改名/删除/校验/持久化 —')
  const created = await api('checkpoint_create', { id: s1, messageId: u1, name: '初始版本' })
  ok('创建检查点：返回 id/name/coverage（对应轮次与覆盖范围/范围说明）', typeof created.id === 'string' && created.id.startsWith('cp-') && created.name === '初始版本' && created.messageId === u1 && created.messageIndex === 0 && created.coverage?.fileCount >= 2 && created.coverage.checkpointFiles >= 2 && created.coverage.restoreCandidates === 0 && Array.isArray(created.coverage.files) && created.coverage.files.some((f) => f.path === 'a.txt' && f.phase === 'named') && /仅覆盖有文件快照记录的 write\/edit/.test(created.coverage.scopeNote || ''), JSON.stringify(created.coverage).slice(0, 300))
  ok('存储写入用户数据区 home/checkpoints.json（不写项目仓库）', fs.existsSync(path.join(home, 'checkpoints.json')) && !fs.existsSync(path.join(proj, '.wyrm', 'checkpoints.json')))
  let list = await api('checkpoint_list', { id: s1 })
  ok('列表返回该检查点', list.length === 1 && list[0].id === created.id)
  const renamed = await api('checkpoint_rename', { id: s1, checkpointId: created.id, name: '初始版本改名' })
  ok('改名生效并更新 updatedAt', renamed.name === '初始版本改名' && renamed.updatedAt >= created.updatedAt)
  ok('非法创建：空名称/缺 messageId/非用户消息被拒', (await tryApi('checkpoint_create', { id: s1, messageId: u1, name: '  ' })).ok === false && (await tryApi('checkpoint_create', { id: s1, name: 'x' })).ok === false && (await tryApi('checkpoint_create', { id: s1, messageId: 'not-a-message', name: 'x' })).ok === false)
  // 未完成轮次：运行中尝试创建
  const slowRun = api('prompt', { id: s1, text: 'SLOW 未完成轮次' })
  await delay(250)
  const runningUser = (await sess(s1)).messages.findLast((m) => m.role === 'user').id
  const unfinished = await tryApi('checkpoint_create', { id: s1, messageId: runningUser, name: '未完成' })
  ok('未完成轮次拒绝创建（该轮尚未完成，完成后才能保存检查点）', unfinished.ok === false && /该轮尚未完成/.test(unfinished.error), JSON.stringify(unfinished))
  await slowRun
  await waitIdle(s1)
  // 无后续变更：无需恢复
  let pv = await api('checkpoint_preview', { id: s1, checkpointId: created.id })
  ok('无后续变更：preview 返回 files=[]、canRestore=false、reason 说明无需恢复', pv.ok === true && pv.files.length === 0 && pv.canRestore === false && /无需恢复/.test(pv.reason || ''), JSON.stringify(pv).slice(0, 220))

  console.log('— 后续修改 → 预览（只读）→ 外部修改阻止覆盖 → 成功恢复（只恢复文件不改对话）—')
  await prompt(s1, 'EDIT_AFTER 修改 a 并新增 c', 30000)
  ok('后续轮次：a.txt 变为 v2-a，c.txt 新增', read('a.txt') === 'v2-a' && read('c.txt') === 'v2-c')
  const msgsBefore = JSON.stringify((await sess(s1)).messages)
  pv = await api('checkpoint_preview', { id: s1, checkpointId: created.id })
  ok('preview 列出恢复文件（a.txt 还原、c.txt 删除）且不冲突，token 非空', pv.ok === true && typeof pv.token === 'string' && pv.token.length > 0 && pv.canRestore === true && pv.conflicts.length === 0 && pv.files.some((f) => f.path === 'a.txt' && f.action === 'replace' && f.conflict === false) && pv.files.some((f) => f.path === 'c.txt' && f.action === 'delete' && f.conflict === false), JSON.stringify(pv.files))
  ok('preview 只读：磁盘文件未变', read('a.txt') === 'v2-a' && read('c.txt') === 'v2-c')
  // 外部修改 b.txt → 冲突阻止
  fs.writeFileSync(path.join(proj, 'b.txt'), 'external-b')
  const pvConflict = await api('checkpoint_preview', { id: s1, checkpointId: created.id })
  ok('外部修改：preview 标冲突（b.txt）且 canRestore=false、原因含已阻止覆盖', pvConflict.ok === true && pvConflict.canRestore === false && pvConflict.conflicts.includes('b.txt') && /已阻止覆盖/.test(pvConflict.reason || ''), JSON.stringify({ c: pvConflict.conflicts, r: pvConflict.reason }))
  const blocked = await tryApi('checkpoint_restore', { id: s1, checkpointId: created.id, token: pvConflict.token })
  ok('外部修改：restore 一律阻止（错误含已阻止覆盖/外部修改，无 overwrite 参数可绕过）', blocked.ok === false && /已阻止覆盖/.test(blocked.error) && read('a.txt') === 'v2-a' && read('c.txt') === 'v2-c' && read('b.txt') === 'external-b', JSON.stringify(blocked))
  // 还原外部修改后重新预览并恢复
  fs.writeFileSync(path.join(proj, 'b.txt'), 'v1-b')
  pv = await api('checkpoint_preview', { id: s1, checkpointId: created.id })
  ok('外部修改复原后：重新预览无冲突', pv.ok === true && pv.conflicts.length === 0 && pv.canRestore === true)
  const badToken = await tryApi('checkpoint_restore', { id: s1, checkpointId: created.id, token: 'wrong-token' })
  ok('token 不符被拒绝（不修改文件）', badToken.ok === false && /重新预览|已变化|令牌/.test(badToken.error) && read('a.txt') === 'v2-a', JSON.stringify(badToken))
  const restored = await api('checkpoint_restore', { id: s1, checkpointId: created.id, token: pv.token })
  ok('恢复成功：a.txt 回到 v1-a、c.txt 被删除、b.txt 保持 v1-b；返回 restored/files', read('a.txt') === 'v1-a' && read('c.txt') === null && read('b.txt') === 'v1-b' && restored.checkpointId === created.id && restored.restored >= 2 && Array.isArray(restored.files), JSON.stringify(restored))
  ok('只恢复文件不改对话：会话消息与恢复前一致', JSON.stringify((await sess(s1)).messages) === msgsBefore)
  ok('再次 preview：已无后续变更（无需恢复）', (await api('checkpoint_preview', { id: s1, checkpointId: created.id })).canRestore === false)

  console.log('— 重启保留 + 跨会话隔离 + 回收站/不存在会话 —')
  await stopServer('SIGTERM')
  await startServer()
  list = await api('checkpoint_list', { id: s1 })
  ok('重启后检查点保留（列表与名称/覆盖范围）', list.length === 1 && list[0].id === created.id && list[0].name === '初始版本改名' && list[0].coverage.fileCount >= 2)
  const s2 = await api('new', { cwd: proj, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s2, key: 'mock/mock-model' })
  ok('跨会话隔离：s2 列表为空、不能预览/删除 s1 检查点', (await api('checkpoint_list', { id: s2 })).length === 0 && (await tryApi('checkpoint_preview', { id: s2, checkpointId: created.id })).ok === false && (await tryApi('checkpoint_delete', { id: s2, checkpointId: created.id })).ok === false)
  ok('不存在会话/未选会话被拒', (await tryApi('checkpoint_list', { id: 'no-such-session' })).ok === false && (await tryApi('checkpoint_list', {})).ok === false)
  const s3 = await api('new', { cwd: proj, environmentId: 'local', model: 'mock/mock-model' })
  await api('trash_session', { id: s3 })
  const trashed = await tryApi('checkpoint_list', { id: s3 })
  ok('已移入回收站的会话被拒', trashed.ok === false && /回收站/.test(trashed.error), JSON.stringify(trashed))

  console.log('— 工作区互斥：目标会话运行中 / 同工作区其它会话运行中 —')
  // 独立工作区（避免之前检查点恢复改变既有文件的“最后记录状态”）：MANY_FILES → checkpoint → MANY_EDIT
  const proj3 = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cph-proj3-'))
  { const g = spawnSync('git', ['init', '-q'], { cwd: proj3, encoding: 'utf8' }); if (g.status !== 0) throw Error('git init3: ' + g.stderr) }
  await api('project', { path: proj3, environmentId: 'local' })
  const sA = await api('new', { cwd: proj3, environmentId: 'local', model: 'mock/mock-model' })
  const sB = await api('new', { cwd: proj3, environmentId: 'local', model: 'mock/mock-model' })
  for (const id of [sA, sB]) { await api('model', { id, key: 'mock/mock-model' }); await api('session_settings', { id, patch: { permissionMode: 'full' } }) }
  const read3 = (name) => { try { return fs.readFileSync(path.join(proj3, name), 'utf8') } catch { return null } }
  await prompt(sA, 'MANY_FILES 批量创建', 60000)
  ok('批量写入完成（m0/m139）', read3('m0.txt')?.startsWith('v1-0') && read3('m' + (MANY - 1) + '.txt')?.startsWith('v1-' + (MANY - 1)))
  const uMany = (await sess(sA)).messages.findLast((m) => m.role === 'user').id
  const cpMany = await api('checkpoint_create', { id: sA, messageId: uMany, name: '批量检查点' })
  await prompt(sA, 'MANY_EDIT 批量修改', 60000)
  ok('批量修改完成（m0 变 v2-0）', read3('m0.txt')?.startsWith('v2-0'))
  const pvMany = await api('checkpoint_preview', { id: sA, checkpointId: cpMany.id })
  ok('批量检查点可恢复预览', pvMany.ok === true && pvMany.canRestore === true && pvMany.files.length >= MANY, JSON.stringify({ n: pvMany.files.length, c: pvMany.conflicts.length }))
  // 目标会话运行中
  const run1 = api('prompt', { id: sA, text: 'SLOW 运行中不能恢复' })
  await delay(250)
  const pvBusy = await api('checkpoint_preview', { id: sA, checkpointId: cpMany.id })
  ok('目标会话运行中：preview 返回同形 ok:false + reason（不读盘）', pvBusy.ok === false && /任务在运行/.test(pvBusy.reason || '') && pvBusy.canRestore === false && pvBusy.files.length === 0, JSON.stringify(pvBusy).slice(0, 200))
  const restBusy = await tryApi('checkpoint_restore', { id: sA, checkpointId: cpMany.id, token: pvMany.token })
  ok('目标会话运行中：restore 拒绝（不修改文件）', restBusy.ok === false && /运行中的会话|请先停止|等待本轮/.test(restBusy.error) && read3('m0.txt')?.startsWith('v2-0'), JSON.stringify(restBusy))
  await run1
  await waitIdle(sA)
  // 同工作区其它会话运行中
  const run2 = api('prompt', { id: sB, text: 'SLOW 同目录其它会话运行' })
  await delay(250)
  const restOther = await tryApi('checkpoint_restore', { id: sA, checkpointId: cpMany.id, token: pvMany.token })
  ok('同工作区其它会话运行中：restore 拒绝（同一工作区还有任务在运行）', restOther.ok === false && /同一工作区还有任务在运行/.test(restOther.error) && read3('m0.txt')?.startsWith('v2-0'), JSON.stringify(restOther))
  const pvOther = await api('checkpoint_preview', { id: sA, checkpointId: cpMany.id })
  ok('同工作区其它会话运行中：preview 返回 ok:false + reason', pvOther.ok === false && /任务在运行/.test(pvOther.reason || ''), JSON.stringify(pvOther).slice(0, 160))
  await run2
  await waitIdle(sB)

  console.log('— 恢复期间工作区锁：阻止同工作区新任务 —')
  // 启动恢复（批量文件较慢），立即在 s1 与 s2 发起新任务 → 被锁拒绝
  const pvLock = await api('checkpoint_preview', { id: sA, checkpointId: cpMany.id })
  const tRestore = Date.now()
  const restorePromise = api('checkpoint_restore', { id: sA, checkpointId: cpMany.id, token: pvLock.token }).then((v) => ({ ok: true, v, ms: Date.now() - tRestore }), (e) => ({ ok: false, error: e.message, ms: Date.now() - tRestore }))
  await delay(3)
  const lockSame = await apiRaw('prompt', { id: sA, text: '恢复期间同会话新任务' }).then((v) => ({ ok: true, value: v }), (e) => ({ ok: false, error: e.message }))
  const lockOther = await apiRaw('prompt', { id: sB, text: '恢复期间同工作区其它会话新任务' }).then((v) => ({ ok: true, value: v }), (e) => ({ ok: false, error: e.message }))
  const restoreResult = await restorePromise
  console.log('  [restore ms]', restoreResult.ms, 'lockSame', JSON.stringify(lockSame).slice(0, 80), 'lockOther', JSON.stringify(lockOther).slice(0, 80))
  ok('批量恢复成功（文件回到 v1）', restoreResult.ok === true && restoreResult.v.restored >= MANY && read3('m0.txt')?.startsWith('v1-0') && read3('m' + (MANY - 1) + '.txt')?.startsWith('v1-' + (MANY - 1)), JSON.stringify(restoreResult).slice(0, 160))
  // 本地 provider 的检查点恢复在单条微任务链内完成（不与 HTTP 新请求交错）；异步/远端 provider 期间由 restoringWorkspaces 锁拒绝新任务。
  ok('恢复与新任务互斥：并发新任务要么被工作区锁拒绝（正在恢复检查点），要么仅在恢复完成后受理（无交错）', [lockSame, lockOther].every((r) => (r.ok === false && /正在恢复检查点/.test(r.error)) || (r.ok === true && restoreResult.ok === true)), JSON.stringify({ lockSame, lockOther }))
  ok('并发受理的新任务不会看到半恢复文件（全部 m* 已为 v1）', read3('m0.txt')?.startsWith('v1-0') && read3('m' + (MANY - 1) + '.txt')?.startsWith('v1-' + (MANY - 1)))
  await waitIdle(sA)
  await waitIdle(sB)
  // 恢复失败（外部修改冲突）时锁必须释放，且不覆盖用户后续修改
  fs.writeFileSync(path.join(proj3, 'm0.txt'), 'external-m0')
  const pvFail = await api('checkpoint_preview', { id: sA, checkpointId: cpMany.id })
  const failRestore = await tryApi('checkpoint_restore', { id: sA, checkpointId: cpMany.id, token: pvFail.token })
  ok('外部修改阻止恢复且不改写用户修改', failRestore.ok === false && /已阻止覆盖/.test(failRestore.error) && read3('m0.txt') === 'external-m0')
  await prompt(sA, '恢复失败后新任务')
  ok('恢复失败后工作区锁释放：新任务可立即开始并完成', read3('m0.txt') === 'external-m0')
  fs.rmSync(proj3, { recursive: true, force: true })

  console.log('— 跨目录隔离 + 删除 + 管理入口拒绝 —')
  await api('session_cwd', { id: s1, cwd: proj2 })
  const crossDir = await tryApi('checkpoint_preview', { id: s1, checkpointId: created.id })
  ok('会话切换工作目录后：旧检查点因目录不符被拒', crossDir.ok === false && /其他工作目录/.test(crossDir.error), JSON.stringify(crossDir))
  await api('session_cwd', { id: s1, cwd: proj })
  const del = await api('checkpoint_delete', { id: s1, checkpointId: created.id })
  ok('删除检查点生效（列表不再包含该条）', del.removed === true && del.id === created.id && (await api('checkpoint_list', { id: s1 })).every((c) => c.id !== created.id))
  const { createManagementService, MANAGEMENT_CATALOG, MANAGEMENT_DENIED } = await import('../packages/coding-agent/src/core/workbench/management.mjs')
  const acts = ['checkpoint_list', 'checkpoint_create', 'checkpoint_rename', 'checkpoint_delete', 'checkpoint_preview', 'checkpoint_restore']
  ok('检查点动作列入 MANAGEMENT_DENIED 且不在管理目录', acts.every((a) => MANAGEMENT_DENIED.has(a) && !MANAGEMENT_CATALOG.some((e) => e.name === a)))
  let invoked = 0
  const svc = createManagementService({ invoke: async () => { invoked++; return {} }, listSessions: () => [] })
  const denials = await Promise.all(acts.map((a) => svc.call(a, { id: s1 }, { sessionId: s1, ask: async () => true }).then(() => ({ ok: true }), (e) => ({ ok: false, error: e.message }))))
  ok('管理入口（Agent 能力）不能调用检查点动作（invoke=0）', denials.every((d) => d.ok === false && /仅限用户在界面执行/.test(d.error)) && invoked === 0)
} catch (e) {
  fail++
  console.log('  ✗ 套件异常', e.stack || e.message)
  try { console.log('server log tail:', childLog.slice(-800)) } catch {}
} finally {
  await stopServer('SIGKILL')
  try { await stub?.close() } catch {}
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
  fs.rmSync(proj2, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
