// 聊天附件服务：Host 管理的内容寻址存储。附件 ≠ 工作区文件 ≠ 产物。
// 不自动写入项目目录；不把二进制放 localStorage/workspace.json；按 sha256 去重；
// 草稿/会话/分支共享引用不重复复制；删除会话时检查跨会话引用。
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

const MAX_ATTACHMENT = 50 * 1024 * 1024
// 删除先打墓碑（removedAt），宽限期内仍可读/可被去重复活，超期且无引用才物理回收。
// 前端待发送附件（草稿/会话输入框）不在 sessions 引用里，靠宽限期兜住。
export const ATTACHMENT_REMOVAL_GRACE_MS = 24 * 60 * 60 * 1000
function dirs(home) {
  const base = path.join(home, 'attachments')
  return { base, objects: path.join(base, 'objects'), index: path.join(base, 'index.json') }
}
function readIndex(home) {
  try {
    const v = JSON.parse(fs.readFileSync(dirs(home).index, 'utf8'))
    return Array.isArray(v) ? v : []
  } catch (e) {
    // 文件不存在（首次使用）视为空索引；读取/解析失败向上抛出，避免墓碑写入被静默跳过。
    if (e?.code === 'ENOENT') return []
    throw e
  }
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
  // 同内容+同名+同源去重，复用对象与元数据；已被删除（墓碑）的同内容附件再次添加时复活，
  // 并刷新来源环境/原始路径。仅复活时刷新：普通去重命中可能来自另一环境/路径的同名同内容
  // 文件（如两个仓库的 README.md），不能改写旧会话附件的来源。
  let meta = list.find((m) => m.objectId === hash && m.name === input.name && m.source === (input.source || 'local'))
  if (meta?.removedAt) {
    delete meta.removedAt
    if (input.environmentId != null) meta.environmentId = input.environmentId
    if (input.originalPath) meta.originalPath = input.originalPath
    writeIndex(home, list)
  }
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
// 客户端重新登记为待发送的附件：清除墓碑（避免宽限期后被 sweep 物理回收）。
export function restoreAttachments(home, ids) {
  const wanted = ids instanceof Set ? ids : new Set(ids || [])
  if (!wanted.size) return 0
  const list = readIndex(home)
  let changed = 0
  for (const meta of list) if (wanted.has(meta.id) && meta.removedAt) { delete meta.removedAt; changed++ }
  if (changed) writeIndex(home, list)
  return changed
}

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
// pendingEdits 是编辑重发期间被临时截断的原消息（不在 sessions[].messages 里），必须一并计入。
export function attachmentRefs(sessions, id, pendingEdits = null) {
  const refs = []
  for (const s of sessions || []) {
    if ((s.attachments || []).includes(id)) refs.push(s.id)
    for (const m of s.messages || []) if ((m.attachments || []).includes(id)) refs.push(s.id)
  }
  for (const [sid, edit] of Object.entries(pendingEdits || {})) {
    if ((edit?.attachments || []).includes(id)) refs.push(sid)
    for (const m of edit?.messages || []) if ((m.attachments || []).includes(id)) refs.push(sid)
  }
  return [...new Set(refs)]
}
export function removeAttachment(home, id, sessions, pendingEdits = null, keepIds = null) {
  const list = readIndex(home)
  const meta = list.find((m) => m.id === id)
  if (!meta) return { removed: false }
  // 客户端待发送（草稿/暂存/编辑暂存）仍持有的附件由调用方显式声明保留，不能打墓碑。
  if (keepIds && keepIds.has(id)) return { removed: false, stillReferenced: true, refs: [] }
  const refs = attachmentRefs(sessions, id, pendingEdits).filter((r) => r !== undefined)
  // 仍有引用（历史消息/分支/其他会话/编辑中）时只解除本次引用，不删除元数据与对象。
  if (refs.length > 0) return { removed: false, stillReferenced: true, refs }
  // 无引用也不立即物理删除：打墓碑，宽限期后由 sweepAttachments 回收。
  if (!meta.removedAt) {
    meta.removedAt = Date.now()
    writeIndex(home, list)
  }
  return { removed: true, stillReferenced: false, deferred: true }
}
// 物理回收：墓碑超期且没有任何会话/编辑中引用的元数据与对象；供启动、定时与 attachment_add 调用。
export function sweepAttachments(home, sessions, { now = Date.now(), graceMs = ATTACHMENT_REMOVAL_GRACE_MS, pendingEdits = null, keepIds = null } = {}) {
  const list = readIndex(home)
  const kept = []
  const droppedObjects = new Set()
  let removed = 0
  for (const meta of list) {
    const expired = meta.removedAt && now - meta.removedAt >= graceMs
    if (expired && !(keepIds && keepIds.has(meta.id)) && attachmentRefs(sessions, meta.id, pendingEdits).length === 0) {
      droppedObjects.add(meta.objectId)
      removed++
    } else kept.push(meta)
  }
  if (!removed) return { removed: 0 }
  writeIndex(home, kept)
  const stillUsed = new Set(kept.map((m) => m.objectId))
  for (const objectId of droppedObjects) {
    if (stillUsed.has(objectId)) continue
    try { fs.rmSync(path.join(dirs(home).objects, objectId), { force: true }) } catch {}
  }
  return { removed }
}
// 消息被丢弃/替换后（回退、清空会话、编辑重发成功），为其中不再被任何会话或编辑快照
// 引用的附件打墓碑；仍被引用时 removeAttachment 只返回 stillReferenced，不删对象。
export function releaseMessageAttachments(home, messages, sessions, pendingEdits = null, keepIds = null) {
  const ids = new Set((messages || []).flatMap((m) => (m && Array.isArray(m.attachments) ? m.attachments : [])))
  for (const id of ids) if (!keepIds || !keepIds.has(id)) removeAttachment(home, id, sessions, pendingEdits, keepIds)
}
// 会话删除时回收其独占附件对象（元数据保留与否由调用方决定）。
export function releaseSessionAttachments(home, session, sessions, pendingEdits = null, keepIds = null) {
  const ids = new Set([...(session.attachments || []), ...(session.messages || []).flatMap((m) => m.attachments || [])])
  for (const id of ids) {
    if (keepIds && keepIds.has(id)) continue
    const others = attachmentRefs(sessions.filter((s) => s.id !== session.id), id, pendingEdits)
    if (!others.length) removeAttachment(home, id, [], pendingEdits, keepIds)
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
    if (!meta) { notes.push(`[附件 ${id} 已失效，内容不可用]`); continue }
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