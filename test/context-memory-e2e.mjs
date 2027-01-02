// E v1.0 第一波：项目记忆接入 + 上下文运行时解释（真实 Host src + 本地模型替身；隔离 HOME/WYRM_HOME/临时项目；端口 5151）。
// 覆盖：记忆 CRUD/UI 专用/持久化；规则优先+记忆用剩余字符预算；下一轮真实请求注入/停用/删除/撤销/运行中快照；
// context_usage 扩展（window/tokenUsage/chars/pinned/compaction/sources/unknowns；字符≠token；未知不伪造；不回显正文）。
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cm-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cm-proj-'))
const proj2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cm-proj2-'))
const port = 5151
const base = 'http://127.0.0.1:' + port
let child = null, childLog = '', stub = null
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 500)) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const RULE_MARK = 'RULE_MARK_CM'
const MEM1_MARK = 'MEMORY_ONE_MARK'
const MEM2_MARK = 'MEMORY_TWO_MARK'
const MEM2_TAIL = 'MEMORY_TWO_TAIL_SHOULD_NOT_APPEAR'
const RULE_TEXT = '# rules\n' + RULE_MARK + '\n' + 'R'.repeat(2500) + '\n'
const MEM1_TEXT = MEM1_MARK + '：' + '一'.repeat(1000)
const MEM2_TEXT = MEM2_MARK + '：' + '二'.repeat(2000) + MEM2_TAIL
const BUDGET = 4096
const RULE_CHARS = Array.from(RULE_TEXT).length
const MEM1_CHARS = Array.from(MEM1_TEXT).length
const REMAIN = BUDGET - RULE_CHARS

function startStub() {
  const requests = []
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
    const slow = JSON.stringify(json).includes('SLOW')
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
    const chunk = (delta, finish = null, usage = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })
    if (slow) await delay(1200)
    chunk({ role: 'assistant', content: '' })
    chunk({ content: 'OK' })
    chunk({}, 'stop', { prompt_tokens: 1200, completion_tokens: 5, total_tokens: 1205 })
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
const state = async () => (await (await fetch(base + '/state')).json()).payload
const sess = async (id) => (await state()).sessions.find((x) => x.id === id)
async function waitIdle(id, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (!(await state()).busy.includes(id)) return; await delay(60) }
  throw Error('等待空闲超时')
}
async function turn(id, text) {
  const before = stub.requests.length
  await api('prompt', { id, text })
  await delay(80)
  await waitIdle(id)
  for (let i = 0; i < 60 && stub.requests.length <= before; i++) await delay(50)
  return stub.requests.at(-1) || {}
}
const bodyText = (req) => JSON.stringify(req)
const systemText = (req) => (req.messages || []).filter((m) => m.role === 'system').map((m) => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => x?.text || '').join('') : '').join('\n')

try {
  fs.mkdirSync(path.join(proj, '.wyrm'), { recursive: true })
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), RULE_TEXT)
  fs.writeFileSync(path.join(proj, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: 'STYLE_MEM', defaultThinking: 'low', context: { maxInstructionChars: BUDGET } }))
  fs.writeFileSync(path.join(proj2, 'AGENTS.md'), 'PROJ2_RULE\n')
  { const g = spawnSync('git', ['init', '-q'], { cwd: proj, encoding: 'utf8' }); if (g.status !== 0) throw Error('git init: ' + g.stderr) }

  stub = await startStub()
  await startServer()
  const st0 = await state()
  ok('state.actions 暴露记忆与检查点 UI 动作', ['project_memory_list', 'project_memory_save', 'project_memory_set_enabled', 'project_memory_delete', 'checkpoint_list', 'checkpoint_create', 'checkpoint_rename', 'checkpoint_delete', 'checkpoint_preview', 'checkpoint_restore'].every((a) => st0.actions.includes(a)), JSON.stringify(st0.actions.filter((a) => /memory|checkpoint/.test(a))))
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
    models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: true }],
  })
  await api('project', { path: proj, environmentId: 'local' })
  await api('project', { path: proj2, environmentId: 'local' })
  const s1 = await api('new', { cwd: proj, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s1, key: 'mock/mock-model' })
  const s2 = await api('new', { cwd: proj2, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s2, key: 'mock/mock-model' })

  console.log('— 项目记忆 CRUD（UI 专用；默认停用；用户数据区持久化；不回显到 /state）—')
  let list = await api('project_memory_list', { id: s1 })
  ok('初始列表为空；未授权时不读项目设置（预算为全局默认 16384），memoryUsed=0', list.items.length === 0 && list.budget.max === 16384 && list.budget.memoryUsed === 0 && list.enabled === false, JSON.stringify(list.budget))
  const m1 = await api('project_memory_save', { id: s1, title: '记忆一', content: MEM1_TEXT })
  ok('新建记忆默认停用，返回完整条目含 chars（Unicode 字符数）', m1.created === true && m1.item.enabled === false && m1.item.title === '记忆一' && m1.item.content === MEM1_TEXT && m1.item.chars === Array.from(MEM1_TEXT).length, JSON.stringify({ c: m1.created, e: m1.item.enabled, n: m1.item.chars }))
  const m2 = await api('project_memory_save', { id: s1, title: '记忆二', content: MEM2_TEXT, enabled: true })
  ok('可显式创建即启用（enabled:true）', m2.created === true && m2.item.enabled === true)
  const upd = await api('project_memory_save', { id: s1, memoryId: m2.item.id, title: '记忆二改名' })
  ok('更新标题不改内容/启用态', upd.created === false && upd.item.title === '记忆二改名' && upd.item.content === MEM2_TEXT && upd.item.enabled === true)
  const badTitle = await tryApi('project_memory_save', { id: s1, memoryId: m1.item.id, title: '' })
  ok('空标题被拒绝', badTitle.ok === false && /标题/.test(badTitle.error))
  const badContent = await tryApi('project_memory_save', { id: s1, title: 'x', content: '' })
  ok('空内容被拒绝', badContent.ok === false && /内容/.test(badContent.error))
  const badId = await tryApi('project_memory_set_enabled', { id: s1, memoryId: 'nope', enabled: true })
  ok('不存在的记忆 id 被拒绝', badId.ok === false && /记忆/.test(badId.error))
  ok('跨项目/草稿上下文隔离：proj2 列表为空，未登记 cwd 被拒', (await api('project_memory_list', { cwd: proj2, environmentId: 'local' })).items.length === 0 && (await tryApi('project_memory_list', { cwd: '/etc', environmentId: 'local' })).ok === false)
  const draftList = await api('project_memory_list', { cwd: proj, environmentId: 'local' })
  ok('草稿上下文（已登记项目 cwd）可列出同一项目记忆（按 env::真实根 共享）', draftList.items.length === 2 && draftList.items.some((x) => x.id === m1.item.id && x.content === MEM1_TEXT))
  ok('/state 不含记忆正文（不泄漏到状态快照）', !JSON.stringify(await state()).includes(MEM1_MARK))

  console.log('— 注入门控：未授权项目不注入；授权后规则优先、记忆用剩余预算 —')
  let req = await turn(s1, '未授权记忆测试')
  ok('项目未授权：即使记忆 enabled 也不读取/不注入（请求无规则/记忆）', !bodyText(req).includes(RULE_MARK) && !bodyText(req).includes(MEM1_MARK) && !bodyText(req).includes(MEM2_MARK))
  await api('project_policy_set', { id: s1, root: proj, enabled: true })
  list = await api('project_memory_list', { id: s1 })
  ok('授权后列表预算使用项目预算（max=4096；已启用记忆二占剩余 1574，剩余 0）', list.budget.max === BUDGET && list.budget.memoryUsed === REMAIN && list.budget.used === BUDGET && list.budget.remaining === 0 && list.enabled === true, JSON.stringify(list.budget))
  req = await turn(s1, '授权后记忆注入')
  let sys = systemText(req)
  ok('授权后：规则进入请求；停用的记忆一不注入；启用的记忆二注入（在规则之后）', sys.includes(RULE_MARK) && !sys.includes(MEM1_MARK) && sys.includes(MEM2_MARK) && sys.indexOf(RULE_MARK) < sys.indexOf(MEM2_MARK), JSON.stringify({ rule: sys.indexOf(RULE_MARK), mem2: sys.indexOf(MEM2_MARK) }))
  // 启用记忆一 → 剩余预算不足：记忆一 loaded，记忆二截断
  await api('project_memory_set_enabled', { id: s1, memoryId: m1.item.id, enabled: true })
  req = await turn(s1, '两条记忆预算')
  sys = systemText(req)
  ok('预算共享：记忆一完整注入，记忆二按剩余预算截断（尾部不出现）', sys.includes(MEM1_MARK) && sys.includes(MEM2_MARK) && !sys.includes(MEM2_TAIL), JSON.stringify({ m1: sys.includes(MEM1_MARK), m2: sys.includes(MEM2_MARK), tail: sys.includes(MEM2_TAIL) }))
  ok('规则字符数在预算内（规则优先）', RULE_CHARS > 0 && RULE_CHARS < BUDGET)
  // 运行中切换记忆：运行中快照不变，下一轮生效
  const beforeRun = stub.requests.length
  const running = api('prompt', { id: s1, text: 'SLOW 运行中停用记忆' })
  await delay(250)
  await api('project_memory_set_enabled', { id: s1, memoryId: m1.item.id, enabled: false })
  await running
  await waitIdle(s1)
  const slowReq = stub.requests.slice(beforeRun).find((r) => bodyText(r).includes('SLOW'))
  ok('运行中快照不变：已发出的请求仍含记忆一', !!slowReq && bodyText(slowReq).includes(MEM1_MARK))
  req = await turn(s1, '停用后下一轮')
  ok('停用记忆一只影响下一轮：新请求不含记忆一，记忆二仍注入', !bodyText(req).includes(MEM1_MARK) && bodyText(req).includes(MEM2_MARK))
  // 删除记忆二 → 下一轮不注入
  await api('project_memory_delete', { id: s1, memoryId: m2.item.id })
  req = await turn(s1, '删除后下一轮')
  ok('删除记忆后下一轮不再注入（项目规则仍在）', !bodyText(req).includes(MEM2_MARK) && bodyText(req).includes(RULE_MARK))

  console.log('— context_usage 扩展（字符≠token；未知不伪造；不回显正文）—')
  const cu = await api('context_usage', { id: s1 })
  ok('保留旧字段（A 现有用量环兼容）', typeof cu.contextWindow === 'number' && cu.model === 'mock/mock-model' && typeof cu.tokens === 'number' && Array.isArray(cu.parts) && !!cu.groups && typeof cu.measured === 'boolean' && typeof cu.afterCompaction === 'boolean', JSON.stringify({ w: cu.contextWindow, t: cu.tokens, m: cu.measured }))
  ok('window 字段：模型窗口已知（64000），阈值与压缩百分比字段存在', cu.window?.known === true && cu.window.contextWindow === 64000 && cu.window.source === 'model' && cu.window.thresholdPercent === (cu.compactPercent ?? null), JSON.stringify(cu.window))
  ok('tokenUsage：provider 锚定后 measured/estimated/source 分离且不伪造', cu.tokenUsage && cu.tokenUsage.source === (cu.measured ? 'provider' : 'estimated') && typeof cu.tokenUsage.percent === 'number' && (cu.measured ? (typeof cu.tokenUsage.measured === 'number' && typeof cu.tokenUsage.estimated === 'number') : cu.tokenUsage.measured === null), JSON.stringify(cu.tokenUsage))
  ok('chars.instructions：规则预算 used=规则字符数/max=4096、来源与文件（字符口径）', cu.chars.instructions.enabled === true && cu.chars.instructions.budget.used === RULE_CHARS && cu.chars.instructions.budget.max === BUDGET && Array.isArray(cu.chars.instructions.files) && cu.chars.instructions.files.some((f) => /AGENTS\.md$/.test(f.path) && f.kind === 'rule' && f.status === 'loaded') && cu.chars.instructions.sources?.outputStyle, JSON.stringify({ b: cu.chars.instructions.budget, f: cu.chars.instructions.files.map((x) => path.basename(x.path)) }))
  ok('chars.memory：未授权不读/启用时只给元数据（不回显正文）', cu.chars.memory && cu.chars.memory.projectEnabled === true && cu.chars.memory.items.length === 0 && cu.chars.memory.budget.used === 0 && cu.chars.total.used === RULE_CHARS && cu.chars.total.max === BUDGET && !JSON.stringify(cu).includes(MEM1_MARK) && !JSON.stringify(cu).includes(MEM2_MARK) && !JSON.stringify(cu).includes(RULE_MARK))
  ok('pinned：系统提示/规则/输出风格/记忆固定项按当前 transcript 实际段报告', Array.isArray(cu.pinned) && cu.pinned.some((p) => p.kind === 'tools' && p.present && p.survivesCompaction) && cu.pinned.some((p) => p.kind === 'rules' && p.present && p.survivesCompaction) && cu.pinned.some((p) => p.kind === 'outputStyle' && p.present) && cu.pinned.every((p) => typeof p.chars === 'number' || p.chars === null), JSON.stringify(cu.pinned))
  ok('compaction：阈值/摘要/估算标志存在且字段为布尔或 null', cu.compaction && (cu.compaction.autoThresholdPercent === null || typeof cu.compaction.autoThresholdPercent === 'number') && typeof cu.compaction.afterCompaction === 'boolean' && typeof cu.compaction.hasSummary === 'boolean' && typeof cu.compaction.estimated === 'boolean' && typeof cu.compaction.providerAnchored === 'boolean', JSON.stringify(cu.compaction))
  ok('sources 行：system/instructions/memory/conversation，字符与 token 分开', Array.isArray(cu.sources) && ['system', 'instructions', 'memory', 'conversation'].every((k) => cu.sources.some((r) => r.key === k)) && cu.sources.find((r) => r.key === 'instructions').chars === RULE_CHARS && cu.sources.find((r) => r.key === 'instructions').tokens === null && cu.sources.find((r) => r.key === 'conversation').chars === null && typeof cu.sources.find((r) => r.key === 'conversation').tokens === 'number', JSON.stringify(cu.sources))
  ok('unknowns 列表存在（无伪造值；window 已知不应报 window 未知）', Array.isArray(cu.unknowns) && !cu.unknowns.some((u) => u.key === 'window') && cu.unknowns.every((u) => u.key && u.reason))
  // 启用记忆一，验证 chars.memory 元数据 + 预算 + total
  await api('project_memory_set_enabled', { id: s1, memoryId: m1.item.id, enabled: true })
  await turn(s1, '再次启用记忆一')
  const cu2 = await api('context_usage', { id: s1 })
  ok('chars.memory：启用记忆后元数据（id/title/chars/status，无正文）与预算（规则后剩余）', cu2.chars.memory.items.length === 1 && cu2.chars.memory.items[0].id === m1.item.id && cu2.chars.memory.items[0].title === '记忆一' && cu2.chars.memory.items[0].chars === MEM1_CHARS && cu2.chars.memory.budget.used === MEM1_CHARS && cu2.chars.memory.budget.max === REMAIN && cu2.chars.total.used === RULE_CHARS + MEM1_CHARS && !JSON.stringify(cu2).includes(MEM1_MARK), JSON.stringify({ items: cu2.chars.memory.items, b: cu2.chars.memory.budget, total: cu2.chars.total }))
  ok('pinned 含记忆固定项（present）', cu2.pinned.some((p) => p.kind === 'memory' && p.present && p.chars === MEM1_CHARS), JSON.stringify(cu2.pinned))

  console.log('— 复用 compact：压缩后 context_usage 压缩状态与固定项 —')
  {
    await turn(s1, 'BIG ' + 'x'.repeat(120000))
    const comp = await api('compact', { id: s1 })
    const cuC = await api('context_usage', { id: s1 })
    ok('手动压缩成功；context_usage 报告 hasSummary/afterCompaction 与固定项仍在（规则/记忆固定段压缩后保留）', comp.ok === true && cuC.compaction.hasSummary === true && cuC.pinned.some((p) => p.kind === 'rules' && p.present && p.survivesCompaction) && cuC.chars.memory.items.length === 1, JSON.stringify({ comp, compaction: cuC.compaction, pinned: cuC.pinned }))
    const reqC = await turn(s1, '压缩后下一轮')
    ok('压缩后下一轮真实请求仍含规则与已启用记忆（固定项不丢）', bodyText(reqC).includes(RULE_MARK) && bodyText(reqC).includes(MEM1_MARK))
  }

  console.log('— 撤销项目授权：下一轮不注入记忆/规则；固定项如实标注旧段；/state 无正文 —')
  await api('project_policy_set', { id: s1, root: proj, enabled: false })
  const cu3 = await api('context_usage', { id: s1 })
  ok('撤销后（下一轮前）：pinned 规则段标为旧会话段并给出 stale unknown', cu3.pinned.some((p) => p.kind === 'rules' && p.present && p.source === 'stale-session') && cu3.unknowns.some((u) => u.key === 'instructions.stale'), JSON.stringify({ pinned: cu3.pinned, unk: cu3.unknowns }))
  req = await turn(s1, '撤销后下一轮')
  ok('撤销后下一轮：请求不含规则/记忆；下一轮后无 project_context 固定项', !bodyText(req).includes(RULE_MARK) && !bodyText(req).includes(MEM1_MARK) && !bodyText(req).includes(MEM2_MARK))
  const cu4 = await api('context_usage', { id: s1 })
  ok('撤销后下一轮：pinned 不再含规则/记忆固定项，chars 未启用', !cu4.pinned.some((p) => p.kind === 'rules' || p.kind === 'memory') && cu4.chars.instructions.enabled === false && cu4.chars.memory.items.length === 0 && cu4.chars.total.used === 0, JSON.stringify({ pinned: cu4.pinned, chars: cu4.chars.instructions.enabled }))

  console.log('— 重启持久化：记忆存储与启用状态保留；另一项目不受影响 —')
  await api('project_policy_set', { id: s1, root: proj, enabled: true })
  await stopServer('SIGTERM')
  await startServer()
  list = await api('project_memory_list', { id: s1 })
  ok('重启后记忆条目与启用状态保留（记忆一启用；记忆二已删除）', list.items.length === 1 && list.items[0].id === m1.item.id && list.items[0].enabled === true && list.items[0].content === MEM1_TEXT)
  req = await turn(s1, '重启后记忆注入')
  ok('重启后真实请求仍注入规则与已启用记忆', bodyText(req).includes(RULE_MARK) && bodyText(req).includes(MEM1_MARK))
  ok('其他项目记忆独立（proj2 仍为空）', (await api('project_memory_list', { id: s2 })).items.length === 0)

  console.log('— 管理入口拒绝 / 未知值不伪造（无窗口模型）—')
  const { createManagementService, MANAGEMENT_CATALOG, MANAGEMENT_DENIED } = await import('../packages/coding-agent/src/core/workbench/management.mjs')
  const newActions = ['project_memory_list', 'project_memory_save', 'project_memory_set_enabled', 'project_memory_delete', 'checkpoint_list', 'checkpoint_create', 'checkpoint_rename', 'checkpoint_delete', 'checkpoint_preview', 'checkpoint_restore']
  ok('新动作全部列入 MANAGEMENT_DENIED 且不在管理目录', newActions.every((a) => MANAGEMENT_DENIED.has(a) && !MANAGEMENT_CATALOG.some((e) => e.name === a)))
  let invoked = 0
  const svc = createManagementService({ invoke: async () => { invoked++; return {} }, listSessions: () => [] })
  const denials = await Promise.all(newActions.map((a) => svc.call(a, { id: s1 }, { sessionId: s1, ask: async () => true }).then(() => ({ ok: true }), (e) => ({ ok: false, error: e.message }))))
  ok('管理入口（Agent 能力）不能调用新动作（invoke=0）', denials.every((d) => d.ok === false && /仅限用户在界面执行/.test(d.error)) && invoked === 0, JSON.stringify(denials.slice(0, 2)))
  // 无窗口模型：window.known=false、tokens null、unknowns 标注（不伪造 0）
  const s3 = await api('new', { cwd: proj2, environmentId: 'local', model: '' })
  const cu5 = await api('context_usage', { id: s3 })
  ok('未选模型/窗口未知：window.known=false/contextWindow=null，tokens=null，unknowns 说明 window/tokens（不伪造 0）', cu5.window?.known === false && cu5.window.contextWindow === null && cu5.tokens === null && cu5.tokenUsage.estimated === null && cu5.tokenUsage.measured === null && cu5.tokenUsage.source === 'unknown' && cu5.unknowns.some((u) => u.key === 'window') && cu5.unknowns.some((u) => u.key === 'tokens'), JSON.stringify({ w: cu5.window, tu: cu5.tokenUsage, u: cu5.unknowns }))
  // 新会话无消息（有窗口）：tokens null/unknown，不伪造 0
  const s4 = await api('new', { cwd: proj2, environmentId: 'local', model: 'mock/mock-model' })
  await api('model', { id: s4, key: 'mock/mock-model' })
  const cu6 = await api('context_usage', { id: s4 })
  ok('空会话：window 已知但 tokens=null（unknowns 含 tokens），不伪造 0', cu6.window.known === true && cu6.tokens === null && cu6.tokenUsage.source === 'unknown' && cu6.unknowns.some((u) => u.key === 'tokens'), JSON.stringify({ w: cu6.window, t: cu6.tokens, u: cu6.unknowns }))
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
