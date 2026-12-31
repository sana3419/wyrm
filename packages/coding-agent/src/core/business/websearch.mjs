// Built-in web search/fetch: a thin shell over the local web-research library.
// Backend selection and credentials live in <home>/search.json (Settings ·
// 联网搜索). Tool names ext_web_search / ext_web_fetch stay stable so subagent
// allowlists, read-mode permissions and Deep Research prompts keep working.
import fs from 'node:fs'
import path from 'node:path'

export const searchBackends = [
  { id: 'deepseek', name: 'DeepSeek Search', hint: '密钥读 ~/.config/ws/credentials 或 DEEPSEEK_API_KEY，支持查询算子与附带正文' },
  { id: 'open-websearch', name: 'Bing · open-websearch', hint: '免费、无需密钥；Bing 可能限流' },
  { id: 'searxng', name: 'SearXNG · 自建', instance: true, hint: '需要自建实例并开启 JSON 输出' },
  { id: 'tavily', name: 'Tavily', key: true },
  { id: 'brave', name: 'Brave Search', key: true },
  { id: 'exa', name: 'Exa', key: true },
]
export const fetchBackends = [
  { id: 'open-websearch', name: 'open-websearch · 直连抓取' },
  { id: 'deepseek', name: 'DeepSeek Fetch' },
]
const DEFAULT_MODULE = '/workspace/wormdesk/tools/web-research/server.js'

export function readSearchConfig(home) {
  let raw = {}
  try {
    raw = JSON.parse(fs.readFileSync(path.join(home, 'search.json'), 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw Error('search.json 解析失败：' + e.message)
  }
  return {
    searchBackend: raw.searchBackend || 'deepseek',
    fetchBackend: raw.fetchBackend || 'open-websearch',
    module: String(raw.module || '').trim() || DEFAULT_MODULE,
    needContent: raw.needContent === true,
    searxng: { instance: String(raw.searxng?.instance || '').trim() || 'http://127.0.0.1:8080' },
    tavily: { apiKey: raw.tavily?.apiKey || '' },
    brave: { apiKey: raw.brave?.apiKey || '' },
    exa: { apiKey: raw.exa?.apiKey || '' },
  }
}

// Settings view never echoes stored keys, only whether one exists.
export function searchSettingsView(home) {
  const cfg = readSearchConfig(home)
  return {
    searchBackend: cfg.searchBackend,
    fetchBackend: cfg.fetchBackend,
    module: cfg.module,
    needContent: cfg.needContent,
    searxngInstance: cfg.searxng.instance,
    keys: { tavily: !!cfg.tavily.apiKey, brave: !!cfg.brave.apiKey, exa: !!cfg.exa.apiKey },
    searchBackends,
    fetchBackends,
  }
}

// Merge a settings/test patch onto a config. Blank keys keep the stored value;
// clearKeys removes them explicitly.
export function applySearchPatch(cfg, p) {
  if (p.searchBackend != null) {
    if (!searchBackends.some((b) => b.id === p.searchBackend)) throw Error('搜索后端无效')
    cfg.searchBackend = p.searchBackend
  }
  if (p.fetchBackend != null) {
    if (!fetchBackends.some((b) => b.id === p.fetchBackend)) throw Error('抓取后端无效')
    cfg.fetchBackend = p.fetchBackend
  }
  if (p.module != null) cfg.module = String(p.module).trim() || DEFAULT_MODULE
  if (p.needContent != null) cfg.needContent = !!p.needContent
  if (p.searxngInstance != null) cfg.searxng.instance = String(p.searxngInstance).trim() || 'http://127.0.0.1:8080'
  for (const k of ['tavily', 'brave', 'exa']) {
    const v = p[k + 'Key']
    if (typeof v === 'string' && v.trim()) cfg[k].apiKey = v.trim()
    if (Array.isArray(p.clearKeys) && p.clearKeys.includes(k)) cfg[k].apiKey = ''
  }
  return cfg
}

async function researchTools(cfg) {
  const { createResearchTools } = await import(cfg.module)
  return createResearchTools({ config: { searxng: cfg.searxng, tavily: cfg.tavily, brave: cfg.brave, exa: cfg.exa } })
}

export async function runWebSearch(home, params = {}, cfg = readSearchConfig(home)) {
  const query = String(params.query || params.q || '').trim()
  if (!query) throw Error('请提供 params.query 检索词')
  const max = Math.min(Math.max(Number(params.maxResults) || 6, 1), 20)
  const deepseek = cfg.searchBackend === 'deepseek'
  const tools = await researchTools(cfg)
  const data = await tools.webSearch({
    backend: cfg.searchBackend,
    query,
    count: max,
    need_content: deepseek && (params.needContent === true || cfg.needContent === true),
    ...(deepseek && params.oriQuestion ? { ori_question: String(params.oriQuestion) } : {}),
  })
  return {
    query,
    provider: 'web-research:' + cfg.searchBackend,
    results: data.results.map((r) => ({
      title: r.title,
      url: r.url,
      snippet: r.snippet,
      ...(r.content ? { content: r.content } : {}),
      ...(r.date ? { date: r.date } : {}),
    })),
  }
}

export async function runWebFetch(home, params = {}, cfg = readSearchConfig(home)) {
  const url = String(params.url || '').trim()
  if (!/^https?:\/\//i.test(url)) throw Error('仅支持 http/https URL')
  const max = Math.min(Math.max(Number(params.maxChars) || 20000, 500), 200000)
  const tools = await researchTools(cfg)
  const data = await tools.webFetch({ backend: cfg.fetchBackend, url })
  const text = String(data.content || '')
  return {
    url: data.url,
    title: data.title || '',
    contentType: data.content_type || 'text/plain',
    text: text.slice(0, max),
    truncated: data.truncated || text.length > max,
  }
}

// Registered by the business registry on every discover(): always present,
// not disableable, and shadowing any legacy user-extension copies.
export function registerBuiltinWeb({ nodes, tools, entries }, home) {
  const defs = [
    {
      key: 'web_search',
      id: 'web-search',
      name: '联网检索',
      description: '内置联网检索。params: {query, maxResults?, needContent?, oriQuestion?}。后端与密钥在 设置 · 联网搜索 配置。',
      run: runWebSearch,
    },
    {
      key: 'web_fetch',
      id: 'web-fetch',
      name: '网页抓取',
      description: '内置网页正文抓取。params: {url, maxChars?}。后端在 设置 · 联网搜索 配置。',
      run: runWebFetch,
    },
  ]
  for (const d of defs) {
    nodes.set(d.key, async (inputs, n, signal) => {
      const stop = AbortSignal.any([AbortSignal.timeout(65000), ...(signal ? [signal] : [])])
      stop.throwIfAborted()
      let rejectAbort
      const aborted = new Promise((_, reject) => {
        rejectAbort = () => reject(stop.reason)
      })
      stop.addEventListener('abort', rejectAbort, { once: true })
      try {
        return await Promise.race([aborted, d.run(home, n.params || {})])
      } finally {
        stop.removeEventListener('abort', rejectAbort)
      }
    })
    tools.set(d.key, { id: d.id, kind: 'tool', key: d.key, name: d.name, description: d.description, builtin: true })
    entries.push({ id: d.id, kind: 'tool', key: d.key, builtin: true, enabled: true })
  }
}