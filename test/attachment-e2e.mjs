import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-att-'))
process.env.WYRM_HOME = home; process.env.PORT = '4394'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4394/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) throw new Error(j.payload?.error); return j.payload
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise(r => setTimeout(r, 900))
try {
  const att = await import(ROOT + 'packages/coding-agent/src/core/workbench/attachments.mjs')
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
  console.log('— 存储/去重 —')
  const a1 = await api('attachment_add', { name: 'shot.png', mimeType: 'image/png', data: png.toString('base64'), source: 'clipboard' })
  const a2 = await api('attachment_add', { name: 'shot.png', mimeType: 'image/png', data: png.toString('base64'), source: 'clipboard' })
  ok('同内容去重复用', a1.id === a2.id && a1.objectId === a2.objectId)
  ok('对象存 Host', fs.existsSync(path.join(home, 'attachments', 'objects', a1.objectId)))
  ok('不写项目目录', !fs.existsSync(path.join(process.cwd(), 'shot.png')))
  const md = await api('attachment_add', { name: 'note.md', mimeType: 'text/markdown', data: Buffer.from('# 标题\n内容\n').toString('base64'), source: 'local' })
  const list = await api('attachment_list')
  ok('list 含两个', list.items.length === 2)

  console.log('— 模型适配 —')
  const content = att.buildAttachmentContent(home, [a1.id, md.id], { modelSupportsImage: true })
  ok('图片→ImageContent', content.images.length === 1 && content.images[0].type === 'image' && content.images[0].mimeType === 'image/png')
  ok('文本→内容块', content.textBlocks.some(t => t.includes('# 标题')))
  const noVision = att.buildAttachmentContent(home, [a1.id], { modelSupportsImage: false })
  ok('非视觉模型提示', noVision.images.length === 0 && noVision.notes.some(n => n.includes('不支持视觉')))

  console.log('— 读取/落地 —')
  const rd = await api('attachment_read', { id: md.id })
  ok('read 还原文本', Buffer.from(rd.data, 'base64').toString().includes('# 标题'))
  const target = path.join(home, 'materialized.md')
  await api('attachment_materialize', { id: md.id, environmentId: 'local', path: target })
  ok('受控落地', fs.readFileSync(target, 'utf8').includes('# 标题'))

  console.log('— 引用/回收 —')
  const sess = [{ id: 's1', attachments: [a1.id], messages: [] }, { id: 's2', attachments: [a1.id], messages: [] }]
  ok('跨会话引用检测', att.attachmentRefs(sess, a1.id).length === 2)
  const rm = await api('attachment_remove', { id: md.id })
  // 新生命周期：无引用移除先打墓碑，宽限期内对象保留，超期由 sweep 物理回收。
  ok('无引用移除打墓碑', rm.removed && !!att.getAttachment(home, md.id)?.removedAt)
  ok('宽限期内对象保留', fs.existsSync(path.join(home, 'attachments', 'objects', md.objectId)))
  att.sweepAttachments(home, sess, { now: Date.now() + att.ATTACHMENT_REMOVAL_GRACE_MS + 1000 })
  ok('超期后对象回收', !fs.existsSync(path.join(home, 'attachments', 'objects', md.objectId)))
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)