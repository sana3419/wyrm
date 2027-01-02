// Flow 工作台服务：组合 能力注册/Flow引擎/资源/任务/媒体，供 UI 与 Agent 共用。
import { createCapabilityRegistry } from '../flow/capability.mjs'
import { FLOW_LIMITS, runFlow, validateFlow } from '../flow/flow-engine.mjs'
import { FLOW_WORKFLOW_SCHEMA, isFlowWorkflow, check } from '@wyrm/agent-core/runtime'
import * as resources from '../flow/resources.mjs'
import * as tasks from '../flow/tasks.mjs'
import * as media from '../flow/media.mjs'
import { putArtifact } from '../flow/artifact.mjs'
import { runCode } from '../flow/code-runner.mjs'
import fs from 'node:fs'
import path from 'node:path'

export const MODEL_PURPOSES = Object.freeze(['chat', 'flow', 'title', 'summary', 'image', 'video', 'tts', 'asr'])
export function resolveModelChoice({ override, purpose = 'flow', defaults = {}, fallback = '' } = {}) {
  const clean = (value) => typeof value === 'string' ? value.trim() : ''
  return clean(override) || clean(defaults[purpose]) || clean(defaults.chat) || clean(fallback)
}

function safeId(value, label) {
  const id = String(value ?? '')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || id.includes('..')) {
    throw Object.assign(Error(label + ' ID 无效'), { code: 'EINVAL' })
  }
  return id
}
const flowError = (code, message) => Object.assign(Error(message), { code })
const cancelledError = () => flowError('ECANCELLED', 'Flow 已取消')
const isCancelledError = (error, signal) => !!signal?.aborted || error?.code === 'ECANCELLED'
const isRejectedError = (error) => error?.code === 'EHUMANREJECTED' || error?.code === 'E_HUMAN_REJECTED'
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const text = JSON.stringify(value, null, 2)
  fs.writeFileSync(tmp, text === undefined ? 'null' : text)
  fs.renameSync(tmp, file)
}

export function createFlowService({ home, registry, environments, backend, store, onHumanWaiting, onTaskChange, getModelDefaults, resolveCredential, runtimeManager }) {
  const capability = createCapabilityRegistry({ home, registry, environments })
  const presets = media.presetStore(home)
  const modelDefaults = () => getModelDefaults?.() || {}
  const mediaContext = (ctx = {}) => ({ ...ctx, modelDefaults: modelDefaults(), resolveCredential })
  const mediaAction = (kind, params, ctx = {}) => {
    const p = params || {}, c = mediaContext(ctx)
    if (kind === 'image') return media.generateImage(home, p.config || {}, p, c)
    if (kind === 'video') return media.submitVideo(home, p.config || {}, p, c)
    if (kind === 'tts') return media.synthesizeSpeech(home, p.config || {}, p, c)
    return media.transcribeAudio(home, p.config || {}, p, c)
  }
  // capability.mjs 统一保留授权检查；媒体适配器在正式模式拒绝隐式 mock。
  const legacyFlowDir = path.join(home, 'flows')
  const runRoot = path.join(home, 'flow-runs')
  fs.mkdirSync(runRoot, { recursive: true })
  // flows/ 是专项 1 的临时新存储；仅回填缺失 ID，绝不覆盖既有 workflows/。
  if (fs.existsSync(legacyFlowDir)) {
    for (const entry of fs.readdirSync(legacyFlowDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      try {
        const wf = JSON.parse(fs.readFileSync(path.join(legacyFlowDir, entry.name, 'workflow.json'), 'utf8'))
        const id = safeId(wf.id || entry.name, '工作流')
        if (!store.get(id)) store.upsert({ ...wf, id, schema: FLOW_WORKFLOW_SCHEMA })
      } catch (error) { console.warn('迁移 Flow 工作流失败:', entry.name, error.message) }
    }
  }
  const loadFlow = (id) => store.get(safeId(id, '工作流')) || null
  const archiveRoot = path.join(home, 'workflow-archive')
  const trashRoot = path.join(home, 'workflow-trash')
  const moveFlow = (id, targetRoot, { restore = false, trash = false } = {}) => {
    const safe = safeId(id, '工作流')
    const sourceRoot = restore ? archiveRoot : path.join(home, 'workflows')
    const source = path.join(sourceRoot, safe)
    const targetName = trash ? safe + '-' + Date.now().toString(36) : safe
    const target = path.join(targetRoot, targetName)
    check(fs.existsSync(path.join(source, 'workflow.json')), restore ? '归档工作流不存在' : '工作流不存在')
    check(!fs.existsSync(target), '目标已存在，未覆盖')
    fs.mkdirSync(targetRoot, { recursive: true, mode: 0o700 })
    fs.renameSync(source, target)
    store.refresh(true)
    return { id: safe, archived: !restore && !trash, deleted: trash, restored: restore }
  }
  const archiveFlow = (id) => moveFlow(id, archiveRoot)
  const restoreFlow = (id) => moveFlow(id, path.join(home, 'workflows'), { restore: true })
  const deleteFlow = (id) => moveFlow(id, trashRoot, { trash: true })
  const listArchivedFlows = () => {
    if (!fs.existsSync(archiveRoot)) return []
    return fs.readdirSync(archiveRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => {
      let workflow = null
      try { workflow = JSON.parse(fs.readFileSync(path.join(archiveRoot, entry.name, 'workflow.json'), 'utf8')) } catch {}
      return workflow ? { ...workflow, id: workflow.id || entry.name } : null
    }).filter(Boolean)
  }
  const validate = (wf) => {
    if (!isFlowWorkflow(wf)) {
      try { store.validate(wf); return [] } catch (error) { return [{ node: null, message: error.message }] }
    }
    return validateFlow(wf, FLOW_LIMITS, (kind) => capability.has(kind))
  }
  const saveFlow = (wf) => {
    const errs = validate(wf)
    if (errs.length) { const e = Error('校验失败'); e.errors = errs; throw e }
    safeId(wf.id, '工作流')
    return store.upsert(isFlowWorkflow(wf) ? { ...wf, schema: FLOW_WORKFLOW_SCHEMA } : wf)
  }
  const runDir = (runId) => path.join(runRoot, safeId(runId, '运行'))
  const runFile = (runId) => path.join(runDir(runId), 'run.json')
  const readState = (rid) => { try { return JSON.parse(fs.readFileSync(path.join(runDir(rid), 'state.json'), 'utf8')) } catch { return {} } }
  const readRun = (rid) => { try { return JSON.parse(fs.readFileSync(runFile(rid), 'utf8')) } catch { return null } }
  const writeRun = (rid, patch) => {
    const previous = readRun(rid) || { runId: rid, createdAt: Date.now() }
    const next = { ...previous, ...patch, runId: rid, updatedAt: Date.now() }
    writeJson(runFile(rid), next)
    return next
  }
  for (const id of fs.readdirSync(runRoot)) {
    const interrupted = readRun(id)
    if (interrupted?.status === 'running') writeRun(id, { status: 'interrupted', interruptedAt: Date.now() })
  }
  const humanWaiters = new Map()
  const humanKey = (runId, nodePath) => runId + '/' + nodePath
  const waitingItems = (run) => Array.isArray(run?.waitingAll) ? run.waitingAll : run?.waiting ? [run.waiting] : []
  const writeWaiting = (runId, items, status, extra = {}) => writeRun(runId, { status, waiting: items[0] || null, waitingAll: items, ...extra })
  const waitHuman = (n, p, ctx) => {
    const run = readRun(ctx.runId)
    const nodePath = ctx.nodePath || n.id
    if (run?.resolutions && Object.hasOwn(run.resolutions, nodePath)) return Promise.resolve(run.resolutions[nodePath])
    if (!ctx.nodePath && run?.resolutions && Object.hasOwn(run.resolutions, n.id)) return Promise.resolve(run.resolutions[n.id])
    if (ctx.signal?.aborted) return Promise.reject(cancelledError())
    const key = humanKey(ctx.runId, nodePath)
    const prompt = p.prompt || p.title || '需要人工确认'
    // 策略字段（rejectStops/onReject）由引擎唯一计算后传入，随等待项持久化并进入 SSE，UI 直接消费。
    const policy = { rejectStops: ctx.rejectStops === true, onReject: ctx.onReject || '' }
    const item = { nodeId: n.id, nodePath, prompt, ...policy }
    const items = [...waitingItems(run).filter((entry) => (entry.nodePath || entry.nodeId) !== nodePath), item]
    if (humanWaiters.has(key)) {
      writeWaiting(ctx.runId, items, 'waiting', { resolutions: run?.resolutions || {} })
      onHumanWaiting?.({ runId: ctx.runId, nodeId: n.id, nodePath, prompt, ...policy })
      return humanWaiters.get(key).promise
    }
    let resolveWaiter, rejectWaiter
    const promise = new Promise((resolve, reject) => { resolveWaiter = resolve; rejectWaiter = reject })
    const waiter = { promise, resolve: resolveWaiter, reject: rejectWaiter, cleanup: () => {} }
    humanWaiters.set(key, waiter)
    if (ctx.signal) {
      // 等待审批期间取消：移除等待项并以 ECANCELLED 拒绝，不把取消误当批准/拒绝决定。
      const onAbort = () => {
        if (humanWaiters.get(key) !== waiter) return
        humanWaiters.delete(key)
        const current = readRun(ctx.runId)
        if (current && current.status === 'waiting') {
          const rest = waitingItems(current).filter((entry) => (entry.nodePath || entry.nodeId) !== nodePath)
          writeWaiting(ctx.runId, rest, rest.length ? 'waiting' : 'running', {})
        }
        rejectWaiter(cancelledError())
      }
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      waiter.cleanup = () => ctx.signal.removeEventListener('abort', onAbort)
      if (ctx.signal.aborted) onAbort()
    }
    writeWaiting(ctx.runId, items, 'waiting', { resolutions: run?.resolutions || {} })
    onHumanWaiting?.({ runId: ctx.runId, nodeId: n.id, nodePath, prompt, ...policy })
    return promise
  }
  const resolveHuman = (runId, nodeId, value, nodePath) => {
    safeId(runId, '运行')
    const run = readRun(runId)
    const items = waitingItems(run)
    let path = nodePath
    if (!path && run?.waiting?.nodeId === nodeId) path = run.waiting.nodePath
    if (!path) {
      const matches = [...humanWaiters.keys()].filter((key) => key.startsWith(runId + '/') && (key === runId + '/' + nodeId || key.endsWith('/' + nodeId)))
      if (matches.length === 1) path = matches[0].slice(runId.length + 1)
    }
    const keyPath = path || nodeId
    const key = humanKey(runId, keyPath)
    const waiter = humanWaiters.get(key)
    const remaining = items.filter((entry) => (entry.nodePath || entry.nodeId) !== keyPath)
    if (waiter) {
      humanWaiters.delete(key)
      waiter.cleanup?.()
      writeWaiting(runId, remaining, remaining.length ? 'waiting' : 'running', { resolutions: { ...(run?.resolutions || {}), [keyPath]: value } })
      waiter.resolve(value)
      return true
    }
    if (items.some((entry) => entry.nodeId === nodeId && (!path || (entry.nodePath || entry.nodeId) === path))) {
      writeWaiting(runId, remaining, 'ready', { resolutions: { ...(run?.resolutions || {}), [keyPath]: value } })
      return true
    }
    return false
  }
  // 可恢复状态（产品策略）：取消/完成/拒绝为终态，不允许隐式重放；主动重跑必须使用新的运行 ID。
  // running 仅在进程内仍活动（activeRuns）时可被同一运行的恢复请求并入；无活动执行的 running 不可恢复。
  const RESUMABLE_FLOW_STATUSES = new Set(['waiting', 'ready', 'interrupted', 'failed'])
  const activeRuns = new Map()
  const resumeGateError = (prior) => {
    if (!prior) return null
    const status = prior.status || ''
    if (status === 'rejected') return flowError('EHUMANREJECTED', '该运行已被拒绝，不能恢复')
    if (status === 'cancelled') return flowError('ENOTRESUMABLE', '该运行已取消，请重新运行（使用新的运行 ID）')
    if (status === 'completed') return flowError('ENOTRESUMABLE', '运行已完成，无需恢复')
    if (status === 'running' && !activeRuns.has(prior.runId)) return flowError('ENOTRESUMABLE', '运行正在执行或状态未知，无法恢复')
    if (!RESUMABLE_FLOW_STATUSES.has(status) && status !== 'running') return flowError('ENOTRESUMABLE', '该运行当前状态不可恢复：' + status)
    return null
  }
  async function executeRun(wf, params, { runId, environmentId, cwd, owner, sessionId, workflowId, signal, resumeValues, model: defaultModel } = {}) {
    const rid = safeId(runId || ('fr-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)), '运行')
    const prior = readRun(rid)
    if (prior && !resumeValues) throw Object.assign(Error('运行 ID 已存在，请使用新的运行 ID 重新运行（仅等待/中断/失败的运行可恢复）'), { code: 'EEXIST' })
    if (resumeValues && prior) {
      const gateError = resumeGateError(prior)
      if (gateError) throw gateError
    }
    wf = wf || prior?.workflow || null
    if (!wf) throw Object.assign(Error('工作流不存在'), { code: 'ENOENT' })
    if (!isFlowWorkflow(wf)) throw Object.assign(Error('旧版工作流请从工作流目录运行；Flow 画布支持查看、编辑与保存'), { code: 'EINVAL' })
    const provider = await environments.getProvider(environmentId || prior?.environmentId || 'local')
    const effectiveModel = defaultModel || prior?.model || null
    const effectiveParams = params ?? prior?.params ?? {}
    const effectiveCwd = cwd || prior?.cwd || provider.info.home
    const effectiveOwner = owner ?? prior?.owner ?? prior?.sessionId ?? null
    const effectiveSessionId = sessionId ?? prior?.sessionId ?? prior?.owner ?? null
    const effectiveWorkflowId = workflowId ?? prior?.workflowId ?? wf?.id ?? null
    const effectiveEnvironmentId = environmentId || prior?.environmentId || 'local'
    writeRun(rid, {
      workflow: wf, workflowId: effectiveWorkflowId, params: effectiveParams, environmentId: effectiveEnvironmentId, cwd: effectiveCwd,
      owner: effectiveOwner, sessionId: effectiveSessionId, model: effectiveModel, status: 'running', waiting: null, waitingAll: [],
      ...(resumeValues ? { resumedAt: Date.now() } : {}),
      error: null, cancelledAt: null, rejectedAt: null, rejectedNode: null,
    })
    fs.mkdirSync(runDir(rid), { recursive: true })
    const persist = (key, out) => {
      try { writeJson(path.join(runDir(rid), 'state.json'), { ...readState(rid), [key]: out }) } catch {}
    }
    const ctx = {
      runId: rid, cwd: effectiveCwd, environmentId: effectiveEnvironmentId,
      provider, signal, defaultModel: effectiveModel, modelDefaults: modelDefaults(), resolveCredential,
      putArtifact: (params, context) => putArtifact(home, params, context),
      runCode: async (options, context = {}) => {
        let lease = null
        try {
          const opts = { ...options }
          if (runtimeManager && opts.envKey) {
            lease = await runtimeManager.acquire({ environmentId: effectiveEnvironmentId, envKey: opts.envKey, cacheKey: opts.cacheKey })
            opts.interpreter = opts.interpreter || lease.interpreter
            opts.runtimeLease = lease
          }
          return await runCode(provider, opts, { ...context, owner: rid, cwd: effectiveCwd, signal })
        } finally {
          if (lease) await runtimeManager.release(lease.cacheKey).catch(() => {})
        }
      },
      capability, media: {
        generateImage: (p, c) => mediaAction('image', p, { ...c, runId: rid }),
        submitVideo: async (p, c) => {
          let task = await mediaAction('video', p, { ...c, runId: rid, owner: effectiveOwner })
          if (task.status === 'unknown') throw Object.assign(Error('视频任务状态未知，请先对账'), { code: 'MEDIA_TASK_UNKNOWN' })
          while (!tasks.TERMINAL_TASK_STATUSES.includes(task.status)) {
            if (signal?.aborted) throw cancelledError()
            await new Promise((resolve) => setTimeout(resolve, 250))
            task = tasks.getTask(home, task.id)
            if (!task) throw Object.assign(Error('视频任务记录丢失'), { code: 'ENOENT' })
            if (task.status === 'unknown') throw Object.assign(Error('视频任务状态未知，请先对账'), { code: 'MEDIA_TASK_UNKNOWN' })
          }
          if (task.status !== 'completed') throw Object.assign(Error('视频任务未成功完成：' + task.status), { code: 'MEDIA_TASK_FAILED' })
          return task
        },
        synthesizeSpeech: (p, c) => mediaAction('tts', p, { ...c, runId: rid }),
        transcribeAudio: (p, c) => mediaAction('asr', p, { ...c, runId: rid }),
      },
      callModel: async (p, inputs, c) => {
        const model = resolveModelChoice({ override: p.model, purpose: p.purpose || 'flow', defaults: c.modelDefaults, fallback: c.defaultModel })
        if (!model) throw Object.assign(Error('模型节点未选择模型，且用途默认与 chat 默认均未配置'), { code: 'EINVAL' })
        if (typeof backend?.completeModel !== 'function') throw Error('模型服务尚未就绪')
        const prompt = p.prompt
        if (typeof prompt !== 'string' || !prompt.trim()) throw Object.assign(Error('模型节点提示词不能为空'), { code: 'EINVAL' })
        const result = await backend.completeModel(model, {
          prompt, systemPrompt: p.systemPrompt, maxTokens: p.maxTokens, temperature: p.temperature,
          topP: p.topP, reasoning: p.reasoning, signal: c.signal,
        })
        if (p.format === 'json' || p.responseFormat === 'json') {
          try { return { ...result, json: JSON.parse(result.text) } } catch { throw Object.assign(Error('模型未返回有效 JSON'), { code: 'EINVAL' }) }
        }
        return result
      },
      humanInput: waitHuman,
      persist, resumeValues, loadFlow,
      budget: { maxIterations: FLOW_LIMITS.maxIterations, maxExecutions: FLOW_LIMITS.maxExecutions },
    }
    try {
      const result = await runFlow(wf, effectiveParams, ctx)
      if (isCancelledError(null, signal)) throw cancelledError()
      writeJson(path.join(runDir(rid), 'result.json'), result.outputs ?? null)
      writeRun(rid, { status: 'completed', waiting: null, waitingAll: [], result: result.outputs ?? null, logs: result.state.logs })
      return { runId: rid, ...result }
    } catch (error) {
      const cancelled = isCancelledError(error, signal)
      const rejected = !cancelled && isRejectedError(error)
      if (cancelled) {
        // 取消：写 cancelled 终态（保留已完成节点状态供恢复跳过），不报 failed。
        writeRun(rid, { status: 'cancelled', waiting: null, waitingAll: [], cancelledAt: Date.now(), error: null })
        throw cancelledError()
      }
      if (rejected) {
        // 人工拒绝：写 rejected 终态，记录拒绝节点；该运行不可恢复。
        writeRun(rid, {
          status: 'rejected', waiting: null, waitingAll: [], rejectedAt: Date.now(),
          rejectedNode: error.nodeId ? { nodeId: error.nodeId, nodePath: error.nodePath || null } : null,
          error: error.message,
        })
        throw error
      }
      console.error('Flow 运行失败:', error.stack || error.message)
      writeRun(rid, { status: 'failed', waiting: null, waitingAll: [], error: error.message })
      throw error
    }
  }
  async function run(wf, params, opts = {}) {
    const rid = safeId(opts.runId || ('fr-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)), '运行')
    if (activeRuns.has(rid)) return activeRuns.get(rid)
    const execution = executeRun(wf, params, { ...opts, runId: rid })
    activeRuns.set(rid, execution)
    try { return await execution } finally {
      if (activeRuns.get(rid) === execution) activeRuns.delete(rid)
    }
  }
  const resume = (wf, params, opts = {}) => {
    const prior = readRun(opts.runId)
    const gateError = resumeGateError(prior)
    if (gateError) return Promise.reject(gateError)
    return run(prior?.workflow || wf, params ?? prior?.params, {
      ...opts,
      sessionId: opts.sessionId ?? prior?.sessionId ?? prior?.owner ?? null,
      workflowId: opts.workflowId ?? prior?.workflowId ?? prior?.workflow?.id ?? null,
      owner: opts.owner ?? prior?.owner ?? prior?.sessionId ?? null,
      model: opts.model ?? prior?.model ?? null,
      cwd: opts.cwd ?? prior?.cwd ?? null,
      environmentId: opts.environmentId ?? prior?.environmentId ?? null,
      resumeValues: new Map(Object.entries(readState(opts.runId))),
    })
  }
  // 派生：从来源工作流原子创建一个独立副本（新 ID、version 1、独立版本链、不触碰来源）。
  // 来源字段统一为 sourceWorkflowId；来源不存在报错。副本记录 sourceWorkflowId 供追溯。
  function deriveFlow(sourceWorkflowId, name) {
    const sourceId = safeId(sourceWorkflowId, '工作流')
    const source = store.get(sourceId)
    if (!source) throw flowError('ENOENT', '来源工作流不存在：' + sourceId)
    const copy = structuredClone(source)
    delete copy.id
    delete copy.version
    delete copy.updatedAt
    delete copy.restoredFrom
    let id
    do { id = 'wf-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6) } while (store.get(id))
    const given = typeof name === 'string' ? name.trim() : ''
    const next = {
      ...copy,
      id,
      name: given ? given.slice(0, 100) : String(source.name || sourceId).slice(0, 92) + ' 副本',
      version: 1,
      sourceWorkflowId: sourceId,
      ...(isFlowWorkflow(copy) ? { schema: FLOW_WORKFLOW_SCHEMA } : {}),
    }
    return saveFlow(next)
  }
  const taskContext = (ctx = {}, task = {}) => mediaContext({
    ...ctx, owner: task.owner ?? ctx.owner, runId: task.runId ?? ctx.runId,
    nodeId: task.nodeId ?? ctx.nodeId, environmentId: task.environmentId ?? ctx.environmentId,
  })
  const taskAdapter = {
    query: (task, ctx = {}) => media.queryVideoRemote(home, task, taskContext(ctx, task)),
    cancel: (task, ctx = {}) => media.cancelVideoTask(home, task, taskContext(ctx, task)),
  }
  const taskScheduler = tasks.createTaskScheduler({ home, adapter: taskAdapter, onChange: onTaskChange })
  const requireTask = (id) => {
    const task = tasks.getTask(home, id)
    if (!task) throw Object.assign(Error('任务不存在'), { code: 'ENOENT' })
    return task
  }
  const queryVideoTask = (task, p, c = {}) => {
    const preset = p.preset ? presets.get(p.preset) : null
    return media.queryVideo(home, p.config || task.config || preset || {}, task, taskContext(c, task))
  }
  const service = {
    capability, resources, tasks, media: {
      generateImage: (p, c = {}) => mediaAction('image', p, c),
      submitVideo: (p, c = {}) => mediaAction('video', p, c),
      synthesizeSpeech: (p, c = {}) => mediaAction('tts', p, c),
      transcribeAudio: (p, c = {}) => mediaAction('asr', p, c),
      queryVideo: (p, c = {}) => queryVideoTask(requireTask(p.id), p, c),
      testPreset: (p, c = {}) => media.testMediaPreset(home, p.id, p, mediaContext(c)),
    }, presets,
    getTask: (id) => tasks.getTask(home, id),
    pollTask: (p, c = {}) => {
      const task = requireTask(p.id)
      return task.kind === 'video' ? queryVideoTask(task, p, c) : task
    },
    cancelTask: (p, c = {}) => {
      const task = requireTask(p.id)
      return tasks.cancelTask(home, p.id, { adapter: task.kind === 'video' ? taskAdapter : null, force: true })
    },
    reconcileTask: (p, c = {}) => {
      const task = requireTask(p.id)
      return task.kind === 'video' ? queryVideoTask(task, p, c) : tasks.reconcileTask(home, p.id, null, { force: true })
    },
    taskScheduler,
    startTasks: () => taskScheduler.start(),
    stopTasks: () => taskScheduler.stop(),
    validate, saveFlow, loadFlow, deriveFlow,
    archiveFlow, restoreFlow, deleteFlow, listArchivedFlows,
    listFlows: () => store.search(''),
    listVersions: (id) => store.versions(safeId(id, '工作流')),
    getVersion: (id, version) => store.getVersion(safeId(id, '工作流'), version),
    restoreVersion: (id, version) => store.restoreVersion(safeId(id, '工作流'), version),
    listRuns: () => fs.readdirSync(runRoot).map((id) => readRun(id)).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt),
    getRun: (rid) => { const run = readRun(rid); return run ? { ...run, state: readState(rid) } : null },
    run, resume, resolveHuman, isActive: (rid) => activeRuns.has(rid),
    debugNode: async (wf, nodeId, params, opts) => {
      const node = (wf.nodes || []).find((n) => n.id === nodeId)
      if (!node) throw Error('节点不存在')
      const single = { nodes: [node], edges: [] }
      return run(single, params, opts)
    },
    readState,
  }
  taskScheduler.start()
  return service
}
