import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-xfer-'))
process.env.WYRM_HOME = home
process.env.PORT = '4396'
process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4396/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json()
  if (!r.ok) { const e = new Error(j.payload?.error); e.code = j.payload?.code; throw e }
  return j.payload
}
await import(ROOT+'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise(r => setTimeout(r, 1000))
try {
  const env = await api('environment_save', { id: null, type: 'ssh', name: 'xfer', config: { host: 'localhost' } })
  await api('environment_test', { id: env.id })
  const dir = '/tmp/wyrm-xfer-' + Date.now()
  const { EnvironmentManager } = await import(ROOT+'packages/coding-agent/src/core/env/bridge-manager.mjs')
  // reuse workbench manager via a fresh one for setup writes
  const mgr = new EnvironmentManager(home, {})
  const prov = await mgr.getProvider(env.id)
  await prov.fs.mkdir(dir, { recursive: true })
  await prov.fs.write(path.posix.join(dir, 'doc.txt'), 'transfer-content\n', { mode: 'create' })
  // 1x1 PNG
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
  await prov.fs.write(path.posix.join(dir, 'img.png'), png, { mode: 'create' })
  await mgr.close()

  const created = await api('create_and_prompt', { text: '/scan', cwd: dir, environmentId: env.id, model: '' })
  const sid = created.id
  await new Promise(r => setTimeout(r, 600))

  console.log('— 下载 —')
  const dl = await api('download_file', { id: sid, relativePath: 'doc.txt' })
  ok('download base64 还原', Buffer.from(dl.data, 'base64').toString() === 'transfer-content\n', dl.name)

  console.log('— 图片预览 —')
  const pv = await api('preview_file', { id: sid, relativePath: 'img.png' })
  ok('图片返回 data URI', !!pv.image && pv.image.startsWith('data:image/png;base64,'), JSON.stringify(pv).slice(0, 60))

  console.log('— 上传 + 覆盖确认 —')
  const up = await api('upload_file', { id: sid, relativePath: 'new.txt', data: Buffer.from('uploaded\n').toString('base64') })
  ok('upload 写入', up.size === 9)
  let eexist = false
  try { await api('upload_file', { id: sid, relativePath: 'new.txt', data: Buffer.from('x').toString('base64') }) } catch (e) { eexist = e.code === 'EEXIST' }
  ok('重复上传 EEXIST', eexist)
  await api('upload_file', { id: sid, relativePath: 'new.txt', data: Buffer.from('over\n').toString('base64'), overwrite: true })
  const dl2 = await api('download_file', { id: sid, relativePath: 'new.txt' })
  ok('覆盖生效', Buffer.from(dl2.data, 'base64').toString() === 'over\n')

  console.log('— 跨环境中转（remote→local）—')
  const localTarget = path.join(home, 'relayed.txt')
  const tr = await api('transfer_file', { fromEnvironmentId: env.id, fromPath: path.posix.join(dir, 'doc.txt'), toEnvironmentId: 'local', toPath: localTarget })
  ok('中转写入 local', fs.readFileSync(localTarget, 'utf8') === 'transfer-content\n', JSON.stringify(tr))

  await api('environment_delete', { id: env.id })
} catch (e) {
  fail++
  console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)