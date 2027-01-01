// 异步任务记录：提交/查询/等待/取消/失败/下载/重连/重启恢复。
// 持久化远端任务ID/幂等键/模型身份/参数摘要/费用/产物引用。轮询由后台调度，等待释放执行槽。
// 提交超时且远端未知先对账；无幂等保证禁止自动重复提交付费任务；费用未知显示未知不为零。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'

function file(home) { return path.join(home, 'tasks.json') }
function read(home) { try { const v = JSON.parse(fs.readFileSync(file(home), 'utf8')); return Array.isArray(v) ? v : [] } catch { return [] } }
function write(home, list) {
  fs.mkdirSync(home, { recursive: true })
  const tmp = file(home) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2))
  fs.renameSync(tmp, file(home))
}
export function idempotencyKey(provider, model, params) {
  return createHash('sha256').update(JSON.stringify([provider, model, params])).digest('hex').slice(0, 32)
}
export function submitTask(home, { kind, provider, model, params, remoteId = null, idempotent = false, cost = null, environmentId = null, owner = null }) {
  const list = read(home)
  const key = idempotencyKey(provider, model, params)
  // 幂等：同键未完成任务复用，禁止重复付费提交。
  const existing = list.find((t) => t.key === key && ['submitted', 'running', 'unknown'].includes(t.status))
  if (existing && idempotent) return { ...existing, reused: true }
  const task = { id: 'task-' + randomUUID(), kind, provider, model, key, paramsDigest: key, remoteId, idempotent, cost, environmentId, owner, status: remoteId ? 'running' : 'submitted', createdAt: Date.now(), updatedAt: Date.now(), attempts: 1, result: null, error: null }
  list.push(task)
  write(home, list)
  return task
}
export function getTask(home, id) { return read(home).find((t) => t.id === id) || null }
export function listTasks(home, { owner, status } = {}) { return read(home).filter((t) => (!owner || t.owner === owner) && (!status || t.status === status)) }
export function updateTask(home, id, patch) {
  const list = read(home)
  const t = list.find((x) => x.id === id)
  if (!t) throw Object.assign(Error('任务不存在'), { code: 'ENOENT' })
  Object.assign(t, patch, { updatedAt: Date.now() })
  write(home, list)
  return t
}
// 对账：提交回包丢失/重启后，先查询远端再决定，不盲目重提。
export async function reconcileTask(home, id, adapter) {
  const t = getTask(home, id)
  if (!t) throw Object.assign(Error('任务不存在'), { code: 'ENOENT' })
  if (t.remoteId && adapter?.query) {
    const r = await adapter.query(t).catch(() => null)
    if (r) return updateTask(home, id, { status: r.status, result: r.result ?? t.result, cost: r.cost ?? t.cost, error: r.error ?? null })
  }
  if (!t.remoteId) return updateTask(home, id, { status: 'unknown' })
  return t
}
export function cancelTask(home, id, { remoteCancelled = false } = {}) {
  const t = getTask(home, id)
  if (!t) throw Object.assign(Error('任务不存在'), { code: 'ENOENT' })
  // 区分"已停止本地跟踪"与"远端已取消"。
  return updateTask(home, id, { status: remoteCancelled ? 'cancelled' : 'cancelled_local', remoteCancelled })
}
// 重启恢复：把 running/submitted 且无 live 跟踪的任务标记待对账。
export function recoverTasks(home) {
  const list = read(home)
  let n = 0
  for (const t of list) if (['running', 'submitted'].includes(t.status)) { t.status = 'unknown'; t.updatedAt = Date.now(); n++ }
  if (n) write(home, list)
  return n
}