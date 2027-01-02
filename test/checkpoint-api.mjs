// v1.0 第一波 · B：检查点真实 Host 独立服务联调（src 后端，隔离 HOME/临时项目，端口 5120–5129）。
// 验证 E 的 http.mjs checkpoint_* 动作 + B 模块：创建/预览/恢复/外部修改阻止/重启/在途作业互斥/跨会话隔离。
import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const net = await import('node:net')
const fh = await import(ROOT + 'packages/coding-agent/src/core/tools/file-history.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cpapi-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cpapi-proj-'))
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, typeof x === 'string' ? x : JSON.stringify(x).slice(0, 500)) } }
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const read = (rel) => fs.existsSync(path.join(proj, rel)) ? fs.readFileSync(path.join(proj, rel), 'utf8') : null
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const sA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const sB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
let host = null, log = '', port = 0
const api = async (action, params = {}, id = sA) => {
  const r = await fetch('http://127.0.0.1:' + port + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, action, ...params }), signal: AbortSignal.timeout(20000) })
  const j = await r.json()
  if (j.type === 'error' || !r.ok) throw Object.assign(Error(j.payload?.error || ('HTTP ' + r.status)), { code: j.payload?.code })
  return j.payload
}
const expectErr = async (label, re, fn) => { let m = ''; try { await fn() } catch (e) { m = e.message } ok(label, re.test(m), m) }
async function startHost() {
  port = await new Promise((resolve, reject) => {
    const tryPort = (p) => { const srv = net.createServer(); srv.once('error', () => p < 5129 ? tryPort(p + 1) : reject(Error('5120–5129 端口均被占用'))); srv.listen(p, '127.0.0.1', () => srv.close(() => resolve(p))) }; tryPort(5120)
  })
  host = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], { cwd: path.resolve(ROOT.replace('file://', '')), env: { ...process.env, HOME: home, USERPROFILE: home, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0', SHELL: '/bin/bash' }, stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', (c) => { log += c }); host.stderr.on('data', (c) => { log += c })
  for (let i = 0; i < 300; i++) { if (host.exitCode != null) throw Error('Host 提前退出: ' + log.slice(-1500)); try { if ((await fetch('http://127.0.0.1:' + port + '/state')).ok) return } catch {} ; await delay(100) }
  throw Error('Host 启动超时: ' + log.slice(-1500))
}
async function stopHost() { if (!host || host.exitCode != null) return; host.kill('SIGTERM'); await Promise.race([once(host, 'exit'), delay(3000)]); if (host.exitCode == null) { host.kill('SIGKILL'); await once(host, 'exit').catch(() => {}) } host = null }
try {
  // 预置真实文件快照记录（与运行期同一 file-history 模块）：第 1 轮 a.txt v0→v1；第 2 轮 a.txt v1→v2、新增 b.txt
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v0\n')
  const mkTurn = async (n, files) => {
    const msg = { id: uid(n), role: 'user', text: 'turn ' + n, turnId: 'turn-' + n, fileHistory: { cwd: proj, environmentId: 'local', files: [] } }
    await fh.withFileHistory(home, msg, async () => { for (const [rel, c] of Object.entries(files)) await fh.recordedWrite(path.join(proj, rel), c) }, undefined)
    msg.turnChanges = fh.finishTurnChanges(home, msg, [])
    return msg
  }
  const m1 = await mkTurn(1, { 'a.txt': 'v1\n' })
  const m2 = await mkTurn(2, { 'a.txt': 'v2\n', 'b.txt': 'new\n' })
  const mkSess = (id, title, messages) => ({ id, title, cwd: proj, updated: Date.now(), activityAt: Date.now(), createdAt: Date.now() - 60000, deletedAt: null, sectionId: null, pinOrder: null, sortOrder: 0, manualTitle: false, pinnedAt: null, archivedAt: null, resultRevision: 0, readRevision: 0, preferences: {}, model: '', messages, plan: [], planRevision: 0, children: [], runs: [] })
  fs.writeFileSync(path.join(home, 'workspace.json'), JSON.stringify({ sessions: [mkSess(sA, '检查点联调', [m1, { id: uid(101), role: 'assistant', text: 'ok' }, m2, { id: uid(102), role: 'assistant', text: 'ok' }]), mkSess(sB, '另一会话', [{ role: 'user', text: 'hi' }])], config: { mode: 'ask', write: false, shell: false }, projects: [{ cwd: proj, name: 'cp-proj' }] }, null, 2))
  await startHost()

  console.log('— 创建/列表/预检（真实 Host 动作）—')
  const cp1 = await api('checkpoint_create', { messageId: m1.id, name: '第一轮后' })
  ok('checkpoint_create：命名轮完成后创建成功，含覆盖范围与命名时版本语义', cp1.id?.startsWith('cp-') && cp1.name === '第一轮后' && cp1.messageId === m1.id && cp1.coverage?.scopeNote?.includes('命名轮完成时的版本'), cp1)
  const list1 = await api('checkpoint_list')
  ok('checkpoint_list：当前会话列出 1 个；其他会话为空（会话隔离）', list1.length === 1 && list1[0].id === cp1.id && (await api('checkpoint_list', {}, sB)).length === 0, list1)
  await expectErr('未完成/非用户消息不能创建', /轮次不存在/, () => api('checkpoint_create', { messageId: uid(101), name: 'x' }))
  const cp2 = await api('checkpoint_create', { messageId: m2.id, name: '第二轮后' })
  const p2 = await api('checkpoint_preview', { checkpointId: cp2.id })
  ok('cp2（最后一轮后）无后续变更：不倒退（canRestore=false，原因无需恢复）', p2.ok === true && p2.canRestore === false && p2.files.length === 0 && p2.reason.includes('没有记录到文件变更'), p2)
  await expectErr('无后续变更时 checkpoint_restore 被拒且文件不变', /无需恢复/, () => api('checkpoint_restore', { checkpointId: cp2.id, token: p2.token }))
  ok('拒绝后文件仍为 a=v2、b=new', read('a.txt') === 'v2\n' && read('b.txt') === 'new\n')

  console.log('— 命名点恢复：只恢复该快照对应文件，不覆盖后续外部内容 —')
  const p1 = await api('checkpoint_preview', { checkpointId: cp1.id })
  ok('checkpoint_preview cp1：a.txt→命名时版本 v1（非轮前 v0）、b.txt 删除，可恢复', p1.ok && p1.canRestore && p1.token && p1.files.find((f) => f.path === 'a.txt')?.action === 'replace' && p1.files.find((f) => f.path === 'b.txt')?.action === 'delete' && p1.conflicts.length === 0, p1)
  fs.writeFileSync(path.join(proj, 'c.txt'), 'keep-me\n') // 未被文件快照记录的外部文件
  const r1 = await api('checkpoint_restore', { checkpointId: cp1.id, token: p1.token })
  ok('checkpoint_restore：a.txt=v1、b.txt 删除；未记录的外部文件 c.txt 原样保留', r1.restored === 2 && read('a.txt') === 'v1\n' && read('b.txt') === null && read('c.txt') === 'keep-me\n', { r1, a: read('a.txt'), b: read('b.txt'), c: read('c.txt') })
  const p1b = await api('checkpoint_preview', { checkpointId: cp1.id })
  ok('恢复后二次预览：无需恢复（canRestore=false）', p1b.ok && p1b.canRestore === false && p1b.files.length === 0, p1b)

  console.log('— 使用命名点后再次编辑：不覆盖后续外部内容 —')
  fs.writeFileSync(path.join(proj, 'a.txt'), 'user-edit-after-checkpoint\n')
  fs.writeFileSync(path.join(proj, 'd.txt'), 'new-external\n')
  const p1c = await api('checkpoint_preview', { checkpointId: cp1.id })
  ok('再次编辑后预览：检测到 a.txt 外部修改 → 冲突并禁止恢复（不覆盖外部内容）', p1c.ok && p1c.canRestore === false && p1c.conflicts.includes('a.txt') && p1c.reason.includes('已阻止覆盖'), p1c)
  await expectErr('再次编辑后确认恢复被拒（原样透传「已阻止覆盖」）', /已阻止覆盖/, () => api('checkpoint_restore', { checkpointId: cp1.id, token: p1c.token }))
  ok('外部编辑未被覆盖：a=user-edit、c/d 外部文件均原样保留', read('a.txt') === 'user-edit-after-checkpoint\n' && read('c.txt') === 'keep-me\n' && read('d.txt') === 'new-external\n')
  await expectErr('缺少预览令牌被拒', /缺少恢复预览令牌/, () => api('checkpoint_restore', { checkpointId: cp1.id }))

  console.log('— 重启后还原 —')
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v2\n'); fs.writeFileSync(path.join(proj, 'b.txt'), 'new\n') // 回到最后记录状态（冲突解除）
  await stopHost(); await startHost()
  const listAfterRestart = await api('checkpoint_list')
  ok('重启后检查点保留（名称/轮次/覆盖范围）', listAfterRestart.length === 2 && listAfterRestart.find((x) => x.id === cp1.id)?.name === '第一轮后', listAfterRestart.map((x) => x.name))
  const p1r = await api('checkpoint_preview', { checkpointId: cp1.id })
  await expectErr('过期预览令牌被拒（请重新预览）且不写文件', /请重新预览/, () => api('checkpoint_restore', { checkpointId: cp1.id, token: 'stale' }))
  ok('令牌不符后文件未变（a=v2、b=new）', read('a.txt') === 'v2\n' && read('b.txt') === 'new\n')
  const r1r = await api('checkpoint_restore', { checkpointId: cp1.id, token: p1r.token })
  ok('重启后预览并恢复：a.txt=v1、b.txt 删除，外部 c/d 仍保留', p1r.canRestore && r1r.restored === 2 && read('a.txt') === 'v1\n' && read('b.txt') === null && read('c.txt') === 'keep-me\n' && read('d.txt') === 'new-external\n', { p1r, r1r })

  console.log('— 同工作区在途作业互斥 / 跨会话隔离 / 删除 —')
  const wf = { schema: 'wyrm-flow-v1', id: 'wf-cp-busy', name: 'busy', nodes: [{ id: 'w', kind: 'wait', params: { ms: 8000 } }], edges: [] }
  await api('flow_save', { workflow: wf })
  fs.writeFileSync(path.join(proj, 'a.txt'), 'v2\n')
  const busyRunId = 'fr-cp-busy-' + Date.now()
  const busyPromise = api('flow_run', { runId: busyRunId, workflow: wf, params: {}, environmentId: 'local', cwd: proj }).catch((e) => e)
  let running = false
  for (let i = 0; i < 60; i++) { const rec = await api('flow_run_get', { runId: busyRunId }).catch(() => null); if (rec?.status === 'running') { running = true; break } await delay(100) }
  const busyPreview = await api('checkpoint_preview', { checkpointId: cp1.id })
  ok('同会话有在途作业：checkpoint_preview 返回同形忙碌结果（不读盘不恢复）', running && busyPreview.ok === false && busyPreview.canRestore === false && busyPreview.files.length === 0 && busyPreview.reason.includes('同一工作区还有任务在运行'), busyPreview)
  await expectErr('同会话有在途作业：checkpoint_restore 被拒（运行中不能恢复）', /运行中|同一工作区还有任务在运行/, () => api('checkpoint_restore', { checkpointId: cp1.id, token: p1r.token }))
  ok('被拒后文件未被改动（a 仍为 v2）', read('a.txt') === 'v2\n')
  await api('flow_cancel', { runId: busyRunId }).catch(() => {})
  await busyPromise
  await delay(300)
  const afterBusy = await api('checkpoint_preview', { checkpointId: cp1.id })
  ok('停止在途作业后预览恢复可用', afterBusy.ok === true && afterBusy.canRestore === true, afterBusy)
  await expectErr('其他会话不能预览/恢复该检查点', /不属于当前会话|不存在/, () => api('checkpoint_preview', { checkpointId: cp1.id }, sB))
  const del = await api('checkpoint_delete', { checkpointId: cp2.id })
  ok('checkpoint_delete 删除指定检查点（其余保留）', del.removed === true && (await api('checkpoint_list')).map((x) => x.id).join(',') === cp1.id)
  await expectErr('已移入回收站/不存在的会话被拒', /会话|不存在/, () => api('checkpoint_list', {}, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'))
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  await stopHost()
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true })
}
console.log('结果: ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
