import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-native-'))
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const sdk = await import(ROOT + 'packages/coding-agent/src/core/sdk.ts')
const { SessionManager } = await import(ROOT + 'packages/coding-agent/src/core/session-manager.ts')
const branches = [{ sessionId: 'b1', title: '前端', status: 'running' }, { sessionId: 'b2', title: '后端', status: 'completed' }]
let waited = null, stopped = null
const runtimeOptions = {
  createBranch: async (p) => ({ sessionId: 'bnew', ...p }),
  listBranches: () => branches,
  waitBranch: async (ids, mode, timeout) => { waited = { ids, mode }; return { done: true, branches } },
  stopBranch: (id) => { stopped = id; return { stopped: id } },
}
try {
  const { session } = await sdk.createAgentSession({
    cwd: home, agentDir: home, readOnly: false,
    sessionManager: SessionManager.inMemory(home),
    runtimeOptions,
  })
  const tools = session.runtime.tools
  const get = (n) => (Array.isArray(tools) ? tools.find(t => t.name === n) : tools.entries?.get?.(n))
  const lb = get('list_branches')
  ok('list_branches 已注册', !!lb)
  const r1 = JSON.parse((await lb.execute('t', {})).content[0].text)
  ok('list_branches 返回分支', Array.isArray(r1) && r1.length === 2, JSON.stringify(r1))
  const wb = get('wait_branch')
  ok('wait_branch 已注册', !!wb)
  const r2 = JSON.parse((await wb.execute('t', { sessionIds: ['b1'], mode: 'all' })).content[0].text)
  ok('wait_branch 调用回调', waited && waited.ids[0] === 'b1' && r2.done === true)
  const sb = get('stop_branch')
  ok('stop_branch 已注册', !!sb)
  await sb.execute('t', { sessionId: 'b1' })
  ok('stop_branch 调用回调', stopped === 'b1')
  session.dispose()
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)