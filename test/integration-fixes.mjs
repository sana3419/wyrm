import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { execFileSync } = await import('node:child_process')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fix-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-fix-repo-'))
const git = (a, cwd = repo) => execFileSync('git', a, { cwd, encoding: 'utf8' })
git(['init', '-q', '-b', 'main']); git(['config', 'user.email', 't@t']); git(['config', 'user.name', 't'])
fs.writeFileSync(path.join(repo, 'test.txt'), 'base\n'); git(['add', '.']); git(['commit', '-qm', 'i'])
process.env.WYRM_HOME = home; process.env.PORT = '4388'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4388/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) { const e = new Error(j.payload?.error); e.code = j.payload?.code; throw e } return j.payload
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  const ssh = await api('environment_save', { id: null, type: 'ssh', name: 'loop', config: { host: 'localhost' } })
  await api('environment_test', { id: ssh.id })
  const main = await api('create_and_prompt', { text: '/scan', cwd: repo, environmentId: 'local', model: '' })
  const remote = await api('create_and_prompt', { text: '/scan', cwd: '/tmp', environmentId: ssh.id, model: '' })
  await new Promise((r) => setTimeout(r, 500))
  console.log('— 跨环境整合拒绝 —')
  const br = await api('create_branch_advanced', { id: main.id, mode: 'blank', workspace: { mode: 'worktree' } })
  fs.writeFileSync(path.join(br.cwd, 'new-output.txt'), 'x\n')
  let crossBlocked = false
  try { await api('apply_branch', { id: main.id, sessionId: br.sessionId, targetSessionId: remote.id }) } catch (e) { crossBlocked = /跨环境/.test(e.message) }
  ok('跨环境应用被拒绝', crossBlocked)
  ok('远端未写入本机文件', !fs.existsSync('/tmp/new-output.txt'))
  console.log('— 普通 Worktree 新增文件整合 —')
  fs.writeFileSync(path.join(repo, 'del.txt'), 'd\n'); git(['add', 'del.txt']); git(['commit', '-qm', 'add-del'])
  const w = await api('create_and_prompt', { text: '/scan', cwd: repo, environmentId: 'local', model: '' })
  await new Promise((r) => setTimeout(r, 400))
  const mw = await api('create_worktree', { id: w.id })
  fs.writeFileSync(path.join(mw.path, 'new-legacy.txt'), 'legacy\n')
  const d = await api('branch_diff', { id: main.id, sessionId: w.id })
  ok('普通worktree diff含新增', d.files.includes('new-legacy.txt'), JSON.stringify(d.files))
  const ap = await api('apply_branch', { id: main.id, sessionId: w.id, targetSessionId: main.id })
  ok('普通worktree应用含新增', fs.existsSync(path.join(repo, 'new-legacy.txt')), JSON.stringify(ap.files))
  console.log('— 删除文件验证 —')
  fs.rmSync(path.join(mw.path, 'del.txt'))
  fs.rmSync(path.join(mw.path, 'new-legacy.txt'))
  fs.writeFileSync(path.join(mw.path, 'add.txt'), 'a\n')
  const chk = await api('check_conflicts', { id: main.id, sessionId: w.id, targetSessionId: main.id })
  console.log('  [dbg] conflicts:', JSON.stringify(chk).slice(0,300))
  const ap2 = await api('apply_branch', { id: main.id, sessionId: w.id, targetSessionId: main.id })
  ok('删除+新增都验证', ap2.files.includes('del.txt') && ap2.files.includes('add.txt'), JSON.stringify(ap2.files))
  console.log('— Worktree 丢失报错而非空 —')
  fs.rmSync(mw.path, { recursive: true, force: true })
  let missing = false
  try { await api('branch_diff', { id: main.id, sessionId: w.id }) } catch (e) { missing = e.code === 'WORKTREE_MISSING' }
  ok('丢失报 WORKTREE_MISSING', missing)
  console.log('— 恢复自动识别回网关声明 —')
  const prov = await api('provider_save', { id: 'gw2', create: true, name: 'GW2', baseUrl: 'https://example.com/v1', api: 'openai-completions', key: 'k', models: [{ id: 'opus', contextWindow: 123456, provider: 'step', upstreamModel: 'step-5', capabilitySources: { contextWindow: 'gateway' } }] })
  await api('provider_save', { id: 'gw2', name: 'GW2', baseUrl: 'https://example.com/v1', api: 'openai-completions', models: [{ id: 'opus', contextWindow: 22222, manualFields: ['contextWindow'] }] })
  const restored = await api('model_restore_auto', { providerId: 'gw2', modelId: 'opus' })
  const rm = restored.models.find((x) => x.id === 'opus')
  ok('恢复自动回网关123456', rm.contextWindow === 123456, String(rm.contextWindow))
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(repo, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)