// 多类型模型适配器：图片生成/编辑、视频生成、语音合成、语音识别、向量/重排序。
// 每类至少一种可接真实服务的协议适配；无凭据时用本地模拟验证协议并标明未真实联调。
// 媒体参数按协议描述（尺寸/时长/音色），不套用对话上下文设置。凭据引用密钥库。
import fs from 'node:fs'
import { putResource } from './resources.mjs'
import { submitTask, getTask, updateTask } from './tasks.mjs'

// 1x1 合法 PNG / 最小 WAV，用于模拟返回（可解码）。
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

async function httpJson(baseUrl, path, { method = 'POST', key, body, headers = {}, signal } = {}) {
  const h = { 'content-type': 'application/json', ...headers }
  if (key) h.authorization = 'Bearer ' + key
  const r = await fetch(baseUrl.replace(/\/+$/, '') + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal, redirect: 'error' })
  if (!r.ok) throw Object.assign(Error('媒体服务 HTTP ' + r.status), { code: 'HTTP_' + r.status })
  return r.json()
}

// 图片生成/编辑：OpenAI images 兼容或自定义 HTTP。返回图片资源列表。
export async function generateImage(home, cfg, params, ctx = {}) {
  const { prompt, reference, mask, size = '1024x1024', n = 1, seed } = params
  if (cfg.mode === 'mock' || !cfg.baseUrl) {
    const out = []
    for (let i = 0; i < Math.min(n, 4); i++) out.push(putResource(home, { data: MOCK_PNG, name: `image-${i}.png`, mimeType: 'image/png', kind: 'artifact', runId: ctx.runId, sourceNode: ctx.nodeId }))
    return { images: out, mock: true }
  }
  const body = { model: cfg.model, prompt, n, size, ...(seed != null ? { seed } : {}), ...(reference ? { image: reference } : {}), ...(mask ? { mask } : {}) }
  const j = await httpJson(cfg.baseUrl, cfg.path || '/v1/images/generations', { key: ctx.key, body, signal: ctx.signal })
  const out = []
  for (const [i, d] of (j.data || []).entries()) {
    const buf = d.b64_json ? Buffer.from(d.b64_json, 'base64') : await fetch(d.url, { signal: ctx.signal }).then((r) => r.arrayBuffer()).then(Buffer.from)
    out.push(putResource(home, { data: buf, name: `image-${i}.png`, mimeType: 'image/png', kind: 'artifact', runId: ctx.runId, sourceNode: ctx.nodeId }))
  }
  return { images: out, mock: false }
}

// 语音合成：返回音频资源。
export async function synthesizeSpeech(home, cfg, params, ctx = {}) {
  const { text, voice = 'default', language = 'zh', speed = 1, format = 'wav' } = params
  if (cfg.mode === 'mock' || !cfg.baseUrl) return { audio: putResource(home, { data: mockWav(1), name: 'speech.wav', mimeType: 'audio/wav', kind: 'artifact', runId: ctx.runId, sourceNode: ctx.nodeId }), mock: true }
  const j = await httpJson(cfg.baseUrl, cfg.path || '/v1/audio/speech', { key: ctx.key, body: { model: cfg.model, input: text, voice, language, speed, response_format: format }, signal: ctx.signal })
  const buf = j.audio ? Buffer.from(j.audio, 'base64') : Buffer.from(await fetch(j.url, { signal: ctx.signal }).then((r) => r.arrayBuffer()))
  return { audio: putResource(home, { data: buf, name: 'speech.' + format, mimeType: 'audio/' + format, kind: 'artifact', runId: ctx.runId, sourceNode: ctx.nodeId }), mock: false }
}

// 语音识别：返回转录+时间轴。
export async function transcribeAudio(home, cfg, params, ctx = {}) {
  const { audio, language = 'zh', timestamps = false } = params
  if (cfg.mode === 'mock' || !cfg.baseUrl) return { text: '模拟转录文本', segments: timestamps ? [{ start: 0, end: 1, text: '模拟转录文本' }] : [], mock: true }
  const j = await httpJson(cfg.baseUrl, cfg.path || '/v1/audio/transcriptions', { key: ctx.key, body: { model: cfg.model, audio, language, timestamps }, signal: ctx.signal })
  return { text: j.text || '', segments: j.segments || [], mock: false }
}

// 视频生成：异步任务。提交→远端ID；查询→进度/结果。模拟模式立即完成。
export async function submitVideo(home, cfg, params, ctx = {}) {
  const { prompt, firstFrame, lastFrame, duration = 4, ratio = '16:9', resolution = '720p' } = params
  const task = submitTask(home, { kind: 'video', provider: cfg.provider || 'video', model: cfg.model, params, idempotent: !!cfg.idempotent, cost: cfg.cost ?? null, environmentId: ctx.environmentId, owner: ctx.owner })
  if (cfg.mode === 'mock' || !cfg.baseUrl) {
    const res = putResource(home, { data: Buffer.from('MOCKVIDEO'), name: 'video.mp4', mimeType: 'video/mp4', kind: 'artifact', runId: ctx.runId, sourceNode: ctx.nodeId })
    return updateTask(home, task.id, { status: 'completed', result: { video: res }, remoteId: 'mock-' + task.id })
  }
  const j = await httpJson(cfg.baseUrl, cfg.submitPath || '/v1/video/generations', { key: ctx.key, body: { model: cfg.model, prompt, first_frame: firstFrame, last_frame: lastFrame, duration, ratio, resolution }, signal: ctx.signal })
  return updateTask(home, task.id, { remoteId: j.id || j.task_id, status: 'running' })
}
export async function queryVideo(home, cfg, task, ctx = {}) {
  if (cfg.mode === 'mock' || !cfg.baseUrl) return { status: task.status, result: task.result }
  const j = await httpJson(cfg.baseUrl, (cfg.queryPath || '/v1/video/generations/') + task.remoteId, { method: 'GET', key: ctx.key, signal: ctx.signal })
  const status = j.status === 'succeeded' ? 'completed' : j.status === 'failed' ? 'failed' : 'running'
  let result = task.result
  if (status === 'completed' && j.video_url) {
    const buf = Buffer.from(await fetch(j.video_url, { signal: ctx.signal }).then((r) => r.arrayBuffer()))
    result = { video: putResource(home, { data: buf, name: 'video.mp4', mimeType: 'video/mp4', kind: 'artifact', runId: task.runId }) }
  }
  return updateTask(home, task.id, { status, result, cost: j.cost ?? task.cost })
}

// 服务预设：把本地程序/第三方接口/外部流程封装为可复用能力。凭据引用密钥库。
export function presetStore(home) {
  const file = home + '/service-presets.json'
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return [] } }
  return {
    list: read,
    save(p) { const l = read().filter((x) => x.id !== p.id); l.push(p); fs.writeFileSync(file, JSON.stringify(l, null, 2)); return p },
    remove(id) { fs.writeFileSync(file, JSON.stringify(read().filter((x) => x.id !== id), null, 2)) },
  }
}