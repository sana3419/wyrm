import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-attlife-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-attlife-proj-'))
process.env.WYRM_HOME = home; process.env.PORT = '4391'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4391/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) throw new Error(j.payload?.error); return j.payload
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  const data = Buffer.from('# LIFECYCLE_MARKER').toString('base64')
  const a = await api('attachment_add', { name: 'd.md', mimeType: 'text/markdown', data, source: 'local' })
  const c = await api('create_and_prompt', { text: '/scan', cwd: proj, environmentId: 'local', model: '', attachments: [a.id] })
  await new Promise((r) => setTimeout(r, 500))
  // 重复添加同内容 → 复用 id
  const a2 = await api('attachment_add', { name: 'd.md', mimeType: 'text/markdown', data, source: 'local' })
  ok('同内容复用ID', a2.id === a.id)
  // 取消待发送（移除引用）但历史仍引用 → 不删除
  const rm = await api('attachment_remove', { id: a.id })
  ok('有历史引用不删除', rm.removed === false && rm.stillReferenced === true, JSON.stringify(rm))
  const rd = await api('attachment_read', { id: a.id })
  ok('历史附件仍可读取', Buffer.from(rd.data, 'base64').toString().includes('LIFECYCLE_MARKER'))
  // 继承分支 → 分支引用；删除原会话 → 仍保留
  const br = await api('create_branch_advanced', { id: c.id, mode: 'full' })
  await api('trash_session', { id: c.id })
  await api('purge_session', { id: c.id, permanent: true })
  const rd2 = await api('attachment_read', { id: a.id }).catch(() => null)
  ok('删除原会话后分支引用保留', !!rd2 && Buffer.from(rd2.data, 'base64').toString().includes('LIFECYCLE_MARKER'))
  // 删除分支 → 无引用 → 回收
  await api('trash_session', { id: br.sessionId })
  await api('purge_session', { id: br.sessionId, permanent: true })
  // 新生命周期：无引用先打墓碑，宽限期内仍可读，超期由 sweep 物理回收。
  const att = await import(ROOT + 'packages/coding-agent/src/core/workbench/attachments.mjs')
  ok('无引用后打墓碑', !!att.getAttachment(home, a.id)?.removedAt)
  const rd3 = await api('attachment_read', { id: a.id }).catch(() => null)
  ok('宽限期内仍可读', !!rd3)
  att.sweepAttachments(home, [], { now: Date.now() + att.ATTACHMENT_REMOVAL_GRACE_MS + 1000 })
  ok('超期后物理回收', att.getAttachment(home, a.id) === null)
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)