// E 后端项目规则/信任作用域集成测试（wyrm-foundation 底座 01）：
// 真实 Host（src）+ 本地模型替身核对下一轮请求：未授权不注入 → 授权后注入项目规则/有效配置/思考力度 → 切换项目不串用 →
// 重启保留 → 撤销不污染新任务（既有历史不篡改、运行中快照不变）→ 会话覆盖 → 预算截断 → 声明式插件预检/安装/启用/禁用/卸载链路。
// 隔离 HOME/WYRM_HOME/临时项目；端口 5050；不访问网络/真实数据。
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pp-e-'))
const projA = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pp-a-'))
const projB = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pp-b-'))
const projC = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pp-c-'))
const pluginSrc = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pp-plugin-'))
const port = 5050
const base = 'http://127.0.0.1:' + port
let child = null, childLog = '', stub = null
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, String(detail).slice(0, 500)) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const TOKEN_A = 'PROJECT_A_RULE_XYZ'
const TOKEN_B = 'PROJECT_B_RULE_XYZ'
const TOKEN_PLUGIN = '插件示例规则标记-PLUGIN_XYZ'
const TOKEN_SDK_SYSTEM = 'OLD_SDK_SYSTEM_XYZ'
const STYLE_A = '项目A风格'
const STYLE_A_LOCAL = '项目A本地风格'
const STYLE_B = '项目B风格'
const STYLE_SESSION = '会话覆盖风格'

// 本地模型替身：记录每次 chat/completions 请求体（messages/system 等），流式返回固定文本；消息含 SLOW 时延迟 1.2s。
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
    const chunk = (delta, finish = null) => send({ id: 'c1', object: 'chat.completion.chunk', model: json.model || 'mock-model', choices: [{ index: 0, delta, finish_reason: finish }] })
    // 子代理链路：父轮出现 SPAWN_CHILD 且尚无工具结果时，调用 review_workspace（只读子代理）→ 子代理再发一次模型请求
    const msgs = Array.isArray(json.messages) ? json.messages : []
    const hasToolResult = msgs.some((m) => m.role === 'tool' || m.tool_call_id)
    if (JSON.stringify(json).includes('SPAWN_CHILD') && !hasToolResult) {
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_child', type: 'function', function: { name: 'review_workspace', arguments: JSON.stringify({ task: 'CHILD_TASK_MARKER 子任务', name: 'kid', permission: 'read' }) } }] })
      chunk({}, 'tool_calls')
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    if (slow) await delay(1200)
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
const state = async () => (await (await fetch(base + '/state')).json()).payload
const sess = async (id) => (await state()).sessions.find((x) => x.id === id)
async function waitIdle(id, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (!(await state()).busy.includes(id)) return
    await delay(60)
  }
  throw Error('等待会话空闲超时')
}
// 真实发一轮 prompt，返回本轮（最后一条）模型请求体
async function turn(id, text) {
  const before = stub.requests.length
  await api('prompt', { id, text })
  await delay(80)
  await waitIdle(id)
  for (let i = 0; i < 50 && stub.requests.length <= before; i++) await delay(50)
  return stub.requests.at(-1) || {}
}
const systemText = (req) => {
  const msgs = Array.isArray(req.messages) ? req.messages : []
  return msgs.filter((m) => m.role === 'system').map((m) => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((x) => x?.text || '').join('') : '').join('\n')
}
const bodyText = (req) => JSON.stringify(req)
const srcOf = (src) => typeof src === 'string' ? { source: src, path: '' } : { source: src?.source || '', path: src?.path || '' }
const isSrc = (src, name) => srcOf(src).source === name

try {
  // ── 准备临时项目与文件 ──
  for (const [dir, name] of [[projA, 'A'], [projB, 'B'], [projC, 'C']]) fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
  // A：Git 根 + 规则/设置/本地设置 + 同名 SDK SYSTEM.md（不得被当作项目规则/不得加载）
  { const g = spawnSync('git', ['init', '-q'], { cwd: projA, encoding: 'utf8' }); if (g.status !== 0) throw Error('git init 失败: ' + g.stderr) }
  fs.writeFileSync(path.join(projA, 'AGENTS.md'), '# A 项目规则\n- ' + TOKEN_A + '：修改前先读文件并说明原因。\n')
  fs.writeFileSync(path.join(projA, 'sub', 'AGENTS.md'), '- A 子目录规则：SUB_RULE_A。\n')
  fs.mkdirSync(path.join(projA, '.wyrm'), { recursive: true })
  fs.writeFileSync(path.join(projA, '.wyrm', 'SYSTEM.md'), 'SYSTEM_MD_TOKEN ' + TOKEN_SDK_SYSTEM + '\n')
  fs.writeFileSync(path.join(projA, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: STYLE_A, defaultThinking: 'low', context: { maxInstructionChars: 4096 } }))
  fs.writeFileSync(path.join(projA, '.wyrm', 'settings.local.json'), JSON.stringify({ version: 1, outputStyle: STYLE_A_LOCAL }))
  // B：独立项目（无 Git）
  fs.writeFileSync(path.join(projB, 'AGENTS.md'), '# B 项目规则\n- ' + TOKEN_B + '\n')
  fs.mkdirSync(path.join(projB, '.wyrm'), { recursive: true })
  fs.writeFileSync(path.join(projB, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: STYLE_B }))
  // C：超长规则（预算截断测试）
  fs.writeFileSync(path.join(projC, 'AGENTS.md'), 'HEAD_C ' + 'C'.repeat(2600) + ' TAIL_C\n')
  // 声明式插件目录（复制示例并替换一个可识别标记，便于断言请求内容）
  fs.cpSync(path.join(root, 'examples/plugin-instructions-demo'), pluginSrc, { recursive: true })
  const rulesFile = path.join(pluginSrc, 'rules.md')
  fs.writeFileSync(rulesFile, fs.readFileSync(rulesFile, 'utf8') + '\n- ' + TOKEN_PLUGIN + '\n')

  stub = await startStub()
  await startServer()
  const st0 = await state()
  ok('state.actions 暴露 project_policy_get/set 与 plugin_preview', ['project_policy_get', 'project_policy_set', 'plugin_preview'].every((a) => st0.actions.includes(a)), JSON.stringify(st0.actions.filter((a) => /policy|preview/.test(a))))
  await api('provider_save', {
    id: 'mock', create: true, name: 'Mock Local', baseUrl: `http://127.0.0.1:${stub.port}/v1`, api: 'openai-completions', key: 'test-key',
    models: [{ id: 'mock-model', name: 'Mock Model', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: true }],
  })
  await api('project', { path: projA, environmentId: 'local' })
  await api('project', { path: projB, environmentId: 'local' })
  await api('project', { path: projC, environmentId: 'local' })
  const sA = await api('new', { cwd: projA, environmentId: 'local', model: 'mock/mock-model' })
  const sB = await api('new', { cwd: projB, environmentId: 'local', model: 'mock/mock-model' })
  const sC = await api('new', { cwd: projC, environmentId: 'local', model: 'mock/mock-model' })
  const sAsub = await api('new', { cwd: projA, environmentId: 'local', model: 'mock/mock-model' })
  await api('session_cwd', { id: sAsub, cwd: path.join(projA, 'sub') })
  for (const id of [sA, sB, sC, sAsub]) await api('model', { id, key: 'mock/mock-model' })
  const models = (await state()).models
  const mockModel = models.find((m) => m.key === 'mock/mock-model')
  const efforts = mockModel?.efforts || []
  ok('本地替身模型可用并暴露思考级别列表', efforts.length > 0, JSON.stringify(mockModel))

  console.log('— 未授权：不注入、不读取规则正文、只显示候选/状态 —')
  let pol = await api('project_policy_get', { id: sA })
  ok('未授权 get：supported=true / enabled=false / root=A(real)', pol.supported === true && pol.enabled === false && pol.root === fs.realpathSync(projA) && pol.environmentId === 'local', JSON.stringify({ s: pol.supported, e: pol.enabled, r: pol.root }))
  ok('未授权 get：不含 agentsFiles/规则正文；值仅为全局/会话默认', !('agentsFiles' in pol) && !JSON.stringify(pol).includes(TOKEN_A) && !JSON.stringify(pol).includes(STYLE_A) && pol.sources.outputStyle !== 'project' && pol.sources.outputStyle !== 'project-local', JSON.stringify(pol.values))
  ok('未授权 get：files 不含已加载规则（仅候选或空）', (pol.files || []).every((f) => f.status !== 'loaded' && f.chars === 0), JSON.stringify(pol.files))
  let req = await turn(sA, '未授权第一轮')
  let sys = systemText(req)
  ok('未授权真实下一轮：请求不含 A 规则/项目风格/本地风格/SDK SYSTEM.md', !bodyText(req).includes(TOKEN_A) && !bodyText(req).includes(STYLE_A) && !bodyText(req).includes(STYLE_A_LOCAL) && !bodyText(req).includes(TOKEN_SDK_SYSTEM), sys.slice(0, 200))
  ok('未授权真实下一轮：无 project_instructions 段', !sys.includes('project_instructions') && !sys.includes('Project-specific instructions'))

  console.log('— 授权（显式确认）后：规则、有效配置、思考力度进入下一轮真实请求 —')
  const setA = await api('project_policy_set', { id: sA, root: projA, enabled: true })
  ok('set 授权：enabled=true，本地设置覆盖项目设置，来源逐字段标注', setA.enabled === true && setA.values.outputStyle === STYLE_A_LOCAL && isSrc(setA.sources.outputStyle, 'project-local') && /settings\.local\.json/.test(srcOf(setA.sources.outputStyle).path) && setA.values.defaultThinking === 'low' && isSrc(setA.sources.defaultThinking, 'project') && setA.values.context.maxInstructionChars === 4096 && isSrc(setA.sources['context.maxInstructionChars'], 'project'), JSON.stringify({ v: setA.values, s: setA.sources }))
  ok('set 响应：files 列出规则/设置来源与状态，不含正文/agentsFiles', setA.files.some((f) => f.path.endsWith('AGENTS.md') && f.kind === 'rule' && f.status === 'loaded' && f.chars > 0) && setA.files.some((f) => f.path.endsWith('settings.local.json') && f.status === 'loaded') && setA.budget.max === 4096 && setA.budget.used > 0 && !('agentsFiles' in setA) && !JSON.stringify(setA).includes(TOKEN_A), JSON.stringify({ files: setA.files.map((f) => path.basename(f.path) + ':' + f.status), budget: setA.budget }))
  req = await turn(sA, '授权后第一轮')
  sys = systemText(req)
  ok('授权后真实请求：包含项目规则（标注为 project_instructions）', sys.includes('<project_instructions') && sys.includes(TOKEN_A) && sys.includes('Project-specific instructions'), sys.slice(-500))
  ok('授权后真实请求：应用本地 outputStyle 覆盖（output_style 段）', sys.includes('output_style') && sys.includes(STYLE_A_LOCAL) && !sys.includes(STYLE_A + '\n'), sys.slice(-400))
  ok('授权后真实请求：不加载旧 SDK 项目 SYSTEM.md（与项目规则不混淆）', !bodyText(req).includes(TOKEN_SDK_SYSTEM))
  let ss = await api('session_settings_get', { id: sA })
  ok('思考力度：项目 defaultThinking=low 生效（无会话显式偏好）', ss.effectiveThinking === 'low', JSON.stringify({ eff: ss.effectiveThinking, efforts }))

  console.log('— 项目隔离：切换/并行项目不串用；Git 根与子目录 —')
  pol = await api('project_policy_get', { id: sB })
  ok('B 未授权：不读取 B 规则（enabled=false）', pol.enabled === false && pol.root === fs.realpathSync(projB) && !JSON.stringify(pol).includes(TOKEN_B))
  req = await turn(sB, 'B 未授权')
  ok('B 未授权请求：不含 A 或 B 规则', !bodyText(req).includes(TOKEN_A) && !bodyText(req).includes(TOKEN_B) && !bodyText(req).includes(STYLE_A))
  const setB = await api('project_policy_set', { id: sB, root: projB, enabled: true })
  ok('B 授权：B 规则/风格独立生效（不继承 A 本地设置）', setB.enabled === true && setB.values.outputStyle === STYLE_B && isSrc(setB.sources.outputStyle, 'project') && setB.values.context.maxInstructionChars === 16384, JSON.stringify(setB.values))
  req = await turn(sB, 'B 授权后')
  sys = systemText(req)
  ok('B 授权请求：只含 B 规则/风格，不含 A', sys.includes(TOKEN_B) && sys.includes(STYLE_B) && !sys.includes(TOKEN_A) && !sys.includes(STYLE_A_LOCAL))
  req = await turn(sA, 'A 仍只含 A')
  sys = systemText(req)
  ok('A 请求仍只含 A（互不串用）', sys.includes(TOKEN_A) && !sys.includes(TOKEN_B) && !sys.includes(STYLE_B))
  pol = await api('project_policy_get', { id: sAsub })
  ok('A 子目录会话：项目根仍为 Git 根 A（规则覆盖根→cwd）', pol.root === fs.realpathSync(projA) && pol.supported === true)
  const setSub = await api('project_policy_set', { id: sAsub, root: projA, enabled: true })
  req = await turn(sAsub, 'A 子目录轮次')
  sys = systemText(req)
  ok('子目录会话请求：含根 AGENTS.md 与 sub/AGENTS.md（root→cwd）', sys.includes(TOKEN_A) && sys.includes('SUB_RULE_A') && setSub.enabled === true)

  console.log('— 不同工作树单独授权（按 env::真实根 隔离）—')
  {
    const wtA = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-pp-wt-'))
    fs.rmSync(wtA, { recursive: true, force: true })
    const g = spawnSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=t', 'commit', '-q', '-m', 'init', '--allow-empty'], { cwd: projA, encoding: 'utf8' })
    if (g.status !== 0) throw Error('git commit 失败: ' + g.stderr)
    const w = spawnSync('git', ['worktree', 'add', '-q', '-b', 'wt-probe', wtA], { cwd: projA, encoding: 'utf8' })
    if (w.status !== 0) throw Error('git worktree 失败: ' + w.stderr)
    fs.writeFileSync(path.join(wtA, 'AGENTS.md'), '- WT_RULE_ONLY：工作树独立规则。\n')
    await api('project', { path: wtA, environmentId: 'local' })
    const sWt = await api('new', { cwd: wtA, environmentId: 'local', model: 'mock/mock-model' })
    await api('model', { id: sWt, key: 'mock/mock-model' })
    const pWt = await api('project_policy_get', { id: sWt })
    ok('工作树会话根为工作树真实路径（独立于主仓库根）', pWt.root === fs.realpathSync(wtA) && pWt.enabled === false, JSON.stringify({ root: pWt.root, wt: fs.realpathSync(wtA), enabled: pWt.enabled }))
    const rWt0 = await turn(sWt, '工作树未授权')
    ok('主仓库已授权不会串到工作树（未授权工作树不注入 WT/主仓库规则）', !bodyText(rWt0).includes('WT_RULE_ONLY') && !bodyText(rWt0).includes(TOKEN_A))
    const setWt = await api('project_policy_set', { id: sWt, root: wtA, enabled: true })
    const rWt1 = await turn(sWt, '工作树授权后')
    ok('工作树单独授权后仅注入工作树规则', setWt.enabled === true && bodyText(rWt1).includes('WT_RULE_ONLY') && !bodyText(rWt1).includes(TOKEN_A))
    await api('project_policy_set', { id: sWt, root: wtA, enabled: false })
    spawnSync('git', ['worktree', 'remove', '--force', wtA], { cwd: projA })
    fs.rmSync(wtA, { recursive: true, force: true })
  }

  console.log('— 授权边界：root 不一致 / 草稿上下文 / 未登记路径 / 远端与不可靠根 —')
  ok('set 根不一致被拒', (await tryApi('project_policy_set', { id: sA, root: projB, enabled: true })).ok === false)
  const draftGet = await api('project_policy_get', { cwd: projA, environmentId: 'local' })
  ok('草稿上下文（已登记项目 cwd）可查询且与项目根一致', draftGet.root === fs.realpathSync(projA) && draftGet.enabled === true)
  const draftSet = await api('project_policy_set', { cwd: projA, environmentId: 'local', root: projA, enabled: false })
  ok('草稿上下文可撤销授权（按 env::真实根 隔离，影响同根会话）', draftSet.enabled === false && (await api('project_policy_get', { id: sA })).enabled === false)
  await api('project_policy_set', { cwd: projA, environmentId: 'local', root: projA, enabled: true })
  ok('未登记路径 / 非目录被拒（不信任客户端任意路径）', (await tryApi('project_policy_get', { cwd: '/etc', environmentId: 'local' })).ok === false && (await tryApi('project_policy_get', { cwd: path.join(home, 'nope'), environmentId: 'local' })).ok === false)
  const policyMod = await import('../packages/coding-agent/src/core/workbench/project-policy.mjs')
  const remoteRoot = policyMod.computeProjectRoot({ cwd: projA, environmentId: 'remote-x', home })
  const homeRoot = policyMod.computeProjectRoot({ cwd: home, environmentId: 'local', home })
  const rootRoot = policyMod.computeProjectRoot({ cwd: '/', environmentId: 'local', home })
  ok('远端/不可靠根明确不支持（不回落宿主机）', remoteRoot.supported === false && /远端/.test(remoteRoot.reason) && homeRoot.supported === false && rootRoot.supported === false, JSON.stringify({ remoteRoot, homeRoot, rootRoot }))
  const remotePol = policyMod.resolveProjectPolicy({ home, cwd: projA, environmentId: 'remote-x', globalSettings: { outputStyle: 'G' }, pluginInstructions: [] })
  ok('远端策略：supported=false、无规则文件、无注入数据、值为全局', remotePol.supported === false && remotePol.enabled === false && remotePol.agentsFiles.length === 0 && remotePol.files.length === 0 && remotePol.values.outputStyle === 'G')

  console.log('— 会话显式偏好优先与预算截断 —')
  const beforeSet = await api('session_settings_get', { id: sA })
  await api('session_settings', { id: sA, patch: { outputStyle: STYLE_SESSION, thinkingLevel: efforts.includes('high') ? 'high' : efforts.at(-1), context: { maxInstructionChars: 1024 } } })
  pol = await api('project_policy_get', { id: sA })
  const lvl = efforts.includes('high') ? 'high' : efforts.at(-1)
  ok('会话覆盖：outputStyle/思考力度/预算来源为 session 且优先于项目/本地', pol.values.outputStyle === STYLE_SESSION && isSrc(pol.sources.outputStyle, 'session') && pol.values.defaultThinking === lvl && isSrc(pol.sources.defaultThinking, 'session') && pol.values.context.maxInstructionChars === 1024 && isSrc(pol.sources['context.maxInstructionChars'], 'session') && pol.budget.max === 1024, JSON.stringify({ v: pol.values, s: pol.sources }))
  ok('会话覆盖后 effectiveThinking 随会话偏好', (await api('session_settings_get', { id: sA })).effectiveThinking === lvl)
  req = await turn(sA, '会话覆盖轮次')
  sys = systemText(req)
  ok('会话覆盖真实请求：使用会话风格与截断后的规则（≤1024 字符）', sys.includes(STYLE_SESSION) && !sys.includes(STYLE_A_LOCAL) && sys.includes(TOKEN_A))
  const setCA = await api('project_policy_set', { id: sC, root: projC, enabled: true })
  ok('预算截断（项目默认 16384 不截断 2.6k 规则；会话 1024 截断）', setCA.files.some((f) => f.path.endsWith('AGENTS.md') && f.status === 'loaded'))
  await api('session_settings', { id: sC, patch: { context: { maxInstructionChars: 1024 } } })
  const polC = await api('project_policy_get', { id: sC })
  ok('超限可解释：规则状态 truncated、chars=1024、诊断说明预算、budget.used=1024', polC.files.some((f) => f.path.endsWith('AGENTS.md') && f.status === 'truncated' && f.chars === 1024) && polC.budget.used === 1024 && polC.diagnostics.some((d) => /预算/.test(d.message) && /截断/.test(d.message)), JSON.stringify({ files: polC.files, diag: polC.diagnostics, budget: polC.budget }))
  req = await turn(sC, '截断轮次')
  sys = systemText(req)
  ok('截断真实请求：含 HEAD_C 且不含 TAIL_C（受 1024 字符预算约束）', sys.includes('HEAD_C') && !sys.includes('TAIL_C'))
  await api('session_settings', { id: sA, patch: { outputStyle: null, thinkingLevel: null, context: null } })
  pol = await api('project_policy_get', { id: sA })
  ok('清除会话覆盖后回到项目/本地值', pol.values.outputStyle === STYLE_A_LOCAL && isSrc(pol.sources.outputStyle, 'project-local') && pol.values.context.maxInstructionChars === 4096 && isSrc(pol.sources['context.maxInstructionChars'], 'project'))

  console.log('— 子代理（SDK child）继承受控项目规则快照，不读取 SDK 默认上下文文件 —')
  {
    const before = stub.requests.length
    await api('prompt', { id: sA, text: 'SPAWN_CHILD 授权下子代理' })
    await delay(100)
    await waitIdle(sA, 20000)
    const turnReqs = stub.requests.slice(before)
    const childReq = turnReqs.find((r) => JSON.stringify(r).includes('CHILD_TASK_MARKER'))
    ok('子代理发起真实模型请求并继承项目规则（project_instructions）', !!childReq && systemText(childReq).includes(TOKEN_A) && systemText(childReq).includes('project_instructions') && !bodyText(childReq).includes(TOKEN_SDK_SYSTEM), childReq ? systemText(childReq).slice(-260) : JSON.stringify(turnReqs.map((r) => JSON.stringify(r).slice(0, 80))))
  }

  console.log('— 重启保留 —')
  await stopServer('SIGTERM')
  await startServer()
  pol = await api('project_policy_get', { id: sA })
  ok('重启后授权保留（WYRM_HOME/project-policy.json 持久化）', pol.enabled === true && pol.values.outputStyle === STYLE_A_LOCAL && pol.budget.max === 4096 && pol.files.some((f) => f.path.endsWith('AGENTS.md') && f.status === 'loaded'), JSON.stringify({ e: pol.enabled, v: pol.values }))
  req = await turn(sA, '重启后第一轮')
  ok('重启后真实请求仍注入 A 规则与风格', systemText(req).includes(TOKEN_A) && systemText(req).includes(STYLE_A_LOCAL))
  ok('重启后 B 授权仍独立保留', (await api('project_policy_get', { id: sB })).enabled === true)

  console.log('— 撤销：不污染新任务、运行中快照不变、既有历史不篡改 —')
  const historyBefore = JSON.stringify((await sess(sA)).messages)
  const running = api('prompt', { id: sA, text: 'SLOW 运行中撤销测试' })
  await delay(250)
  await api('project_policy_set', { id: sA, root: projA, enabled: false })
  await running
  await waitIdle(sA)
  // 运行中那一轮的请求在撤销前已发出（含 A 规则）；撤销后下一轮不再包含
  const runningReq = stub.requests.at(-1)
  ok('运行中快照不变：撤销时正在运行的那轮请求仍含 A 规则（已发出快照）', systemText(runningReq).includes(TOKEN_A))
  req = await turn(sA, '撤销后新任务')
  sys = systemText(req)
  ok('撤销后新任务请求不再包含旧项目规则/项目风格（不重发）', !bodyText(req).includes(TOKEN_A) && !bodyText(req).includes(STYLE_A_LOCAL) && !sys.includes('project_instructions') && !sys.includes(STYLE_A_LOCAL), sys.slice(0, 300))
  const after = await sess(sA)
  ok('既有历史不篡改：撤销前的历史消息保持不变（仅追加运行中一轮与撤销后一轮）', after.messages.length === JSON.parse(historyBefore).length + 4 && JSON.stringify(after.messages.slice(0, JSON.parse(historyBefore).length)) === historyBefore, JSON.stringify({ before: JSON.parse(historyBefore).length, after: after.messages.length }))
  {
    const before = stub.requests.length
    await api('prompt', { id: sA, text: 'SPAWN_CHILD 撤销后子代理' })
    await delay(100)
    await waitIdle(sA, 20000)
    const turnReqs = stub.requests.slice(before)
    const childReq = turnReqs.find((r) => JSON.stringify(r).includes('CHILD_TASK_MARKER'))
    ok('撤销后子代理请求不再包含项目规则（未授权不进入模型）', !!childReq && !bodyText(childReq).includes(TOKEN_A) && !systemText(childReq).includes('project_instructions'), childReq ? systemText(childReq).slice(-200) : 'no child request')
  }
  const stateRaw = JSON.stringify(await state())
  ok('状态快照/错误不回显规则原文与私有配置（/state 不含规则标记）', !stateRaw.includes(TOKEN_A) && !stateRaw.includes(TOKEN_B) && !stateRaw.includes(TOKEN_PLUGIN))
  pol = await api('project_policy_get', { id: sA })
  ok('撤销后 get：enabled=false、值回全局/默认、files 无 loaded 规则', pol.enabled === false && pol.values.outputStyle === '' && pol.files.every((f) => f.status !== 'loaded'))

  console.log('— 插件：预检（只读）→ 安装默认关闭 → 显式启用进入下一轮 → 禁用/重启/卸载 —')
  const preview = await api('plugin_preview', { source: { type: 'dir', path: pluginSrc } })
  ok('plugin_preview：返回版本/来源/贡献/诊断/canInstall，纯声明式 executable=false', preview.id === 'instructions-demo' && preview.version === 1 && preview.kind === 'instructions' && preview.executable === false && preview.canInstall === true && preview.contributions.some((c) => c.kind === 'instructions' && c.path === 'rules.md') && Array.isArray(preview.diagnostics) && preview.diagnostics.length === 0, JSON.stringify(preview).slice(0, 300))
  ok('plugin_preview 只读：不安装、不进入插件列表、不改项目策略', !(await api('plugin_list')).some((p) => p.id === 'instructions-demo') && !(await api('project_policy_get', { id: sA })).files.some((f) => f.kind === 'plugin'))
  await api('project_policy_set', { id: sA, root: projA, enabled: true })
  const installed = await api('plugin_install', { source: { type: 'dir', path: pluginSrc } })
  ok('插件安装成功且默认关闭', installed.id === 'instructions-demo' && (await api('plugin_list')).find((p) => p.id === 'instructions-demo')?.enabled === false, JSON.stringify(installed))
  pol = await api('project_policy_get', { id: sA })
  req = await turn(sA, '插件未启用')
  ok('安装未启用：项目策略与下一轮请求不含插件指令', !pol.files.some((f) => f.kind === 'plugin') && !bodyText(req).includes(TOKEN_PLUGIN))
  await api('plugin_enable', { id: 'instructions-demo' })
  pol = await api('project_policy_get', { id: sA })
  ok('显式启用：项目策略 files 含 plugin:instructions-demo/rules.md（kind plugin loaded）且预算计入', pol.files.some((f) => f.kind === 'plugin' && f.path === 'plugin:instructions-demo/rules.md' && f.status === 'loaded' && f.chars > 0), JSON.stringify(pol.files))
  req = await turn(sA, '插件启用后')
  sys = systemText(req)
  ok('启用后真实下一轮请求包含插件指令（项目指令上下文内）', sys.includes(TOKEN_PLUGIN) && sys.includes('project_instructions'))
  ok('插件指令仅属于项目授权上下文：B 未授权/禁用时不会收到插件指令', (await (async () => { await api('project_policy_set', { id: sB, root: projB, enabled: false }); const rb = await turn(sB, 'B 撤销后插件不注入'); return !bodyText(rb).includes(TOKEN_PLUGIN) })()))
  await api('plugin_disable', { id: 'instructions-demo' })
  pol = await api('project_policy_get', { id: sA })
  req = await turn(sA, '插件禁用后')
  ok('禁用后：策略与下一轮请求不再包含插件指令，但插件仍可见可管理', !pol.files.some((f) => f.kind === 'plugin') && !bodyText(req).includes(TOKEN_PLUGIN) && (await api('plugin_list')).some((p) => p.id === 'instructions-demo' && p.enabled === false))
  await api('plugin_enable', { id: 'instructions-demo' })
  await stopServer('SIGTERM')
  await startServer()
  req = await turn(sA, '插件重启后')
  ok('重启后已启用插件仍贡献指令', systemText(req).includes(TOKEN_PLUGIN))
  await api('plugin_uninstall', { id: 'instructions-demo' })
  pol = await api('project_policy_get', { id: sA })
  req = await turn(sA, '插件卸载后')
  ok('卸载后：策略与请求不再包含插件指令，列表无该插件', !pol.files.some((f) => f.kind === 'plugin') && !bodyText(req).includes(TOKEN_PLUGIN) && !(await api('plugin_list')).some((p) => p.id === 'instructions-demo'))

  console.log('— 设置白名单 / 管理入口拒绝 / 不泄漏 —')
  ok('全局 context.maxInstructionChars 白名单校验（非法值拒绝）', (await tryApi('settings_update', { context: { maxInstructionChars: 100 } })).ok === false && (await tryApi('settings_update', { context: { maxInstructionChars: 70000 } })).ok === false && (await tryApi('settings_update', { context: { maxInstructionChars: 1.5 } })).ok === false && (await tryApi('settings_update', { context: { other: 1 } })).ok === false)
  const upd = await api('settings_update', { context: { maxInstructionChars: 2048 } })
  ok('全局 context.maxInstructionChars 合法值生效并成为无项目覆盖时的预算', upd.context.maxInstructionChars === 2048 && (await api('project_policy_get', { id: sB })).budget.max === 2048)
  pol = await api('project_policy_get', { id: sA })
  ok('项目文件预算覆盖全局（A 项目 4096 优先于全局 2048）', pol.budget.max === 4096)
  await api('settings_update', { context: null })
  ok('会话 context 白名单校验（非法拒绝）', (await tryApi('session_settings', { id: sA, patch: { context: { maxInstructionChars: 10 } } })).ok === false && (await tryApi('session_settings', { id: sA, patch: { context: { foo: 1 } } })).ok === false)
  const { createManagementService, MANAGEMENT_CATALOG, MANAGEMENT_DENIED } = await import('../packages/coding-agent/src/core/workbench/management.mjs')
  ok('三项新增动作列入 MANAGEMENT_DENIED 且不在管理目录', ['project_policy_get', 'project_policy_set', 'plugin_preview'].every((a) => MANAGEMENT_DENIED.has(a) && !MANAGEMENT_CATALOG.some((e) => e.name === a)))
  let invoked = 0
  const svc = createManagementService({ invoke: async () => { invoked++; return {} }, listSessions: () => [] })
  const denials = await Promise.all(['project_policy_get', 'project_policy_set', 'plugin_preview'].map((a) => svc.call(a, { id: sA }, { sessionId: sA, ask: async () => true }).then(() => ({ ok: true }), (e) => ({ ok: false, error: e.message }))))
  ok('管理入口（Agent 能力）不能调用项目策略/插件预检（invoke=0）', denials.every((d) => d.ok === false && /仅限用户在界面执行/.test(d.error)) && invoked === 0, JSON.stringify(denials))
  const badPreview = await tryApi('plugin_preview', { source: { type: 'dir', path: path.join(pluginSrc, 'missing') } })
  ok('预检不存在目录返回诊断且 canInstall=false（不抛服务错误）', badPreview.ok === true && badPreview.value.canInstall === false && badPreview.value.diagnostics.length > 0)
} catch (e) {
  fail++
  console.log('  ✗ 套件异常', e.stack || e.message)
  try { console.log('server log tail:', childLog.slice(-800)) } catch {}
} finally {
  await stopServer('SIGKILL')
  try { await stub?.close() } catch {}
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(projA, { recursive: true, force: true })
  fs.rmSync(projB, { recursive: true, force: true })
  fs.rmSync(projC, { recursive: true, force: true })
  fs.rmSync(pluginSrc, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
