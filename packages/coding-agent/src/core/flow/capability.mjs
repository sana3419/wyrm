// 统一能力注册：聊天 Agent / Flow 节点 / UI / 插件 共用同一处理器与授权。
// 每项能力: 命名空间ID/版本/输入输出Schema/可用性/权限/作用域/运行位置/取消/副作用/重试。
// 按需发现（search/describe），不一次性注入全部 Schema。
import { runWebSearch, runWebFetch, readSearchConfig } from '../business/websearch.mjs'
import { runCode } from './code-runner.mjs'
import * as media from './media.mjs'

export function createCapabilityRegistry({ home, registry, environments }) {
  const caps = new Map()
  const def = (id, meta) => caps.set(id, { id, version: 1, ...meta })

  def('web.search', {
    kind: 'tool', scope: 'internal', runLocation: 'host', cancelable: true, sideEffects: false, retry: 'safe',
    description: '调用已配置 Web Search，返回结构化结果', input: { query: 'string' },
    invoke: async (p, ctx) => runWebSearch(home, { query: p.query, maxResults: p.maxResults || 5 }, readSearchConfig(home)),
  })
  def('web.fetch', {
    kind: 'tool', scope: 'internal', runLocation: 'host', cancelable: true, sideEffects: false, retry: 'safe',
    description: '调用已配置 Web Fetch 抓取网页', input: { url: 'string' },
    invoke: async (p, ctx) => runWebFetch(home, { url: p.url, maxChars: p.maxChars || 4000 }, readSearchConfig(home)),
  })
  def('http.request', {
    kind: 'tool', scope: 'workspace', runLocation: 'host', cancelable: true, sideEffects: true, retry: 'caution',
    description: '自定义 HTTP 请求（认证引用密钥库；重定向不携带旧凭据）', input: { method: 'string', url: 'string', headers: 'object', body: 'any' },
    invoke: async (p, ctx) => {
      const headers = { ...(p.headers || {}) }
      if (p.authRef) headers.authorization = 'Bearer ' + (ctx.resolveSecret ? ctx.resolveSecret(p.authRef) : '')
      const r = await fetch(p.url, { method: p.method || 'GET', headers, body: p.body ? JSON.stringify(p.body) : undefined, signal: ctx.signal, redirect: 'error' })
      const text = await r.text()
      let json = null; try { json = JSON.parse(text) } catch {}
      return { status: r.status, json, text: text.slice(0, 20000) }
    },
  })
  def('code.run', {
    kind: 'code', scope: 'workspace', runLocation: 'environment', cancelable: true, sideEffects: true, retry: 'caution',
    description: '在指定环境运行 Python/JS/Shell 代码', input: { language: 'string', code: 'string', inputs: 'object' },
    invoke: async (p, ctx) => runCode(ctx.provider || environments.local, p, { owner: ctx.runId, cwd: ctx.cwd }),
  })
  def('media.image', { kind: 'media', scope: 'internal', runLocation: 'host', cancelable: true, sideEffects: true, retry: 'caution', description: '图片生成/编辑', input: { prompt: 'string', n: 'number', size: 'string' }, invoke: async (p, ctx) => media.generateImage(home, p.config || { mode: 'mock' }, p, ctx) })
  def('media.video', { kind: 'media', scope: 'internal', runLocation: 'host', cancelable: true, sideEffects: true, retry: 'caution', description: '视频生成(异步)', input: { prompt: 'string' }, invoke: async (p, ctx) => media.submitVideo(home, p.config || { mode: 'mock' }, p, ctx) })
  def('media.tts', { kind: 'media', scope: 'internal', runLocation: 'host', cancelable: true, sideEffects: true, retry: 'safe', description: '语音合成', input: { text: 'string' }, invoke: async (p, ctx) => media.synthesizeSpeech(home, p.config || { mode: 'mock' }, p, ctx) })
  def('media.asr', { kind: 'media', scope: 'internal', runLocation: 'host', cancelable: true, sideEffects: false, retry: 'safe', description: '语音识别', input: { audio: 'string' }, invoke: async (p, ctx) => media.transcribeAudio(home, p.config || { mode: 'mock' }, p, ctx) })

  // 既有扩展节点/工具动态接入同一契约（插件安装/停用后即时生效）。
  const nodeCap = (key) => ({ id: key, version: 1, kind: 'node', scope: 'workspace', runLocation: 'environment', cancelable: true, sideEffects: true, retry: 'caution', description: registry?.tools.get(key)?.description || key, input: {}, invoke: async (p, ctx) => registry.nodes.get(key)([p], { params: p }, ctx.signal || new AbortController().signal, { cwd: ctx.cwd, runId: ctx.runId }) })
  const all = () => { const m = new Map(caps); if (registry) for (const key of registry.nodes.keys()) if (!m.has(key)) m.set(key, nodeCap(key)); return m }

  return {
    has: (id) => all().has(id),
    list: () => [...all().values()].map(({ id, kind, scope, description, runLocation }) => ({ id, kind, scope, description, runLocation })),
    search: (q) => [...all().values()].filter((c) => !q || c.id.includes(q) || (c.description || '').includes(q)).map(({ id, kind, description }) => ({ id, kind, description })),
    describe: (id) => { const c = all().get(id); if (!c) return null; const { invoke, ...rest } = c; return rest },
    async invoke(id, params, ctx = {}) {
      const c = all().get(id)
      if (!c) throw Object.assign(Error('未知能力 ' + id), { code: 'ENOENT' })
      if (c.sideEffects && ctx.authorize && ctx.requireApproval) {
        const ok = await ctx.authorize('capability:' + id, params)
        if (!ok) throw Object.assign(Error('未授权能力 ' + id), { code: 'DENIED' })
      }
      return c.invoke(params || {}, ctx)
    },
  }
}