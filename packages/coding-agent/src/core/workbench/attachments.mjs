// 聊天附件服务：Host 管理的内容寻址存储。附件 ≠ 工作区文件 ≠ 产物。
// 不自动写入项目目录；不把二进制放 localStorage/workspace.json；按 sha256 去重；
// 草稿/会话/分支共享引用不重复复制；删除会话时检查跨会话引用。
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

const MAX_ATTACHMENT = 50 * 1024 * 1024
function dirs(home) {
  const base = path.join(home, 'attachments')
  return { base, objects: path.join(base, 'objects'), index: path.join(base, 'index.json') }
}
function readIndex(home) {
  try { const v = JSON.parse(fs.readFileSync(dirs(home).index, 'utf8')); return Array.isArray(v) ? v : [] } catch { return [] }
}
function writeIndex(home, list) {
  const d = dirs(home)
  fs.mkdirSync(d.objects, { recursive: true, mode: 0o700 })
  const tmp = d.index + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2))
  fs.renameSync(tmp, d.index)
}

export function addAttachment(home, input) {
  const data = Buffer.isBuffer(input.data) ? input.data : Buffer.from(String(input.data || ''), 'base64')
  if (!data.length) throw Error('附件内容为空')
  if (data.length > MAX_ATTACHMENT) throw Error('附件超过 50MB 上限')
  const hash = createHash('sha256').update(data).digest('hex')
  const d = dirs(home)
  fs.mkdirSync(d.objects, { recursive: true, mode: 0o700 })
  const obj = path.join(d.objects, hash)
  if (!fs.existsSync(obj)) fs.writeFileSync(obj, data, { mode: 0o600 })
  const list = readIndex(home)
  // 同内容+同名+同源去重，复用对象与元数据
  let meta = list.find((m) => m.objectId === hash && m.name === input.name && m.source === (input.source || 'local'))
  if (!meta) {
    meta = {
      id: 'att-' + randomUUID(), name: String(input.name || 'attachment'), mimeType: String(input.mimeType || 'application/octet-stream'),
      size: data.length, source: input.source || 'local', objectId: hash,
      environmentId: input.environmentId || null, originalPath: input.originalPath || null, createdAt: Date.now(),
    }
    list.push(meta)
    writeIndex(home, list)
  }
  return meta
}

export function listAttachments(home, ids) {
  const list = readIndex(home)
  return ids ? list.filter((m) => ids.includes(m.id)) : list
}
export function getAttachment(home, id) { return readIndex(home).find((m) => m.id === id) || null }

export function readAttachment(home, id, { maxBytes = 512 * 1024 } = {}) {
  const meta = getAttachment(home, id)
  if (!meta) throw Error('附件不存在')
  const obj = path.join(dirs(home).objects, meta.objectId)
  const st = fs.statSync(obj)
  const fd = fs.openSync(obj, 'r')
  try {
    const buf = Buffer.alloc(Math.min(st.size, maxBytes))
    fs.readSync(fd, buf, 0, buf.length, 0)
    return { meta, data: buf.toString('base64'), truncated: st.size > buf.length, size: st.size }
  } finally { fs.closeSync(fd) }
}

// 受控落地到目标环境（需权限审批后调用）。不默认复制。
export async function materializeAttachment(home, id, provider, targetPath) {
  const meta = getAttachment(home, id)
  if (!meta) throw Error('附件不存在')
  const obj = path.join(dirs(home).objects, meta.objectId)
  const data = fs.readFileSync(obj)
  await provider.fs.write(targetPath, data, { mode: 'overwrite', mkdirp: true, atomic: true })
  return { path: targetPath, size: data.length }
}

// 引用检查：仍被其他会话/草稿引用时只删引用关系，不删对象。
export function attachmentRefs(sessions, id) {
  const refs = []
  for (const s of sessions || []) {
    if ((s.attachments || []).includes(id)) refs.push(s.id)
    for (const m of s.messages || []) if ((m.attachments || []).includes(id)) refs.push(s.id)
  }
  return [...new Set(refs)]
}
export function removeAttachment(home, id, sessions) {
  const list = readIndex(home)
  const meta = list.find((m) => m.id === id)
  if (!meta) return { removed: false }
  const refs = attachmentRefs(sessions, id).filter((r) => r !== undefined)
  // 仍有引用（历史消息/分支/其他会话）时只解除本次引用，不删除元数据与对象。
  if (refs.length > 0) return { removed: false, stillReferenced: true, refs }
  const next = list.filter((m) => m.id !== id)
  writeIndex(home, next)
  if (!next.some((m) => m.objectId === meta.objectId)) {
    try { fs.rmSync(path.join(dirs(home).objects, meta.objectId), { force: true }) } catch {}
  }
  return { removed: true, stillReferenced: false }
}
// 会话删除时回收其独占附件对象（元数据保留与否由调用方决定）。
export function releaseSessionAttachments(home, session, sessions) {
  const ids = new Set([...(session.attachments || []), ...(session.messages || []).flatMap((m) => m.attachments || [])])
  for (const id of ids) {
    const others = attachmentRefs(sessions.filter((s) => s.id !== session.id), id)
    if (!others.length) removeAttachment(home, id, [])
  }
}

const TEXTUAL = /^(text\/|application\/(json|javascript|xml|x-yaml|yaml|toml|markdown))/
export function isTextual(mime, name) {
  if (TEXTUAL.test(mime)) return true
  return /\.(md|markdown|txt|json|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|hpp|css|scss|html|vue|svelte|sh|bash|yml|yaml|toml|ini|cfg|conf|csv|log|sql)$/i.test(name || '')
}
export function isImage(mime) { return /^image\/(png|jpeg|gif|webp|bmp)$/.test(mime) }

// 模型适配：图片→ImageContent；文本→提取内容块；其他→元信息提示。返回 {images, textBlocks, notes}
export function buildAttachmentContent(home, ids, { maxTextBytes = 64 * 1024, modelSupportsImage = true } = {}) {
  const images = [], textBlocks = [], notes = []
  for (const id of ids || []) {
    const meta = getAttachment(home, id)
    if (!meta) continue
    if (isImage(meta.mimeType)) {
      if (modelSupportsImage) {
        // 读取完整对象（不截断二进制），交由模型侧按限制缩放/重编码；超限无法处理时明确提示。
        const { data, truncated } = readAttachment(home, id, { maxBytes: meta.size })
        if (truncated) notes.push(`[附件 ${meta.name} 过大，未注入图像内容]`)
        else images.push({ type: 'image', data, mimeType: meta.mimeType })
      } else notes.push(`[附件 ${meta.name} 为图片，当前模型不支持视觉，未注入图像内容]`)
    } else if (isTextual(meta.mimeType, meta.name)) {
      const { data, truncated } = readAttachment(home, id, { maxBytes: maxTextBytes })
      const text = Buffer.from(data, 'base64').toString('utf8')
      textBlocks.push(`[附件 ${meta.name}]\n\`\`\`\n${text}\n\`\`\`${truncated ? '\n(内容已截断，可用 read_attachment 读取更多)' : ''}`)
    } else {
      notes.push(`[附件 ${meta.name} · ${meta.mimeType} · ${meta.size} bytes，二进制未注入，可用 read_attachment/materialize_attachment 受控访问]`)
    }
  }
  return { images, textBlocks, notes }
}