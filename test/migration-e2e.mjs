import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-migrate-'))
// 合成旧版夹具（不依赖真实用户 .wyrm）：旧 workspace.json + 会话转录，均无 environmentId。
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true })
const sid = '11111111-1111-1111-1111-111111111111'
const sessFile = path.join(home, 'sessions', '1700000000000_' + sid + '.jsonl')
fs.writeFileSync(sessFile, JSON.stringify({ type: 'session', version: 3, id: sid, timestamp: '2024-01-01T00:00:00.000Z', cwd: '/tmp/old-proj' }) + '\n' +
  JSON.stringify({ type: 'message', id: 'm1', parentId: null, timestamp: '2024-01-01T00:00:01.000Z', message: { role: 'user', content: '旧消息' } }) + '\n')
const ws = {
  sessions: [
    { id: sid, title: '旧会话', cwd: '/tmp/old-proj', file: sessFile, updated: 1700000000000, createdAt: 1700000000000, activityAt: 1700000000000, model: '', messages: [{ id: 'm1', role: 'user', text: '旧消息', time: 1700000000000 }], preferences: {}, children: [], runs: [] },
    { id: '22222222-2222-2222-2222-222222222222', title: '旧会话2', cwd: '/tmp/old-proj', updated: 1700000000001, createdAt: 1700000000001, model: '', messages: [], preferences: {}, children: [], runs: [] },
  ],
  config: { mode: 'ask', write: false, shell: false },
  projects: [{ cwd: '/tmp/old-proj', name: 'old-proj' }],
  sections: [], ui: { groupBy: 'workspace', sortBy: 'activity' }, settings: {}, workspacePreferences: { '/tmp/old-proj': { permissionMode: 'ask' } },
}
const wsFile = path.join(home, 'workspace.json')
fs.writeFileSync(wsFile, JSON.stringify(ws))
const before = ws.sessions.length
process.env.WYRM_HOME = home
process.env.PORT = '4398'
process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
await import(ROOT+'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 1200))
try {
  const snap = (await (await fetch('http://127.0.0.1:4398/state')).json()).payload
  ok('旧会话全部可开', snap.sessions.length === before, `${snap.sessions.length}/${before}`)
  ok('会话迁移 environmentId=local', snap.sessions.every((s) => s.environmentId === 'local'))
  ok('项目迁移 environmentId', (snap.projects || []).every((p) => !p.environmentId || p.environmentId === 'local'))
  ok('workspaces 由旧 projects 归并', Array.isArray(snap.workspaces) && snap.workspaces.length > 0, String(snap.workspaces?.length))
  ok('迁移备份已创建', fs.existsSync(path.join(home, 'backups')) && fs.readdirSync(path.join(home, 'backups')).some((d) => d.startsWith('env-migration-')))
  ok('内置 local 环境在', snap.environments.some((e) => e.id === 'local' && e.builtin))
  // 旧会话标题/消息保留
  const withMsgs = snap.sessions.filter((s) => (s.messages || []).length > 0)
  ok('历史消息保留', withMsgs.length > 0, String(withMsgs.length))
  // 搜索仍可用（离线历史）
  const r = await fetch('http://127.0.0.1:4398/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'search_sessions', query: 'the', includeArchived: true }) })
  ok('历史搜索可用', r.ok)
} catch (e) {
  fail++
  console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)