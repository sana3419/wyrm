// F independent baseline for foundation: project policy + declarative instructions plugin.
// Isolated HOME/WYRM_HOME/project/mock model. Ports: host 5062, model 5063.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import path from 'node:path'

const root = process.cwd()
const tmp = fs.mkdtempSync(path.join(process.env.WYRM_TEST_TMP || os.tmpdir(), 'wyrm-project-policy-e2e-'))
const home = path.join(tmp, 'home'), data = path.join(tmp, 'data'), projA = path.join(tmp, 'projectA'), projB = path.join(tmp, 'projectB')
const subA = path.join(projA, 'sub')
const hostPort = 5062, modelPort = 5063, base = `http://127.0.0.1:${hostPort}`
const distMode = process.env.F_HOST_MODE === 'dist' || process.env.WYRM_TEST_DIST === '1'
const env = { ...process.env, HOME: home, WYRM_HOME: data, TMPDIR: tmp, PORT: String(hostPort), WYRM_DEMO: '0', WYRM_BACKEND_BUNDLE: distMode ? '1' : '0', WYRM_STARTUP_LOG: distMode ? '1' : '0', PATH: '/usr/bin:/bin' }
fs.mkdirSync(data, { recursive: true }); fs.mkdirSync(path.join(projA, '.wyrm'), { recursive: true }); fs.mkdirSync(subA, { recursive: true }); fs.mkdirSync(path.join(projB, '.wyrm'), { recursive: true }); for (const dir of [projA, projB]) execFileSync('git', ['init', '-q'], { cwd: dir })
fs.writeFileSync(path.join(data, 'models-dev.json'), '{}')
const M = { root: 'ROOT_AGENTS_MARKER_6f0c', sub: 'SUB_AGENTS_MARKER_93ab', wyrm: 'ROOT_WYRM_MARKER_b8a0', dot: 'DOT_WYRM_MARKER_31f7', b: 'PROJECT_B_MARKER_c1a2', plugin: '修改代码前先阅读相关文件', v2: 'V2_UNIQUE_PLUGIN_RULE_9c41', secret: 'DO_NOT_ECHO_UNKNOWN_VALUE_8e2d', script: 'SCRIPT_SHOULD_NOT_RUN_77e1' }
fs.writeFileSync(path.join(projA, 'AGENTS.md'), `# Project A rules\n${M.root}\n`)
fs.writeFileSync(path.join(subA, 'AGENTS.md'), `# Nested rules\n${M.sub}\n`)
fs.writeFileSync(path.join(projA, 'WYRM.md'), `# Wyrm root\n${M.wyrm}\n`)
fs.writeFileSync(path.join(projA, '.wyrm', 'WYRM.md'), `# Dot Wyrm\n${M.dot}\n`)
fs.writeFileSync(path.join(projA, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: 'concise', defaultThinking: 'low', context: { maxInstructionChars: 4096 }, unknownSecret: M.secret }))
fs.writeFileSync(path.join(projA, '.wyrm', 'settings.local.json'), JSON.stringify({ version: 1, outputStyle: 'detailed' }))
fs.writeFileSync(path.join(projB, 'AGENTS.md'), `# Project B rules\n${M.b}\n`)
fs.writeFileSync(path.join(projB, '.wyrm', 'settings.json'), JSON.stringify({ version: 1, outputStyle: 'concise' }))
const exampleDir = path.join(root, 'examples/plugin-instructions-demo'), v2Dir = path.join(tmp, 'plugin-v2'), scriptDir = path.join(tmp, 'plugin-script')
fs.mkdirSync(v2Dir); fs.mkdirSync(scriptDir)
fs.writeFileSync(path.join(v2Dir, 'manifest.json'), JSON.stringify({ schemaVersion: 1, kind: 'instructions', id: 'instructions-demo', name: 'V2 fixture', version: 2, instructions: ['rules.md'] }))
fs.writeFileSync(path.join(v2Dir, 'rules.md'), `# V2\n${M.v2}\n`)
const scriptMarker = path.join(tmp, 'script-ran.marker'), importMarker = path.join(tmp, 'import-ran.marker')
fs.writeFileSync(path.join(scriptDir, 'manifest.json'), JSON.stringify({ schemaVersion: 1, kind: 'tool', id: 'baseline-script', name: 'Baseline Script', version: 1, key: 'baseline_script', entry: 'index.mjs', scripts: { install: `touch ${scriptMarker}` } }))
fs.writeFileSync(path.join(scriptDir, 'index.mjs'), `import fs from 'node:fs'
import os from 'node:os'; fs.writeFileSync(${JSON.stringify(importMarker)}, 'imported'); export default async function () { return { ok: true } }`)

let host, mock, pass = 0, fail = 0
const requests = []
const model = http.createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk
  if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":[]}') }
  let body; try { body = JSON.parse(raw) } catch { body = {} }
  requests.push({ raw, body })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (delta, finish = null) => res.write('data: ' + JSON.stringify({ id: 'f1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + '\n\n')
  send({ role: 'assistant', content: 'BASELINE_MODEL_REPLY' }); send({}, 'stop'); res.end('data: [DONE]\n\n')
})
const check = async (name, fn) => {
  try { const detail = await fn(); console.log('PASS ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 180))); pass++ }
  catch (e) { console.log('FAIL ' + name + ' — ' + String(e.message || e).slice(0, 240)); fail++ }
}
async function startHost() {
  host = spawn(process.execPath, distMode ? ['server.mjs'] : ['--input-type=module', '-e', "import { register } from 'node:module'; register('./test/hooks.mjs', import.meta.url); await import('./packages/coding-agent/src/core/workbench/http.mjs')"], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout.on('data', b => { if (process.env.F_DEBUG) process.stdout.write(b) }); host.stderr.on('data', b => { if (process.env.F_DEBUG) process.stderr.write(b) })
  for (let i = 0; i < 300; i++) { if (host.exitCode != null) throw Error('host exited ' + host.exitCode); try { const r = await fetch(base + '/state'); if (r.ok) return } catch {} await wait(50) }
  throw Error('host startup timeout')
}
async function stopHost() { if (host && host.exitCode == null && !host.signalCode) { const ended = once(host, 'exit'); host.kill('SIGTERM'); await Promise.race([ended, wait(1500)]); if (host.exitCode == null && !host.signalCode) host.kill('SIGKILL'); await ended.catch(() => {}) } }
const api = async (action, params = {}) => { const r = await fetch(base + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) }); const j = await r.json().catch(() => ({})); if (!r.ok) { const e = Error(j.payload?.error || j.error || 'HTTP ' + r.status); e.code = j.payload?.code; throw e } return j.payload }
const state = async () => (await (await fetch(base + '/state')).json()).payload
async function promptIn(cwd, text, tag) {
  const before = requests.length
  const created = await api('create_and_prompt', { text: text || ('baseline ' + tag), cwd, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
  let st; for (let i = 0; i < 300; i++) { st = await state(); const s = st.sessions.find(x => x.id === created.id); if (s && !st.busy.includes(created.id) && requests.length > before) break; if (s && !st.busy.includes(created.id) && i > 80) break; await wait(50) }
  const added = requests.slice(before); const blob = added.map(x => x.raw).join('\n'); if (process.env.F_DUMP_REQ) fs.writeFileSync(path.join(tmp, 'request-' + tag + '.json'), JSON.stringify(added.map(x => x.body), null, 2))
  return { sid: created.id, added, blob, state: st }
}
const positions = (blob, markers) => markers.map(m => blob.indexOf(m))
const policyGet = sid => api('project_policy_get', { id: sid })
const policySet = (sid, rootDir, enabled) => api('project_policy_set', { id: sid, root: rootDir, enabled })
const pluginSource = p => ({ type: 'dir', path: p })

try {
  await new Promise((resolve, reject) => { model.once('error', reject); model.listen(modelPort, '127.0.0.1', resolve) })
  await startHost()
  await api('provider_save', { id: 'mock', create: true, name: 'Local baseline', baseUrl: `http://127.0.0.1:${modelPort}/v1`, api: 'openai-completions', key: 'test-key', models: [{ id: 'mock-model', name: 'Mock', input: ['text'], contextWindow: 64000, maxTokens: 4096, reasoning: true }] })

  let sidA, unauth
  await check('project policy API exists and unauthorized prompt does not inject AGENTS/.wyrm rules', async () => {
    unauth = await promptIn(subA, 'unauthorized baseline prompt', 'unauth'); sidA = unauth.sid
    assert.ok(!unauth.blob.includes(M.root) && !unauth.blob.includes(M.sub) && !unauth.blob.includes(M.dot) && !unauth.blob.includes(M.wyrm), 'unauthorized request leaked project rule marker')
    const p = await policyGet(sidA); assert.equal(p.enabled, false); assert.equal(p.supported, true); assert.ok(p.root && p.environmentId === 'local'); assert.ok(p.budget?.max >= 1024); return p
  })

  await check('project_policy_set explicit enable returns effective whitelist values, sources, files, diagnostics, budget without rule contents or unknown values', async () => {
    const set = await policySet(sidA, projA, true); assert.equal(set.enabled, true)
    const p = await policyGet(sidA); assert.equal(p.enabled, true)
    assert.equal(p.values?.outputStyle, 'detailed', 'settings.local.json must override settings.json')
    assert.equal(p.values?.defaultThinking, 'low')
    assert.equal(p.values?.context?.maxInstructionChars, 4096)
    assert.equal(p.budget?.max, 4096); assert.ok(p.budget.used > 0 && p.budget.used <= p.budget.max)
    const json = JSON.stringify(p); assert.ok(!json.includes(M.root) && !json.includes(M.secret) && !json.includes(M.dot), 'policy response echoed raw rule/secret')
    assert.ok(Array.isArray(p.files) && p.files.length >= 4 && p.files.every(f => f.path && f.kind && f.status && Number.isInteger(f.chars)), JSON.stringify(p.files))
    assert.ok(p.diagnostics?.some(d => /unknown/i.test(JSON.stringify(d)) || /未知/.test(JSON.stringify(d))), JSON.stringify(p.diagnostics))
    const src = JSON.stringify(p.sources); assert.ok(/project-local|settings\.local\.json|settings\.json/.test(src), src)
    return { values: p.values, files: p.files.length, budget: p.budget }
  })

  await check('enabled project rules/config enter the real next model request in root→cwd→WYRM order', async () => {
    const r = await promptIn(subA, 'enabled baseline prompt', 'enabled'); assert.ok(r.blob.includes(M.root) && r.blob.includes(M.sub) && r.blob.includes(M.wyrm) && r.blob.includes(M.dot), 'missing one of AGENTS/WYRM markers')
    const [root, sub, wyrm, dot] = positions(r.blob, [M.root, M.sub, M.wyrm, M.dot]); assert.ok(root >= 0 && root < sub && sub < wyrm && wyrm < dot, JSON.stringify({ root, sub, wyrm, dot }))
    assert.ok(!r.blob.includes(M.secret), 'unknown field value leaked into model request')
    assert.ok(/detailed|concise/.test(r.blob) || r.blob.includes('detailed'), 'no effective outputStyle observable in request')
    return { markers: [root, sub, wyrm, dot], requestBytes: r.blob.length }
  })

  await check('project policy survives host restart and remains enforced on a fresh session', async () => {
    await stopHost(); await startHost(); const r = await promptIn(subA, 'after restart', 'restart'); assert.ok(r.blob.includes(M.root) && r.blob.includes(M.sub))
    const p = await policyGet(r.sid); assert.equal(p.enabled, true); return { sid: r.sid }
  })

  let sidB
  await check('revoking project A removes rules from new sessions; project B remains isolated and can be authorized independently', async () => {
    const cur = (await state()).sessions.find(s => s.cwd === subA && !s.deletedAt)
    await policySet(cur.id, projA, false)
    const off = await promptIn(subA, 'after revoke', 'revoked'); assert.ok(!off.blob.includes(M.root) && !off.blob.includes(M.sub) && !off.blob.includes(M.dot))
    const pOff = await policyGet(off.sid); assert.equal(pOff.enabled, false)
    const b0 = await promptIn(projB, 'B unauthorized', 'B0'); sidB = b0.sid; assert.ok(!b0.blob.includes(M.b) && !b0.blob.includes(M.root))
    await policySet(sidB, projB, true); const b1 = await promptIn(projB, 'B enabled', 'B1'); assert.ok(b1.blob.includes(M.b)); assert.ok(!b1.blob.includes(M.root) && !b1.blob.includes(M.dot))
    return { bMarkers: [b1.blob.includes(M.b), b1.blob.includes(M.root)] }
  })

  await check('example plugin preview is read-only: no install, no contribution, no request injection', async () => {
    const p = await api('plugin_preview', { source: pluginSource(exampleDir) })
    assert.equal(p.id, 'instructions-demo'); assert.equal(p.kind, 'instructions'); assert.equal(p.executable, false); assert.equal(p.canInstall, true); assert.equal(p.enabled, false); assert.equal(p.scope, 'user'); assert.deepEqual(p.contributions, [{ kind: 'instructions', path: 'rules.md' }]); assert.equal(p.diagnostics.length, 0)
    assert.equal(fs.existsSync(path.join(data, 'extensions', 'instructions-demo')), false); assert.ok(!(await api('plugin_list')).some(x => x.id === 'instructions-demo'))
    const before = await promptIn(subA, 'example preview does not apply', 'example-preview'); assert.ok(!before.blob.includes(M.plugin), 'preview injected plugin instruction')
    return { version: p.version, contributions: p.contributions }
  })

  await check('example install defaults disabled; explicit enable injects exactly one instruction; disable removes it', async () => {
    const cur = (await state()).sessions.find(s => s.cwd === subA && !s.deletedAt); await policySet(cur.id, projA, true)
    const installed = await api('plugin_install', { source: pluginSource(exampleDir) }); assert.equal(installed.id, 'instructions-demo'); assert.equal(installed.version, 1)
    const listed = await api('plugin_list'); const item = listed.find(x => x.id === 'instructions-demo'); assert.ok(item); assert.equal(item.enabled, false)
    const before = await promptIn(subA, 'example installed but not enabled', 'example-off'); assert.ok(!before.blob.includes(M.plugin), 'example instruction active before explicit enable')
    await api('plugin_enable', { id: 'instructions-demo' }); const on = await promptIn(subA, 'example enabled', 'example-on'); assert.equal(on.blob.split(M.plugin).length - 1, 1, 'example instruction must appear exactly once')
    await api('plugin_disable', { id: 'instructions-demo' }); const off = await promptIn(subA, 'example disabled', 'example-disabled'); assert.ok(!off.blob.includes(M.plugin), 'disabled example instruction still injected')
    return { enabledOnce: on.blob.split(M.plugin).length - 1, disabled: !off.blob.includes(M.plugin) }
  })

  await check('upgrade to v2 defaults disabled, never silently grants v2; rollback restores v1 and prior enabled state', async () => {
    await api('plugin_enable', { id: 'instructions-demo' })
    const upgraded = await api('plugin_install', { source: pluginSource(v2Dir) }); assert.equal(upgraded.version, 2)
    const list2 = (await api('plugin_list')).find(x => x.id === 'instructions-demo'); assert.equal(list2.version, 2); assert.equal(list2.enabled, false)
    const blocked = await promptIn(subA, 'v2 installed but not enabled', 'example-v2-off'); assert.ok(!blocked.blob.includes(M.plugin) && !blocked.blob.includes(M.v2), 'v2 upgrade silently injected instructions')
    const rolled = await api('plugin_rollback', { id: 'instructions-demo' }); assert.equal(rolled.rolledBack, true); assert.equal(rolled.version, 1)
    const list1 = (await api('plugin_list')).find(x => x.id === 'instructions-demo'); assert.equal(list1.version, 1); assert.equal(list1.enabled, true)
    const after = await promptIn(subA, 'rolled back to v1', 'example-rollback'); assert.equal(after.blob.split(M.plugin).length - 1, 1); assert.ok(!after.blob.includes(M.v2), 'v2 content leaked after rollback')
    return { upgradedVersion: 2, upgradedEnabled: false, rolledBack: 1, v1Enabled: true }
  })

  await check('restart preserves rolled-back v1 enabled state; uninstall removes plugin and instruction', async () => {
    await stopHost(); await startHost()
    const listed = await api('plugin_list'); const item = listed.find(x => x.id === 'instructions-demo'); assert.ok(item); assert.equal(item.version, 1); assert.equal(item.enabled, true)
    const afterRestart = await promptIn(subA, 'after restart v1 enabled', 'example-restart'); assert.equal(afterRestart.blob.split(M.plugin).length - 1, 1); assert.ok(!afterRestart.blob.includes(M.v2))
    await api('plugin_uninstall', { id: 'instructions-demo' }); assert.ok(!(await api('plugin_list')).some(x => x.id === 'instructions-demo'))
    const gone = await promptIn(subA, 'after example uninstall', 'example-gone'); assert.ok(!gone.blob.includes(M.plugin))
    return { restartEnabled: true, uninstalled: true }
  })

  await check('plugin preview/install never executes manifest install script or imports executable plugin code', async () => {
    const p = await api('plugin_preview', { source: pluginSource(scriptDir) }).catch(e => ({ error: e.message }))
    assert.ok(!fs.existsSync(scriptMarker) && !fs.existsSync(importMarker), 'preview ran script/import')
    let outcome = 'rejected'; try { const r = await api('plugin_install', { source: pluginSource(scriptDir) }); outcome = r.id || 'installed' } catch (e) { assert.ok(/APPROVAL|脚本|不支持|禁止/.test(e.code || e.message), e.message) }
    assert.ok(!fs.existsSync(scriptMarker) && !fs.existsSync(importMarker), 'install ran script/import')
    if (outcome === 'baseline-script') await api('plugin_uninstall', { id: 'baseline-script' }).catch(() => {})
    return { outcome, preview: p.error ? 'rejected' : p.canInstall }
  })
} finally {
  await stopHost(); await new Promise(r => model.close(r)); if (!process.env.F_KEEP_RUN) fs.rmSync(tmp, { recursive: true, force: true }); console.log(`\nproject-policy-e2e: ${pass} passed, ${fail} failed`); process.exitCode = fail ? 1 : 0
}
