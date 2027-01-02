// 异步任务契约：提交前原子占号、持久化状态机、租约轮询、对账、取消与重启恢复。
// 任何调度路径都只查询/取消远端，绝不自动重复 POST；费用未知保持 null/unknown。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, randomBytes, createHash } from 'node:crypto'

export const TASK_STATUSES = Object.freeze([
  'submitting', 'submitted', 'running', 'completed', 'failed', 'unknown',
  'cancel_requested', 'cancelled', 'cancelled_local',
])
export const TERMINAL_TASK_STATUSES = Object.freeze(['completed', 'failed', 'cancelled', 'cancelled_local'])
const ACTIVE = new Set(['submitting', 'submitted', 'running', 'unknown', 'cancel_requested'])
const TRANSITIONS = Object.freeze({
  submitting: new Set(['submitted', 'running', 'completed', 'failed', 'unknown', 'cancel_requested', 'cancelled_local']),
  submitted: new Set(['running', 'completed', 'failed', 'unknown', 'cancel_requested', 'cancelled_local']),
  running: new Set(['completed', 'failed', 'unknown', 'cancel_requested', 'cancelled_local']),
  unknown: new Set(['submitted', 'running', 'completed', 'failed', 'cancel_requested', 'cancelled', 'cancelled_local']),
  cancel_requested: new Set(['running', 'completed', 'failed', 'unknown', 'cancelled', 'cancelled_local']),
  completed: new Set(), failed: new Set(), cancelled: new Set(), cancelled_local: new Set(),
})
const WAIT = new Int32Array(new SharedArrayBuffer(4))

function file(home) { return path.join(home, 'tasks.json') }
function read(home) {
  try { const value = JSON.parse(fs.readFileSync(file(home), 'utf8')); return Array.isArray(value) ? value : [] } catch { return [] }
}
function write(home, list) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const tmp = file(home) + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file(home))
}
// 同步临界区同时覆盖同进程并发与两个 Host 进程竞争。锁文件写入持有者令牌 `<pid>-<nonce>`：
// - 持有进程已不存在（如 SIGKILL 崩溃遗留的新鲜锁）：立即回收，不再等 10 秒 mtime 过期；
// - 持有进程存活（含 EPERM 不可探测的他人进程）：永不强拆，即使 mtime 已超 10 秒；
// - 空/损坏锁（持有者在写入令牌前被杀）：短宽限（1 秒）后回收，mtime 10 秒仅对这类锁兜底；
// - 回收前比较 ino+mtime 确认仍是刚检查的同一锁，避免误删新持有者的锁；
// - 释放时仅当锁内仍是本次令牌才删除，旧持有者（锁已被回收后）不会误删新锁。
const LOCK_UNKNOWN_GRACE_MS = 1000
function lockHolderState(lock) {
  try {
    const text = fs.readFileSync(lock, 'utf8').trim()
    const match = /^(\d+)(?:-[0-9a-f]+)?$/.exec(text)
    if (!match) return 'unknown'
    const pid = Number(match[1])
    if (!Number.isSafeInteger(pid) || pid <= 0) return 'unknown'
    if (pid === process.pid) return 'alive'
    try { process.kill(pid, 0); return 'alive' } catch (e) { return e.code === 'EPERM' ? 'alive' : 'dead' }
  } catch { return 'unknown' }
}
export function withLock(home, fn) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const lock = file(home) + '.lock'
  const token = process.pid + '-' + randomBytes(4).toString('hex')
  let acquired = false
  for (let attempt = 0; attempt < 500; attempt++) {
    let fd
    try {
      fd = fs.openSync(lock, 'wx', 0o600)
      try { fs.writeSync(fd, token) } finally { fs.closeSync(fd) }
      acquired = true
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      let reclaim = false
      try {
        const before = fs.statSync(lock)
        const state = lockHolderState(lock)
        const age = Date.now() - before.mtimeMs
        if (state === 'dead') reclaim = true
        else if (state === 'unknown' && (age > LOCK_UNKNOWN_GRACE_MS || age > 10000)) reclaim = true
        // state === 'alive'：绝不回收（不因 mtime 过期而强拆存活持有者的锁）。
        if (reclaim) {
          const now = fs.statSync(lock)
          if (now.ino === before.ino && now.mtimeMs === before.mtimeMs) fs.rmSync(lock, { force: true })
          else reclaim = false
        }
      } catch {}
      if (reclaim) continue
      if (attempt === 499) throw Object.assign(Error('任务存储锁超时'), { code: 'ELOCKED' })
      Atomics.wait(WAIT, 0, 0, 2)
    }
  }
  if (!acquired) throw Object.assign(Error('任务存储锁超时'), { code: 'ELOCKED' })
  try { return fn() } finally {
    try {
      // 只删除仍属于本次获取的锁；锁已被回收并被新持有者占用时不误删。
      if (fs.readFileSync(lock, 'utf8').trim() === token) fs.rmSync(lock, { force: true })
    } catch {}
  }
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}
export function idempotencyKey(provider, model, params, meta = {}) {
  // 完整 SHA-256；对象键排序确保同一请求的不同 JSON 键顺序仍命中相同占号。
  return createHash('sha256').update(JSON.stringify(['wyrm-flow-task-v1', meta.kind || '', canonical(provider), canonical(model), canonical(params)])).digest('hex')
}
function taskError(code, message) { return Object.assign(Error(message), { code }) }
function assertStatus(status) {
  if (!TASK_STATUSES.includes(status)) throw taskError('EINVAL', '非法任务状态：' + status)
}
function canTransition(from, to) { return from === to || !!TRANSITIONS[from]?.has(to) }
function terminal(status) { return TERMINAL_TASK_STATUSES.includes(status) }
function numericCost(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 }
function initialCost(cost) {
  const known = numericCost(cost)
  return { cost: known ? cost : null, costKnown: known, costFinal: false, costStatus: known ? 'estimated' : 'unknown' }
}
function withCost(task, patch) {
  if (!Object.hasOwn(patch, 'cost')) return patch
  const out = { ...patch }
  const finalState = terminal(out.status || task.status)
  if (numericCost(out.cost)) {
    out.costKnown = true
    out.costFinal = finalState && out.costFinal !== false
    out.costStatus = out.costFinal ? 'final' : 'estimated'
    if (Object.hasOwn(patch, 'costFinal') && patch.costFinal === false) out.costFinal = false
  } else {
    out.cost = null
    out.costKnown = false
    out.costFinal = false
    out.costStatus = 'unknown'
  }
  return out
}
function publicTask(task) { return { ...task } }

export function submitTask(home, input = {}) {
  const kind = String(input.kind || 'media')
  const provider = input.provider ?? 'unknown'
  const model = input.model ?? ''
  const params = input.params ?? {}
  const key = input.key || idempotencyKey(provider, model, params, { kind })
  if (!/^[a-f0-9]{64}$/.test(key)) throw taskError('EINVAL', '任务幂等键必须是完整 SHA-256')
  return withLock(home, () => {
    const list = read(home)
    const existing = list.find((task) => task.key === key)
    // submitting/活动态无条件复用；幂等任务连同终态一起复用，杜绝串行重复付费。
    if (existing && (input.idempotent !== false || !terminal(existing.status))) return { ...existing, reused: true }
    const now = Date.now()
    const task = {
      id: 'task-' + randomUUID(), kind, provider, model, key, paramsDigest: key,
      params, remoteId: input.remoteId || null, idempotent: input.idempotent !== false,
      environmentId: input.environmentId || null, owner: input.owner || null,
      runId: input.runId || null, nodeId: input.nodeId || null,
      presetId: input.presetId || null, config: input.config || null,
      status: input.remoteId ? 'submitted' : 'submitting',
      ...initialCost(input.cost), createdAt: now, updatedAt: now,
      attempts: 1, pollFailures: 0, nextPollAt: null, lease: null,
      result: input.result || null, error: null,
    }
    list.push(task)
    write(home, list)
    return task
  })
}
export function getTask(home, id) { return read(home).find((task) => task.id === id) || null }
export function listTasks(home, { owner, status } = {}) {
  return read(home).filter((task) => (!owner || task.owner === owner) && (!status || task.status === status))
}
export function updateTask(home, id, patch, { expectedStatus } = {}) {
  return withLock(home, () => {
    const list = read(home)
    const task = list.find((item) => item.id === id)
    if (!task) throw taskError('ENOENT', '任务不存在')
    if (expectedStatus && task.status !== expectedStatus) return task
    if (Object.hasOwn(patch, 'status')) {
      assertStatus(patch.status)
      if (!canTransition(task.status, patch.status)) throw taskError('TASK_ILLEGAL_TRANSITION', `任务状态不能从 ${task.status} 迁移到 ${patch.status}`)
    }
    if (Object.hasOwn(patch, 'key') && patch.key !== task.key) throw taskError('EINVAL', '任务幂等键不可修改')
    if (Object.hasOwn(patch, 'id') && patch.id !== task.id) throw taskError('EINVAL', '任务 ID 不可修改')
    const nextPatch = withCost(task, patch)
    if (terminal(nextPatch.status || task.status)) {
      nextPatch.nextPollAt = null
      if (patch.status && terminal(patch.status) && task.status !== patch.status && !Object.hasOwn(patch, 'cost')) {
        nextPatch.cost = null
        nextPatch.costKnown = false
        nextPatch.costFinal = false
        nextPatch.costStatus = 'unknown'
      }
    }
    Object.assign(task, nextPatch, { updatedAt: Date.now() })
    write(home, list)
    return task
  })
}
export function markTaskSubmitted(home, id, remoteId) {
  return updateTask(home, id, { remoteId, status: 'running', submittedAt: Date.now(), error: null }, { expectedStatus: 'submitting' })
}

function nextDelay(failures, random = Math.random, baseDelayMs = 1000, maxDelayMs = 60000) {
  const exp = Math.pow(2, Math.min(Math.max(failures, 0), 8))
  return Math.min(maxDelayMs, Math.max(1, Math.round(baseDelayMs * exp * (0.5 + random() * 0.5))))
}
function claimTask(home, id, { now = Date.now(), owner = randomUUID(), leaseMs = 30000, force = false } = {}) {
  return withLock(home, () => {
    const list = read(home)
    const task = list.find((item) => item.id === id)
    if (!task) throw taskError('ENOENT', '任务不存在')
    if (terminal(task.status)) return { task, skipped: 'terminal' }
    if (task.lease?.expiresAt > now && task.lease.owner !== owner) return { task, skipped: 'leased' }
    if (!force && task.nextPollAt != null && task.nextPollAt > now) return { task, skipped: 'not_due' }
    task.lease = { owner, token: randomUUID(), expiresAt: now + leaseMs }
    task.updatedAt = now
    write(home, list)
    return { task, lease: task.lease }
  })
}
function releaseTask(home, id, lease) {
  if (!lease) return
  withLock(home, () => {
    const list = read(home)
    const task = list.find((item) => item.id === id)
    if (!task || task.lease?.token !== lease.token) return
    delete task.lease
    task.updatedAt = Date.now()
    write(home, list)
  })
}
function normalizeRemote(response, task) {
  if (!response || typeof response !== 'object') return { status: 'unknown', error: '远端未返回可确认状态' }
  let status = typeof response.status === 'string' ? response.status.toLowerCase() : 'unknown'
  const aliases = {
    queued: 'submitted', pending: 'submitted', accepted: 'submitted', submitted: 'submitted',
    processing: 'running', in_progress: 'running', running: 'running',
    succeeded: 'completed', success: 'completed', completed: 'completed',
    canceled: 'cancelled', cancelled: 'cancelled', failed: 'failed', error: 'failed', unknown: 'unknown',
  }
  status = aliases[status] || (TASK_STATUSES.includes(status) ? status : 'unknown')
  const patch = { status, result: response.result ?? task.result, error: response.error ?? null }
  if (response.remoteId) patch.remoteId = response.remoteId
  if (Object.hasOwn(response, 'cost')) {
    patch.cost = numericCost(response.cost) ? response.cost : null
    patch.costFinal = terminal(status) && numericCost(response.cost)
  } else if (terminal(status)) {
    // 终态未报价不能把预计值冒充最终费用。
    patch.cost = null
    patch.costFinal = false
  }
  return patch
}

export async function pollTask(home, id, adapter, { force = false, now = Date.now(), baseDelayMs = 1000, maxDelayMs = 60000, random = Math.random } = {}) {
  if (typeof adapter !== 'function' && typeof adapter?.query !== 'function') return getTask(home, id)
  const query = typeof adapter === 'function' ? adapter : adapter.query.bind(adapter)
  const claim = claimTask(home, id, { now, force })
  if (claim.skipped) return publicTask(claim.task)
  const { lease } = claim
  let current = claim.task
  try {
    if (!current.remoteId) {
      return updateTask(home, id, { status: 'unknown', error: '提交结果不明且无远端任务 ID，禁止自动重提' }, { expectedStatus: current.status })
    }
    const response = await query(current)
    const patch = normalizeRemote(response, current)
    patch.pollFailures = 0
    patch.lastPollAt = Date.now()
    patch.lastPollError = null
    patch.nextPollAt = terminal(patch.status) ? null : Date.now() + nextDelay(0, random, baseDelayMs, maxDelayMs)
    current = updateTask(home, id, patch, { expectedStatus: current.status })
    return current
  } catch (error) {
    const latest = getTask(home, id) || current
    if (terminal(latest.status)) return latest
    const patch = {
      pollFailures: (latest.pollFailures || 0) + 1,
      lastPollAt: Date.now(), lastPollError: error.code || error.message,
      nextPollAt: Date.now() + nextDelay((latest.pollFailures || 0) + 1, random, baseDelayMs, maxDelayMs),
    }
    if (latest.status === 'submitting' || error.code === 'TASK_NOT_FOUND') patch.status = 'unknown'
    return updateTask(home, id, patch, { expectedStatus: latest.status })
  } finally { releaseTask(home, id, lease) }
}
export async function reconcileTask(home, id, adapter, options = {}) {
  // 对账只查询；submitting/unknown 无 remoteId 时保持 unknown，绝不重提。
  return pollTask(home, id, adapter, { ...options, force: true })
}

export async function cancelTask(home, id, { adapter, force = false } = {}) {
  const before = getTask(home, id)
  if (!before) throw taskError('ENOENT', '任务不存在')
  if (terminal(before.status)) return before
  if (!adapter || typeof adapter.cancel !== 'function') {
    return updateTask(home, id, { status: 'cancelled_local', remoteCancelled: false, cancelledAt: Date.now() })
  }
  const claim = claimTask(home, id, { force, owner: 'cancel-' + randomUUID() })
  if (claim.skipped) return claim.task
  const { lease } = claim
  try {
    const current = claim.task
    if (!current.remoteId) {
      // 尚无远端 ID：提交可能已被接受，只能保留取消请求，绝不能误报本地已取消。
      return updateTask(home, id, { status: 'cancel_requested', cancelRequestedAt: current.cancelRequestedAt || Date.now(), nextPollAt: Date.now() + nextDelay(0) }, { expectedStatus: current.status })
    }
    updateTask(home, id, { status: 'cancel_requested', cancelRequestedAt: Date.now(), error: null }, { expectedStatus: current.status })
    const response = await adapter.cancel(getTask(home, id))
    const confirmed = response === true || response?.cancelled === true || response?.canceled === true || ['cancelled', 'canceled'].includes(String(response?.status || '').toLowerCase())
    const task = getTask(home, id)
    if (terminal(task.status)) return task
    return updateTask(home, id, {
      ...(confirmed ? { status: 'cancelled', remoteCancelled: true, cancelledAt: Date.now(), nextPollAt: null } : { nextPollAt: Date.now() + nextDelay(task.pollFailures || 0) }),
      lastCancelAt: Date.now(), lastCancelError: confirmed ? null : '远端尚未确认取消',
    }, { expectedStatus: task.status })
  } catch (error) {
    const task = getTask(home, id)
    if (!task || terminal(task.status)) return task
    // 超时/响应不明保留 cancel_requested，等待下次查询或取消重试。
    return updateTask(home, id, { lastCancelAt: Date.now(), lastCancelError: error.code || error.message, nextPollAt: Date.now() + nextDelay((task.pollFailures || 0) + 1) }, { expectedStatus: task.status })
  } finally { releaseTask(home, id, lease) }
}

export function recoverTasks(home, { now = Date.now(), baseDelayMs = 1000, random = Math.random } = {}) {
  return withLock(home, () => {
    const list = read(home)
    let count = 0
    for (const task of list) {
      if (!ACTIVE.has(task.status)) continue
      // 重启时提交可能已被远端接受：只能对账，不能重新 POST。
      if (task.status === 'submitting') task.status = 'unknown'
      delete task.lease
      task.recoveredAt = now
      task.recoveryCount = (task.recoveryCount || 0) + 1
      task.nextPollAt = now + Math.max(1, Math.round(random() * baseDelayMs))
      task.updatedAt = now
      count++
    }
    if (count) write(home, list)
    return count
  })
}

export function createTaskScheduler({ home, adapter, intervalMs = 1000, leaseMs = 30000, now = Date.now, random = Math.random, onChange } = {}) {
  let timer = null, started = false, ticking = null
  const tick = async () => {
    if (ticking) return ticking
    ticking = (async () => {
      const due = listTasks(home).filter((task) => ACTIVE.has(task.status) && task.status !== 'submitting' && (task.nextPollAt == null || task.nextPollAt <= now())).slice(0, 16)
      for (const task of due) {
        let next
        try {
          if (task.status === 'cancel_requested' && adapter?.cancel) {
            const observed = await pollTask(home, task.id, adapter, { force: true, now: now(), random })
            next = ['completed', 'failed', 'cancelled', 'cancelled_local'].includes(observed.status)
              ? observed : await cancelTask(home, task.id, { adapter, force: true })
          } else next = await pollTask(home, task.id, adapter, { force: true, now: now(), random })
        } catch (error) { next = { id: task.id, error: error.message } }
        if (onChange) onChange(next)
      }
    })().finally(() => { ticking = null })
    return ticking
  }
  const arm = () => {
    if (!started) return
    clearTimeout(timer)
    timer = setTimeout(() => { void tick().finally(arm) }, intervalMs)
    timer.unref?.()
  }
  return {
    start() {
      if (started) return
      started = true
      recoverTasks(home, { now: now(), random })
      arm()
    },
    stop() { started = false; clearTimeout(timer); timer = null },
    tick,
    poll: (id) => reconcileTask(home, id, adapter, { now: now(), random }),
    cancel: (id) => cancelTask(home, id, { adapter, force: true }),
  }
}
