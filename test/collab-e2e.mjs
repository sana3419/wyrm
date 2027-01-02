import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { execFileSync } = await import('node:child_process')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-collab-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-collab-repo-'))
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo }); execFileSync('git', ['config', 'user.email', 't@t'], { cwd: repo }); execFileSync('git', ['config', 'user.name', 't'], { cwd: repo })
fs.writeFileSync(path.join(repo, 'f.txt'), 'x\n'); execFileSync('git', ['add', '.'], { cwd: repo }); execFileSync('git', ['commit', '-qm', 'i'], { cwd: repo })
process.env.WYRM_HOME = home; process.env.PORT = '4393'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4393/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) throw new Error(j.payload?.error); return j.payload
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise(r => setTimeout(r, 900))
try {
  const main = await api('create_and_prompt', { text: '/scan', cwd: repo, environmentId: 'local', model: '' })
  await new Promise(r => setTimeout(r, 400))
  const b1 = await api('create_branch_advanced', { id: main.id, mode: 'blank', workspace: { mode: 'worktree' } })
  const b2 = await api('create_branch_advanced', { id: main.id, mode: 'blank', workspace: { mode: 'worktree' } })
  ok('两个独立 worktree', b1.cwd !== b2.cwd && b1.isolated && b2.isolated)
  const list = await api('list_branches', { id: main.id })
  ok('list_branches 含两个', list.branches.length === 2, JSON.stringify(list.branches.map(b => b.status)))
  const insp = await api('inspect_branch', { id: main.id, sessionId: b1.sessionId })
  ok('inspect 状态 created', insp.status === 'created' && insp.worktree, JSON.stringify(insp).slice(0, 80))
  const t0 = Date.now()
  const w = await api('wait_branch', { id: main.id, sessionIds: [b1.sessionId, b2.sessionId], mode: 'all', timeoutMs: 400 })
  ok('wait 超时返回状态(不停任务)', w.done === false && Date.now() - t0 >= 350 && w.branches.length === 2)
  const st = await api('stop_branch', { id: main.id, sessionId: b1.sessionId })
  ok('stop_branch 本树分支', st.stopped === b1.sessionId)
  let crossBlocked = false
  try { await api('stop_branch', { id: b1.sessionId, sessionId: main.id }) } catch (e) { crossBlocked = true }
  ok('不能停非委派主会话', crossBlocked)
  // 管理目录发现含 branches/attachments
  const mgmt = await import(ROOT + 'packages/coding-agent/src/core/workbench/management.mjs')
  const cats = mgmt.MANAGEMENT_CATEGORIES.map(c => c.id)
  ok('分类含 branches/attachments', cats.includes('branches') && cats.includes('attachments'))
  ok('git_changes schema 结构化', !!mgmt.actionSchema('git_changes')?.properties?.scope)
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(repo, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)