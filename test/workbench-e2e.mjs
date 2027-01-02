import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { fileURLToPath } = await import('node:url')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-wb-test-'))
process.env.WYRM_HOME = home
process.env.PORT = '4399'
process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const BASE = 'http://127.0.0.1:4399'
const api = async (action, params = {}) => {
  const r = await fetch(BASE + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.payload?.error || j.error || '操作失败')
  return j.payload
}
// boot workbench (starts HTTP server)
await import(ROOT+'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 1200))
try {
  console.log('— workbench 启动 + snapshot —')
  const state = await (await fetch(BASE + '/state')).json()
  const snap = state.payload ?? state
  ok('snapshot 含 environments', Array.isArray(snap.environments) && snap.environments.some((e) => e.id === 'local'), JSON.stringify(snap.environments?.length))
  ok('snapshot 含 workspaces', Array.isArray(snap.workspaces))
  ok('动作数 ≥ 100', snap.actions.length >= 100, String(snap.actions.length))
  ok('环境管理动作注册', ['environment_save', 'environment_test', 'session_environment', 'wsl_distros'].every((a) => snap.actions.includes(a)))

  console.log('— 本机回归：目录/文件/Git —')
  const repo = path.resolve(fileURLToPath(ROOT))
  const fl = await api('folder_list', { path: repo, environmentId: 'local' })
  ok('folder_list 本机', fl.cwd === repo && fl.dirs.includes('packages'), JSON.stringify(fl).slice(0, 120))
  const gb = await api('git_branches', { cwd: repo, environmentId: 'local' })
  ok('git_branches 本机', typeof gb.current === 'string' && gb.root === repo, JSON.stringify(gb))

  console.log('— 环境管理动作 —')
  const env = await api('environment_save', { type: 'ssh', name: 'wb-loop', config: { host: 'localhost' } })
  ok('environment_save 新建', env.id && env.type === 'ssh', JSON.stringify(env))
  const test = await api('environment_test', { id: env.id })
  ok('environment_test 连接', test.ok && test.info.os === 'linux', JSON.stringify(test).slice(0, 120))
  const list = await api('environment_list')
  ok('environment_list 含新环境', list.environments.some((e) => e.id === env.id))

  console.log('— 工具环境适配（SSH 远端 read/write/edit/bash/ls/find/grep）—')
  const { createEnvironmentOperations } = await import(ROOT+'packages/coding-agent/src/core/env/env-operations.mjs')
  const { EnvironmentManager } = await import(ROOT+'packages/coding-agent/src/core/env/bridge-manager.mjs')
  const mgr = new EnvironmentManager(home, {})
  const provider = await mgr.getProvider(env.id)
  const ops = createEnvironmentOperations(provider, { owner: 'test-agent' })
  const dir = '/tmp/wyrm-ops-' + Date.now()
  await provider.fs.mkdir(dir, { recursive: true })
  // write
  await ops.write.operations.writeFile(path.posix.join(dir, 'a.txt'), 'hello\nworld\n')
  ok('write 远端', (await provider.fs.stat(path.posix.join(dir, 'a.txt'))).size === 12)
  // read
  const rd = await ops.read.operations.readFile(path.posix.join(dir, 'a.txt'))
  ok('read 远端', rd.toString() === 'hello\nworld\n', rd.toString())
  // edit
  await ops.edit.operations.writeFile(path.posix.join(dir, 'a.txt'), 'hello\nWYRM\n')
  ok('edit 远端', (await ops.read.operations.readFile(path.posix.join(dir, 'a.txt'))).toString().includes('WYRM'))
  // ls
  const entries = await ops.ls.operations.readdir(dir)
  ok('ls 远端', entries.includes('a.txt'), JSON.stringify(entries))
  // bash
  let bout = ''
  const br = await ops.bash.operations.exec('echo bash-remote && pwd', dir, { onData: (d) => { bout += d.toString() } })
  ok('bash 远端退出码', br.exitCode === 0, JSON.stringify(br))
  ok('bash 远端 cwd', bout.includes(dir), bout)
  // find
  const found = await ops.find.operations.glob('*.txt', dir, { ignore: [], limit: 10 })
  ok('find 远端', found.some((f) => f.endsWith('a.txt')), JSON.stringify(found))
  // grep（launch 流式）
  const child = ops.grep.operations.launch(['--no-config', '--json', '--line-number', '--color=never', '--hidden', '--', 'WYRM', '.'], dir)
  let gout = ''
  child.stdout.on('data', (d) => { gout += d.toString() })
  await new Promise((r) => child.on('close', r))
  ok('grep 远端命中', gout.includes('WYRM') && gout.includes('"type":"match"'), gout.slice(0, 120))
  // bash abort
  const ac = new AbortController()
  const slowP = ops.bash.operations.exec('sleep 20', dir, { onData: () => {}, signal: ac.signal }).catch((e) => e.message)
  setTimeout(() => ac.abort(), 300)
  ok('bash abort', (await slowP) === 'aborted', await slowP)
  await provider.fs.remove(dir, { recursive: true })
  await mgr.close()

  console.log('— 会话环境切换 —')
  const created = await api('create_and_prompt', { text: '/scan', cwd: repo, environmentId: 'local', model: '' })
  ok('create_and_prompt 本机', created.id, JSON.stringify(created))
  await new Promise((r) => setTimeout(r, 800))
  const dbg = await api('environment_list')
  console.log('  [dbg] env connection:', dbg.environments.find((e) => e.id === env.id)?.connection)
  await api('environment_reconnect', { id: env.id })
  const sw = await api('session_environment', { id: created.id, environmentId: env.id, mode: 'new', cwd: '/tmp' })
  ok('session_environment new', sw.id && sw.mode === 'new', JSON.stringify(sw))
  const del = await api('environment_delete', { id: env.id })
  ok('environment_delete 保留会话', del.ok)
  const state2 = await (await fetch(BASE + '/state')).json()
  const snap2 = state2.payload ?? state2
  ok('删除环境后会话仍在', snap2.sessions.some((s) => s.id === sw.id))
} catch (e) {
  fail++
  console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)