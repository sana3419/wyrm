import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export const uid = () => randomUUID()
export const save = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + uid() + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 })
    fs.renameSync(temp, file)
  } catch (error) {
    try {
      fs.unlinkSync(temp)
    } catch {}
    throw error
  }
}
export const load = (file, fallback) => {
  if (!fs.existsSync(file)) return fallback
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    // A torn write must not brick the workbench: try the previous generation.
    console.error('损坏的 JSON，尝试上一代备份:', file, error.message)
    try {
      return JSON.parse(fs.readFileSync(file + '.prev', 'utf8'))
    } catch {
      return fallback
    }
  }
}
export function check(test, message = '参数无效') {
  if (!test) {
    const error = Error(message)
    error.permanent = true
    throw error
  }
}
export function projectFile(cwd, name) {
  const file = fs.realpathSync(path.resolve(cwd, name))
  check(
    file.startsWith(fs.realpathSync(cwd) + path.sep) && fs.statSync(file).isFile(),
    '请选择工作区中的文件',
  )
  return file
}
export function scan(cwd) {
  const files = []
  let truncated = false
  function walk(dir, depth) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= 1500) {
        truncated = true
        return
      }
      if (
        item.name.startsWith('.') ||
        ['node_modules', 'dist', 'target', 'build', '__pycache__', 'vendor'].includes(item.name)
      )
        continue
      const file = path.join(dir, item.name)
      if (item.isDirectory() && depth < 6) walk(file, depth + 1)
      if (item.isFile()) files.push(path.relative(cwd, file))
    }
  }
  walk(cwd, 0)
  files.truncated = truncated
  return files
}
export function stats(files) {
  const counts = {}
  for (const file of files) {
    const ext = path.extname(file) || '无扩展名'
    counts[ext] = (counts[ext] || 0) + 1
  }
  return (
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([ext, n]) => ext + ' × ' + n)
      .join(' · ') || '没有匹配文件'
  )
}
export function validatePlan(steps) {
  check(Array.isArray(steps) && steps.length <= 60, '计划最多 60 步')
  const ids = new Set()
  return steps.map((s, i) => {
    const id = s.id || 'step_' + i
    check(typeof id === 'string' && !ids.has(id), '计划步骤 ID 需唯一')
    ids.add(id)
    check(
      typeof s.title === 'string' &&
        s.title.trim() &&
        ['pending', 'in_progress', 'completed', 'failed', 'skipped'].includes(s.status),
      '计划步骤无效',
    )
    return {
      id,
      title: s.title.trim(),
      status: s.status,
      updated_at: new Date().toISOString(),
      ...(s.subagent_id ? { subagent_id: s.subagent_id } : {}),
    }
  })
}
export function fork(s) {
  return {
    ...structuredClone(s),
    id: uid(),
    title: s.title + ' · 分支',
    parent: s.id,
    rootId: s.rootId || s.parent || s.id,
    mail: [],
    children: [],
    runs: [],
    lastRun: undefined,
    planApproval: undefined,
    planRevision: 0,
    deletedAt: null,
    sectionId: null,
    pinOrder: null,
    sortOrder: 0,
    manualTitle: false,
    createdAt: Date.now(),
    pinnedAt: null,
    archivedAt: null,
    activityAt: Date.now(),
    updated: Date.now(),
    resultRevision: 0,
    readRevision: 0,
    preferences: structuredClone(s.preferences || {}),
  }
}
export function order(w) {
  check(
    w.name?.trim() &&
      Array.isArray(w.nodes) &&
      w.nodes.length > 0 &&
      w.nodes.length <= 30 &&
      Array.isArray(w.edges),
    '请提供名称和 1 至 30 个节点',
  )
  const todo = new Map(w.nodes.map((n) => [n.id, n]))
  check(
    todo.size === w.nodes.length && w.nodes.every((n) => typeof n.id === 'string' && n.id && n.kind),
    '节点 ID 重复或不完整',
  )
  for (const e of w.edges) check(todo.has(e.from) && todo.has(e.to), '连线引用了不存在的节点')
  const out = []
  while (todo.size) {
    const n = [...todo.values()].find((n) => !w.edges.some((e) => e.to === n.id && todo.has(e.from)))
    check(n, '工作流存在循环依赖')
    out.push(n)
    todo.delete(n.id)
  }
  return out
}
export const FLOW_WORKFLOW_SCHEMA = 'wyrm-flow-v1'
export function isFlowWorkflow(w) {
  return !!w && (w.schema === FLOW_WORKFLOW_SCHEMA || (Array.isArray(w.nodes) && w.nodes.some((n) => n && (Object.hasOwn(n, 'params') || n.body || n.branches))))
}
function workflowId(id) {
  check(typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) && !id.includes('..'), '工作流 ID 无效')
  return id
}
function comparableWorkflow(w) {
  const { version, updatedAt, restoredFrom, id, ...rest } = w || {}
  const sort = (value) => {
    if (Array.isArray(value)) return value.map(sort)
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sort(value[key])]))
    return value
  }
  return JSON.stringify(sort(rest))
}
export function workflowStore(home, registry = { nodes: new Map() }) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  // Workspace-level retry default; an explicit node.retry always wins. The
  // resolved value is frozen into each run so history shows what actually ran.
  let defaultRetry = 0
  const setDefaultRetry = (n) => { defaultRetry = Number.isFinite(n) && n >= 0 ? Math.min(5, Math.floor(n)) : 0 }
  const db = new DatabaseSync(path.join(home, 'workflows.sqlite'))
  db.exec(
    'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY, text TEXT, body TEXT); CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)',
  )

  const insert = db.prepare('INSERT OR REPLACE INTO templates VALUES (?,?,?)')
  const put = (w) => {
    if (isFlowWorkflow(w)) {
      check(
        w.name?.trim() && Array.isArray(w.nodes) && w.nodes.length > 0 && w.nodes.length <= 200 && Array.isArray(w.edges),
        '请提供工作流名称和有效的节点/连线',
      )
    } else order(w)
    insert.run(
      w.id,
      [w.name, w.description, ...(w.tags || []), ...w.nodes.flatMap((n) => [n.kind, n.title])].join(' '),
      JSON.stringify(w),
    )
    return w
  }
  const dir = path.join(home, 'workflows')
  fs.mkdirSync(dir, { recursive: true })
  // The JSON templates remain authoritative. Rebuild the shared SQLite index
  // only when the directory actually changed, so concurrent opens stay cheap.
  function refresh(force = true) {
    // The explicit refresh also picks up replacements that preserve the file timestamp.
    const entries = fs.readdirSync(dir).map((id) => {
      let mtime = 0
      try {
        mtime = fs.statSync(path.join(dir, id, 'workflow.json')).mtimeMs
      } catch {}
      return [id, mtime]
    })
    const fingerprint = JSON.stringify(entries.sort())
    const prior = db.prepare('SELECT value FROM meta WHERE key=?').get('fingerprint')?.value
    if (force || prior !== fingerprint) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const missing = new Set(
          db
            .prepare('SELECT id FROM templates')
            .all()
            .map((row) => row.id),
        )
        for (const [id] of entries) {
          try {
            const w = load(path.join(dir, id, 'workflow.json'))
            if (w) {
              put({ ...w, id })
              missing.delete(id)
            }
          } catch (error) {
            console.warn(id, error.message)
          }
        }
        const remove = db.prepare('DELETE FROM templates WHERE id=?')
        for (const id of missing) remove.run(id)
        db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run('fingerprint', fingerprint)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
  }
  try {
    refresh(false)
  } catch (error) {
    db.close()
    throw error
  }
  function create(data) {
    const w = { ...data, id: uid(), version: Number.isInteger(data.version) && data.version > 0 ? data.version : 1 }
    db.exec('BEGIN IMMEDIATE')
    try {
      put(w)
      save(path.join(dir, w.id, 'workflow.json'), w)
      db.prepare('DELETE FROM meta WHERE key=?').run('fingerprint')
      db.exec('COMMIT')
      return w
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const versionDir = (id) => path.join(dir, workflowId(id), 'versions')
  function upsert(data) {
    const id = workflowId(data?.id)
    const file = path.join(dir, id, 'workflow.json')
    const exists = fs.existsSync(file)
    const previous = exists ? load(file, null) : null
    check(!exists || previous, '工作流文件损坏，已停止覆盖：' + id)
    const next = { ...data, id }
    if (isFlowWorkflow(next)) next.schema = FLOW_WORKFLOW_SCHEMA
    const currentVersion = previous ? (Number.isInteger(previous.version) && previous.version > 0 ? previous.version : 1) : 0
    if (previous && comparableWorkflow(previous) === comparableWorkflow(next)) {
      next.version = currentVersion
      next.updatedAt = previous.updatedAt
    } else if (previous) {
      const archive = path.join(versionDir(id), String(currentVersion) + '.json')
      if (!fs.existsSync(archive)) save(archive, { ...previous, id, version: currentVersion })
      next.version = currentVersion + 1
      next.updatedAt = Date.now()
    } else {
      next.version = Number.isInteger(next.version) && next.version > 0 ? next.version : 1
      next.updatedAt = Date.now()
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      put(next)
      save(file, next)
      db.prepare('DELETE FROM meta WHERE key=?').run('fingerprint')
      db.exec('COMMIT')
      return next
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function versions(id) {
    const folder = versionDir(id)
    if (!fs.existsSync(folder)) return []
    return fs.readdirSync(folder)
      .filter((name) => /^\d+\.json$/.test(name))
      .map((name) => {
        const version = Number(name.slice(0, -5))
        const w = load(path.join(folder, name), null)
        return w ? { version, savedAt: w.updatedAt || fs.statSync(path.join(folder, name)).mtimeMs, name: w.name, nodeCount: w.nodes.length } : null
      })
      .filter(Boolean)
      .sort((a, b) => b.version - a.version)
  }
  function getVersion(id, version) {
    const num = Number(version)
    check(Number.isInteger(num) && num > 0, '版本号无效')
    const w = load(path.join(versionDir(id), String(num) + '.json'), null)
    check(w, '版本不存在')
    return w
  }
  function restoreVersion(id, version) {
    const w = getVersion(id, version)
    return upsert({ ...w, id, restoredFrom: Number(version) })
  }
  function validate(w) {
    if (!isFlowWorkflow(w)) order(w)
    return w
  }
  const get = (id) => {
    const row = db.prepare('SELECT body FROM templates WHERE id=?').get(id)
    return row ? JSON.parse(row.body) : undefined
  }
  const search = (q) =>
    db
      .prepare('SELECT body FROM templates WHERE instr(lower(text),lower(?)) > 0 ORDER BY rowid')
      .all(q)
      .map((x) => JSON.parse(x.body))
  if (!search('').length)
    create({
      name: '项目概览',
      description: '扫描工作区，统计文件类型并生成 Markdown 报告',
      tags: ['代码', '项目'],
      nodes: [
        { id: 'scan', kind: 'files', title: '扫描项目文件' },
        { id: 'stats', kind: 'stats', title: '统计文件类型' },
        { id: 'report', kind: 'report', title: '生成概览报告' },
      ],
      edges: [
        { from: 'scan', to: 'stats' },
        { from: 'stats', to: 'report' },
      ],
    })
  const runFile = (id) => {
    check(/^[a-f0-9-]{36}$/.test(id))
    return path.join(home, 'runs', id)
  }
  function begin(id, cwd, params, approvedTemplate) {
    const w = approvedTemplate ?? get(id)
    check(w, '工作流不存在')
    check(!isFlowWorkflow(w), '该工作流需在 Flow 画布中运行')
    const run = {
      id: uid(),
      workflowId: id,
      created: Date.now(),
      cwd,
      params,
      nodes: order(w).map((n) => ({ ...n, retry: n.retry ?? defaultRetry, status: 'pending' })),
      status: 'in_progress',
    }
    save(path.join(runFile(run.id), 'workflow.snapshot.json'), w)
    fs.mkdirSync(path.join(runFile(run.id), 'artifacts'), { recursive: true })
    fs.writeFileSync(
      path.join(runFile(run.id), 'events.jsonl'),
      JSON.stringify({ time: Date.now(), type: 'run_started', workflow: id }) + '\n',
    )
    record(run)
    return run
  }
  function record(run) {
    save(path.join(runFile(run.id), 'run.json'), run)
  }
  function history(id) {
    const dir = runFile(id)
    return { ...load(path.join(dir, 'run.json')), snapshot: load(path.join(dir, 'workflow.snapshot.json')) }
  }
  // Dependency-ready queue: every node whose inputs are settled runs immediately,
  // in parallel with its siblings. A failed node only skips its reachable
  // downstream; unrelated branches run to completion. Completed node values are
  // persisted so an interrupted run can resume where it stopped.
  async function execute(run, notify, signal, nodes = registry.nodes, host = {}, resumeValues = null) {
    const { snapshot } = history(run.id)
    const values = resumeValues ?? new Map()
    const handlers = {
      files: async () => {
        if (host.provider) {
          const r = await host.provider.fs.search(run.cwd, { glob: '*', type: 'file', maxResults: 1500 })
          return r.matches.map((m) => host.provider.paths.relative(run.cwd, m.path)).filter((x) => x.includes(run.params.filter || ''))
        }
        return scan(run.cwd).filter((x) => x.includes(run.params.filter || ''))
      },
      stats: (inputs) => stats(inputs.flat()),
      report: (inputs, n) =>
        '# ' +
        snapshot.name +
        '\n\n' +
        (n.params?.text || '') +
        '\n\n' +
        inputs.map((v) => (Array.isArray(v) ? v.join('\n') : v)).join('\n\n'),
    }
    const ids = new Set(run.nodes.map((n) => n.id))
    const edges = (snapshot.edges || []).filter((e) => ids.has(e.from) && ids.has(e.to))
    const incoming = new Map(run.nodes.map((n) => [n.id, edges.filter((e) => e.to === n.id)]))
    const outgoing = new Map(run.nodes.map((n) => [n.id, edges.filter((e) => e.from === n.id).map((e) => e.to)]))
    const done = new Set(run.nodes.filter((n) => n.status === 'completed').map((n) => n.id))
    const indeg = new Map(
      run.nodes.map((n) => [n.id, incoming.get(n.id).filter((e) => !done.has(e.from)).length]),
    )
    const pending = new Map(run.nodes.filter((n) => !done.has(n.id)).map((n) => [n.id, n]))
    const ready = run.nodes.filter((n) => !done.has(n.id) && indeg.get(n.id) === 0).map((n) => n.id)
    const running = new Set()
    const dir = runFile(run.id)
    // Persistence failures degrade to log lines; they must never strand a run
    // in_progress or kill the process with an unhandled rejection.
    const log = (event) => {
      try {
        fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify({ time: Date.now(), ...event }) + '\n')
      } catch (error) {
        console.error('events.jsonl 写入失败:', error.message)
      }
    }
    let recordTimer = null
    const recordNow = () => {
      if (recordTimer) {
        clearTimeout(recordTimer)
        recordTimer = null
      }
      try {
        record(run)
      } catch (error) {
        console.error('run.json 写入失败:', error.message)
      }
    }
    const recordSoon = () => {
      recordTimer ??= setTimeout(recordNow, 200)
    }
    if (!run.usage) run.usage = { input: 0, output: 0, total: 0 }
    active.set(run.id, run)
    const skipDownstream = (id) => {
      for (const next of outgoing.get(id) || []) {
        const n = pending.get(next)
        if (n && n.status === 'pending') {
          n.status = 'skipped'
          pending.delete(next)
          log({ type: 'node_skipped', node: next, reason: 'upstream_failed' })
          skipDownstream(next)
        }
      }
    }
    const makeCtx = (node, attempt, stop, children) => {
      const ctx = {
        runId: run.id,
        nodeId: node.id,
        attempt,
        signal: stop,
        cwd: run.cwd,
        params: run.params,
        stale: false,
        emitProgress(progress) {
          if (ctx.stale) return
          const next = typeof progress === 'string' ? { summary: progress } : progress
          if (JSON.stringify(next) === JSON.stringify(node.progress)) return
          node.progress = next
          recordSoon()
          notify(run)
          log({ type: 'node_progress', node: node.id, progress: node.progress })
        },
        async spawnSubagent(task, opts = {}) {
          check(host.spawn, '当前运行环境不支持派生子代理')
          check(!ctx.stale, '节点已结束，不能继续派生子代理')
          stop.throwIfAborted()
          const pending = Promise.resolve(host.spawn(String(task), { ...opts, runId: run.id, nodeId: node.id, signal: stop }))
          children.add(pending)
          let child
          try {
            child = await pending
          } finally {
            children.delete(pending)
          }
          if (child?.usage && !ctx.stale)
            for (const k of ['input', 'output', 'total']) run.usage[k] += child.usage[k] || 0
          return child?.text ?? ''
        },
        async spawnSubagents(tasks, opts = {}) {
          check(Array.isArray(tasks) && tasks.length, '请提供子任务列表')
          return Promise.all(tasks.map((t) => this.spawnSubagent(t, opts)))
        },
        async requestApproval(name, input) {
          if (!host.authorize || ctx.stale) return false
          node.status = 'waiting_approval'
          recordNow()
          notify(run)
          try {
            return await host.authorize(name, input, stop)
          } finally {
            if (!ctx.stale) {
              node.status = 'in_progress'
              recordNow()
              notify(run)
            }
          }
        },
        getArtifact(id) {
          check(/^[\w.-]+$/.test(id), '产物 ID 无效')
          for (const n of run.nodes) if (n.artifact?.id === id) return n.artifact
          return load(path.join(dir, 'artifacts', id + '.json'), null)
        },
        writeArtifact(meta, data) {
          check(!ctx.stale, '节点已结束，不能写入产物')
          const a = { id: uid(), ...meta, content: data }
          save(path.join(dir, 'artifacts', a.id + '.json'), a)
          log({ type: 'artifact', node: node.id, artifact: a.id, mime: a.type })
          return a
        },
        logger: { log: (message) => log({ type: 'node_log', node: node.id, message: String(message) }) },
      }
      return ctx
    }
    const dispatch = async (node) => {
      const attempts = 1 + Math.max(0, Math.min(5, Math.floor(Number(node.retry ?? defaultRetry) || 0)))
      node.startedAt = Date.now()
      for (let attempt = 1; attempt <= attempts; attempt++) {
        node.attempt = attempt
        node.status = 'in_progress'
        recordNow()
        notify(run)
        log({ type: 'node_started', node: node.id, attempt })
        await new Promise((resolve) => setImmediate(resolve))
        const handler = Object.hasOwn(handlers, node.kind) ? handlers[node.kind] : nodes.get(node.kind)
        // Manifest and template timeouts share the same cancellation scope. In
        // particular a manifest-only timeout must reach queued and active children.
        const limit = Math.min(...[node.timeoutMs, handler?.timeoutMs].filter((ms) => ms > 0))
        check(limit === Infinity || (Number.isSafeInteger(limit) && limit <= 2147483647), '节点超时时间无效')
        const timeout = Number.isFinite(limit) ? AbortSignal.timeout(limit) : null
        const attemptScope = new AbortController()
        const stop = AbortSignal.any([signal, attemptScope.signal, ...(timeout ? [timeout] : [])])
        const children = new Set()
        const ctx = makeCtx(node, attempt, stop, children)
        try {
          const inputs = incoming.get(node.id).map((e) => values.get(e.from))
          check(handler, '未注册的节点类型 ' + node.kind)
          if (node.kind === 'stats')
            check(inputs.length && inputs.every(Array.isArray), '统计节点须连接文件扫描节点')
          stop.throwIfAborted()
          const result = await handler(inputs, node, stop, ctx)
          stop.throwIfAborted()
          if (
            result &&
            typeof result === 'object' &&
            typeof result.type === 'string' &&
            ('uri' in result || 'content' in result)
          ) {
            node.artifact = { ...result, id: result.id || uid() }
          }
          values.set(node.id, result)
          try {
            save(path.join(dir, 'values', node.id + '.json'), { value: result })
          } catch (error) {
            console.error('节点结果落盘失败:', node.id, error.message)
          }
          const text = Array.isArray(result)
            ? result.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join('\n')
            : typeof result === 'string'
              ? result
              : JSON.stringify(result)
          node.output =
            text.length > 20000 ? text.slice(0, 20000) + '\n…[已截断，完整结果见 values/' + node.id + '.json]' : text
          node.status = 'completed'
          node.finishedAt = Date.now()
          return
        } catch (e) {
          ctx.stale = true
          // A rejected handler can leave sibling tasks outstanding. Wait for
          // cancellation before consuming another retry slot.
          attemptScope.abort(e)
          if (children.size) await Promise.allSettled([...children])
          // Node-level stop includes the per-node timeout: a timed-out node is
          // cancelled (its spawned subagents aborted via stop), never retried
          // alongside a still-running old attempt.
          if (signal.aborted || timeout?.aborted) {
            node.status = 'cancelled'
            node.output = timeout?.aborted && !signal.aborted ? '节点超时，已取消子任务' : '已停止'
            node.finishedAt = Date.now()
            return
          }
          node.output = e.message
          if (attempt < attempts && !e.permanent) {
            node.status = 'retrying'
            recordNow()
            notify(run)
            log({ type: 'node_retrying', node: node.id, attempt, error: e.message })
            // Exponential backoff so transient rate limits get a real chance.
            try {
              await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                  signal.removeEventListener('abort', onAbort)
                  resolve()
                }, Math.min(500 * 2 ** (attempt - 1), 8000))
                const onAbort = () => {
                  clearTimeout(timer)
                  reject(signal.reason)
                }
                signal.addEventListener('abort', onAbort, { once: true })
              })
              continue
            } catch {
              node.status = 'cancelled'
              node.output = '已停止'
              node.finishedAt = Date.now()
              return
            }
          }
          node.status = 'failed'
          node.finishedAt = Date.now()
        } finally {
          ctx.stale = true
        }
      }
    }
    const settle = (node) => {
      const id = node.id
      if (node.status === 'failed' || node.status === 'cancelled') skipDownstream(id)
      for (const next of outgoing.get(id) || []) {
        indeg.set(next, indeg.get(next) - 1)
        if (indeg.get(next) === 0) ready.push(next)
      }
      recordNow()
      notify(run)
      log({ type: 'node_finished', node: id, status: node.status })
    }
    try {
      while (ready.length || running.size) {
        if (signal.aborted) {
          for (const n of run.nodes) {
            if (n.status === 'pending') n.status = 'skipped'
            else if (['in_progress', 'retrying', 'waiting_approval'].includes(n.status)) n.status = 'cancelled'
          }
          if (running.size) await Promise.allSettled([...running])
          break
        }
        while (ready.length) {
          const id = ready.shift()
          const node = pending.get(id)
          if (!node || node.status !== 'pending') continue
          pending.delete(id)
          const p = dispatch(node)
            .then(() => settle(node))
            .catch((e) => {
              node.status = 'failed'
              node.output = String(e)
              node.finishedAt = Date.now()
              settle(node)
            })
            .then(() => running.delete(p))
          running.add(p)
        }
        if (running.size) await Promise.race([...running])
      }
    } finally {
      active.delete(run.id)
      if (recordTimer) {
        clearTimeout(recordTimer)
        recordTimer = null
      }
      run.status = signal.aborted || run.nodes.some((n) => n.status === 'cancelled')
        ? 'cancelled'
        : run.nodes.some((n) => n.status === 'failed')
          ? 'failed'
          : 'completed'
      run.finishedAt = Date.now()
      recordNow()
      notify(run)
      log({ type: 'run_finished', status: run.status })
    }
    return run
  }
  const active = new Map()
  // Continue an interrupted run: completed nodes keep their persisted values,
  // everything else re-runs from the last consistent state.
  function resume(id, notify, signal, nodes = registry.nodes, host = {}) {
    const run = load(path.join(runFile(id), 'run.json'))
    check(run, '运行不存在')
    check(run.status !== 'completed', '运行已完成，无需续跑')
    const values = new Map()
    for (const n of run.nodes) {
      if (n.status === 'completed') {
        const file = path.join(runFile(id), 'values', n.id + '.json')
        check(fs.existsSync(file), '已完成节点 ' + n.id + ' 缺少持久值，无法安全续跑')
        let wrapped
        try {
          wrapped = JSON.parse(fs.readFileSync(file, 'utf8'))
        } catch {
          throw Error('已完成节点 ' + n.id + ' 的持久值已损坏，无法安全续跑')
        }
        check(
          wrapped && typeof wrapped === 'object' && Object.hasOwn(wrapped, 'value'),
          '已完成节点 ' + n.id + ' 的持久值格式无效，无法安全续跑',
        )
        // null is a legitimate completed value; only a missing value key is invalid.
        values.set(n.id, wrapped.value)
      } else {
        n.status = 'pending'
        delete n.output
        delete n.progress
        delete n.attempt
      }
    }
    run.status = 'in_progress'
    record(run)
    try {
      fs.appendFileSync(
        path.join(runFile(id), 'events.jsonl'),
        JSON.stringify({ time: Date.now(), type: 'run_resumed' }) + '\n',
      )
    } catch {}
    return execute(run, notify, signal, nodes, host, values)
  }
  function steer(id, text) {
    const run = active.get(id)
    if (!run) return false
    ;(run.params.steering ??= []).push(String(text))
    return true
  }
  return { search, refresh, create, upsert, get, versions, getVersion, restoreVersion, validate, begin, history, execute, resume, steer, setDefaultRetry, close: () => db.close() }
}
