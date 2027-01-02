import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-p0-'))
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
try {
  const { EnvironmentManager } = await import(ROOT+'packages/coding-agent/src/core/env/bridge-manager.mjs')
  const { addEnvironment } = await import(ROOT+'packages/coding-agent/src/core/env/environments.mjs')
  const { createEnvironmentOperations } = await import(ROOT+'packages/coding-agent/src/core/env/env-operations.mjs')
  const { createToolDefinition } = await import(ROOT+'packages/coding-agent/src/core/tools/index.ts')
  const fh = await import(ROOT+'packages/coding-agent/src/core/tools/file-history.mjs')
  const env = addEnvironment(home, { type: 'ssh', name: 'p0-loop', config: { host: 'localhost' } })
  const mgr = new EnvironmentManager(home, {})
  const provider = await mgr.getProvider(env.id)
  const conn = mgr.entries.get(env.id).conn

  console.log('— P0-1：Bash 工具经 Bridge 执行 —')
  let execCalls = 0
  const origReq = conn.request.bind(conn)
  conn.request = (method, params, opts) => { if (method === 'exec.run') execCalls++; return origReq(method, params, opts) }
  const toolsOptions = createEnvironmentOperations(provider, { owner: 'p0' })
  const bashTool = createToolDefinition('bash', '/tmp', toolsOptions)
  const r = await bashTool.execute('t1', { command: 'echo P0_REMOTE_MARKER' }, undefined)
  const text = (r.content || []).map(c => c.text).join('')
  ok('Bash 工具触发 Bridge exec.run', execCalls >= 1, 'execCalls=' + execCalls)
  ok('Bash 输出正确', text.includes('P0_REMOTE_MARKER'), text.slice(0, 80))
  // powershell 接口（linux 远端无 pwsh 时仅验证接口不回落本机 ops）
  ok('powershell 注入 operations', !!toolsOptions.powershell.operations && typeof toolsOptions.powershell.operations.exec === 'function')

  console.log('— P0-2：离线回退/写入绝不回落本机 —')
  const dir = '/tmp/wyrm-p0-' + Date.now()
  await provider.fs.mkdir(dir, { recursive: true })
  const file = path.posix.join(dir, 'example.txt')
  await provider.fs.write(file, 'remote-content\n', { mode: 'create' })
  const message = { id: '22222222-2222-2222-2222-222222222222', fileHistory: { cwd: dir, environmentId: env.id, files: [] } }
  const session = { id: 'p0-sess', cwd: dir, environmentId: env.id, messages: [message] }
  // 离线（provider=null）时 prepareRewind 必须拒绝，而非读本机
  let rejected = false, code = ''
  try { await fh.prepareRewind(home, session, 0, null) } catch (e) { rejected = true; code = e.code }
  ok('离线回退预览拒绝(ECONNLOST)', rejected && code === 'ECONNLOST', code)
  let wRejected = false
  try { await fh.withFileHistory(home, message, () => fh.recordedWrite(file, 'x'), null) } catch (e) { wRejected = e.code === 'ECONNLOST' }
  ok('离线 recordedWrite 拒绝', wRejected)
  // 在线时正常记录+回退
  await fh.withFileHistory(home, message, () => fh.recordedWrite(file, 'modified\n'), provider)
  const prepared = await fh.prepareRewind(home, session, 0, provider)
  ok('在线回退预览含文件', prepared.preview.files.length === 1)
  await fh.restoreFiles(home, prepared, { token: prepared.preview.token }, () => {}, provider)
  ok('回退恢复远端原件', (await provider.fs.readText(file)).text === 'remote-content\n')
  await provider.fs.remove(dir, { recursive: true })
  await mgr.close()
} catch (e) {
  fail++
  console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)