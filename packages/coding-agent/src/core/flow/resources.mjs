// 资源管理：区分 用户附件 / 工作区真实文件 / 工作流中间结果 / 最终产物。
// 大文件在节点间传 资源ID+元数据，不整段 Base64 随 JSON/UI/日志复制。
// 记录归属/环境/类型/大小/摘要/来源节点/生成时间/生命周期；跨环境按授权经 Bridge/Host 中转。
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

function dirs(home) {
  const base = path.join(home, 'resources')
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

// 存入 Host 资源库（内容寻址去重）。kind: attachment|intermediate|artifact|workspace-ref
export function putResource(home, { data, name, mimeType, kind = 'intermediate', environmentId = null, sourceNode = null, runId = null, originalPath = null }) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'base64')
  const hash = createHash('sha256').update(buf).digest('hex')
  const d = dirs(home)
  fs.mkdirSync(d.objects, { recursive: true, mode: 0o700 })
  const obj = path.join(d.objects, hash)
  if (!fs.existsSync(obj)) fs.writeFileSync(obj, buf, { mode: 0o600 })
  const list = readIndex(home)
  let meta = list.find((m) => m.hash === hash && m.kind === kind && m.name === name &&
    (kind !== 'artifact' || (m.runId === runId && m.sourceNode === sourceNode && m.environmentId === environmentId)))
  if (!meta) {
    meta = { id: 'res-' + randomUUID(), name: name || 'resource', mimeType: mimeType || 'application/octet-stream', kind, size: buf.length, hash, environmentId, sourceNode, runId, originalPath, createdAt: Date.now(), refs: 0 }
    list.push(meta)
    writeIndex(home, list)
  }
  return meta
}
export function getResource(home, id) { return readIndex(home).find((m) => m.id === id) || null }
export function listResources(home, { runId, kind } = {}) {
  return readIndex(home).filter((m) => (!runId || m.runId === runId) && (!kind || m.kind === kind))
}
export function readResource(home, id, { maxBytes = 8 * 1024 * 1024 } = {}) {
  const meta = getResource(home, id)
  if (!meta) throw Object.assign(Error('资源不存在'), { code: 'ENOENT' })
  const obj = path.join(dirs(home).objects, meta.hash)
  const st = fs.statSync(obj)
  const fd = fs.openSync(obj, 'r')
  try {
    const buf = Buffer.alloc(Math.min(st.size, maxBytes))
    fs.readSync(fd, buf, 0, buf.length, 0)
    return { meta, data: buf.toString('base64'), truncated: st.size > buf.length, size: st.size }
  } finally { fs.closeSync(fd) }
}
export function refResource(home, id, delta = 1) {
  const list = readIndex(home)
  const m = list.find((x) => x.id === id)
  if (m) { m.refs = Math.max(0, (m.refs || 0) + delta); writeIndex(home, list) }
  return m
}
// 回收：仅当无引用且非附件/产物保留类。不删用户工作区文件。
export function releaseResource(home, id) {
  const list = readIndex(home)
  const m = list.find((x) => x.id === id)
  if (!m) return { released: false }
  if ((m.refs || 0) > 0) return { released: false, stillReferenced: true }
  const next = list.filter((x) => x.id !== id)
  writeIndex(home, next)
  if (!next.some((x) => x.hash === m.hash)) { try { fs.rmSync(path.join(dirs(home).objects, m.hash), { force: true }) } catch {} }
  return { released: true }
}
// 跨环境中转：目标已有同摘要副本则复用，否则经 provider 流式写入（授权在调用层校验）。
export async function transferResource(home, id, provider, targetPath, { overwrite = false } = {}) {
  const meta = getResource(home, id)
  if (!meta) throw Object.assign(Error('资源不存在'), { code: 'ENOENT' })
  const exists = await provider.fs.stat(targetPath).then(() => true, () => false)
  if (exists && !overwrite) {
    const h = await provider.fs.hash(targetPath).catch(() => null)
    if (h === meta.hash) return { path: targetPath, reused: true, size: meta.size }
    throw Object.assign(Error('目标已存在且内容不同，请确认覆盖'), { code: 'EEXIST' })
  }
  const obj = path.join(dirs(home).objects, meta.hash)
  const data = fs.readFileSync(obj)
  const CH = 256 * 1024
  const tmp = targetPath + '.wyrm-res-' + Date.now().toString(36)
  for (let i = 0; i < data.length; i += CH) {
    await provider.fs.write(tmp, data.subarray(i, i + CH), i === 0 ? { mode: 'create', mkdirp: true } : { mode: 'append' })
  }
  await provider.fs.rename(tmp, targetPath)
  const h = await provider.fs.hash(targetPath).catch(() => null)
  if (h !== meta.hash) throw Object.assign(Error('传输校验失败'), { code: 'CHECKSUM' })
  return { path: targetPath, reused: false, size: meta.size }
}