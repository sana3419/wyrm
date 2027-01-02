import { getCurrentSystemMessage } from '@wyrm/ai'
import { estimateProjectedContextTokens } from '../compaction/compaction.js'
import { getSupportedThinkingLevels } from '@wyrm/ai/compat'
import fs from 'node:fs'
import path from 'node:path'
import { branchPlan, readPlan, persistPlan, applyPlanUpdate, normalizePlanInput, PlanConflictError, save, load, check } from '@wyrm/agent-core/runtime'
export { risk } from '@wyrm/agent-core/runtime'
import { businessFactories } from '../business/registry.mjs'
import { createEnvironmentOperations, environmentContextText } from '../env/env-operations.mjs'
import { getEnvironment, LOCAL_ENV_ID } from '../env/environments.mjs'

import { discoverProviderModels, providerAddress, providerKey, providerExtras, testProviderConnection, mergeModelCapabilities, resolveModelCapabilities, loadModelsDev, CAP_FIELDS } from './provider-catalog.mjs'
import { createWyrmManageTool, sanitizeResult } from './management.mjs'
import { createHostTools } from './host-tools.mjs'
import * as sdk from '@wyrm/coding-agent'
export const {
  SessionManager,
  SettingsManager,
  createReadTool,
  createEditTool,
  createWriteTool,
  createBashTool,
  executeChildTask,
} = sdk
export const extract = (r) =>
  r?.content
    ?.filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n') || ''

// A workbench turn can span several model messages, tools and compactions.
// Save the pre-turn leaf, never a count of visible bubbles.
export function turnCheckpoint(s, manager) {
  if (!manager && s.file && fs.existsSync(s.file)) manager = SessionManager.open(s.file, path.dirname(s.file))
  const leaf = manager?.getLeafId() ?? null
  return leaf ? { leaf } : { leaf: null, plan: structuredClone(s.plan), revision: s.planRevision || 0 }
}

function locateTurn(s, target) {
  const checkpoint = target.checkpoint
  if (checkpoint?.leaf === null) return { plan: checkpoint.plan || [], revision: checkpoint.revision || 0 }
  if (!s.file && !checkpoint) return { plan: [], revision: 0 }
  check(s.file && fs.existsSync(s.file), '找不到原会话的模型记录，无法安全回退')
  const manager = SessionManager.open(s.file, path.dirname(s.file))
  const entries = manager.getBranch()
  let leaf = checkpoint?.leaf
  if (!checkpoint) {
    // Older sessions have no entry IDs. Match only within this turn's time
    // window so repeated prompts never pick a later copy of the same text.
    const next = s.messages.slice(s.messages.indexOf(target) + 1).find((m) => m.role === 'user')
    const start = entries.findIndex((entry) => Date.parse(entry.timestamp) >= target.time)
    const prior = start < 0 ? entries : entries.slice(0, start)
    const within = entries.slice(prior.length).filter((entry) => !next || Date.parse(entry.timestamp) < next.time)
    const prompts = within.filter((entry) => entry.type === 'message' && entry.message.role === 'user')
    const text = (msg) => typeof msg.content === 'string' ? msg.content : extract(msg)
    const hasReply = within.some((entry) => entry.type === 'message' && entry.message.role === 'assistant')
    check((!prompts.length && !hasReply) || (prompts.length === 1 && text(prompts[0].message).trim() === target.text.trim()),
      '旧记录无法准确定位这一轮，请选择其他消息')
    check(!next || next.time > target.time, '旧记录缺少可靠的时间信息')
    leaf = prior.at(-1)?.id
    if (!leaf) return { plan: [], revision: 0 }
  }
  check(entries.some((entry) => entry.id === leaf), '该轮的会话记录已变更，无法安全回退')
  manager.branch(leaf)
  return { manager, ...readPlan(manager) }
}

export function prepareConversationRewind(s, target) {
  const point = locateTurn(s, target)
  if (!point.manager && s.file && fs.existsSync(s.file)) {
    point.manager = SessionManager.open(s.file, path.dirname(s.file))
    point.manager.resetLeaf()
  }
  return point
}

export function branchBefore(s, target) {
  const { manager, ...point } = locateTurn(s, target)
  if (!manager) return point
  const file = manager.createBranchedSession(manager.getLeafId())
  // createBranchedSession has switched this private manager to the new path.
  return { file: fs.existsSync(file) ? file : undefined, ...readPlan(manager) }
}

export function branchSession(file) {
  if (!file || !fs.existsSync(file)) return
  const manager = SessionManager.open(file, path.dirname(file))
  const leaf = manager.getLeafId()
  if (!leaf) return
  const copy = manager.createBranchedSession(leaf)
  // A live fork can land between a tool call and its result. Close the
  // outstanding calls only on the copy, leaving the source stream untouched.
  const pending = new Map()
  for (const entry of manager.getBranch()) {
    if (entry.type !== 'message') continue
    const m = entry.message
    if (m.role === 'assistant') {
      pending.clear()
      for (const block of m.content) if (block.type === 'toolCall') pending.set(block.id, block.name)
    } else if (m.role === 'toolResult') pending.delete(m.toolCallId)
  }
  for (const [toolCallId, toolName] of pending)
    manager.appendMessage({ role: 'toolResult', toolCallId, toolName, isError: false, timestamp: Date.now(),
      content: [{ type: 'text', text: '此处已派生当前分支。原会话中的调用未在本分支执行，不要重复派生。' }] })
  return copy && fs.existsSync(copy) ? copy : undefined
}
export async function engine(home, workflows, registry) {
  const authPath = path.join(home, 'auth.json'),
    modelsPath = path.join(home, 'models.json')
  let runtime, models
  async function refresh() {
    const next = await sdk.ModelRuntime.create({ authPath, modelsPath })
    const available = await next.getAvailable()
    const ids = new Map()
    const display = (m) => m.name || m.id
    for (const m of available) ids.set(display(m), (ids.get(display(m)) || 0) + 1)
    models = available.map((m) => ({
      key: m.provider + '/' + m.id,
      label: ids.get(display(m)) > 1 ? display(m) + ' · ' + m.provider : display(m),
      description: display(m) !== m.id ? m.id : '',
      efforts: getSupportedThinkingLevels(m),
      contextWindow: m.contextWindow,
      input: m.input || ['text'],
    }))
    runtime = next
  }
  await refresh()
  // Keep the first provider ID for old conversations. Each new endpoint/model pair
  // owns a stable ID and credentials, even if two servers expose the same model.
  let pending = Promise.resolve()
  function serialize(change) {
    const result = pending.then(change)
    pending = result.catch(() => {})
    return result
  }
  function configure(input) {
    return serialize(() => saveModel(input))
  }
  async function saveModel({ url, key, model }) {
    const address = new URL(url)
    check(
      /^https?:$/.test(address.protocol) &&
        !address.username &&
        !address.password &&
        typeof model === 'string' &&
        model.trim() &&
        typeof key === 'string' &&
        key.trim() &&
        !/^[!$]/.test(key.trim()),
      '请填写兼容接口地址、模型 ID 和密钥',
    )
    const baseUrl = address.href.replace(/\/+$/, '')
    const id = model.trim()
    const previous = load(modelsPath, null)
    const config = structuredClone(previous ?? {})
    const providers = (config.providers ??= {})
    let slot = Object.keys(providers).find((name) => {
      const p = providers[name]
      return (
        /^wyrm(?:-\d+)?$/.test(name) &&
        p.api === 'openai-completions' &&
        p.baseUrl?.replace(/\/+$/, '') === baseUrl &&
        p.models?.some((m) => m.id === id)
      )
    })
    if (!slot) {
      slot = 'wyrm'
      for (let i = 2; Object.hasOwn(providers, slot); i++) slot = 'wyrm-' + i
      providers[slot] = { baseUrl, api: 'openai-completions', models: [{ id }] }
    }
    providers[slot].apiKey = key.trim()
    save(modelsPath, config)
    try {
      await refresh()
      check(runtime.getModel(slot, id), '模型配置无法加载')
    } catch (error) {
      save(modelsPath, previous ?? { providers: {} })
      await refresh()
      throw error
    }
    return slot + '/' + id
  }
  function providerList() {
    const cfg = load(modelsPath, { providers: {} })
    return Object.entries(cfg.providers || {}).map(([id, p]) => ({
      id,
      name: p.name || id,
      baseUrl: p.baseUrl || '',
      api: p.api || 'openai-completions',
      hasKey: !!p.apiKey,
      headerNames: Object.keys(p.headers || {}),
      models: (p.models || []).map((m) => ({
        id: m.id,
        name: m.name || m.id,
        reasoning: m.reasoning,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        input: m.input,
        thinkingLevelMap: m.thinkingLevelMap,
        capabilitySources: m.capabilitySources || null,
        manualFields: Array.isArray(m.manualFields) ? m.manualFields : [],
        upstreamModel: m.upstreamModel || null,
        provider: m.provider || null,
        hasSamplingParams: !!m.samplingParams && Object.keys(m.samplingParams).length > 0,
      })),
    }))
  }
  function readProviderConfig() {
    if (!fs.existsSync(modelsPath)) return { providers: {} }
    const config = load(modelsPath, null)
    check(config && typeof config === 'object' && !Array.isArray(config), '模型配置文件无法读取，已保留原文件')
    config.providers ??= {}
    check(typeof config.providers === 'object' && !Array.isArray(config.providers), '供应商配置格式无效')
    return config
  }
  async function commitProviders(previous, cfg, providerId) {
    save(modelsPath, cfg)
    try {
      await refresh()
      if (providerId) {
        const chat = cfg.providers[providerId].models.filter((m) => !m.type || m.type === 'chat')
        check(chat.every((m) => runtime.getModel(providerId, m.id)), '模型配置无法加载，请检查协议与模型 ID')
      }
    } catch (error) {
      save(modelsPath, previous)
      await refresh()
      throw error
    }
  }
  async function saveProvider(input) {
    const id = String(input.id || '').trim()
    check(/^[a-zA-Z0-9_-]{1,64}$/.test(id) && !Object.hasOwn(Object.prototype, id), '供应商 ID 仅支持字母、数字、横线和下划线')
    const previous = readProviderConfig()
    const cfg = structuredClone(previous)
    const old = Object.hasOwn(cfg.providers, id) ? cfg.providers[id] : null
    check(!input.create || !old, '供应商 ID 已存在，请使用其他 ID 或编辑原供应商')
    if (input.create === false) check(old, '供应商不存在，请重新打开设置')
    const api = input.api || old?.api || 'openai-completions'
    const baseUrl = providerAddress(input.baseUrl, api)
    const key = input.clearKey ? '' : providerKey(input.key, old, baseUrl)
    const extras = providerExtras(input, old)
    const requested = input.models ?? old?.models ?? []
    check(Array.isArray(requested), '模型列表格式无效')
    const oldModels = new Map((old?.models || []).map((m) => [m.id, m]))
    const models = new Map()
    for (const m of requested) {
      check(typeof m?.id === 'string' && m.id.trim(), '模型 ID 不能为空')
      const modelId = m.id.trim()
      const {
        description, contextLength, maxOutputTokens, defaultThinking,
        showInPicker, toolCall, selected, samplingParams, ...fields
      } = m
      const entry = { ...oldModels.get(modelId), ...fields, id: modelId }
      // 用户手动清空的字段（manualFields 中值为 null 或未提供）：删除旧值与旧来源，回到自动识别。
      // （null 不能直接写入 models.json：模型 schema 只接受数字，会令整份配置校验失败。）
      const manual = Array.isArray(m.manualFields) ? m.manualFields : []
      for (const f of manual) if (fields[f] == null || fields[f] === '') delete entry[f]
      if (!manual.includes('contextWindow') && entry.contextWindow == null && contextLength != null) entry.contextWindow = contextLength
      if (!manual.includes('maxTokens') && entry.maxTokens == null && maxOutputTokens != null) entry.maxTokens = maxOutputTokens
      if (samplingParams != null) {
        let value = samplingParams
        if (typeof value === 'string') {
          try { value = JSON.parse(value) } catch { throw Error('模型采样参数必须是有效 JSON 对象') }
        }
        check(value && typeof value === 'object' && !Array.isArray(value), '模型采样参数必须是 JSON 对象')
        entry.samplingParams = value
      }
      for (const key of ['description', 'contextLength', 'maxOutputTokens', 'defaultThinking', 'showInPicker', 'toolCall', 'selected'])
        delete entry[key]
      if (old?.api && old.api !== api && entry.api === old.api) delete entry.api
      // 用户手动覆盖标记（UI 高级编辑传 manualFields）；其余字段自动解析。
      // 没有任何来源时不要写入空对象：旧配置（缺少 capabilitySources）才能保持 legacy 识别。
      const oldModel = oldModels.get(modelId)
      const mergedSources = { ...(oldModel?.capabilitySources || {}), ...(m.capabilitySources || {}) }
      for (const f of manual) {
        if (entry[f] != null) mergedSources[f] = 'user'
        else delete mergedSources[f]
      }
      // 旧配置模型（原无 capabilitySources）的既有字段：未被本次标为 gateway/user 的继续按 legacy 保护，
      // 避免「获取模型」只填部分字段后其余手写旧值被目录/库值覆盖。
      if (oldModel && (oldModel.capabilitySources == null || Object.keys(oldModel.capabilitySources).length === 0)) {
        for (const f of CAP_FIELDS)
          if (mergedSources[f] == null && entry[f] != null) mergedSources[f] = 'legacy'
      }
      if (Object.keys(mergedSources).length) entry.capabilitySources = mergedSources
      else delete entry.capabilitySources
      // 网关原始声明单独作为 gateway 层输入，首次保存不被目录/默认覆盖；
      // 手动覆盖/清空的字段沿用旧 declared 里的网关基线（刷新时会按网关当前声明裁剪），
      // 以便清空或恢复自动时能回到网关声明值。
      const oldDeclared = oldModels.get(modelId)?.declared || {}
      const declared = {}
      for (const f of CAP_FIELDS) {
        if (mergedSources[f] === 'gateway' && entry[f] != null) declared[f] = entry[f]
        else if (oldDeclared[f] != null) declared[f] = oldDeclared[f]
      }
      if (entry.provider) declared.provider = entry.provider
      if (entry.upstreamModel) declared.upstreamModel = entry.upstreamModel
      // declared 已含网关当前声明基线（刷新时裁剪），直接作为网关层输入。
      const mergedDeclared = declared
      const resolved = resolveModelCapabilities(entry, mergedDeclared).model
      // 已清空的手动字段不再保留手动标记（否则界面仍显示手动覆盖）。
      resolved.manualFields = manual.filter((f) => resolved.capabilitySources?.[f] === 'user')
      resolved.declared = mergedDeclared
      models.set(modelId, resolved)
    }
    cfg.providers[id] = {
      ...old, name: String(input.name || '').trim() || id, baseUrl, api,
      models: [...models.values()],
      ...(extras.headers ? { headers: extras.headers } : {}),
      ...(key ? { apiKey: key } : {}),
    }
    delete cfg.providers[id].enabled
    delete cfg.providers[id].options
    if (!key) delete cfg.providers[id].apiKey
    // ...old carries previous headers; drop them when extras decided not to keep
    // them (e.g. endpoint origin/protocol changed) so old auth never leaks.
    if (!extras.headers) delete cfg.providers[id].headers
    await commitProviders(previous, cfg, id)
    // 保存/改地址后清除该供应商的未返回计数，避免旧计数影响后续刷新。
    for (const k of [...missingModelCounts.keys()]) if (k.startsWith(id + '/')) missingModelCounts.delete(k)
    return providerList().find((p) => p.id === id)
  }
  // Re-discover upstream capabilities for an existing provider and update its
  // 网关当前声明的能力字段：只保留网关实际提供的键，刷新时据此裁剪过期的旧 declared。
  // 连续两次刷新都未返回的模型视为已从网关移除：清理网关来源字段与 declared 基线。
  const missingModelCounts = new Map()
  function clearMissingGatewayModel(m) {
    const cleaned = { ...m }
    for (const f of CAP_FIELDS) {
      if (cleaned.capabilitySources?.[f] === 'gateway') {
        delete cleaned[f]
        if (cleaned.capabilitySources) {
          cleaned.capabilitySources = { ...cleaned.capabilitySources }
          delete cleaned.capabilitySources[f]
        }
      }
    }
    if (cleaned.capabilitySources && Object.keys(cleaned.capabilitySources).length === 0) delete cleaned.capabilitySources
    delete cleaned.declared
    return cleaned
  }
  function gatewayDeclared(gw) {
    const decl = {}
    for (const f of CAP_FIELDS) if (gw?.[f] != null) decl[f] = gw[f]
    // 与 resolveModelCapabilities 的 supports1m 合成规则保持一致，否则恢复自动会丢掉 1M 上下文。
    if (gw?.contextWindow == null && gw?.supports1m) decl.contextWindow = 1000000
    if (gw?.provider) decl.provider = gw.provider
    if (gw?.upstreamModel) decl.upstreamModel = gw.upstreamModel
    return decl
  }
  // 单供应商刷新与后台全量刷新共用的模型对账逻辑：缺失计数、能力解析、declared 更新。
  // 两条路径只保留自己的通知格式与提交/回滚策略。
  function reconcileProviderModels(providerId, models, byId, dev, onMappingChanged) {
    return (models || []).map((m) => {
      if (!byId.has(m.id)) {
        const key = providerId + '/' + m.id
        const n = (missingModelCounts.get(key) || 0) + 1
        missingModelCounts.set(key, n)
        return n < 2 ? m : clearMissingGatewayModel(m)
      }
      missingModelCounts.delete(providerId + '/' + m.id)
      const gw = byId.get(m.id)
      const r = resolveModelCapabilities(m, gw, { modelsDev: dev })
      if (r.mappingChanged) onMappingChanged?.(m, r.model)
      r.model.declared = gatewayDeclared(gw)
      return r.model
    })
  }
  // saved models (upstream over library, user overrides preserved). User-initiated.
  async function refreshCapabilities(id) {
    const previous = readProviderConfig()
    check(Object.hasOwn(previous.providers, id), '供应商不存在')
    const cfg = structuredClone(previous)
    const p = cfg.providers[id]
    const discovered = await discoverProviderModels({ id, baseUrl: p.baseUrl, api: p.api, key: '' }, p)
    const byId = new Map(discovered.map((d) => [d.id, d]))
    const dev = await loadModelsDev(home).catch(() => null)
    const mappingChanged = []
    p.models = reconcileProviderModels(id, p.models, byId, dev, (m, resolved) => {
      mappingChanged.push({ id: m.id, from: m.upstreamModel, to: resolved.upstreamModel })
    })
    try {
      await commitProviders(previous, cfg, id)
    } catch (error) {
      for (const k of [...missingModelCounts.keys()]) if (k.startsWith(id + '/')) missingModelCounts.delete(k)
      throw error
    }
    const view = providerList().find((x) => x.id === id)
    return { ...view, mappingChanged }
  }
  // 启动/定期后台刷新：重新识别映射与能力，自动来源可更新、用户覆盖保留。
  async function refreshAllCapabilities() {
    const dev = await loadModelsDev(home).catch(() => null)
    const previous = readProviderConfig()
    const cfg = structuredClone(previous)
    const notices = []
    const countsBefore = new Map(missingModelCounts)
    for (const [pid, p] of Object.entries(cfg.providers || {})) {
      try {
        const discovered = await discoverProviderModels({ id: pid, baseUrl: p.baseUrl, api: p.api, key: '' }, p)
        const byId = new Map(discovered.map((d) => [d.id, d]))
        p.models = reconcileProviderModels(pid, p.models, byId, dev, (m, resolved) => {
          notices.push({ provider: pid, id: m.id, from: m.upstreamModel, to: resolved.upstreamModel })
        })
      } catch {}
    }
    try {
      await commitProviders(previous, cfg, null)
    } catch (error) {
      // 提交失败：恢复未返回模型计数，避免回滚后计数被提前累计。
      missingModelCounts.clear()
      for (const [k, v] of countsBefore) missingModelCounts.set(k, v)
      throw error
    }
    return notices
  }
  async function restoreModelAuto(providerId, modelId, fields) {
    const previous = readProviderConfig()
    check(Object.hasOwn(previous.providers, providerId), '供应商不存在')
    const cfg = structuredClone(previous)
    const mm = (cfg.providers[providerId].models || []).find((x) => x.id === modelId)
    check(mm, '模型不存在')
    const dev = await loadModelsDev(home).catch(() => null)
    const resetFields = fields || 'all'
    const r = resolveModelCapabilities(mm, mm.declared || {}, { modelsDev: dev, resetFields })
    // 先移除 resolve 结果里已不存在的键（reset 后无自动来源的字段要真正清掉），再合并。
    for (const k of Object.keys(mm)) if (!Object.hasOwn(r.model, k)) delete mm[k]
    Object.assign(mm, r.model)
    // 恢复自动后同步移除对应字段的手动覆盖标记（否则下次保存供应商会把它们重新标回 user）。
    if (Array.isArray(mm.manualFields)) {
      const resetSet = resetFields === 'all' ? null : new Set(Array.isArray(resetFields) ? resetFields : [resetFields])
      mm.manualFields = resetSet ? mm.manualFields.filter((f) => !resetSet.has(f)) : []
      if (!mm.manualFields.length) delete mm.manualFields
    }
    await commitProviders(previous, cfg, providerId)
    return providerList().find((x) => x.id === providerId)
  }
  async function deleteProvider(id) {
    const previous = readProviderConfig()
    check(Object.hasOwn(previous.providers, id), '供应商不存在')
    const cfg = structuredClone(previous)
    delete cfg.providers[id]
    await commitProviders(previous, cfg)
    // 删除后清理该供应商的未返回模型计数，避免同 ID 重建时沿用旧计数。
    for (const k of [...missingModelCounts.keys()]) if (k.startsWith(id + '/')) missingModelCounts.delete(k)
    return { ok: true }
  }
  async function providerModels(input) {
    const { providers } = readProviderConfig()
    const saved = input.id && Object.hasOwn(providers, input.id) ? providers[input.id] : null
    if (input.id) check(saved, '供应商不存在，请重新打开设置')
    return discoverProviderModels(input, saved)
  }
  async function testProvider(input) {
    const { providers } = readProviderConfig()
    const saved = input.id && Object.hasOwn(providers, input.id) ? providers[input.id] : null
    if (input.id) check(saved, '供应商不存在，请重新打开设置')
    return testProviderConnection(input, saved)
  }
  // The selection belongs to one workbench session. Do not mutate global SDK
  // settings, and derive a fresh token threshold if the selected model changes.
  function applyContextPolicy(s, model, manager) {
    if (model?.contextWindow > 0 && s.compactPercent != null) {
      const threshold = Math.floor(model.contextWindow * s.compactPercent / 100)
      const defaults = manager.getCompactionSettings(model)
      const overrides = {
        reserveTokens: model.contextWindow - threshold,
        keepRecentTokens: Math.min(defaults.keepRecentTokens, Math.floor(threshold / 2)),
      }
      manager.applyOverrides({ compaction: {
        enabled: true, modelOverrides: { [s.model]: overrides },
      } })
    }
    return manager.getCompactionSettings(model)
  }
  async function contextUsage(s, activeManager) {
    const model = models.find((m) => m.key === s.model)
    const contextWindow = model?.contextWindow || 0
    const result = {
      contextWindow, model: s.model, tokens: null, messages: s.messages.length,
      percent: null, compactPercent: s.compactPercent ?? null, threshold: null,
      usageTokens: null, trailingTokens: null, sections: null, hasSummary: false,
    }
    if (!contextWindow) return result
    const definition = runtime.getModel(s.model.split('/')[0], s.model.slice(s.model.indexOf('/') + 1))
    if (!definition) return result
    // A statistics request only needs the global compaction configuration.
    // Do not acquire the file-backed settings lock or load project settings.
    const settings = SettingsManager.inMemory({ compaction: load(path.join(home, 'settings.json'), {})?.compaction }, { projectTrusted: false })
    const policy = applyContextPolicy(s, definition, settings)
    if (policy.enabled) result.threshold = Math.max(0, contextWindow - policy.reserveTokens)
    // Avoid opening an AgentSession here. Even opening a file-backed manager
    // can rewrite old sessions during migration. Replay a private copy instead.
    let manager = activeManager
    if (!manager && s.file) {
      let jsonl
      try { jsonl = await fs.promises.readFile(s.file, 'utf8') }
      catch (e) { if (e.code !== 'ENOENT') throw e }
      if (jsonl) manager = SessionManager.inMemory(s.cwd, {}, sdk.parseSessionEntries(jsonl))
    }
    if (!manager) return result
    const projection = manager.buildSessionProjection()
    const branch = manager.getBranch()
    const estimate = estimateProjectedContextTokens(projection, branch)
    if (!projection.messages.length) return result
    const system = getCurrentSystemMessage(projection.messages)
    // 仅暴露 system prompt 分段名称与字符长度（不含正文），供上下文解释固定项使用。
    const sectionInfo = system
      ? { names: Object.keys(system.sections || {}), chars: Object.fromEntries(Object.entries(system.sections || {}).map(([k, v]) => [k, typeof v === 'string' ? v.length : 0])) }
      : null
    const groups = { tools: [], mcp: [], skills: [] }
    const weights = new Map()
    const add = (key, n) => { if (n > 0) weights.set(key, (weights.get(key) || 0) + n) }
    for (const m of projection.messages) {
      if (m.role === 'system') continue
      const key = m.role === 'toolResult' || m.role === 'bashExecution' ? 'results'
        : m.role === 'compactionSummary' || m.role === 'branchSummary' ? 'summaries' : 'messages'
      add(key, sdk.estimateTokens(m))
    }
    if (system) {
      const { toolsAdded, sections = {}, ...prompt } = system
      const { skills, project_context, ...other } = sections
      if (skills) {
        add('skills', Math.ceil(skills.length / 4))
        groups.skills = [...skills.matchAll(/<skill>\s*<name>([^<]+)<\/name>/g)].map((m) => m[1])
      }
      if (project_context) add('project', Math.ceil(project_context.length / 4))
      add('prompt', sdk.estimateTokens({ ...prompt, sections: other }))
      for (const tool of toolsAdded || []) {
        const category = tool.name.startsWith('mcp__') ? 'mcp' : 'tools'
        groups[category].push(tool.name)
        add(category, Math.ceil(JSON.stringify(tool).length / 4))
      }
    }
    // Only the overall usage may be provider reported. Allocate the total by
    // relative local estimates and never return prompt, schema or message text.
    const totalWeight = [...weights.values()].reduce((a, b) => a + b, 0)
    const tokens = estimate.tokens
    let weight = 0, assigned = 0
    const parts = []
    for (const [key, n] of weights) {
      weight += n
      const cumulative = Math.round(tokens * weight / totalWeight)
      if (cumulative > assigned) parts.push({ key, tokens: cumulative - assigned })
      assigned = cumulative
    }
    const latestCompaction = sdk.getLatestCompactionEntry(branch)
    return { ...result, tokens, percent: 100 * tokens / contextWindow, parts, groups,
      measured: estimate.lastUsageIndex !== null,
      usageTokens: estimate.lastUsageIndex !== null ? estimate.usageTokens : null,
      trailingTokens: estimate.lastUsageIndex !== null ? estimate.trailingTokens : null,
      sections: sectionInfo,
      hasSummary: !!latestCompaction,
      afterCompaction: estimate.lastUsageIndex === null && !!latestCompaction }
  }
  async function open(s, { changed, ask, config, scheduler, onEvent, hooks, turnMessage, mailbox, createBranch, environments, management, listBranches, waitBranch, stopBranch, agentPresets, resolvePresetSnapshot, systemPrompt, projectFiles }, readonly = false) {
    const cwd = s.cwd
    // 'web' keeps the session read-only but adds the open web research contract.
    const web = readonly === 'web'
    const ro = !!readonly
    const mailTools = mailbox ? ['list_peers', 'send_message', 'read_messages'] : []
    const readTools = ['read', 'grep', 'find', 'ls', 'search_workflows', ...mailTools]
    const model = runtime.getModel(s.model.split('/')[0], s.model.split('/').slice(1).join('/'))
    check(model, '请选择已配置的模型')
    // 多运行环境：远端会话的工具全部经 Environment Provider；连接失败抛错，绝不静默回退本机。
    const envId = s.environmentId || LOCAL_ENV_ID
    let toolsOptions, environmentContext
    if (envId !== LOCAL_ENV_ID) {
      check(environments, '运行环境管理器不可用')
      const provider = await environments.getProvider(envId)
      const envRecord = getEnvironment(home, envId)
      toolsOptions = createEnvironmentOperations(provider, { owner: s.id })
      environmentContext = environmentContextText(provider, envRecord?.name || envId)
    }
    const settingsManager = SettingsManager.create(cwd, home, { projectTrusted: false })
    // Children (read-only or writable) are disposable: keep their transcripts in
    // memory so months of subagent runs do not accumulate orphan session files.
    const sessionManager =
      s.file && fs.existsSync(s.file)
        ? SessionManager.open(s.file, path.dirname(s.file))
        : ro || s.parentAgent
          ? SessionManager.inMemory(cwd)
          : SessionManager.create(cwd, path.join(home, 'sessions'))
    if (turnMessage) turnMessage.checkpoint = turnCheckpoint(s, sessionManager)
    s.file = sessionManager.getSessionFile()
    let planState = readPlan(sessionManager)
    // Only import offline state when the branch has no plan entry at all; an
    // existing empty plan is an intentional user action, not missing state.
    if (!planState.found && s.plan.length) {
      persistPlan(sessionManager, s.plan)
      planState = readPlan(sessionManager)
    }
    s.plan = planState.plan
    s.planRevision = planState.revision
    const extensionFactories = web
      ? await businessFactories(registry, false)
      : ro
        ? []
        : await businessFactories(registry)
    // 项目规则注入：仅通过受控 agentsFilesOverride 提供（保持 projectTrusted:false / noContextFiles:true / noExtensions:true）。
    // 规则只作为项目指令上下文进入 system prompt 的 project_context 段，不改变工具、权限或系统提示来源。
    const projectContextFiles = Array.isArray(projectFiles)
      ? projectFiles.filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string').map(({ path: file, content }) => ({ path: file, content }))
      : null
    const agentsFilesOverride = projectContextFiles ? () => ({ agentsFiles: projectContextFiles }) : undefined
    const loader = new sdk.DefaultResourceLoader({
      cwd,
      agentDir: home,
      settingsManager,
      extensionFactories,
      noExtensions: true,
      noContextFiles: true,
      ...(agentsFilesOverride ? { agentsFilesOverride } : {}),
    })
    await loader.reload()
    // Apply additions to restored tool lists too, including sessions created before messaging.
    const collaboration = [...mailTools, ...(!ro && !s.parent && !s.parentAgent && createBranch ? ['create_branch', 'list_branches', 'wait_branch', 'stop_branch'] : [])]
    // 管理工具与 Host 工具：仅非只读的主会话/分支（子 Agent 不可自提管理权限）。
    // wyrm_manage 复用与 UI 相同的 action() 入口，敏感动作在工具内部经 ask() 审批
    // （permissions.mjs 对其恒 risk=false，避免 full 模式跳过内部分级审批）；
    // host_* 每次调用独立审批，即使工作区权限是 full。
    const managementTools = !ro && !s.parentAgent && management && ask
      ? [
          createWyrmManageTool({
            service: management,
            sessionId: s.id,
            ask,
            environmentId: envId,
            environmentName: getEnvironment(home, envId)?.name || '本机',
          }),
          ...createHostTools({
            ask,
            environmentId: envId,
            environmentName: getEnvironment(home, envId)?.name || '本机',
            sanitize: sanitizeResult,
          }),
        ]
      : []
    const { session } = await sdk.createAgentSession({
      business: web ? registry : ro ? false : registry,
      readOnly: ro,
      runtimeOptions: {
        workflows,
        provider: envId !== LOCAL_ENV_ID ? await environments.getProvider(envId) : undefined,
        environmentId: envId,
        policy: config,
        ask,
        scheduler,
        mailbox,
        createBranch: ro || s.parent || s.parentAgent ? undefined : createBranch,
        listBranches, waitBranch, stopBranch,
        hooks,
        sessionId: s.id,
        parentAgent: s.parentAgent,
        agentPresets,
        resolvePresetSnapshot,
      },
      cwd,
      agentDir: home,
      modelRuntime: runtime,
      model,
      systemPrompt,
      thinkingLevel: config.thinkingLevel,
      outputStyle: config.outputStyle,
      sessionManager,
      settingsManager,
      resourceLoader: loader,
      ...(agentsFilesOverride ? { noContextFiles: true, agentsFilesOverride } : {}),
      toolsOptions,
      environmentContext,
      ...(managementTools.length ? { customTools: managementTools } : {}),
      ...(ro ? { tools: web ? ['ext_web_search', 'ext_web_fetch', 'search_workflows', ...mailTools] : readTools }
        : { tools: [...collaboration, ...managementTools.map((tool) => tool.name)].map(name => '+' + name) }),
    })
    try {
      session.runtime.events.subscribe((event) => {
        if (event.type === 'plan_updated') {
          s.plan = event.payload.plan
          s.planRevision = event.payload.revision
          changed('plan_updated', s.id, { plan: s.plan, revision: s.planRevision })
        } else if (event.type === 'plan_approval_updated') {
          s.planApproval = event.payload
          changed('plan_approval_updated', s.id, event.payload)
        } else if (event.type === 'workflow_created') changed(event.type, s.id)
        onEvent?.(event)
      })
      if (extensionFactories.length) await session.bindExtensions({})
      if (session.model?.id !== model.id || session.model?.provider !== model.provider)
        await session.setModel(model)
      if (config.thinkingLevel && session.thinkingLevel !== config.thinkingLevel)
        session.setThinkingLevel(config.thinkingLevel)
      // Resource loading reloads settings from disk. Apply the in-memory
      // override last, after model selection, before prompt or compact.
      applyContextPolicy(s, model, settingsManager)
      return session
    } catch (e) {
      session.dispose()
      throw e
    }
  }
  async function completeModel(key, request = {}) {
    const separator = typeof key === 'string' ? key.indexOf('/') : -1
    check(separator > 0 && separator < key.length - 1, '请选择有效的模型')
    const current = runtime
    const model = current?.getModel(key.slice(0, separator), key.slice(separator + 1))
    check(model, '模型不存在或不可用：' + key)
    check(typeof request.prompt === 'string' && request.prompt.trim(), '提示词不能为空')
    const requested = Number(request.maxTokens)
    const maxTokens = Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY)
      : Math.min(4096, model.maxTokens > 0 ? model.maxTokens : 4096)
    const response = await current.completeSimple(model, {
      ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: request.prompt }], timestamp: Date.now() }],
    }, {
      maxTokens,
      ...(request.temperature != null && request.temperature !== '' && Number.isFinite(Number(request.temperature)) ? { temperature: Number(request.temperature) } : {}),
      ...(request.topP != null && request.topP !== '' && Number.isFinite(Number(request.topP)) ? { topP: Number(request.topP) } : {}),
      ...(request.reasoning ? { reasoning: request.reasoning } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
      cacheRetention: 'none',
    })
    if (response.stopReason === 'error' || response.stopReason === 'aborted') {
      throw Error(response.errorMessage || (response.stopReason === 'aborted' ? '模型调用已取消' : '模型调用失败'))
    }
    if (response.content.some((block) => block.type === 'toolCall')) throw Error('Flow 模型节点不支持工具调用')
    return {
      text: extract(response).trim(),
      model: key,
      stopReason: response.stopReason,
      usage: response.usage || null,
    }
  }
  return {
    open,
    completeModel,
    contextUsage,
    configure,
    saveProvider: (input) => serialize(() => saveProvider(input)),
    deleteProvider: (id) => serialize(() => deleteProvider(id)),
    refreshCapabilities: (id) => serialize(() => refreshCapabilities(id)),
    refreshAllCapabilities: () => serialize(() => refreshAllCapabilities()),
    restoreModelAuto: (pid, mid, fields) => serialize(() => restoreModelAuto(pid, mid, fields)),
    providerModels,
    testProvider,
    get models() {
      return models
    },
    get providers() {
      return providerList()
    },
  }
}

export function localPlan(s, steps, activeManager, expectedRevision) {
  const manager =
    activeManager ||
    (s.file && fs.existsSync(s.file) ? SessionManager.open(s.file, path.dirname(s.file)) : null)
  const children = (s.children || []).filter((c) => c.status === 'in_progress')
  if (manager) {
    const result = applyPlanUpdate(manager, steps, { children, expectedRevision })
    s.plan = result.plan
    s.planRevision = result.revision
  } else {
    const revision = s.planRevision || 0
    if (expectedRevision != null && expectedRevision !== revision) throw new PlanConflictError(revision)
    s.plan = normalizePlanInput(s.plan || [], steps, children)
    s.planRevision = revision + 1
  }
  return { plan: s.plan, revision: s.planRevision }
}
