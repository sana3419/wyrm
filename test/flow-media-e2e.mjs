import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(new URL('..', import.meta.url))
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const http = await import('node:http')
const assert = await import('node:assert/strict')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-media-e2e-'))
process.env.WYRM_HOME = home
process.env.WYRM_DEMO = '0'
delete process.env.WYRM_MEDIA_MOCK
delete process.env.WYRM_DEV_MEDIA_MOCK
process.env.WYRM_MEDIA_TEST_KEY = 'local-media-secret'

const media = await import(ROOT + 'packages/coding-agent/src/core/flow/media.mjs')
const tasks = await import(ROOT + 'packages/coding-agent/src/core/flow/tasks.mjs')
const resources = await import(ROOT + 'packages/coding-agent/src/core/flow/resources.mjs')
const { resolveModelChoice, createFlowService } = await import(ROOT + 'packages/coding-agent/src/core/workbench/flow-service.mjs')
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
const wav = Buffer.from('RIFF0000WAVEfmt 000000000100000080003e000000020010006461746100000000', 'binary')
const requests = []
let mockBase = ''
const mockServer = http.createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  let body = null
  try { body = raw ? JSON.parse(raw) : null } catch {}
  requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body })
  if (req.url === '/v1/images/generations') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: Array.from({ length: body?.n || 1 }, () => ({ b64_json: png.toString('base64') })) }))
  } else if (req.url === '/v1/audio/speech') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ audio: wav.toString('base64') }))
  } else if (req.url === '/v1/audio/transcriptions') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: '本地识别成功', segments: [{ start: 0, end: 1, text: '本地识别成功' }] }))
  } else if (req.url === '/v1/video/generations' && req.method === 'POST') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'remote-video-1' }))
  } else if (req.url === '/v1/video/generations/remote-video-1') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'succeeded', video_url: mockBase + '/video.mp4', cost: 0.01 }))
  } else if (req.url === '/video.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4' })
    res.end(Buffer.from('LOCALMP4'))
  } else {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not found' }))
  }
})
await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
mockBase = 'http://127.0.0.1:' + mockServer.address().port

const port = 4385
process.env.PORT = String(port)
const api = async (action, params = {}) => {
  const response = await fetch('http://127.0.0.1:' + port + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const json = await response.json()
  if (!response.ok) throw Object.assign(Error(json.payload?.error || json.error || action), { code: json.payload?.code })
  return json.payload
}
const rejectsCode = (promise, code) => assert.rejects(promise, (error) => error.code === code)
let pass = 0
const ok = (name, condition = true) => { assert.ok(condition, name); pass++; console.log('  ✓', name) }

try {
  console.log('— 专项 4 模型与媒体聚焦测试 —')
  ok('模型解析：节点覆盖优先', resolveModelChoice({ override: 'node/model', purpose: 'flow', defaults: { flow: 'flow/model', chat: 'chat/model' } }) === 'node/model')
  ok('模型解析：用途默认次之', resolveModelChoice({ purpose: 'flow', defaults: { flow: 'flow/model', chat: 'chat/model' } }) === 'flow/model')
  ok('模型解析：chat 默认兜底', resolveModelChoice({ purpose: 'title', defaults: { chat: 'chat/model' } }) === 'chat/model')

  const modelHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-model-default-'))
  const modelCalls = []
  const modelService = createFlowService({
    home: modelHome, registry: { tools: new Map(), nodes: new Map() },
    environments: { getProvider: async () => ({ info: { home: modelHome } }) },
    backend: { completeModel: async (model) => { modelCalls.push(model); return { text: 'ok' } } },
    store: { get: () => null, search: () => [], upsert: (value) => value, versions: () => [], getVersion: () => null, restoreVersion: () => null },
    getModelDefaults: () => ({ flow: 'flow/model', chat: 'chat/model' }),
  })
  const modelWorkflow = (params) => ({ id: 'model-flow', name: 'model', version: 1, nodes: [{ id: 's', kind: 'start' }, { id: 'm', kind: 'model', params: { prompt: 'hi', ...params } }, { id: 'o', kind: 'output' }], edges: [{ from: 's', to: 'm' }, { from: 'm', to: 'o' }] })
  await modelService.run(modelWorkflow({}), {}, { model: 'session/model' })
  await modelService.run(modelWorkflow({ purpose: 'title' }), {}, { model: 'session/model' })
  await modelService.run(modelWorkflow({ model: 'node/model' }), {}, { model: 'session/model' })
  ok('Flow 模型节点实际解析顺序', JSON.stringify(modelCalls) === JSON.stringify(['flow/model', 'chat/model', 'node/model']))
  await rejectsCode(modelService.capability.invoke('media.image', { prompt: 'x' }, {}), 'MEDIA_NOT_CONFIGURED')
  ok('capability 媒体入口不隐式 mock', true)
  await rejectsCode(modelService.capability.invoke('media.image', { prompt: 'x' }, { authorize: async () => false, requireApproval: true }), 'DENIED')
  ok('capability 媒体入口保留审批', true)
  fs.rmSync(modelHome, { recursive: true, force: true })

  await rejectsCode(media.generateImage(home, {}, { prompt: 'x' }, {}), 'MEDIA_NOT_CONFIGURED')
  await rejectsCode(media.submitVideo(home, {}, { prompt: 'x' }, {}), 'MEDIA_NOT_CONFIGURED')
  ok('正式缺配置：零资源', resources.listResources(home).length === 0)
  ok('正式缺配置：零任务', tasks.listTasks(home).length === 0)

  const preset = {
    id: 'local-image', kind: 'image', provider: 'local', protocol: 'openai', baseUrl: mockBase,
    model: 'image-model', credentialRef: 'env:WYRM_MEDIA_TEST_KEY',
    paramSchema: { type: 'object', properties: { n: { type: 'integer', default: 2, minimum: 1, maximum: 4 } } },
    defaults: { size: '512x512' }, paths: { generate: '/v1/images/generations' }, timeoutMs: 5000, costLimit: 1,
  }
  media.presetStore(home).save(preset)
  const direct = await media.generateImage(home, {}, { preset: preset.id, prompt: 'direct' }, {})
  ok('空 config 不遮蔽预设', direct.images.length === 2 && requests.at(-1).body.n === 2 && requests.at(-1).body.size === '512x512')
  ok('凭据引用解析且不落响应', requests.at(-1).auth === 'Bearer local-media-secret' && !JSON.stringify(direct).includes('local-media-secret'))
  const defaultPreset = await media.generateImage(home, {}, { prompt: 'default preset' }, { modelDefaults: { image: 'preset:' + preset.id } })
  ok('用途默认可直接选择媒体预设', defaultPreset.images.length === 2 && requests.at(-1).body.model === 'image-model')
  await rejectsCode(media.generateImage(home, {}, { prompt: 'x' }, { modelDefaults: { chat: 'chat/model' } }), 'MEDIA_NOT_CONFIGURED')
  ok('媒体用途不再回退到文本 chat 模型', true)
  await rejectsCode(media.generateImage(home, {}, { preset: preset.id, prompt: 'x', n: 5 }, {}), 'EINVAL')

  await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
  let ready = false
  for (let i = 0; i < 100; i++) {
    try { await api('settings_get'); ready = true; break } catch { await new Promise((resolve) => setTimeout(resolve, 50)) }
  }
  ok('隔离 HTTP 服务启动', ready)

  const defaults = { chat: 'chat/model', flow: 'flow/model', title: 'title/model', summary: 'summary/model', image: 'image-default', video: 'video-default', tts: 'tts-default', asr: 'asr-default' }
  const savedSettings = await api('settings_update', { modelDefaults: defaults })
  ok('settings.modelDefaults 白名单保存', Object.entries(defaults).every(([key, value]) => savedSettings.modelDefaults[key] === value))
  ok('chat 默认同步旧字段', savedSettings.defaultModel === 'chat/model')

  const beforeResources = resources.listResources(home).length, beforeTasks = tasks.listTasks(home).length, beforeRequests = requests.length
  await rejectsCode(api('media_image', { prompt: 'x' }), 'MEDIA_NOT_CONFIGURED')
  await rejectsCode(api('media_video', { prompt: 'x' }), 'MEDIA_NOT_CONFIGURED')
  ok('HTTP 正式拒绝：零新增资源/任务/请求', resources.listResources(home).length === beforeResources && tasks.listTasks(home).length === beforeTasks && requests.length === beforeRequests)

  const listed = await api('preset_list')
  ok('preset_list 脱敏', listed.some((item) => item.id === preset.id) && !JSON.stringify(listed).includes('local-media-secret'))
  await rejectsCode(api('preset_save', { preset: { ...preset, id: 'bad-secret', apiKey: 'must-not-store' } }), 'EINVAL')
  ok('禁止保存明文凭据', !(await api('preset_list')).some((item) => item.id === 'bad-secret'))

  const image = await api('media_image', { prompt: 'http image', preset: preset.id, config: {} })
  ok('HTTP 图片生成与动态默认合并', image.images.length === 2 && requests.at(-1).body.n === 2 && requests.at(-1).body.size === '512x512')
  ok('HTTP 控制字段不透传媒体服务', !Object.hasOwn(requests.at(-1).body, 'action') && !Object.hasOwn(requests.at(-1).body, 'environmentId'))

  await api('preset_save', { preset: { ...preset, id: 'local-tts', kind: 'tts', model: 'tts-model', paths: { synthesize: '/v1/audio/speech' }, defaults: {}, paramSchema: {} } })
  const tts = await api('media_tts', { text: 'hello', preset: 'local-tts', config: {} })
  ok('HTTP TTS 返回可读资源', tts.audio.mimeType === 'audio/wav' && requests.at(-1).body.input === 'hello')

  await api('preset_save', { preset: { ...preset, id: 'local-asr', kind: 'asr', model: 'asr-model', paths: { transcribe: '/v1/audio/transcriptions' }, defaults: {}, paramSchema: {} } })
  const asr = await api('media_asr', { audio: 'audio-ref', preset: 'local-asr', config: {} })
  ok('HTTP ASR 返回转录', asr.text === '本地识别成功' && requests.at(-1).body.audio === 'audio-ref')

  await api('preset_save', { preset: { ...preset, id: 'local-video', kind: 'video', model: 'video-model', paths: { submit: '/v1/video/generations', query: '/v1/video/generations' }, defaults: {}, paramSchema: {} } })
  const video = await api('media_video', { prompt: 'http video', preset: 'local-video', config: {} })
  ok('HTTP 视频提交创建任务', video.kind === 'video' && video.status === 'running' && video.remoteId === 'remote-video-1')
  const polled = await api('task_poll', { id: video.id, preset: 'local-video' })
  ok('task_get/poll 薄接口', polled.status === 'completed' && polled.result.video.mimeType === 'video/mp4')

  const tested = await api('preset_test', { id: preset.id })
  ok('preset_test 使用已存预设', tested.images.length === 1)
  const mockCount = requests.length
  const mocked = await api('media_tts', { text: 'mock', config: { mode: 'mock' } })
  ok('mock 仅显式启用', mocked.mock === true && requests.length === mockCount)

  await api('preset_save', { preset: { ...preset, id: 'missing-key', credentialRef: 'env:WYRM_MEDIA_MISSING_KEY' } })
  const missingBefore = resources.listResources(home).length
  await rejectsCode(api('media_image', { prompt: 'x', preset: 'missing-key' }), 'MEDIA_NOT_CONFIGURED')
  ok('缺凭据引用：零新增资源', resources.listResources(home).length === missingBefore)

  const deleted = await api('preset_delete', { id: 'local-tts' })
  ok('preset_delete', deleted.deleted === true && !(await api('preset_list')).some((item) => item.id === 'local-tts'))
  console.log('\n结果: ' + pass + ' 通过 / 0 失败')
} finally {
  await new Promise((resolve) => mockServer.close(resolve))
  fs.rmSync(home, { recursive: true, force: true })
}
process.exit(0)
