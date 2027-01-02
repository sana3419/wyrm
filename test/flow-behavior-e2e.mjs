// 可移植 Flow 行为回归：审批门拒绝/旧选择兼容/停止/重启续跑/独立派生。
// 隔离 WYRM_HOME 与临时目录、随机端口、本地 HTTP 桩；直接以源码（test/hooks.mjs）启动后端，不依赖/不重建 dist。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(ROOT)
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-behavior-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-behavior-proj-'))
const counter = path.join(proj, 'counter.txt')
fs.writeFileSync(path.join(home, 'models-dev.json'), '{}')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer()
  s.once('error', reject)
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})
let port = 0
let base = ''
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, detail) }
}
const api = async (action, params = {}) => {
  const r = await fetch(base + '/api', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }),
  })
  const j = await r.json()
  if (j.type === 'error') throw Object.assign(Error(j.payload?.error || ('HTTP ' + r.status)), { code: j.payload?.code })
  return j.payload
}
const state = async () => (await (await fetch(base + '/state')).json()).payload
const expectError = async (fn, re) => {
  try { await fn(); return null } catch (e) { return re.test(e.message) ? e : Object.assign(Error('错误信息不符: ' + e.message), { code: e.code }) }
}

// 本地 HTTP 桩：只用于验证“普通节点引用人工输出”时拒绝不得触发副作用。
let stubHits = 0
const stub = http.createServer(async (req, res) => {
  for await (const _ of req) {}
  stubHits++
  res.setHeader('Content-Type', 'application/json')
  res.end('{"ok":true}')
})
const stubPort = await new Promise((resolve) => { stub.listen(0, '127.0.0.1', () => resolve(stub.address().port)) })
const stubUrl = 'http://127.0.0.1:' + stubPort + '/side-effect'

let child = null
let childLog = ''
let sseAbort = null
const startServer = async () => {
  childLog = ''
  child = spawn(process.execPath, ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], {
    cwd: ROOTP,
    env: { ...process.env, WYRM_HOME: home, PORT: String(port), WYRM_DEMO: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => { childLog += chunk })
  child.stderr.on('data', (chunk) => { childLog += chunk })
  for (let i = 0; i < 600; i++) {
    if (child.exitCode != null) throw Error('测试服务提前退出: ' + childLog)
    try { const r = await fetch(base + '/state'); if (r.ok) return } catch {}
    await delay(50)
  }
  throw Error('测试服务启动超时: ' + childLog)
}
const stopServer = async () => {
  if (!child || child.exitCode != null) return
  child.kill('SIGTERM')
  await Promise.race([once(child, 'exit'), delay(3000)])
  if (child.exitCode == null) { child.kill('SIGKILL'); await once(child, 'exit').catch(() => {}) }
}

const flow = (id, nodes, edges = []) => ({ schema: 'wyrm-flow-v1', id, name: id, nodes, edges })
const set = (id, value) => ({ id, kind: 'set', params: { value } })
const out = (id, value) => ({ id, kind: 'output', params: { value } })
const human = (id, extra = {}) => ({ id, kind: 'human', params: { prompt: '确认？', ...extra } })
const counterCode = (mark) => `import fs from 'node:fs'\nexport async function main() { fs.appendFileSync(${JSON.stringify(counter)}, ${JSON.stringify(mark)} + '\\n'); return { ran: ${JSON.stringify(mark)} } }`
const sleepCode = (ms) => `export async function main() { await new Promise((r) => setTimeout(r, ${ms})); return { done: true } }`
const counterLines = () => { try { return fs.readFileSync(counter, 'utf8').trim().split('\n').filter(Boolean) } catch { return [] } }
const waitRun = async (runId, statuses, tries = 160) => {
  let r = null
  for (let i = 0; i < tries; i++) { await delay(50); r = await api('flow_run_get', { runId }); if (r && statuses.includes(r.status)) return r }
  throw Error(`run ${runId} 未到状态 ${statuses}: ` + JSON.stringify(r && { status: r.status, error: r.error }))
}
const runCase = async (name, fn) => {
  try { await fn() } catch (e) { fail++; console.log('  ✗', name, e.stack || e.message) }
}

try {
  port = await freePort()
  base = 'http://127.0.0.1:' + port
  await startServer()
  await api('project', { path: proj, environmentId: 'local' })

  // 订阅 SSE：收集 flow_human_waiting 事件（验证策略字段与持久化一致）。
  const humanEvents = []
  sseAbort = new AbortController()
  const sseReady = (async () => {
    try {
      const res = await fetch(base + '/events', { signal: sseAbort.signal })
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i)
          buf = buf.slice(i + 2)
          const line = chunk.split('\n').find((l) => l.startsWith('data: '))
          if (!line) continue
          try { const env = JSON.parse(line.slice(6)); if (env.type === 'flow_human_waiting') humanEvents.push(env.payload) } catch {}
        }
      }
    } catch {}
  })()
  const waitHumanEvent = async (runId, nodeId) => {
    for (let i = 0; i < 120; i++) {
      const hit = humanEvents.find((e) => e.runId === runId && e.nodeId === nodeId)
      if (hit) return hit
      await delay(50)
    }
    return null
  }
  const readRunFile = (runId) => JSON.parse(fs.readFileSync(path.join(home, 'flow-runs', runId, 'run.json'), 'utf8'))

  await runCase('独立派生：新 ID/version 1/独立版本链/来源不变/来源不存在报错', async () => {
    const src = await api('flow_save', { workflow: flow('wf-b-src', [set('s', 'v1')]) })
    await api('flow_save', { workflow: { ...src, nodes: [set('s', 'v2')] } })
    const srcNow = (await api('flow_list')).find((w) => w.id === 'wf-b-src')
    const d = await api('flow_derive', { sourceWorkflowId: 'wf-b-src', name: '副本A' })
    ok('派生返回独立新 ID', d.id !== 'wf-b-src' && /^wf-/.test(d.id), d.id)
    ok('副本 version=1、记录来源、无 restoredFrom', d.version === 1 && d.sourceWorkflowId === 'wf-b-src' && !('restoredFrom' in d), JSON.stringify({ v: d.version, s: d.sourceWorkflowId }))
    ok('副本内容为当前源内容', JSON.stringify(d.nodes) === JSON.stringify(srcNow.nodes))
    const srcAfter = (await api('flow_list')).find((w) => w.id === 'wf-b-src')
    ok('源 version/内容不变', srcAfter.version === 2 && JSON.stringify(srcAfter.nodes) === JSON.stringify(srcNow.nodes))
    const srcVersBefore = await api('flow_versions', { id: 'wf-b-src' })
    const d2 = await api('flow_save', { workflow: { ...d, nodes: [set('s', 'copy-v2')] } })
    const dVers = await api('flow_versions', { id: d.id })
    const srcVers = await api('flow_versions', { id: 'wf-b-src' })
    ok('副本独立版本链，源版本历史不受影响', d2.version === 2 && dVers.length === 1 && dVers[0].version === 1 && JSON.stringify(srcVers) === JSON.stringify(srcVersBefore) && srcVers.every((v) => v.name !== '副本A'), JSON.stringify({ d2: d2.version, dVers, srcVers }))
    const d3 = await api('flow_derive', { sourceWorkflowId: 'wf-b-src' })
    ok('默认名与再次派生独立 ID', d3.id !== d.id && d3.id !== 'wf-b-src' && d3.name === 'wf-b-src 副本', JSON.stringify({ id: d3.id, name: d3.name }))
    ok('来源不存在报错', !!(await expectError(() => api('flow_derive', { sourceWorkflowId: 'wf-b-none' }), /来源工作流不存在/)))
  })

  await runCase('新建审批门拒绝：阻断普通后继、rejected 落盘、不可续跑；批准继续', async () => {
    const wf = flow('wf-b-gate', [human('h'), set('down', 'SHOULD_NOT_RUN'), out('o', '{{nodes.down.outputs}}')], [{ from: 'h', to: 'down' }, { from: 'down', to: 'o' }])
    const runId = 'fr-b-reject'
    const pending = api('flow_run', { runId, workflow: wf, params: {} }).catch((e) => e)
    await waitRun(runId, ['waiting'])
    ok('拒绝被接受', (await api('flow_human_resolve', { runId, nodeId: 'h', approved: false })).resolved === true)
    const err = await pending
    ok('拒绝以 EHUMANREJECTED 失败', err?.code === 'EHUMANREJECTED', String(err?.code || err))
    const r = await api('flow_run_get', { runId })
    ok('run 落 rejected 并记录拒绝节点', r.status === 'rejected' && r.rejectedNode?.nodeId === 'h' && typeof r.rejectedAt === 'number', JSON.stringify({ s: r.status, n: r.rejectedNode }))
    ok('普通后继未执行', !Object.keys(r.state || {}).some((k) => k.includes('down')), JSON.stringify(Object.keys(r.state || {})))
    ok('拒绝后不可续跑', !!(await expectError(() => api('flow_resume', { runId }), /已被拒绝/)))

    const approveRun = 'fr-b-approve'
    const p2 = api('flow_run', { runId: approveRun, workflow: wf, params: {} })
    await waitRun(approveRun, ['waiting'])
    await api('flow_human_resolve', { runId: approveRun, nodeId: 'h', approved: true })
    const res = await p2
    ok('正常批准继续执行下游', res.outputs === 'SHOULD_NOT_RUN' && (await api('flow_run_get', { runId: approveRun })).status === 'completed', JSON.stringify(res.outputs))
  })

  await runCase('语义优先于推断：普通/副作用节点引用人工输出不误判采集；显式 onReject/approval 优先；旧 if 分流兼容', async () => {
    // 普通副作用节点（http）引用人工输出：拒绝不得执行，按审批门终止
    const wfHttp = flow('wf-b-http', [human('h'), { id: 'side', kind: 'http', params: { url: stubUrl + '?ok={{nodes.h.outputs.approved}}', method: 'POST' } }], [{ from: 'h', to: 'side' }])
    const runHttp = 'fr-b-http-reject'
    const p1 = api('flow_run', { runId: runHttp, workflow: wfHttp, params: {} }).catch((e) => e)
    await waitRun(runHttp, ['waiting'])
    const before = stubHits
    await api('flow_human_resolve', { runId: runHttp, nodeId: 'h', approved: false })
    const e1 = await p1
    ok('http 引用人工输出仍按审批门拒绝', e1?.code === 'EHUMANREJECTED' && (await api('flow_run_get', { runId: runHttp })).status === 'rejected', String(e1?.code || e1))
    ok('拒绝后副作用节点未执行（本地桩 0 次）', stubHits === before, String(stubHits - before))
    // 普通 set 节点引用人工输出：同样不误判为采集选择
    const wfSet = flow('wf-b-setref', [human('h'), set('v', '{{nodes.h.outputs.approved}}'), out('o', '{{nodes.v.outputs}}')], [{ from: 'h', to: 'v' }, { from: 'v', to: 'o' }])
    const runSet = 'fr-b-setref'
    const p2 = api('flow_run', { runId: runSet, workflow: wfSet, params: {} }).catch((e) => e)
    await waitRun(runSet, ['waiting'])
    await api('flow_human_resolve', { runId: runSet, nodeId: 'h', approved: false })
    ok('set 引用人工输出仍按审批门拒绝', (await p2)?.code === 'EHUMANREJECTED')
    // 显式 onReject:'continue' 优先：继续执行并触发副作用
    const wfCont = flow('wf-b-cont', [human('h', { onReject: 'continue' }), { id: 'side', kind: 'http', params: { url: stubUrl + '?ok={{nodes.h.outputs.approved}}', method: 'POST' } }], [{ from: 'h', to: 'side' }])
    const runCont = 'fr-b-continue'
    const p3 = api('flow_run', { runId: runCont, workflow: wfCont, params: {} })
    await waitRun(runCont, ['waiting'])
    const before3 = stubHits
    await api('flow_human_resolve', { runId: runCont, nodeId: 'h', approved: false })
    await p3
    ok('显式 onReject:continue 继续并执行副作用', (await api('flow_run_get', { runId: runCont })).status === 'completed' && stubHits === before3 + 1, String(stubHits - before3))
    // 显式审批门 kind:'approval' 即使被 if 引用也拒绝终止
    const wfApproval = flow('wf-b-approval', [{ id: 'h', kind: 'approval', params: { prompt: '审批' } }, { id: 'gate', kind: 'if', params: { cond: '{{nodes.h.outputs.approved}}' }, branches: { then: { nodes: [set('paid', 'PAID')], edges: [] }, else: { nodes: [set('rejected', 'R')], edges: [] } } }], [{ from: 'h', to: 'gate' }])
    const runApproval = 'fr-b-approval'
    const p4 = api('flow_run', { runId: runApproval, workflow: wfApproval, params: {} }).catch((e) => e)
    await waitRun(runApproval, ['waiting'])
    await api('flow_human_resolve', { runId: runApproval, nodeId: 'h', approved: false })
    ok("kind:'approval' 显式审批门拒绝终止", (await p4)?.code === 'EHUMANREJECTED' && (await api('flow_run_get', { runId: runApproval })).status === 'rejected')
    // 旧选择兼容：human 输出仅被 if 条件引用 → 采集选择，拒绝走 else 分支并完成
    const wfIf = flow('wf-b-if', [human('h'), { id: 'gate', kind: 'if', params: { cond: '{{nodes.h.outputs.approved}}' }, branches: { then: { nodes: [set('paid', 'PAID')], edges: [] }, else: { nodes: [set('rejected', 'REJECTED')], edges: [] } } }], [{ from: 'h', to: 'gate' }])
    const runIf = 'fr-b-if'
    const p5 = api('flow_run', { runId: runIf, workflow: wfIf, params: {} })
    await waitRun(runIf, ['waiting'])
    await api('flow_human_resolve', { runId: runIf, nodeId: 'h', approved: false })
    const r5 = await p5
    ok('旧 if 分流拒绝走 else 且不执行 paid', r5.outputs.result === 'REJECTED' && !Object.hasOwn(r5.state.nodes, 'paid'), JSON.stringify(r5.outputs))
    ok('旧 if 分流运行 completed', (await api('flow_run_get', { runId: runIf })).status === 'completed')
  })

  await runCase('C-ui 策略来源：approval 门与选择型的 waiting/waitingAll 持久化与 flow_human_waiting SSE 一致', async () => {
    const checkPolicy = async (runId, nodeId, expect) => {
      const r = await waitRun(runId, ['waiting'])
      const item = (r.waitingAll || []).find((x) => (x.nodePath || x.nodeId) === (expect.nodePath || '/' + nodeId)) || r.waiting
      ok(expect.label + '：run.json waiting 带策略字段', !!item && item.rejectStops === expect.rejectStops && item.onReject === expect.onReject && item.nodeId === nodeId && item.prompt === '确认？', JSON.stringify({ w: r.waiting, all: r.waitingAll }))
      const persisted = readRunFile(runId)
      ok(expect.label + '：waitingAll 持久化与 waiting 一致', Array.isArray(persisted.waitingAll) && persisted.waitingAll.length === 1 && persisted.waitingAll[0].rejectStops === expect.rejectStops && persisted.waitingAll[0].onReject === expect.onReject, JSON.stringify(persisted.waitingAll))
      const evt = await waitHumanEvent(runId, nodeId)
      ok(expect.label + '：SSE 含 runId/nodeId/nodePath/prompt/策略字段', !!evt && evt.runId === runId && evt.nodeId === nodeId && evt.nodePath === '/' + nodeId && evt.prompt === '确认？' && evt.rejectStops === expect.rejectStops && evt.onReject === expect.onReject, JSON.stringify(evt))
    }
    // 审批门（直连普通后继）
    const gateWf = flow('wf-b-ui-gate', [human('h'), set('down', 'NO')], [{ from: 'h', to: 'down' }])
    const gateRun = 'fr-b-ui-gate'
    const pGate = api('flow_run', { runId: gateRun, workflow: gateWf, params: {} }).catch((e) => e)
    await checkPolicy(gateRun, 'h', { label: '审批门', rejectStops: true, onReject: '' })
    await api('flow_human_resolve', { runId: gateRun, nodeId: 'h', approved: false })
    ok('审批门拒绝终止', (await pGate)?.code === 'EHUMANREJECTED' && (await api('flow_run_get', { runId: gateRun })).status === 'rejected')
    // 选择型（旧 if 分流）
    const ifWf = flow('wf-b-ui-if', [human('h'), { id: 'gate', kind: 'if', params: { cond: '{{nodes.h.outputs.approved}}' }, branches: { then: { nodes: [set('paid', 'P')], edges: [] }, else: { nodes: [set('rejected', 'R')], edges: [] } } }], [{ from: 'h', to: 'gate' }])
    const ifRun = 'fr-b-ui-if'
    const pIf = api('flow_run', { runId: ifRun, workflow: ifWf, params: {} })
    await checkPolicy(ifRun, 'h', { label: '选择型(if)', rejectStops: false, onReject: '' })
    await api('flow_human_resolve', { runId: ifRun, nodeId: 'h', approved: false })
    const rIf = await pIf
    ok('选择型拒绝走 else 并完成', rIf.outputs.result === 'R' && (await api('flow_run_get', { runId: ifRun })).status === 'completed')
    // 显式 onReject:continue（即使直连普通后继也不终止）
    const contWf = flow('wf-b-ui-cont', [human('h', { onReject: 'continue' }), set('down', 'C')], [{ from: 'h', to: 'down' }])
    const contRun = 'fr-b-ui-cont'
    const pCont = api('flow_run', { runId: contRun, workflow: contWf, params: {} })
    await checkPolicy(contRun, 'h', { label: '显式continue', rejectStops: false, onReject: 'continue' })
    await api('flow_human_resolve', { runId: contRun, nodeId: 'h', approved: false })
    await pCont
    ok('显式 continue 拒绝后完成', (await api('flow_run_get', { runId: contRun })).status === 'completed')
    // 显式 onReject:stop（即使被 if 引用也终止）
    const stopWf = flow('wf-b-ui-stop', [human('h', { onReject: 'stop' }), { id: 'gate', kind: 'if', params: { cond: '{{nodes.h.outputs.approved}}' }, branches: { then: { nodes: [set('paid', 'P')], edges: [] }, else: { nodes: [set('rejected', 'R')], edges: [] } } }], [{ from: 'h', to: 'gate' }])
    const stopRun = 'fr-b-ui-stop'
    const pStop = api('flow_run', { runId: stopRun, workflow: stopWf, params: {} }).catch((e) => e)
    await checkPolicy(stopRun, 'h', { label: '显式stop', rejectStops: true, onReject: 'stop' })
    await api('flow_human_resolve', { runId: stopRun, nodeId: 'h', approved: false })
    ok('显式 stop 拒绝终止', (await pStop)?.code === 'EHUMANREJECTED')
    // kind:'approval' 显式审批门
    const approvalWf = flow('wf-b-ui-approval', [{ id: 'h', kind: 'approval', params: { prompt: '确认？' } }, { id: 'gate', kind: 'if', params: { cond: '{{nodes.h.outputs.approved}}' }, branches: { then: { nodes: [set('paid', 'P')], edges: [] }, else: { nodes: [set('rejected', 'R')], edges: [] } } }], [{ from: 'h', to: 'gate' }])
    const approvalRun = 'fr-b-ui-approval'
    const pApproval = api('flow_run', { runId: approvalRun, workflow: approvalWf, params: {} }).catch((e) => e)
    await checkPolicy(approvalRun, 'h', { label: "kind:'approval'", rejectStops: true, onReject: '' })
    await api('flow_human_resolve', { runId: approvalRun, nodeId: 'h', approved: false })
    ok("kind:'approval' 拒绝终止", (await pApproval)?.code === 'EHUMANREJECTED')
    // 批准（approved:true）继续，策略字段不影响正常批准
    const okRun = 'fr-b-ui-approve'
    const pOk = api('flow_run', { runId: okRun, workflow: gateWf, params: {} })
    await checkPolicy(okRun, 'h', { label: '批准', rejectStops: true, onReject: '' })
    await api('flow_human_resolve', { runId: okRun, nodeId: 'h', approved: true })
    await pOk
    ok('批准后正常完成', (await api('flow_run_get', { runId: okRun })).status === 'completed')
  })

  await runCase('停止：wait 与 code 节点取消 → ECANCELLED、cancelled 落盘、无 result.json、无“已完成”', async () => {
    const s = await api('new', { cwd: proj, environmentId: 'local' })
    const cases = [
      ['wait', flow('wf-b-stop-wait', [{ id: 'w', kind: 'wait', params: { ms: 5000 } }])],
      ['code', flow('wf-b-stop-code', [{ id: 'c', kind: 'code', params: { language: 'javascript', code: sleepCode(5000) } }])],
    ]
    for (const [label, wf] of cases) {
      const runId = 'fr-b-stop-' + label
      const pending = api('flow_run', { id: s, runId, workflow: wf, params: {} }).catch((e) => e)
      await delay(350)
      ok(label + ': 运行中 busy 含会话', (await state()).busy.includes(s))
      await api('stop', { id: s })
      const err = await pending
      ok(label + ': stop 后以 ECANCELLED 返回', err?.code === 'ECANCELLED', String(err?.code || err))
      const r = await waitRun(runId, ['cancelled'], 80)
      ok(label + ': run 落 cancelled 且带 cancelledAt', r.status === 'cancelled' && typeof r.cancelledAt === 'number')
      ok(label + ': 不写 result.json', !fs.existsSync(path.join(home, 'flow-runs', runId, 'result.json')))
      for (let i = 0; i < 80; i++) { await delay(50); if (!(await state()).busy.includes(s)) break }
      ok(label + ': 取消后 busy 清空', !(await state()).busy.includes(s))
    }
    const sess = (await state()).sessions.find((x) => x.id === s)
    ok('取消后无“已完成”消息', !sess.messages.some((m) => (m.text || '').includes('工作流已完成')))
    ok('会话标 stopped', sess.stopped === true)
  })

  await runCase('重启续跑：等待审批时重启、恢复重新等待、已完成节点不重复、批准完成', async () => {
    const wf = flow('wf-b-restart', [{ id: 'c1', kind: 'code', params: { language: 'javascript', code: counterCode('restart') } }, human('h'), out('o', '{{nodes.c1.outputs.ran}}')], [{ from: 'c1', to: 'h' }, { from: 'h', to: 'o' }])
    const saved = await api('flow_save', { workflow: wf })
    const runId = 'fr-b-restart'
    const before = counterLines().length
    const pending = api('flow_run', { id: saved.id, runId, params: {} }).catch((e) => e)
    await waitRun(runId, ['waiting'])
    ok('重启前代码节点执行一次', counterLines().length === before + 1)
    await stopServer()
    await startServer()
    const afterRestart = await api('flow_run_get', { runId })
    ok('重启后仍为 waiting', afterRestart.status === 'waiting' && afterRestart.waiting?.nodeId === 'h', afterRestart.status)
    const resumed = api('flow_resume', { id: saved.id, runId })
    await waitRun(runId, ['waiting'], 80)
    ok('恢复后重新等待且代码节点不重复', counterLines().length === before + 1)
    await api('flow_human_resolve', { runId, nodeId: 'h', approved: true })
    const res = await resumed
    const r = await api('flow_run_get', { runId })
    ok('批准后完成且副作用只发生一次', r.status === 'completed' && counterLines().length === before + 1, JSON.stringify({ s: r.status, n: counterLines().length - before }))
    ok('恢复输出为原快照节点结果', res.outputs === 'restart', JSON.stringify(res.outputs))
    await pending
  })

  await runCase('旧记录兼容：无 sessionId/workflowId 的 interrupted 记录恢复时跳过已完成节点', async () => {
    const oldId = 'fr-b-old'
    const wf = flow('wf-b-old', [{ id: 'c1', kind: 'code', params: { language: 'javascript', code: counterCode('old-c1') } }, set('c2', 'OLD-DONE'), out('o', '{{nodes.c2.outputs}}')], [{ from: 'c1', to: 'c2' }, { from: 'c2', to: 'o' }])
    const dir = path.join(home, 'flow-runs', oldId)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ runId: oldId, workflow: wf, params: {}, environmentId: 'local', cwd: proj, owner: null, model: null, status: 'running', waiting: null, waitingAll: [], createdAt: Date.now(), updatedAt: Date.now() }))
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ '/c1': { ran: 'old-c1' } }))
    const before = counterLines().length
    await stopServer()
    await startServer()
    ok('启动把旧 running 标为 interrupted', (await api('flow_run_get', { runId: oldId })).status === 'interrupted')
    const res = await api('flow_resume', { runId: oldId })
    const r = await api('flow_run_get', { runId: oldId })
    ok('旧记录恢复跳过已完成节点并完成', res.outputs === 'OLD-DONE' && r.status === 'completed' && counterLines().length === before, JSON.stringify({ out: res.outputs, s: r.status }))
    ok('恢复后补写 workflowId', r.workflowId === 'wf-b-old', String(r.workflowId))
  })
} catch (error) {
  fail++
  console.log('  ✗ 套件异常', error.stack || error.message)
} finally {
  sseAbort?.abort()
  await stopServer()
  stub.close()
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(proj, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
