import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const { EnvironmentManager } = await import(ROOT+'packages/coding-agent/src/core/env/bridge-manager.mjs')
const { addEnvironment, readEnvironments } = await import(ROOT+'packages/coding-agent/src/core/env/environments.mjs')
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { fileURLToPath } = await import('node:url')
const repoRoot = fileURLToPath(ROOT)
const pkgVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-env-test-'))
let pass = 0, fail = 0
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, extra) } }

const mgr = new EnvironmentManager(home, { onState: () => {} })
const env = addEnvironment(home, { type: 'ssh', name: 'loopback', config: { host: 'localhost' } })
console.log('SSH 环境:', env.id)

try {
  console.log('— 部署 + 握手 —')
  const provider = await mgr.getProvider(env.id)
  ok('连接建立', provider.kind === 'bridge')
  ok('远端信息', provider.info.os === 'linux' && provider.info.arch === 'amd64', JSON.stringify(provider.info))
  ok('Bridge 版本', provider.status().bridge?.version === pkgVersion, JSON.stringify(provider.status()))

  console.log('— exec 流式 + 退出码 —')
  let out = ''
  const r = await provider.exec.run({ cmd: 'echo hello-bridge && echo err >&2', cwd: '/tmp', onOutput: (s, t) => { out += t } })
  ok('exec 退出码 0', r.code === 0, JSON.stringify(r))
  ok('exec 输出捕获', out.includes('hello-bridge'), out)

  console.log('— exec 结构化 argv（不拼 shell）—')
  let out2 = ''
  const r2 = await provider.exec.run({ argv: { file: 'printf', args: ['%s', 'a b;c'] }, onOutput: (s, t) => { out2 += t } })
  ok('argv 参数原样', out2 === 'a b;c', out2)

  console.log('— fs 原子写 + 分块读 + hash —')
  const testFile = '/tmp/wyrm-bridge-test-' + Date.now() + '.txt'
  const big = 'x'.repeat(600 * 1024)
  await provider.fs.write(testFile, big, { mode: 'create', atomic: true })
  const st = await provider.fs.stat(testFile)
  ok('写入大小', st.size === big.length, String(st.size))
  const rd = await provider.fs.read(testFile, { offset: 0, length: 256 * 1024 })
  ok('分块读 256K', rd.data.length === 256 * 1024 && !rd.eof)
  const hash = await provider.fs.hash(testFile)
  ok('sha256 64位', /^[0-9a-f]{64}$/.test(hash))
  let conflict = false
  try { await provider.fs.write(testFile, 'y', { mode: 'create' }) } catch (e) { conflict = e.code === 'EEXIST' }
  ok('create 冲突 EEXIST', conflict)
  await provider.fs.remove(testFile)

  console.log('— fs.search / fs.grep —')
  const sr = await provider.fs.search(path.join(repoRoot, 'packages/coding-agent/src/core/env'), { glob: '*.mjs', type: 'file' })
  ok('search 找到 env 模块', sr.matches.some((m) => m.path.endsWith('bridge-manager.mjs')), String(sr.matches.length))
  const gr = await provider.fs.grep(path.join(repoRoot, 'packages/coding-agent/src/core/env'), { pattern: 'EnvironmentManager', glob: '*.mjs' })
  ok('grep 命中', gr.matches.length > 0, String(gr.matches.length))

  console.log('— pty 交互 —')
  let ptyOut = ''
  const pty = provider.pty.open({ cwd: '/tmp', cols: 80, rows: 24, onData: (t) => { ptyOut += t }, onExit: () => {} })
  await pty.started
  ok('pty pid', pty.pid > 0, String(pty.pid))
  pty.input('echo PTY_ALIVE\n')
  await new Promise((r) => setTimeout(r, 1500))
  ok('pty 回显', ptyOut.includes('PTY_ALIVE'), ptyOut.slice(-120))
  const pcwd = await pty.cwd()
  ok('pty cwd', pcwd === '/tmp', String(pcwd))
  pty.close()

  console.log('— 并发通道隔离 + cancelOwner —')
  const slow = provider.exec.spawn({ cmd: 'sleep 30', owner: 'agent-A', onOutput: () => {}, onExit: () => {} })
  let fastOut = ''
  const fast = await provider.exec.run({ cmd: 'echo fast-ok', owner: 'agent-B', onOutput: (s, t) => { fastOut += t } })
  ok('慢通道不阻塞快通道', fast.code === 0 && fastOut.includes('fast-ok'))
  mgr.entries.get(env.id).conn.cancelOwner('agent-A')
  await new Promise((r) => setTimeout(r, 500))
  ok('cancelOwner 后连接仍活', !mgr.entries.get(env.id).conn.closed)

  console.log('— 断线语义 —')
  const conn = mgr.entries.get(env.id).conn
  conn.child.kill('SIGKILL')
  await new Promise((r) => setTimeout(r, 800))
  ok('断线后连接关闭', conn.closed)
  let lostCode = ''
  try { await provider.fs.stat('/tmp') } catch (e) { lostCode = e.code }
  ok('断线请求 ECONNLOST', lostCode === 'ECONNLOST', lostCode)

  console.log('— 重连（自动重新部署/复用缓存）—')
  const p2 = await mgr.reconnect(env.id)
  ok('重连成功', p2.kind === 'bridge' && !mgr.entries.get(env.id).conn.closed)
  const r3 = await p2.exec.run({ cmd: 'echo reconnected' })
  ok('重连后可执行', r3.code === 0)
} catch (e) {
  fail++
  console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  await mgr.close()
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)