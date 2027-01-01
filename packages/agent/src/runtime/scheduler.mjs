import { check, uid } from './core.mjs'
// Default limit 0 means unbounded fan-out. A positive limit is a soft cap:
// excess reservations wait in a FIFO queue instead of failing. Recursion is
// bounded by tree depth, never by blocking breadth.
export class Scheduler extends Map {
  constructor(limit = 0, options = {}) {
    super()
    this.limit = limit > 0 ? limit : Infinity
    this.maxDepth = options.maxDepth > 0 ? options.maxDepth : 3
    this.queue = []
    this.reserving = 0
    this.activeCount = 0
  }
  active() {
    return this.activeCount
  }
  set(key, job) {
    const old = this.get(key)
    if (old?.parent) this.activeCount--
    if (job?.parent) this.activeCount++
    return super.set(key, job)
  }
  wait(parentId, signal) {
    return new Promise((resolve, reject) => {
      const entry = {
        parentId,
        settled: false,
        resolve: () => {
          if (entry.settled) return
          entry.settled = true
          signal?.removeEventListener('abort', onAbort)
          resolve()
        },
        reject: (e) => {
          if (entry.settled) return
          entry.settled = true
          const i = this.queue.indexOf(entry)
          if (i >= 0) this.queue.splice(i, 1)
          signal?.removeEventListener('abort', onAbort)
          reject(e)
        },
      }
      const onAbort = () => entry.reject(signal.reason)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.queue.push(entry)
    })
  }
  pump() {
    while (this.queue.length && this.activeCount + this.reserving < this.limit) {
      const entry = this.queue.shift()
      if (entry.settled) continue
      this.reserving++
      entry.resolve()
    }
  }
  delete(key) {
    const job = this.get(key)
    if (job?.parent) this.activeCount--
    const removed = super.delete(key)
    this.pump()
    return removed
  }
  async reserve(parent, task, stepId, opts = {}) {
    const { signal, controller = new AbortController(), runId, nodeId, role, model } = opts
    check(!this.get(parent.id)?.controller.signal.aborted, '父任务已停止')
    const depth = (this.get(parent.id)?.depth ?? (parent.parentAgent ? 1 : 0)) + 1
    check(depth <= this.maxDepth, '子代理递归深度已达上限 ' + this.maxDepth)
    signal?.throwIfAborted()
    const parentJob = this.get(parent.id)
    // A child cannot wait for a slot it itself occupies: the parent is blocked
    // until this reservation settles, so queuing here would deadlock limit=1.
    if (parentJob?.parent && this.activeCount + this.reserving >= this.limit)
      check(false, '父代理正占用并发槽，无法等待嵌套子代理；请提高软上限')
    if (this.activeCount + this.reserving >= this.limit) await this.wait(parent.id, signal)
    else this.reserving++
    let registered = false
    try {
      signal?.throwIfAborted()
      check(!this.get(parent.id)?.controller.signal.aborted, '父任务已停止')
      if (parent.refreshPlan) parent.plan = parent.refreshPlan()
      // Only bind an existing plan step when explicitly requested by stepId;
      // otherwise use a memory-only auto step so a subagent never occupies an
      // unrelated pending step the user did not assign to it.
      let step = stepId ? parent.plan.find((x) => x.id === stepId) : null
      if (stepId) check(step && !this.has(step.subagent_id) &&
        !parent.children.some((c) => c.stepId === stepId && this.has(c.id)), '计划步骤不存在或正在执行')
      let auto = false
      if (!step) {
        // Auto steps track the subagent in memory only; they are never
        // persisted, so long sessions do not accumulate plan entries.
        step = { id: uid(), title: task, status: 'pending', auto: true }
        auto = true
        parent.plan.push(step)
      }
      // Reserve before publishing so concurrent launches cannot take the same name.
      const taken = new Set([...(parent.childNames?.() || []), ...parent.children.map(c => c.name),
        ...Array.from(this.values(), job => job.parent === parent.id && job.name)])
      const base = (opts.name || '').trim().replace(/\s+/g, ' ').slice(0, 32)
      let name = base
      for (let i = base ? 2 : 1; !name || taken.has(name); i++)
        name = base ? base + ' (' + i + ')' : '子代理 ' + i
      const child = {
        name,
        permission: opts.permission || 'read',
        id: uid(),
        parentId: parent.id,
        depth,
        title: task,
        stepId: step.id,
        autoStep: auto,
        status: 'in_progress',
        log: '',
        startedAt: Date.now(),
        ...(runId ? { runId } : {}),
        ...(nodeId ? { nodeId } : {}),
        ...(role ? { role } : {}),
        ...(model ? { model } : {}),
      }
      Object.assign(step, { subagent_id: child.id, status: 'in_progress' })
      parent.children.push(child)
      this.set(child.id, { parent: parent.id, controller, depth, name })
      registered = true
      return child
    } finally {
      // Once registered, active() counts the slot instead of reserving.
      this.reserving--
      if (!registered) this.pump()
    }
  }
  finish(parent, child, status) {
    child.status = status
    child.finishedAt = Date.now()
    const step = parent.plan.find((x) => x.id === child.stepId && x.subagent_id === child.id)
    if (step) step.status = status
  }
  cancel(id, onCancel = () => {}) {
    const job = this.get(id)
    for (const entry of [...this.queue]) {
      let cur = entry.parentId
      while (cur) {
        if (cur === id) {
          entry.reject(Error('父任务已停止'))
          break
        }
        cur = this.get(cur)?.parent
      }
    }
    if (!job) return
    job.controller.abort()
    onCancel(id)
    for (const [key, sub] of this) if (sub.parent === id) this.cancel(key, onCancel)
    void job.agent?.abort()
  }
}
