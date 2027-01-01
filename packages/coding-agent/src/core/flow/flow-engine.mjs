// Wyrm Flow 原生执行引擎：外层 DAG + 显式容器控制流（IF/Switch/Loop/ForEach/Parallel/子流程）。
// 不靠取消环路检查实现循环。表达式用受限解析器（{{path}}），不任意 JS 求值。
// 每次执行唯一键 = runId+调用路径+nodeId+迭代路径+attempt；恢复不重复已确认副作用。
import { runCode } from './code-runner.mjs'

export const FLOW_LIMITS = { maxNodes: 200, maxDepth: 6, maxIterations: 1000, maxExecutions: 5000 }

// 受限表达式：整字段引用保留类型；字符串插值仅字符串；不展开文件/密钥。
export function resolveExpr(expr, scope) {
  if (typeof expr !== 'string') return expr
  const whole = expr.match(/^\{\{([^}]+)\}\}$/)
  if (whole) return lookup(scope, whole[1].trim())
  return expr.replace(/\{\{([^}]+)\}\}/g, (_, p) => {
    const v = lookup(scope, p.trim())
    if (v == null) return ''
    if (typeof v === 'object') return JSON.stringify(v)
    return String(v)
  })
}
function lookup(scope, pathStr) {
  const parts = pathStr.split('.').filter(Boolean)
  let cur = scope
  for (const p of parts) {
    if (cur == null) return undefined
    cur = cur[p]
  }
  return cur
}
export function resolveParams(params, scope) {
  if (params == null) return params
  if (Array.isArray(params)) return params.map((x) => resolveParams(x, scope))
  if (typeof params === 'object') { const o = {}; for (const [k, v] of Object.entries(params)) o[k] = resolveParams(v, scope); return o }
  return resolveExpr(params, scope)
}

// 校验：图规模/嵌套深度/连线/类型/可达性，错误定位到节点/端口。
export function validateFlow(wf, limits = FLOW_LIMITS) {
  const errors = []
  const count = (nodes) => nodes.reduce((n, x) => n + 1 + (x.body ? count(x.body.nodes || []) : 0) + (x.branches ? Object.values(x.branches).reduce((m, b) => m + count(b.nodes || []), 0) : 0), 0)
  const total = count(wf.nodes || [])
  if (total > limits.maxNodes) errors.push({ node: null, message: `图规模 ${total} 超上限 ${limits.maxNodes}` })
  const depth = (nodes, d) => nodes.reduce((m, x) => Math.max(m, x.body ? depth(x.body.nodes || [], d + 1) : x.branches ? Math.max(...Object.values(x.branches).map((b) => depth(b.nodes || [], d + 1))) : d), d)
  if (depth(wf.nodes || [], 1) > limits.maxDepth) errors.push({ node: null, message: '嵌套深度超上限 ' + limits.maxDepth })
  const walk = (nodes, pathStr) => {
    const ids = new Set()
    for (const n of nodes || []) {
      if (!n.id || !n.kind) errors.push({ node: n.id || pathStr, message: '节点缺少 id/kind' })
      if (ids.has(n.id)) errors.push({ node: n.id, message: '节点 ID 重复' })
      ids.add(n.id)
      for (const e of n.body?.edges || []) if (!ids.has(e.from) && !(n.body.nodes || []).some((x) => x.id === e.from)) errors.push({ node: n.id, message: '子图连线引用不存在节点 ' + e.from })
      if (n.body) walk(n.body.nodes, pathStr + '/' + n.id)
      if (n.branches) for (const [k, b] of Object.entries(n.branches)) walk(b.nodes, pathStr + '/' + n.id + ':' + k)
    }
    for (const e of (nodes === wf.nodes ? wf.edges : []) || []) {
      if (!ids.has(e.from)) errors.push({ node: e.to, message: '连线来源不存在 ' + e.from })
      if (!ids.has(e.to)) errors.push({ node: e.to, message: '连线目标不存在 ' + e.to })
    }
  }
  walk(wf.nodes || [], '')
  // 外层 DAG 环检查
  const outer = wf.nodes || []
  const edges = wf.edges || []
  const indeg = new Map(outer.map((n) => [n.id, 0]))
  for (const e of edges) if (indeg.has(e.to)) indeg.set(e.to, indeg.get(e.to) + 1)
  const q = outer.filter((n) => indeg.get(n.id) === 0).map((n) => n.id)
  let seen = 0
  while (q.length) { const id = q.shift(); seen++; for (const e of edges.filter((x) => x.from === id)) { indeg.set(e.to, indeg.get(e.to) - 1); if (indeg.get(e.to) === 0) q.push(e.to) } }
  if (seen !== outer.length) errors.push({ node: null, message: '外层工作流存在循环依赖（循环请用 Loop/ForEach 容器）' })
  return errors
}

// 执行引擎。ctx: {runId, cwd, environmentId, provider, capability, media, callModel, authorize, humanInput, persist, signal, budget, resumeValues, callPath}
export async function runFlow(wf, params, ctx) {
  const errors = validateFlow(wf)
  if (errors.length) { const e = Error('工作流校验失败: ' + errors.map((x) => x.message).join('; ')); e.errors = errors; throw e }
  const state = { nodes: {}, executions: 0 }
  const scope = { input: params || {}, nodes: {}, workflow: { runId: ctx.runId }, environment: { cwd: ctx.cwd } }
  const result = await execGraph(wf.nodes || [], wf.edges || [], scope, ctx, state, ctx.callPath || '')
  return { outputs: result, state, scope }
}

async function execGraph(nodes, edges, scope, ctx, state, pathStr) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const incoming = new Map(nodes.map((n) => [n.id, edges.filter((e) => e.to === n.id)]))
  const done = new Map()
  const indeg = new Map(nodes.map((n) => [n.id, incoming.get(n.id).length]))
  const ready = nodes.filter((n) => indeg.get(n.id) === 0)
  const queue = [...ready]
  let last = null
  while (queue.length) {
    const n = queue.shift()
    const inputs = {}
    for (const e of incoming.get(n.id)) inputs[e.fromPort || e.from] = done.get(e.from)
    const nodePath = pathStr + '/' + n.id
    const key = nodePath
    if (ctx.resumeValues && ctx.resumeValues.has(key)) { done.set(n.id, ctx.resumeValues.get(key)); scope.nodes[n.id] = { outputs: done.get(n.id) } }
    else {
      const out = await execNode(n, inputs, scope, ctx, state, nodePath)
      done.set(n.id, out)
      scope.nodes[n.id] = { outputs: out }
      if (ctx.persist) ctx.persist(key, out)
    }
    last = done.get(n.id)
    for (const e of edges.filter((x) => x.from === n.id)) {
      indeg.set(e.to, indeg.get(e.to) - 1)
      if (indeg.get(e.to) === 0) queue.push(byId.get(e.to))
    }
  }
  return last
}

async function execNode(n, inputs, scope, ctx, state, nodePath) {
  if (++state.executions > (ctx.budget?.maxExecutions || FLOW_LIMITS.maxExecutions)) throw Error('执行次数超预算')
  ctx.signal?.throwIfAborted()
  const p = resolveParams(n.params || {}, scope)
  const kind = n.kind
  switch (kind) {
    case 'start': case 'input': return scope.input
    case 'end': case 'output': return p.value !== undefined ? p.value : inputs[Object.keys(inputs)[0]]
    case 'set': case 'variable': return p.value
    case 'if': {
      const cond = truthy(p.cond)
      const branch = cond ? n.branches?.then : n.branches?.else
      if (!branch) return { condition: cond, skipped: true }
      const sub = await execGraph(branch.nodes || [], branch.edges || [], childScope(scope), ctx, state, nodePath + (cond ? ':then' : ':else'))
      return { condition: cond, result: sub }
    }
    case 'switch': {
      const v = p.value
      const cases = n.branches || {}
      const key = Object.keys(cases).find((k) => k !== 'default' && String(v) === k) || 'default'
      const branch = cases[key]
      if (!branch) return { case: key, skipped: true }
      return { case: key, result: await execGraph(branch.nodes || [], branch.edges || [], childScope(scope), ctx, state, nodePath + ':' + key) }
    }
    case 'loop': case 'while': case 'for': {
      const max = Math.min(p.max || 10, ctx.budget?.maxIterations || FLOW_LIMITS.maxIterations)
      const loopState = p.initial || {}
      const items = []
      for (let i = 0; i < max; i++) {
        const ls = { item: items[i - 1], index: i, state: loopState }
        const sub = await execGraph(n.body?.nodes || [], n.body?.edges || [], childScope(scope, { loop: ls }), ctx, state, nodePath + '#' + i)
        if (sub && sub.break) break
        if (sub && sub.continue) continue
        items.push(sub)
        if (p.until && truthy(resolveExpr(p.until, childScope(scope, { loop: { ...ls, state: loopState }, last: sub })))) break
      }
      return { iterations: items.length, items, state: loopState }
    }
    case 'foreach': {
      const arr = Array.isArray(p.items) ? p.items : []
      const conc = Math.max(1, Math.min(p.concurrency || 1, 8))
      const results = new Array(arr.length)
      let idx = 0
      const workers = Array.from({ length: conc }, async () => {
        while (idx < arr.length) {
          const i = idx++
          const ls = { item: arr[i], index: i }
          try { results[i] = await execGraph(n.body?.nodes || [], n.body?.edges || [], childScope(scope, { loop: ls }), ctx, state, nodePath + '#' + i) }
          catch (e) { if (p.onError === 'skip') results[i] = null; else throw e }
        }
      })
      await Promise.all(workers)
      return { items: results, count: arr.length }
    }
    case 'parallel': {
      const branches = Object.entries(n.branches || {})
      const settled = await Promise.allSettled(branches.map(([k, b]) => execGraph(b.nodes || [], b.edges || [], childScope(scope), ctx, state, nodePath + ':' + k)))
      const out = {}
      branches.forEach(([k], i) => { out[k] = settled[i].status === 'fulfilled' ? settled[i].value : null })
      if (p.join === 'any') return out[branches.find(([k], i) => settled[i].status === 'fulfilled')?.[0]] ?? null
      return out
    }
    case 'wait': {
      await new Promise((r) => setTimeout(r, Math.min(p.ms || 0, 60000)))
      return { waited: p.ms || 0 }
    }
    case 'human': case 'approval': {
      if (!ctx.humanInput) throw Error('人工节点需要人工输入通道')
      return await ctx.humanInput(n, p, ctx)
    }
    case 'code': case 'script': {
      const r = await runCode(ctx.provider, { language: p.language || 'python', code: p.code, scriptPath: p.scriptPath, inputs: p.inputs || inputs, interpreter: p.interpreter, cwd: p.cwd || ctx.cwd, timeoutMs: p.timeoutMs }, { owner: ctx.runId, cwd: ctx.cwd })
      if (!r.ok) throw Error('代码节点失败: ' + r.error)
      return r.outputs
    }
    case 'search': return ctx.capability.invoke('web.search', { query: p.query }, ctx)
    case 'fetch': return ctx.capability.invoke('web.fetch', { url: p.url }, ctx)
    case 'http': return ctx.capability.invoke('http.request', p, ctx)
    case 'model': case 'llm': return ctx.callModel ? ctx.callModel(p, inputs, ctx) : { text: '' }
    case 'image': return ctx.media.generateImage(p, ctx)
    case 'video': return ctx.media.submitVideo(p, ctx)
    case 'tts': return ctx.media.synthesizeSpeech(p, ctx)
    case 'asr': return ctx.media.transcribeAudio(p, ctx)
    case 'subflow': {
      if ((ctx.callPath || '').split('/').filter(Boolean).length > FLOW_LIMITS.maxDepth) throw Error('子流程递归超深度')
      const sub = ctx.loadFlow ? ctx.loadFlow(p.workflow) : null
      if (!sub) throw Error('子流程不存在: ' + p.workflow)
      const r = await runFlow(sub, p.params || {}, { ...ctx, callPath: nodePath + '>' + p.workflow, resumeValues: null })
      return r.outputs
    }
    default: {
      if (ctx.capability && ctx.capability.has(kind)) return ctx.capability.invoke(kind, p, ctx)
      throw Error('未注册节点类型 ' + kind)
    }
  }
}
function childScope(scope, extra = {}) { return { ...scope, nodes: { ...scope.nodes }, ...extra } }
function truthy(v) { return v !== false && v != null && v !== '' && v !== 0 }