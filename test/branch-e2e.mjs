import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { execFileSync } = await import('node:child_process')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-branch-'))
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-repo-'))
const git = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' })
git(['init', '-q', '-b', 'main']); git(['config', 'user.email', 't@t']); git(['config', 'user.name', 't'])
fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n'); git(['add', '.']); git(['commit', '-qm', 'init'])
fs.writeFileSync(path.join(repo, 'a.txt'), 'base\nuncommitted\n')   // unstaged
fs.writeFileSync(path.join(repo, 'new.txt'), 'untracked\n')          // untracked
process.env.WYRM_HOME = home; process.env.PORT = '4395'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4395/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) { const e = new Error(j.payload?.error); e.code = j.payload?.code; throw e } return j.payload
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise(r => setTimeout(r, 900))
try {
  const created = await api('create_and_prompt', { text: '/scan', cwd: repo, environmentId: 'local', model: '' })
  const sid = created.id
  await new Promise(r => setTimeout(r, 500))
  const srcBefore = fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')

  console.log('— 派生独立 Worktree（含未提交继承）—')
  const br = await api('create_branch_advanced', { id: sid, mode: 'blank', workspace: { mode: 'worktree', includeUncommitted: true, includeUntracked: true } })
  ok('返回独立 worktree', br.isolated && br.gitBranch && br.cwd !== repo, JSON.stringify(br).slice(0, 120))
  ok('源文件未被修改', fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === srcBefore)
  ok('继承未提交修改', fs.readFileSync(path.join(br.cwd, 'a.txt'), 'utf8').includes('uncommitted'))
  ok('继承 untracked', fs.existsSync(path.join(br.cwd, 'new.txt')))
  ok('源暂存区不变', git(['diff', '--cached', '--name-only']).trim() === '')

  console.log('— 隔离：分支修改不影响源 —')
  fs.writeFileSync(path.join(br.cwd, 'a.txt'), 'branch-work\n')
  ok('源不受分支修改影响', fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === srcBefore)
  const diff = await api('branch_diff', { id: sid, sessionId: br.sessionId })
  ok('branch_diff 有修改', diff.files.length >= 1 && diff.uncommitted, JSON.stringify(diff).slice(0, 100))

  console.log('— 冲突预检 + 应用 —')
  // 源也改同一行 → 冲突
  fs.writeFileSync(path.join(repo, 'a.txt'), 'source-conflict\n')
  const chk = await api('check_conflicts', { id: sid, sessionId: br.sessionId, targetSessionId: sid })
  ok('冲突被识别', chk.clean === false, JSON.stringify(chk).slice(0, 80))
  let conflictBlocked = false
  try { await api('apply_branch', { id: sid, sessionId: br.sessionId, targetSessionId: sid }) } catch (e) { conflictBlocked = e.code === 'CONFLICT' }
  ok('未确认不覆盖', conflictBlocked)
  ok('冲突后双方成果保留', fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === 'source-conflict\n' && fs.readFileSync(path.join(br.cwd, 'a.txt'), 'utf8') === 'branch-work\n')
  // 恢复源为基线后应用应成功
  fs.writeFileSync(path.join(repo, 'a.txt'), 'base\nuncommitted\n')
  const ap = await api('apply_branch', { id: sid, sessionId: br.sessionId, targetSessionId: sid })
  ok('干净目标应用成功', ap.applied && fs.readFileSync(path.join(repo, 'a.txt'), 'utf8') === 'branch-work\n')

  console.log('— 共享分支不继承 worktree 所有权 —')
  const sh = await api('create_branch_advanced', { id: sid, mode: 'blank', workspace: { mode: 'shared' } })
  ok('共享分支 cwd=源', sh.cwd === repo && !sh.isolated)

  console.log('— 从指定消息分叉 —')
  const beforeFork = (await (await fetch('http://127.0.0.1:4395/state')).json()).payload
  const source = beforeFork.sessions.find((x) => x.id === sid)
  const userMsg = source.messages.find((m) => m.role === 'user' && !m.steering && m.id)
  const assistantMsg = source.messages.find((m) => m.role === 'assistant' && !m.steering && m.id)
  ok('用户与助手消息均有 ID', !!userMsg && !!assistantMsg)
  const replyBranchId = await api('fork_at', { id: sid, messageId: assistantMsg.id, position: 'after' })
  const afterFork = (await (await fetch('http://127.0.0.1:4395/state')).json()).payload
  const replyBranch = afterFork.sessions.find((x) => x.id === replyBranchId)
  ok('助手回复可作为分叉点', !!replyBranch && replyBranch.messages.some((m) => m.id === assistantMsg.id))
  ok('助手分叉保留来源会话', replyBranch?.parent === sid)
  const userBranchId = await api('fork_at', { id: sid, messageId: userMsg.id, position: 'after' })
  const afterUserFork = (await (await fetch('http://127.0.0.1:4395/state')).json()).payload
  ok('用户消息分叉仍可用', !!afterUserFork.sessions.find((x) => x.id === userBranchId))
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(repo, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)