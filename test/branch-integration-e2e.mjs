import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { execFileSync } = await import('node:child_process')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-bint-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-bint-repo-'))
const git = (a, cwd = repo) => execFileSync('git', a, { cwd, encoding: 'utf8' })
git(['init', '-q', '-b', 'main']); git(['config', 'user.email', 't@t']); git(['config', 'user.name', 't'])
fs.writeFileSync(path.join(repo, 'test.txt'), 'base\n'); git(['add', '.']); git(['commit', '-qm', 'i'])
process.env.WYRM_HOME = home; process.env.PORT = '4390'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4390/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) { const e = new Error(j.payload?.error); e.code = j.payload?.code; throw e } return j.payload
}
const sessions = async () => (await (await fetch('http://127.0.0.1:4390/state')).json()).payload.sessions
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  const main = await api('create_and_prompt', { text: '/scan', cwd: repo, environmentId: 'local', model: '' })
  await new Promise((r) => setTimeout(r, 400))
  console.log('— T14/T15 start=false 状态 created —')
  const b0 = await api('create_branch_advanced', { id: main.id, mode: 'full', start: false, task: '保留不启动' })
  const insp0 = await api('inspect_branch', { id: main.id, sessionId: b0.sessionId })
  ok('start=false 不自动运行', b0.started === false)
  ok('继承未运行状态 created', insp0.status === 'created', insp0.status)
  console.log('— T16 worktree 重名失败不残留会话 —')
  const n0 = (await sessions()).length
  const b1 = await api('create_branch_advanced', { id: main.id, mode: 'blank', workspace: { mode: 'worktree', branchName: 'wyrm/dup' } })
  let dupFailed = false
  try { await api('create_branch_advanced', { id: main.id, mode: 'blank', workspace: { mode: 'worktree', branchName: 'wyrm/dup' } }) } catch (e) { dupFailed = true }
  ok('重名创建失败', dupFailed)
  ok('失败不残留会话', (await sessions()).length === n0 + 1, 'n=' + (await sessions()).length)
  console.log('— T17 未跟踪新增文件完整应用 —')
  fs.writeFileSync(path.join(b1.cwd, 'test.txt'), 'changed\n')
  fs.writeFileSync(path.join(b1.cwd, 'created.txt'), 'new-file\n')
  const diff = await api('branch_diff', { id: main.id, sessionId: b1.sessionId })
  ok('branch_diff 含未跟踪', diff.files.includes('created.txt') && diff.files.includes('test.txt'), JSON.stringify(diff.files))
  const ap = await api('apply_branch', { id: main.id, sessionId: b1.sessionId, targetSessionId: main.id })
  ok('应用含未跟踪', fs.existsSync(path.join(repo, 'created.txt')) && fs.readFileSync(path.join(repo, 'test.txt'), 'utf8') === 'changed\n', JSON.stringify(ap.files))
  console.log('— T19 继承后无新增成果为空 —')
  fs.writeFileSync(path.join(repo, 'inc.txt'), 'uncommitted-src\n')
  const b2 = await api('create_branch_advanced', { id: main.id, mode: 'blank', workspace: { mode: 'worktree', includeUncommitted: true, includeUntracked: true } })
  const diff2 = await api('branch_diff', { id: main.id, sessionId: b2.sessionId })
  ok('继承无新增成果为空', diff2.files.length === 0, JSON.stringify(diff2.files))
  const chk2 = await api('check_conflicts', { id: main.id, sessionId: b2.sessionId, targetSessionId: main.id })
  ok('继承无新增不报冲突', chk2.clean === true)
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(repo, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)