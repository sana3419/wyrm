// 多类型媒体适配器。正式模式只使用显式配置与凭据引用；模拟产物仅用于显式开发开关或 config.mode === 'mock'。
import fs from 'node:fs'
import path from 'node:path'
import { putResource } from './resources.mjs'
import { submitTask, updateTask, getTask, pollTask } from './tasks.mjs'

export const MEDIA_KINDS = Object.freeze(['image', 'video', 'tts', 'asr'])
const CONTROL_KEYS = new Set([
  'kind', 'provider', 'protocol', 'baseUrl', 'model', 'credentialRef', 'paramSchema', 'defaults', 'paths',
  'timeoutMs', 'costLimit', 'mode', 'path', 'submitPath', 'queryPath', 'cancelPath', 'idempotent', 'preset', 'config',
  'action', 'environmentId', 'runId', 'owner', 'nodeId',
])
const SECRET_KEYS = new Set(['key', 'apikey', 'token', 'secret', 'password', 'authorization', 'headers'])
const MOCK_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')

function mockWav(seconds = 1) {
  const rate = 8000, n = rate * seconds
  const data = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), i * 2)
  const hdr = Buffer.alloc(44)
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + data.length, 4); hdr.write('WAVE', 8)
  hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22)
  hdr.writeUInt32LE(rate, 24); hdr.writeUInt32LE(rate * 2, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34)
  hdr.write('data', 36); hdr.writeUInt32LE(data.length, 40)
  return Buffer.concat([hdr, data])
}

function isObject(value) { return value && typeof value === 'object' && !Array.isArray(value) }
function fail(code, message) { throw Object.assign(Error(message), { code }) }
function notConfigured(message) { fail('MEDIA_NOT_CONFIGURED', message || '媒体服务尚未配置，请在设置 → 媒体预设中配置地址、模型与凭据引用') }
function cleanString(value) { return typeof value === 'string' ? value.trim() : '' }
function safePresetId(value) {
  const id = cleanString(value)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || id.includes('..')) fail('EINVAL', '媒体预设 ID 无效')
  return id
}
function assertNoSecretFields(value, label = '媒体预设') {
  if (!isObject(value)) return
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.has(key.toLowerCase()) && item != null && item !== '') fail('EINVAL', label + '只能保存 credentialRef，不能保存明文凭据')
    if (isObject(item)) assertNoSecretFields(item, label)
  }
}
function numberOr(value, fallback) {
  if (value == null || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) fail('EINVAL', '媒体预设数值字段无效')
  return n
}

export function normalizeMediaPreset(input) {
  if (!isObject(input)) fail('EINVAL', '媒体预设必须是对象')
  assertNoSecretFields(input)
  const legacy = isObject(input.config) ? input.config : {}
  const source = { ...legacy, ...input }
  const kind = cleanString(source.kind)
  if (!MEDIA_KINDS.includes(kind)) fail('EINVAL', '媒体预设 kind 必须是 image/video/tts/asr')
  const timeoutMs = numberOr(source.timeoutMs, 30000)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) fail('EINVAL', 'timeoutMs 必须在 1 到 600000 之间')
  const costLimit = source.costLimit == null || source.costLimit === '' ? null : numberOr(source.costLimit, null)
  if (costLimit != null && costLimit < 0) fail('EINVAL', 'costLimit 不能为负数')
  if (source.paramSchema != null && !isObject(source.paramSchema)) fail('EINVAL', 'paramSchema 必须是对象')
  if (source.defaults != null && !isObject(source.defaults)) fail('EINVAL', 'defaults 必须是对象')
  if (source.paths != null && !isObject(source.paths)) fail('EINVAL', 'paths 必须是对象')
  const paths = isObject(source.paths) ? Object.fromEntries(Object.entries(source.paths).map(([k, v]) => [k, cleanString(v)]).filter(([, v]) => v)) : {}
  for (const [name, value] of Object.entries(paths)) if (!value.startsWith('/') || value.startsWith('//')) fail('EINVAL', '媒体路径必须是站内绝对路径：' + name)
  const protocol = cleanString(source.protocol) || 'openai'
  if (!['openai', 'openai-compatible', 'http-json'].includes(protocol)) fail('EINVAL', '不支持的媒体协议：' + protocol)
  const baseUrl = cleanString(source.baseUrl)
  if (baseUrl) {
    try {
      const url = new URL(baseUrl)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('EINVAL', 'baseUrl 必须是无内嵌凭据的 HTTP(S) 地址')
    } catch (error) { if (error.code === 'EINVAL') throw error; fail('EINVAL', 'baseUrl 无效') }
  }
  const preset = {
    id: safePresetId(source.id), kind,
    provider: cleanString(source.provider),
    protocol,
    baseUrl,
    model: cleanString(source.model),
    credentialRef: cleanString(source.credentialRef),
    paramSchema: isObject(source.paramSchema) ? source.paramSchema : {},
    defaults: isObject(source.defaults) ? source.defaults : {},
    paths,
    timeoutMs,
    costLimit,
  }
  if (source.mode === 'mock') preset.mode = 'mock'
  return preset
}

export function presetStore(home) {
  const file = path.join(home, 'service-presets.json')
  const read = () => {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!Array.isArray(value)) return []
      return value.map((item) => { try { return normalizeMediaPreset(item) } catch { return null } }).filter(Boolean)
    } catch { return [] }
  }
  const write = (list) => {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 })
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
  }
  return {
    list: read,
    get: (id) => read().find((item) => item.id === id) || null,
    save(input) {
      const preset = normalizeMediaPreset(input)
      write([...read().filter((item) => item.id !== preset.id), preset])
      return preset
    },
    remove(id) {
      const before = read(), next = before.filter((item) => item.id !== id)
      if (next.length !== before.length) write(next)
      return next.length !== before.length
    },
  }
}

async function resolveCredential(home, ref, ctx = {}) {
  const resolver = ctx.resolveCredential || ctx.resolveSecret
  if (typeof resolver === 'function') {
    try {
      const value = await resolver(ref)
      return cleanString(value)
    } catch { return '' }
  }
  if (ref.startsWith('env:')) return cleanString(process.env[ref.slice(4)])
  if (ref.startsWith('provider:')) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(home, 'models.json'), 'utf8'))
      const provider = cfg.providers?.[ref.slice(9)]
      const key = cleanString(provider?.apiKey) || cleanString(provider?.key)
      if (key) return key
      const auth = cleanString(provider?.headers?.authorization) || cleanString(provider?.headers?.Authorization)
      return auth.replace(/^Bearer\s+/i, '').trim()
    } catch { return '' }
  }
  if (ref.startsWith('auth:')) {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))
      const item = cfg[ref.slice(5)]
      return cleanString(item?.key) || cleanString(item?.apiKey) || cleanString(item?.access) || (typeof item === 'string' ? item.trim() : '')
    } catch { return '' }
  }
  return ''
}

function resolveConfig(home, kind, cfg, params, ctx) {
  if (!MEDIA_KINDS.includes(kind)) fail('EINVAL', '不支持的媒体类型：' + kind)
  const inline = isObject(cfg) ? cfg : {}
  assertNoSecretFields(inline, '媒体配置')
  assertNoSecretFields(params, '媒体参数')
  let preset = null
  if (params.preset != null && params.preset !== '') {
    preset = presetStore(home).get(safePresetId(params.preset))
    if (!preset) notConfigured('指定的媒体预设不存在：' + params.preset)
  }
  const defaultChoice = cleanString(ctx.modelDefaults?.[kind])
  if (!preset && defaultChoice.startsWith('preset:')) {
    preset = presetStore(home).get(safePresetId(defaultChoice.slice(7)))
    if (!preset) notConfigured('默认媒体预设不存在：' + defaultChoice.slice(7))
  }
  if (preset && preset.kind !== kind) notConfigured('媒体预设类型与当前用途不匹配')
  const direct = {}
  for (const key of CONTROL_KEYS) if (key !== 'preset' && key !== 'config' && Object.hasOwn(params, key)) direct[key] = params[key]
  const config = { ...(preset || {}), ...inline, ...direct, kind }
  config.protocol ||= 'openai'
  config.provider = cleanString(config.provider)
  config.baseUrl = cleanString(config.baseUrl)
  config.model = cleanString(config.model) || (defaultChoice && !defaultChoice.startsWith('preset:') ? defaultChoice : '')
  config.credentialRef = cleanString(config.credentialRef)
  config.timeoutMs = numberOr(config.timeoutMs, 30000)
  config.costLimit = config.costLimit == null || config.costLimit === '' ? null : numberOr(config.costLimit, null)
  config.defaults = isObject(config.defaults) ? config.defaults : {}
  config.paths = isObject(config.paths) ? config.paths : {}
  config.paramSchema = isObject(config.paramSchema) ? config.paramSchema : {}
  const mock = config.mode === 'mock' || process.env.WYRM_MEDIA_MOCK === '1' || process.env.WYRM_DEV_MEDIA_MOCK === '1'
  if (!mock) {
    if (!config.baseUrl) notConfigured('媒体服务缺少 baseUrl')
    try {
      const url = new URL(config.baseUrl)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) notConfigured('媒体 baseUrl 无效')
    } catch { notConfigured('媒体 baseUrl 无效') }
    if (!config.model) notConfigured('媒体服务缺少 model，且用途默认模型未设置')
    if (!config.credentialRef) notConfigured('媒体服务缺少 credentialRef')
  }
  return { config, mock }
}

function schemaDefaults(schema) {
  const out = {}
  for (const [key, definition] of Object.entries(schema?.properties || {})) if (isObject(definition) && definition.default !== undefined) out[key] = definition.default
  return out
}
function typeMatches(value, type) {
  if (Array.isArray(type)) return type.some((item) => typeMatches(value, item))
  if (type === 'null') return value === null
  if (type === 'object') return isObject(value)
  if (type === 'array') return Array.isArray(value)
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  return typeof value === type
}
function validateValue(key, value, schema) {
  if (!isObject(schema)) return
  if (schema.type && !typeMatches(value, schema.type)) fail('EINVAL', '媒体参数类型无效：' + key)
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) fail('EINVAL', '媒体参数不在允许范围：' + key)
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum) fail('EINVAL', '媒体参数小于下限：' + key)
    if (schema.maximum != null && value > schema.maximum) fail('EINVAL', '媒体参数超过上限：' + key)
  }
  if (typeof value === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) fail('EINVAL', '媒体参数过短：' + key)
    if (schema.maxLength != null && value.length > schema.maxLength) fail('EINVAL', '媒体参数过长：' + key)
    if (schema.pattern) { try { if (!(new RegExp(schema.pattern)).test(value)) fail('EINVAL', '媒体参数格式无效：' + key) } catch {} }
  }
  if (Array.isArray(value) && schema.items) for (const item of value) validateValue(key, item, schema.items)
  if (isObject(value) && schema.properties) {
    for (const required of schema.required || []) if (!Object.hasOwn(value, required)) fail('EINVAL', '媒体参数缺少字段：' + key + '.' + required)
    for (const [child, definition] of Object.entries(schema.properties)) if (Object.hasOwn(value, child)) validateValue(key + '.' + child, value[child], definition)
  }
}
function prepareValues(kind, config, params) {
  const values = { ...config.defaults, ...schemaDefaults(config.paramSchema) }
  for (const [key, value] of Object.entries(params)) if (!CONTROL_KEYS.has(key) && value !== undefined) values[key] = value
  for (const required of config.paramSchema.required || []) if (!Object.hasOwn(values, required)) fail('EINVAL', '媒体参数缺少字段：' + required)
  for (const [key, definition] of Object.entries(config.paramSchema.properties || {})) if (Object.hasOwn(values, key)) validateValue(key, values[key], definition)
  if (kind === 'image') {
    if (!cleanString(values.prompt)) fail('EINVAL', '图片生成 prompt 不能为空')
    values.n = values.n ?? 1
    if (!Number.isInteger(values.n) || values.n < 1 || values.n > 4) fail('EINVAL', '图片数量 n 必须是 1 到 4 的整数')
    values.size = cleanString(values.size) || '1024x1024'
  } else if (kind === 'video') {
    if (!cleanString(values.prompt)) fail('EINVAL', '视频生成 prompt 不能为空')
    values.duration = values.duration ?? 4
    if (!Number.isFinite(Number(values.duration)) || Number(values.duration) <= 0) fail('EINVAL', '视频时长必须大于 0')
  } else if (kind === 'tts') {
    if (!cleanString(values.text)) fail('EINVAL', '语音合成 text 不能为空')
    values.speed = values.speed ?? 1
    if (!Number.isFinite(Number(values.speed)) || Number(values.speed) <= 0) fail('EINVAL', '语速必须大于 0')
    values.format = cleanString(values.format) || 'wav'
  } else if (kind === 'asr' && !cleanString(values.audio)) fail('EINVAL', '语音识别 audio 不能为空')
  if (config.timeoutMs < 1 || config.timeoutMs > 600000) fail('EINVAL', 'timeoutMs 必须在 1 到 600000 之间')
  if (config.costLimit != null) {
    const estimated = Number(values.cost ?? values.estimatedCost)
    if (Number.isFinite(estimated) && estimated > config.costLimit) fail('MEDIA_COST_LIMIT', '预计费用超过媒体预设 costLimit')
  }
  return values
}

function requestSignal(ctx, timeoutMs) {
  const signals = []
  if (ctx?.signal) signals.push(ctx.signal)
  if (typeof AbortSignal.timeout === 'function') signals.push(AbortSignal.timeout(timeoutMs))
  return signals.length > 1 && typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : signals[0]
}
function endpoint(baseUrl, pathname) {
  if (!pathname.startsWith('/') || pathname.startsWith('//')) fail('EINVAL', '媒体请求路径必须是站内绝对路径')
  return baseUrl.replace(/\/+$/, '') + pathname
}
async function requestMedia(config, pathname, { method = 'POST', body, key, signal, idempotencyKey: requestKey }) {
  const headers = { 'content-type': 'application/json', ...(config.headers || {}) }
  if (key) headers.authorization = 'Bearer ' + key
  if (requestKey) headers['Idempotency-Key'] = requestKey
  const response = await fetch(endpoint(config.baseUrl, pathname), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal, redirect: 'error' })
  if (!response.ok) fail('MEDIA_HTTP_' + response.status, '媒体服务 HTTP ' + response.status)
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('json')) {
    try { return { json: await response.json() } } catch { fail('MEDIA_BAD_RESPONSE', '媒体服务返回了无效 JSON') }
  }
  return { buffer: Buffer.from(await response.arrayBuffer()) }
}
async function download(url, signal) {
  let parsed
  try { parsed = new URL(url) } catch { fail('MEDIA_BAD_RESPONSE', '媒体服务返回了无效产物地址') }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) fail('MEDIA_BAD_RESPONSE', '媒体服务返回了不安全的产物地址')
  const response = await fetch(parsed, { signal, redirect: 'error' })
  if (!response.ok) fail('MEDIA_HTTP_' + response.status, '媒体产物下载 HTTP ' + response.status)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length > 100 * 1024 * 1024) fail('MEDIA_TOO_LARGE', '媒体产物超过 100MB 限制')
  return buffer
}
async function prepareMedia(home, kind, cfg, params, ctx) {
  const { config, mock } = resolveConfig(home, kind, cfg, params, ctx)
  const values = prepareValues(kind, config, params)
  let key = ''
  if (!mock) {
    key = await resolveCredential(home, config.credentialRef, ctx)
    if (!key) notConfigured('媒体凭据引用无法解析，请检查 provider/env/auth 引用')
  }
  return { config, values, mock, key, signal: requestSignal(ctx, config.timeoutMs) }
}
function resource(home, data, name, mimeType, ctx) {
  return putResource(home, { data, name, mimeType, kind: 'artifact', runId: ctx.runId, sourceNode: ctx.nodeId, environmentId: ctx.environmentId })
}

export async function generateImage(home, cfg, params, ctx = {}) {
  const { config, values, mock, key, signal } = await prepareMedia(home, 'image', cfg, params, ctx)
  if (mock) {
    const images = []
    for (let i = 0; i < values.n; i++) images.push(resource(home, MOCK_PNG, `image-${i}.png`, 'image/png', ctx))
    return { images, mock: true }
  }
  const { prompt, reference, mask, size, n, seed, ...extra } = values
  const body = { model: config.model, ...extra, prompt, n, size, ...(seed != null ? { seed } : {}), ...(reference ? { image: reference } : {}), ...(mask ? { mask } : {}) }
  const { json } = await requestMedia(config, config.paths?.generate || config.path || '/v1/images/generations', { body, key, signal })
  const items = Array.isArray(json?.data) ? json.data : Array.isArray(json?.images) ? json.images : []
  if (!items.length) fail('MEDIA_BAD_RESPONSE', '媒体服务未返回图片')
  const images = []
  for (const [index, item] of items.entries()) {
    const data = item?.b64_json ? Buffer.from(item.b64_json, 'base64') : item?.url ? await download(item.url, signal) : null
    if (!data) fail('MEDIA_BAD_RESPONSE', '图片响应缺少 b64_json 或 url')
    images.push(resource(home, data, `image-${index}.${item?.format || 'png'}`, item?.mimeType || 'image/' + (item?.format || 'png'), ctx))
  }
  return { images, mock: false }
}

export async function synthesizeSpeech(home, cfg, params, ctx = {}) {
  const { config, values, mock, key, signal } = await prepareMedia(home, 'tts', cfg, params, ctx)
  if (mock) return { audio: resource(home, mockWav(1), 'speech.wav', 'audio/wav', ctx), mock: true }
  const { text, voice, language, speed, format, ...extra } = values
  const result = await requestMedia(config, config.paths?.synthesize || config.path || '/v1/audio/speech', { body: { model: config.model, ...extra, input: text, voice: voice || 'default', language: language || 'zh', speed, response_format: format }, key, signal })
  let data = result.buffer
  if (result.json) {
    const audio = typeof result.json.audio === 'string' ? result.json.audio : result.json.audio?.data
    data = audio ? Buffer.from(audio, 'base64') : result.json.url ? await download(result.json.url, signal) : null
  }
  if (!data) fail('MEDIA_BAD_RESPONSE', '语音服务未返回音频')
  const mimeType = { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', flac: 'audio/flac', pcm: 'audio/pcm' }[format] || 'audio/' + format
  return { audio: resource(home, data, 'speech.' + format, mimeType, ctx), mock: false }
}

export async function transcribeAudio(home, cfg, params, ctx = {}) {
  const { config, values, mock, key, signal } = await prepareMedia(home, 'asr', cfg, params, ctx)
  if (mock) return { text: '模拟转录文本', segments: values.timestamps ? [{ start: 0, end: 1, text: '模拟转录文本' }] : [], mock: true }
  const { audio, language, timestamps, ...extra } = values
  const { json } = await requestMedia(config, config.paths?.transcribe || config.path || '/v1/audio/transcriptions', { body: { model: config.model, ...extra, audio, language: language || 'zh', timestamps: timestamps === true }, key, signal })
  return { text: cleanString(json?.text), segments: Array.isArray(json?.segments) ? json.segments : [], mock: false }
}

function persistedConfig(config) {
  return {
    provider: config.provider || '', protocol: config.protocol, baseUrl: config.baseUrl,
    model: config.model, credentialRef: config.credentialRef, paths: config.paths,
    timeoutMs: config.timeoutMs, costLimit: config.costLimit,
    idempotent: config.idempotent !== false, ...(config.mode ? { mode: config.mode } : {}),
  }
}
function providerIdentity(config) {
  return {
    id: config.provider || 'video', protocol: config.protocol, baseUrl: config.baseUrl,
    model: config.model, credentialRef: config.credentialRef,
    submitPath: config.paths?.submit || config.submitPath || '/v1/video/generations',
    queryPath: config.paths?.query || config.queryPath || '/v1/video/generations/',
    cancelPath: config.paths?.cancel || config.cancelPath || '',
  }
}
function definiteSubmissionFailure(error) {
  const match = /^MEDIA_HTTP_(\d+)$/.exec(error.code || '')
  return !!match && Number(match[1]) >= 400 && Number(match[1]) < 500 && ![408, 409, 425, 429].includes(Number(match[1]))
}

export async function submitVideo(home, cfg, params, ctx = {}) {
  const { config, values, mock, key, signal } = await prepareMedia(home, 'video', cfg, params, ctx)
  const task = submitTask(home, {
    kind: 'video', provider: providerIdentity(config), model: config.model, params: values,
    idempotent: config.idempotent !== false, cost: values.cost ?? values.estimatedCost ?? null,
    environmentId: ctx.environmentId, owner: ctx.owner, runId: ctx.runId, nodeId: ctx.nodeId,
    presetId: params.preset || null, config: persistedConfig(config),
  })
  // 同键并发/串行复用必须早于任何远端 POST；unknown 也不自动重提。
  if (task.reused || task.status !== 'submitting') return task
  if (mock) {
    const video = resource(home, Buffer.from('MOCKVIDEO'), 'video.mp4', 'video/mp4', ctx)
    return updateTask(home, task.id, { status: 'completed', result: { video }, remoteId: 'mock-' + task.id, cost: 0, costFinal: true })
  }
  try {
    const { prompt, firstFrame, lastFrame, duration, ratio, resolution, cost, estimatedCost, ...extra } = values
    const { json } = await requestMedia(config, config.paths?.submit || config.submitPath || '/v1/video/generations', {
      body: { model: config.model, ...extra, prompt, first_frame: firstFrame, last_frame: lastFrame, duration, ratio, resolution },
      key, signal, idempotencyKey: config.idempotent !== false ? task.key : undefined,
    })
    const remoteId = cleanString(json?.id) || cleanString(json?.task_id)
    if (!remoteId) fail('MEDIA_BAD_RESPONSE', '视频服务未返回任务 ID')
    const latest = getTask(home, task.id)
    if (['completed', 'failed', 'cancelled', 'cancelled_local'].includes(latest.status)) return updateTask(home, task.id, { remoteId, submittedAt: Date.now() })
    return updateTask(home, task.id, { remoteId, status: latest.status === 'cancel_requested' ? 'cancel_requested' : 'running', submittedAt: Date.now(), error: null }, { expectedStatus: latest.status })
  } catch (error) {
    const status = definiteSubmissionFailure(error) ? 'failed' : 'unknown'
    const saved = updateTask(home, task.id, { status, error: error.code || 'MEDIA_SUBMIT_FAILED', submissionErrorAt: Date.now() }, { expectedStatus: 'submitting' })
    error.task = saved
    throw error
  }
}

async function queryVideoOnce(home, config, task, key, ctx) {
  if (!task.remoteId) return { status: 'unknown', error: '视频任务缺少远端任务 ID，禁止自动重提' }
  const signal = requestSignal(ctx, config.timeoutMs)
  const queryPath = config.paths?.query || config.queryPath || '/v1/video/generations/'
  const { json } = await requestMedia(config, queryPath.replace(/\/+$/, '') + '/' + encodeURIComponent(task.remoteId), { method: 'GET', key, signal })
  const remote = cleanString(json?.status).toLowerCase()
  const status = ['succeeded', 'completed', 'success'].includes(remote) ? 'completed'
    : ['failed', 'error'].includes(remote) ? 'failed'
      : ['cancelled', 'canceled'].includes(remote) ? 'cancelled'
        : ['queued', 'pending', 'submitted', 'accepted'].includes(remote) ? 'submitted'
          : ['running', 'processing', 'in_progress'].includes(remote) ? 'running' : 'unknown'
  let result = task.result
  const videoUrl = json?.video_url || json?.url || json?.video?.url
  // 已完成产物只下载一次；重启/重复轮询直接复用资源引用。
  if (status === 'completed' && videoUrl && !result?.video) {
    result = { video: resource(home, await download(videoUrl, signal), 'video.mp4', 'video/mp4', { ...ctx, runId: task.runId, nodeId: task.nodeId, environmentId: task.environmentId }) }
  }
  const patch = { status, result, error: status === 'unknown' ? '远端返回未知任务状态' : null }
  if (Object.hasOwn(json || {}, 'cost')) {
    const cost = json.cost
    patch.cost = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null
    patch.costFinal = patch.cost !== null && ['completed', 'failed', 'cancelled'].includes(status)
  } else if (['completed', 'failed', 'cancelled'].includes(status)) {
    patch.cost = null
    patch.costFinal = false
  }
  return patch
}

export async function queryVideoRemote(home, task, ctx = {}) {
  if (!task) fail('ENOENT', '任务不存在')
  const { config, mock } = resolveConfig(home, 'video', task.config || {}, task.presetId && !task.config?.baseUrl ? { preset: task.presetId } : {}, ctx)
  if (mock || ['completed', 'failed', 'cancelled', 'cancelled_local'].includes(task.status)) return { status: task.status, result: task.result }
  const key = await resolveCredential(home, config.credentialRef, ctx)
  if (!key) notConfigured('媒体凭据引用无法解析，请检查 provider/env/auth 引用')
  return queryVideoOnce(home, config, task, key, { ...ctx, runId: task.runId, nodeId: task.nodeId, environmentId: task.environmentId })
}

export async function queryVideo(home, cfg, task, ctx = {}) {
  if (!task) fail('ENOENT', '任务不存在')
  const { config, mock } = resolveConfig(home, 'video', cfg, task.presetId && !cfg?.baseUrl ? { preset: task.presetId } : {}, ctx)
  if (mock || ['completed', 'failed', 'cancelled', 'cancelled_local'].includes(task.status)) return getTask(home, task.id) || task
  const key = await resolveCredential(home, config.credentialRef, ctx)
  if (!key) notConfigured('媒体凭据引用无法解析，请检查 provider/env/auth 引用')
  return pollTask(home, task.id, {
    query: (current) => queryVideoOnce(home, config, current, key, { ...ctx, runId: current.runId, nodeId: current.nodeId, environmentId: current.environmentId }),
  }, { force: true })
}

export async function pollVideoTask(home, task, ctx = {}) {
  return queryVideo(home, task.config || {}, task, ctx)
}

export async function cancelVideoTask(home, task, ctx = {}) {
  if (!task) fail('ENOENT', '任务不存在')
  const { config, mock } = resolveConfig(home, 'video', task.config || {}, task.presetId && !task.config?.baseUrl ? { preset: task.presetId } : {}, ctx)
  if (mock || !task.remoteId) return false
  const key = await resolveCredential(home, config.credentialRef, ctx)
  if (!key) notConfigured('媒体凭据引用无法解析，请检查 provider/env/auth 引用')
  const queryPath = config.paths?.query || config.queryPath || '/v1/video/generations/'
  const cancelPath = config.paths?.cancel || config.cancelPath || (queryPath.replace(/\/+$/, '') + '/' + encodeURIComponent(task.remoteId) + '/cancel')
  const result = await requestMedia(config, cancelPath, { method: 'POST', body: {}, key, signal: requestSignal(ctx, config.timeoutMs) })
  const status = cleanString(result.json?.status).toLowerCase()
  return result.json?.cancelled === true || result.json?.canceled === true || ['cancelled', 'canceled'].includes(status)
}

export async function testMediaPreset(home, id, params = {}, ctx = {}) {
  const preset = presetStore(home).get(id)
  if (!preset) fail('ENOENT', '媒体预设不存在')
  const config = { ...preset, ...(isObject(params.config) ? params.config : {}) }
  const { id: presetId, config: inlineConfig, ...requestParams } = params
  if (preset.kind === 'image') return generateImage(home, config, { prompt: 'Wyrm media connection test', n: 1, ...requestParams }, ctx)
  if (preset.kind === 'tts') return synthesizeSpeech(home, config, { text: 'Wyrm media connection test', ...requestParams }, ctx)
  if (preset.kind === 'asr') return transcribeAudio(home, config, { audio: 'connection-test', ...requestParams }, ctx)
  return submitVideo(home, config, { prompt: 'Wyrm media connection test', duration: 1, ...requestParams }, ctx)
}

export function mediaConfigured(home, kind, cfg = {}, params = {}, ctx = {}) {
  try {
    const resolved = resolveConfig(home, kind, cfg, params, ctx)
    return !resolved.mock && !!resolved.config.baseUrl && !!resolved.config.model && !!resolved.config.credentialRef
  } catch { return false }
}
