import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mgmt-'))
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
try {
  console.log('— 管理 API 目录与脱敏 —')
  const mgmt = await import(ROOT+'packages/coding-agent/src/core/workbench/management.mjs')
  const catalog = mgmt.MANAGEMENT_CATALOG || mgmt.default?.MANAGEMENT_CATALOG
  ok('目录导出存在', !!catalog, Object.keys(mgmt).join(','))
  // sanitize
  const san = mgmt.sanitizeResult || mgmt.default?.sanitizeResult
  if (san) {
    const out = san({ apiKey: 'sk-secret-123', headers: { Authorization: 'Bearer xyz' }, name: 'p', models: [{ id: 'm' }] })
    ok('apiKey 脱敏', !JSON.stringify(out).includes('sk-secret-123'), JSON.stringify(out))
    ok('headers 值脱敏', !JSON.stringify(out).includes('Bearer xyz'), JSON.stringify(out))
  } else { ok('sanitize 导出', false, '未找到 sanitizeResult') }

  const managedCalls = []
  const managed = mgmt.createManagementService({
    invoke: async (params) => { managedCalls.push(params); return { ok: true } },
    listSessions: () => [{ id: 'session-1', title: '测试会话', cwd: '/tmp' }],
  })
  await managed.call('runtime_install', { language: 'javascript', envKey: 'default' }, { sessionId: 'session-1', ask: async () => true })
  ok('管理审批后注入 approved', managedCalls.at(-1)?.approved === true, JSON.stringify(managedCalls.at(-1)))
  let approvalDenied = false
  try { await managed.call('runtime_install', { language: 'javascript', envKey: 'default' }, { sessionId: 'session-1', ask: async () => false }) } catch { approvalDenied = true }
  ok('管理审批拒绝不执行', approvalDenied && managedCalls.length === 1)

  console.log('— 远端文件历史：记录 + 回退 —')
  const { EnvironmentManager } = await import(ROOT+'packages/coding-agent/src/core/env/bridge-manager.mjs')
  const { addEnvironment } = await import(ROOT+'packages/coding-agent/src/core/env/environments.mjs')
  const fh = await import(ROOT+'packages/coding-agent/src/core/tools/file-history.mjs')
  const env = addEnvironment(home, { type: 'ssh', name: 'fh-loop', config: { host: 'localhost' } })
  const mgr = new EnvironmentManager(home, {})
  const provider = await mgr.getProvider(env.id)
  const dir = '/tmp/wyrm-fh-' + Date.now()
  await provider.fs.mkdir(dir, { recursive: true })
  const file = path.posix.join(dir, 'code.txt')
  await provider.fs.write(file, 'original\n', { mode: 'create' })
  const message = { id: '11111111-1111-1111-1111-111111111111', fileHistory: { cwd: dir, environmentId: env.id, files: [] } }
  // 经 ALS 记录远端写入（原件 blob 存 Host）
  await fh.withFileHistory(home, message, () => fh.recordedWrite(file, 'modified\n'), provider)
  ok('远端写入生效', (await provider.fs.readText(file)).text === 'modified\n')
  ok('历史记录了文件', message.fileHistory.files.length === 1, JSON.stringify(message.fileHistory.files))
  ok('原件 blob 存 Host', fs.existsSync(path.join(home, 'rewind', message.id)))
  const session = { id: 'sess-1', cwd: dir, environmentId: env.id, messages: [message] }
  const prepared = await fh.prepareRewind(home, session, 0, provider)
  ok('回退预览含文件', prepared.preview.files.length === 1, JSON.stringify(prepared.preview))
  await fh.restoreFiles(home, prepared, { token: prepared.preview.token }, () => {}, provider)
  ok('回退恢复远端原件', (await provider.fs.readText(file)).text === 'original\n')
  // 跨环境拒绝
  const crossSession = { id: 's2', cwd: dir, environmentId: 'local', messages: [message] }
  let crossRejected = false
  try { await fh.prepareRewind(home, crossSession, 0, provider) } catch (e) { crossRejected = /运行环境/.test(e.message) }
  ok('跨环境回退拒绝', crossRejected)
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