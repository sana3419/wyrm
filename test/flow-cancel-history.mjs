// E 后端：Flow 精确取消（flow_cancel）/ 恢复状态门控 / 旧 history·resume 分流 / 重启归一化与历史补录。
// 隔离 HOME/WYRM_HOME/临时项目/本地无副作用流程（wait/code/approval/set）；src 后端；端口 4955；不访问网络/真实数据。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fch-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fch-proj-'))
const counter = path.join(proj, 'counter.log')
const port = 4955
const base = 'http://127.0.0.1:' + port
let child = null
let childLog = ''
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 500)) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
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
    if (child.exitCode != null) throw Error('测试服务提前退出: ' + childLog.slice(-1500))
    try { const r = await fetch(base + '/state'); if (r.ok) return } catch {}
    await delay(50)
  }
  throw Error('测试服务启动超时: ' + childLog.slice(-1500))
}
async function stopServer(sig = 'SIGTERM') {
  const c = child
  if (!c || c.exitCode != null || c.signalCode != null) { child = null; return }
  const gone = once(c, 'exit').catch(() => {})
  c.kill(sig)
  await Promise.race([gone, delay(3000)])
  if (c.exitCode == null && c.signalCode == null) {
    const gone2 = once(c, 'exit').catch(() => {})
    c.kill('SIGKILL')
    await Promise.race([gone2, delay(3000)])
  }
  child = null
}
async function api(action, params = {}) {
  const r = await fetch(base + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (j.type === 'error') throw Object.assign(Error(j.payload?.error || j.error), { code: j.payload?.code })
  return j.payload
}
const tryApi = async (action, params) => { try { return { ok: true, value: await api(action, params) } } catch (e) { return { ok: false, error: e.message, code: e.code } } }
const state = async () => (await (await fetch(base + '/state')).json()).payload
const sess = async (id) => (await state()).sessions.find((x) => x.id === id)
const runRec = (rid) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'flow-runs', rid, 'run.json'), 'utf8')) } catch { return null } }
const waitRun = async (runId, statuses, tries = 200) => {
  let r = null
  for (let i = 0; i < tries; i++) { await delay(50); r = await api('flow_run_get', { runId }); if (r && statuses.includes(r.status)) return r }
  throw Error(`run ${runId} 未到状态 ${statuses}: ` + JSON.stringify(r && { status: r.status, error: r.error }))
}
const waitBusyClear = async (sid, tries = 200) => { for (let i = 0; i < tries; i++) { if (!(await state()).busy.includes(sid)) return true; await delay(50) } return false }
const flow = (id, nodes, edges = []) => ({ schema: 'wyrm-flow-v1', id, name: id, nodes, edges })
const counterCode = (mark) => `import fs from 'node:fs'\nexport async function main() { fs.appendFileSync(${JSON.stringify(counter)}, ${JSON.stringify(mark)} + '\\n'); return { ran: ${JSON.stringify(mark)} } }`
const counterLines = () => { try { return fs.readFileSync(counter, 'utf8').trim().split('\n').filter(Boolean) } catch { return [] } }
const wfWait = (id, ms) => flow(id, [{ id: 'w', kind: 'wait', params: { ms } }])
const wfApproval = (id) => flow(id, [
  { id: 'c1', kind: 'code', params: { language: 'javascript', code: counterCode('c1') } },
  { id: 'h', kind: 'human', params: { prompt: '确认？' } },
  { id: 's', kind: 'set', params: { value: 'DONE' } },
], [{ from: 'c1', to: 'h' }, { from: 'h', to: 's' }])
const wfCounter = (id) => flow(id, [{ id: 'c', kind: 'code', params: { language: 'javascript', code: counterCode('run') } }])
const wfModel = (id) => flow(id, [{ id: 'm', kind: 'model', params: { prompt: 'hi' } }])
const raw = (action, params = {}) => fetch(base + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) }).then(async (r) => { const j = await r.json(); return j.type === 'error' ? { ok: false, payload: j.payload } : { ok: true, payload: j.payload } })

try {
  await startServer()
  await api('project', { path: proj, environmentId: 'local' })
  const s1 = await api('new', { cwd: proj, environmentId: 'local' })
  const s2 = await api('new', { cwd: proj, environmentId: 'local' })
  for (const wf of [wfWait('wf-wait-long', 4000), wfWait('wf-wait-short', 500), wfApproval('wf-approval'), wfCounter('wf-counter'), wfModel('wf-model')]) await api('flow_save', { workflow: wf })

  console.log('— flow_cancel：会话附着运行精确取消 —')
  {
    const runId = 'fr-cancel-s1'
    const pending = api('flow_run', { id: s1, runId, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(runId, ['running'])
    const res = await api('flow_cancel', { id: s1, runId })
    ok('flow_cancel 接收取消请求：cancelled:true/accepted:true/status:cancelling', res.cancelled === true && res.accepted === true && res.status === 'cancelling' && res.runId === runId, JSON.stringify(res))
    const err = await pending
    ok('flow_cancel 后 flow_run 以 ECANCELLED 返回', err.ok === false && err.code === 'ECANCELLED', JSON.stringify(err))
    const r = await waitRun(runId, ['cancelled'])
    ok('运行记录落 cancelled + cancelledAt（真实终止以记录终态为准）', r.status === 'cancelled' && typeof r.cancelledAt === 'number', JSON.stringify({ s: r.status, c: r.cancelledAt }))
    ok('会话 busy 在引擎结束后清空、stopped=true、消息“工作流已停止。”且无“已完成”', await waitBusyClear(s1) && (await sess(s1)).stopped === true && (await sess(s1)).messages.some((m) => (m.text || '').includes('工作流已停止')) && !(await sess(s1)).messages.some((m) => (m.text || '').includes('工作流已完成')))
    const again = await api('flow_cancel', { id: s1, runId })
    ok('已取消运行再次取消：幂等返回 cancelled:false/status:cancelled', again.cancelled === false && again.status === 'cancelled', JSON.stringify(again))
  }

  console.log('— flow_cancel：无会话画布运行也能按 runId 停止（首个异步操作前占位）—')
  {
    const runId = 'fr-cancel-sessless'
    const pending = api('flow_run', { runId, workflow: wfWait('wf-wait-long', 4000), environmentId: 'local', cwd: proj, params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    // 不等待运行文件出现，立即按 runId 取消（验证占位早于任何异步落盘）。
    const res = await api('flow_cancel', { runId })
    ok('无会话运行凭 runId 即可取消（无需会话上下文）', res.cancelled === true && res.accepted === true, JSON.stringify(res))
    const err = await pending
    ok('无会话运行取消后 flow_run 以 ECANCELLED 返回', err.ok === false && err.code === 'ECANCELLED', JSON.stringify(err))
    const r = await waitRun(runId, ['cancelled'])
    ok('无会话运行记录落 cancelled 且不写入任何会话', r.status === 'cancelled' && !(await sess(s1)).runs.some((x) => (x.id ?? x) === runId) && !(await sess(s2)).runs.some((x) => (x.id ?? x) === runId))
  }

  console.log('— 归属校验：跨会话 / 无会话 / 环境不符 / 不存在 —')
  {
    const runId = 'fr-owner-s1'
    const pending = api('flow_run', { id: s1, runId, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(runId, ['running'])
    const cross = await tryApi('flow_cancel', { id: s2, runId })
    ok('跨会话取消被拒绝（该运行属于其他会话）', cross.ok === false && /属于其他会话/.test(cross.error), JSON.stringify(cross))
    const noSession = await tryApi('flow_cancel', { runId })
    ok('有会话归属的运行不带会话不能取消', noSession.ok === false && /属于其他会话/.test(noSession.error), JSON.stringify(noSession))
    const badEnv = await tryApi('flow_cancel', { id: s1, runId, environmentId: 'remote-x' })
    ok('显式环境不一致被拒绝', badEnv.ok === false && /运行环境不一致/.test(badEnv.error), JSON.stringify(badEnv))
    ok('被拒绝的取消请求不影响运行（仍在运行）', (await api('flow_run_get', { runId })).status === 'running')
    const good = await tryApi('flow_cancel', { id: s1, runId, environmentId: 'local' })
    ok('归属+环境匹配时取消成功', good.ok === true && good.value.cancelled === true, JSON.stringify(good))
    await pending
    await waitRun(runId, ['cancelled'])
    const missing = await tryApi('flow_cancel', { id: s1, runId: 'fr-no-such-run' })
    ok('不存在的 runId 报「运行不存在」', missing.ok === false && /运行不存在/.test(missing.error), JSON.stringify(missing))
  }

  console.log('— 并发与重复 runId：不覆盖控制器、跨会话不能复用 —')
  {
    const runId = 'fr-dup-same'
    const wf = wfWait('wf-wait-long', 4000)
    let s1Settled = false, s2Settled = false
    const p1 = api('flow_run', { id: s1, runId, workflow: wf, params: {} }).then((v) => { s1Settled = true; return { ok: true, v } }, (e) => { s1Settled = true; return { ok: false, error: e.message, code: e.code } })
    const p2 = api('flow_run', { id: s2, runId, workflow: wf, params: {} }).then((v) => { s2Settled = true; return { ok: true, v } }, (e) => { s2Settled = true; return { ok: false, error: e.message, code: e.code } })
    // 胜者的 HTTP 请求会一直挂到运行结束；只需等到其中一个（EEXIST 失败者）立即落定。
    for (let i = 0; i < 100 && !(s1Settled || s2Settled); i++) await delay(30)
    await delay(120)
    const winnerIsS1 = !s1Settled && s2Settled
    const winnerIsS2 = !s2Settled && s1Settled
    ok('同 runId 并发新建只有一个成功（另一请求立即 EEXIST）', winnerIsS1 || winnerIsS2, JSON.stringify({ s1Settled, s2Settled }))
    ok('成功者登记在真实归属会话（另一会话 busy 不含该任务）', (await state()).busy.includes(winnerIsS1 ? s1 : s2) && !(await state()).busy.includes(winnerIsS1 ? s2 : s1), JSON.stringify((await state()).busy))
    const wrongSession = winnerIsS1 ? s2 : s1
    const cross = await tryApi('flow_cancel', { id: wrongSession, runId })
    ok('非归属会话不能取消该运行', cross.ok === false && /属于其他会话/.test(cross.error), JSON.stringify(cross))
    const cancel = await tryApi('flow_cancel', { id: winnerIsS1 ? s1 : s2, runId })
    ok('归属会话取消成功', cancel.ok === true && cancel.value.cancelled === true, JSON.stringify(cancel))
    const [a, b] = await Promise.all([p1, p2])
    const dupResult = a.code === 'EEXIST' ? a : b
    ok('并发结果：胜者 ECANCELLED、失败者 EEXIST', [a.code, b.code].sort().join(',') === 'ECANCELLED,EEXIST' && /运行 ID 已存在/.test(dupResult.error), JSON.stringify({ a, b }))
    await waitRun(runId, ['cancelled'])
    // 无会话重复新建同 runId（活动期间）→ EEXIST
    const slId = 'fr-dup-sessless'
    const sl = api('flow_run', { runId: slId, workflow: wf, environmentId: 'local', cwd: proj, params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(slId, ['running'])
    const dup = await tryApi('flow_run', { runId: slId, workflow: wf, environmentId: 'local', cwd: proj, params: {} })
    ok('活动中的无会话运行同 runId 不能重复新建', dup.ok === false && dup.code === 'EEXIST', JSON.stringify(dup))
    await api('flow_cancel', { runId: slId })
    await sl
    await waitRun(slId, ['cancelled'])
  }

  console.log('— 过期 ID / 晚到取消不得影响新任务；stop 带 runId 防误停 —')
  {
    const oldId = 'fr-old-completed'
    const oldRun = await api('flow_run', { id: s1, runId: oldId, workflow: wfWait('wf-wait-short', 300), params: {} })
    ok('旧运行完成', runRec(oldId)?.status === 'completed')
    const activeId = 'fr-new-active'
    const pending = api('flow_run', { id: s1, runId: activeId, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(activeId, ['running'])
    const late = await api('flow_cancel', { id: s1, runId: oldId })
    ok('过期 runId 取消返回 cancelled:false/status:completed（不影响新任务）', late.cancelled === false && late.status === 'completed', JSON.stringify(late))
    ok('新任务仍在运行', (await api('flow_run_get', { runId: activeId })).status === 'running')
    const staleStop = await tryApi('stop', { id: s1, runId: oldId })
    ok('stop 带过期 runId 被拒绝（该运行不在当前会话运行中）', staleStop.ok === false && /不在当前会话运行中/.test(staleStop.error), JSON.stringify(staleStop))
    ok('被拒绝的 stop 不影响新任务', (await api('flow_run_get', { runId: activeId })).status === 'running')
    const goodStop = await tryApi('stop', { id: s1, runId: activeId })
    ok('stop 带当前 runId 可停止会话内该运行', goodStop.ok === true && (await pending).code === 'ECANCELLED', JSON.stringify(goodStop))
    await waitRun(activeId, ['cancelled'])
    await waitBusyClear(s1)
    // 取消后启动新任务，再对旧 runId 发晚到取消
    const runA = 'fr-late-A', runB = 'fr-late-B'
    const pa = api('flow_run', { id: s1, runId: runA, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(runA, ['running'])
    await api('flow_cancel', { id: s1, runId: runA })
    await pa
    await waitRun(runA, ['cancelled'])
    await waitBusyClear(s1)
    const pb = api('flow_run', { id: s1, runId: runB, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(runB, ['running'])
    const lateA = await api('flow_cancel', { id: s1, runId: runA })
    ok('新任务运行中对旧 runId 晚到取消：返回终态且新任务继续运行', lateA.cancelled === false && lateA.status === 'cancelled' && (await api('flow_run_get', { runId: runB })).status === 'running', JSON.stringify(lateA))
    await api('flow_cancel', { id: s1, runId: runB })
    await pb
    await waitRun(runB, ['cancelled'])
    await waitBusyClear(s1)
  }

  console.log('— 取消请求被接收 ≠ 引擎已终止（终态以记录为准）—')
  {
    const runId = 'fr-cancel-record'
    const pending = api('flow_run', { id: s1, runId, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(runId, ['running'])
    const res = await api('flow_cancel', { id: s1, runId })
    ok('取消响应不宣称已完成终止（accepted/cancelling，而非 completed）', res.cancelled === true && res.status === 'cancelling' && !('completed' in res), JSON.stringify(res))
    const err = await pending
    ok('flow_run 以 ECANCELLED 返回后记录进入 cancelled 终态', err.code === 'ECANCELLED' && (await waitRun(runId, ['cancelled'])).status === 'cancelled')
    await waitBusyClear(s1)
  }

  console.log('— flow_resume 状态门控 —')
  {
    const cancelledId = 'fr-gate-cancelled'
    const pC = api('flow_run', { id: s1, runId: cancelledId, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(cancelledId, ['running'])
    await api('flow_cancel', { id: s1, runId: cancelledId })
    await pC
    await waitRun(cancelledId, ['cancelled'])
    await waitBusyClear(s1)
    const rc = await tryApi('flow_resume', { id: s1, runId: cancelledId, workflowId: 'wf-wait-long', sessionId: s1 })
    ok('cancelled 不可隐式恢复（ENOTRESUMABLE，提示重新运行新 ID）', rc.ok === false && rc.code === 'ENOTRESUMABLE' && /已取消/.test(rc.error) && /新的运行 ID/.test(rc.error), JSON.stringify(rc))
    ok('拒绝恢复后记录仍为 cancelled（未重放）', runRec(cancelledId)?.status === 'cancelled')

    const completedId = 'fr-gate-completed'
    await api('flow_run', { id: s1, runId: completedId, workflow: wfWait('wf-wait-short', 300), params: {} })
    const rdone = await tryApi('flow_resume', { id: s1, runId: completedId, workflowId: 'wf-wait-short', sessionId: s1 })
    ok('completed 不可恢复（ENOTRESUMABLE，无需恢复）', rdone.ok === false && rdone.code === 'ENOTRESUMABLE' && /已完成/.test(rdone.error), JSON.stringify(rdone))

    const rejId = 'fr-gate-rejected'
    const pR = api('flow_run', { id: s1, runId: rejId, workflow: wfApproval('wf-approval'), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(rejId, ['waiting'])
    await api('flow_human_resolve', { runId: rejId, nodeId: 'h', approved: false })
    await pR
    await waitRun(rejId, ['rejected'])
    await waitBusyClear(s1)
    const rr = await tryApi('flow_resume', { id: s1, runId: rejId, workflowId: 'wf-approval', sessionId: s1 })
    ok('rejected 仍不可恢复（已被拒绝）', rr.ok === false && /已被拒绝/.test(rr.error), JSON.stringify(rr))

    // failed 可显式恢复（模型节点未配置 → 失败；恢复再次尝试，不被状态门控拒绝）
    const failId = 'fr-gate-failed'
    const pf = api('flow_run', { id: s1, runId: failId, workflow: wfModel('wf-model'), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await pf
    await waitRun(failId, ['failed'])
    await waitBusyClear(s1)
    const rf = await tryApi('flow_resume', { id: s1, runId: failId, workflowId: 'wf-model', sessionId: s1 })
    ok('failed 允许显式恢复（再次尝试失败而非状态门控拒绝）', rf.ok === false && rf.code !== 'ENOTRESUMABLE' && !/已完成|已取消|已被拒绝/.test(rf.error || ''), JSON.stringify(rf))
    await waitBusyClear(s1)

    // 同 runId 复用新建被拒（主动重新运行必须新 ID）
    const reuse = await tryApi('flow_run', { id: s1, runId: cancelledId, workflow: wfWait('wf-wait-short', 300), params: {} })
    ok('复用已取消 runId 新建被拒（EEXIST，要求新运行 ID）', reuse.ok === false && reuse.code === 'EEXIST' && /新的运行 ID/.test(reuse.error), JSON.stringify(reuse))

    // waiting 可恢复（活动等待并入，不重复副作用）
    const waitId = 'fr-gate-waiting'
    const before = counterLines().length
    const pw = api('flow_run', { id: s1, runId: waitId, workflow: wfApproval('wf-approval'), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(waitId, ['waiting'])
    const rw = api('flow_resume', { id: s1, runId: waitId, workflowId: 'wf-approval', sessionId: s1 }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await delay(250)
    ok('活动等待可被同 runId 恢复并入（仍 waiting）', (await api('flow_run_get', { runId: waitId })).status === 'waiting')
    await api('flow_human_resolve', { runId: waitId, nodeId: 'h', approved: true })
    const [w1, w2] = await Promise.all([pw, rw])
    ok('等待恢复双方完成且代码节点只执行一次', w1.ok && w2.ok && counterLines().length === before + 1 && runRec(waitId)?.status === 'completed', JSON.stringify({ w1: w1.ok, w2: w2.ok, n: counterLines().length - before }))
    await waitBusyClear(s1)

    // running 活动运行可被同 runId 恢复并入（不重复执行）
    const runId = 'fr-gate-running'
    const before2 = counterLines().length
    const wfC = wfCounter('wf-counter')
    const pr1 = api('flow_run', { id: s1, runId, workflow: wfC, params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    // 立即恢复（记录可能仍为 running/active 或已完成）
    const pr2 = api('flow_resume', { id: s1, runId, workflowId: 'wf-counter', sessionId: s1 }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    const [r1, r2] = await Promise.all([pr1, pr2])
    ok('running/快速完成时恢复被接受或明确终态错误，且代码节点只执行一次', r1.ok && counterLines().length === before2 + 1 && (r2.ok || r2.code === 'ENOTRESUMABLE'), JSON.stringify({ r1: r1.ok, r2, n: counterLines().length - before2 }))
    await waitBusyClear(s1)
  }

  console.log('— 旧 history / resume 对 Flow 运行明确分流；旧 uuid 运行原样 —')
  {
    const flowId = 'fr-history-flow'
    const ph = api('flow_run', { id: s1, runId: flowId, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(flowId, ['running'])
    await api('flow_cancel', { id: s1, runId: flowId })
    await ph
    await waitRun(flowId, ['cancelled'])
    await waitBusyClear(s1)
    const h = await tryApi('history', { id: s1, run: flowId })
    ok('旧 history 对 Flow 运行报明确分流错误（不再「参数无效」）', h.ok === false && /Flow 画布/.test(h.error) && /运行恢复/.test(h.error), JSON.stringify(h))
    const rs = await tryApi('resume', { id: s1, run: flowId })
    ok('旧 resume 对已取消 Flow 运行报「已取消，请重新运行（新 ID）」', rs.ok === false && /已取消/.test(rs.error) && /新的运行 ID/.test(rs.error), JSON.stringify(rs))
    const completedFlowId = 'fr-history-completed'
    await api('flow_run', { id: s1, runId: completedFlowId, workflow: wfWait('wf-wait-short', 300), params: {} })
    const rs2 = await tryApi('resume', { id: s1, run: completedFlowId })
    ok('旧 resume 对已完成 Flow 运行报「运行已完成，无需续跑」', rs2.ok === false && /运行已完成/.test(rs2.error), JSON.stringify(rs2))
    const waitFlowId = 'fr-history-waiting'
    const pwf = api('flow_run', { id: s1, runId: waitFlowId, workflow: wfApproval('wf-approval'), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(waitFlowId, ['waiting'])
    const rs3 = await tryApi('resume', { id: s1, run: waitFlowId })
    ok('旧 resume 在会话忙（等待中的 Flow 运行活动）时仍先报「请等待当前任务完成」', rs3.ok === false && /请等待当前任务完成/.test(rs3.error), JSON.stringify(rs3))
    await api('flow_cancel', { id: s1, runId: waitFlowId })
    await pwf
    await waitRun(waitFlowId, ['cancelled'])
    await waitBusyClear(s1)

    // 旧 uuid 运行（home/runs/<uuid>）行为保持：history 返回旧记录，resume 旧校验
    await stopServer('SIGTERM')
    const oldId = '11111111-1111-4111-8111-111111111111'
    fs.mkdirSync(path.join(home, 'runs', oldId), { recursive: true })
    fs.writeFileSync(path.join(home, 'runs', oldId, 'run.json'), JSON.stringify({ id: oldId, workflowId: 'old-wf', created: Date.now() - 60000, cwd: proj, params: {}, nodes: [], status: 'completed' }))
    fs.writeFileSync(path.join(home, 'runs', oldId, 'workflow.snapshot.json'), JSON.stringify({ id: 'old-wf', name: '旧工作流', nodes: [], edges: [] }))
    const wsFile = path.join(home, 'workspace.json')
    const ws = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
    const wsS1 = ws.sessions.find((x) => x.id === s1)
    wsS1.runs.unshift({ id: oldId, title: '旧运行', time: Date.now() - 60000 })
    fs.writeFileSync(wsFile, JSON.stringify(ws, null, 2))
    await startServer()
    const oldHistory = await tryApi('history', { id: s1, run: oldId })
    ok('旧 uuid 运行 history 原样返回旧记录与快照', oldHistory.ok === true && oldHistory.value?.id === oldId && oldHistory.value?.status === 'completed' && oldHistory.value?.snapshot?.id === 'old-wf', JSON.stringify(oldHistory).slice(0, 200))
    const oldResume = await tryApi('resume', { id: s1, run: oldId })
    ok('旧 uuid 运行 resume 保持旧行为（已完成无需续跑）', oldResume.ok === false && /运行已完成，无需续跑/.test(oldResume.error), JSON.stringify(oldResume))
  }

  console.log('— 重启修复：会话 running 残留归一、权威终态优先、历史补录 —')
  {
    // R1 真实崩溃：运行中 SIGKILL → 记录 interrupted；会话投影归一/补录为 interrupted（不再残留 running）
    const crashId = 'fr-crash-running'
    const pc = api('flow_run', { id: s1, runId: crashId, workflow: wfWait('wf-wait-long', 4000), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(crashId, ['running'])
    await stopServer('SIGKILL')
    await pc.catch(() => null)
    await startServer()
    const st1 = await sess(s1)
    ok('重启后 flow 记录为 interrupted，会话 lastRun 为 interrupted（非 running）且带 interruptedAt', runRec(crashId)?.status === 'interrupted' && st1.lastRun?.status === 'interrupted' && typeof st1.lastRun?.interruptedAt === 'number', JSON.stringify({ rec: runRec(crashId)?.status, last: st1.lastRun?.status, at: st1.lastRun?.interruptedAt }))
    ok('会话 s.runs 含该中断运行（补录/保留）', st1.runs.some((x) => (x.id ?? x) === crashId))
    // interrupted 可恢复完成
    const res = await api('flow_resume', { id: s1, runId: crashId, workflowId: 'wf-wait-long', sessionId: s1 })
    ok('interrupted 允许恢复完成', res.runId === crashId && runRec(crashId)?.status === 'completed')
    await waitBusyClear(s1)

    // R2 权威终态优先：投影为 running、记录为 completed → 重启后不得写成 interrupted
    const doneId = 'fr-authority-completed'
    await api('flow_run', { id: s1, runId: doneId, workflow: wfWait('wf-wait-short', 300), params: {} })
    await waitBusyClear(s1)
    await stopServer('SIGTERM')
    {
      const wsFile = path.join(home, 'workspace.json')
      const ws = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
      const t = ws.sessions.find((x) => x.id === s1)
      t.runs = (t.runs || []).filter((r) => (r.id ?? r) !== doneId)
      t.lastRun = { id: doneId, runId: doneId, workflowId: 'wf-wait-short', status: 'running', nodes: [], startedAt: Date.now() - 1000, updatedAt: Date.now() - 1000 }
      fs.writeFileSync(wsFile, JSON.stringify(ws, null, 2))
    }
    await startServer()
    const st2 = await sess(s1)
    ok('同一 runId 投影 running 与权威记录 completed 不符时以记录为准（completed 不被写成 interrupted）', st2.lastRun?.id === doneId && st2.lastRun?.status === 'completed', JSON.stringify({ id: st2.lastRun?.id, s: st2.lastRun?.status }))
    ok('历史补录：缺失的 s.runs 条目被补回', st2.runs.some((x) => (x.id ?? x) === doneId))

    // R3 缺失的最新 waiting 运行：投影丢失 → 重启后补录并重建 lastRun（状态以记录为准）
    const waitId = 'fr-backfill-waiting'
    const pw = api('flow_run', { id: s1, runId: waitId, workflow: wfApproval('wf-approval'), params: {} }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await waitRun(waitId, ['waiting'])
    await stopServer('SIGKILL')
    await pw.catch(() => null)
    {
      // 模拟崩溃窗口内防抖未落盘：磁盘投影里没有该 waiting 运行，lastRun 仍指旧 completed 运行
      const wsFile = path.join(home, 'workspace.json')
      const ws = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
      const t = ws.sessions.find((x) => x.id === s1)
      t.runs = (t.runs || []).filter((r) => (r.id ?? r) !== waitId)
      t.lastRun = { id: doneId, runId: doneId, workflowId: 'wf-wait-short', status: 'completed', nodes: [], startedAt: Date.now() - 5000, updatedAt: Date.now() - 5000 }
      fs.writeFileSync(wsFile, JSON.stringify(ws, null, 2))
    }
    await startServer()
    const st3 = await sess(s1)
    ok('重启后 waiting 记录保留，缺失历史被补录（标题/时间来自运行记录）', runRec(waitId)?.status === 'waiting' && st3.runs.some((x) => (x.id ?? x) === waitId && x.title === 'wf-approval'), JSON.stringify(st3.runs.slice(0, 3)))
    ok('缺失的最新运行比旧 lastRun 新 → 重建 lastRun（waiting，非旧 completed）', st3.lastRun?.id === waitId && st3.lastRun?.status === 'waiting' && st3.lastRun?.waiting?.nodeId === 'h', JSON.stringify({ id: st3.lastRun?.id, s: st3.lastRun?.status }))
    await delay(500)
    const wsRaw = fs.readFileSync(path.join(home, 'workspace.json'), 'utf8')
    ok('对账/补录结果已落盘（workspace.json 含补录运行与 waiting lastRun）', wsRaw.includes(waitId) && wsRaw.includes('"status": "waiting"'))
    const oldResumeWaiting = await tryApi('resume', { id: s1, run: waitId })
    ok('重启后旧 resume 对 waiting Flow 运行引导到画布「运行恢复」', oldResumeWaiting.ok === false && /Flow 画布/.test(oldResumeWaiting.error) && /运行恢复/.test(oldResumeWaiting.error), JSON.stringify(oldResumeWaiting))
    // 等待运行在重启后可继续恢复并审批完成
    const pRes = api('flow_resume', { id: s1, runId: waitId, workflowId: 'wf-approval', sessionId: s1 }).then((v) => ({ ok: true, v }), (e) => ({ ok: false, error: e.message, code: e.code }))
    await delay(400)
    await api('flow_human_resolve', { runId: waitId, nodeId: 'h', approved: true })
    const rw = await pRes
    ok('重启后的 waiting 运行可恢复并审批完成', rw.ok === true && runRec(waitId)?.status === 'completed', JSON.stringify(rw).slice(0, 160))
    await waitBusyClear(s1)
  }

  console.log('— 动作注册与 UI 专用 —')
  {
    const st = await state()
    ok('state.actions 含 flow_cancel', (st.actions || []).includes('flow_cancel'))
    const { createManagementService, MANAGEMENT_CATALOG, MANAGEMENT_DENIED } = await import(path.join(root, 'packages/coding-agent/src/core/workbench/management.mjs'))
    ok('flow_cancel 列入 MANAGEMENT_DENIED 且不在管理目录', MANAGEMENT_DENIED.has('flow_cancel') && !MANAGEMENT_CATALOG.some((e) => e.name === 'flow_cancel'))
    let invoked = 0
    const svc = createManagementService({ invoke: async () => { invoked++; return { ok: true } }, listSessions: () => [] })
    const call = await svc.call('flow_cancel', { runId: 'fr-x' }, { sessionId: 'session-1', ask: async () => true }).then(() => ({ ok: true }), (e) => ({ ok: false, error: e.message }))
    ok('管理入口（Agent 能力）不能调用 flow_cancel', call.ok === false && /仅限用户在界面执行/.test(call.error) && invoked === 0, JSON.stringify(call))
  }
} catch (e) {
  fail++
  console.log('  ✗ 套件异常', e.stack || e.message)
  try { console.log('server log tail:', childLog.slice(-800)) } catch {}
} finally {
  await stopServer('SIGKILL')
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
