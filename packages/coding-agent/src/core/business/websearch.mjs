// Built-in web search/fetch with self-contained provider adapters. No external
// project directory or service is required (except user-chosen MCP/self-hosted).
// Tool names ext_web_search / ext_web_fetch stay stable for subagent allowlists,
// read-mode permissions and Deep Research. Credentials live in <home>/search.json
// and are never echoed through the settings view, SSE, logs or exports.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'

// Provider metadata drives the dynamic settings form. `fields` lists the config
// controls shown for that provider; `key` marks providers needing an API key.
export const searchProviders = [
  { id: 'deepseek', name: 'DeepSeek Search', key: true, fields: ['apiKey', 'baseUrl', 'count', 'needContent'] },
  { id: 'tavily', name: 'Tavily', key: true, fields: ['apiKey', 'count'] },
  { id: 'brave', name: 'Brave Search', key: true, fields: ['apiKey', 'count'] },
  { id: 'exa', name: 'Exa', key: true, fields: ['apiKey', 'count'] },
  { id: 'searxng', name: 'SearXNG · 自建', fields: ['instance', 'count'] },
  { id: 'custom', name: '自定义 API', fields: ['baseUrl', 'auth', 'apiKey', 'count', 'advanced'] },
  { id: 'mcp', name: 'MCP 搜索工具', fields: ['mcpServer', 'mcpTool'] },
]
export const fetchProviders = [
  { id: 'direct', name: '直连抓取', fields: ['maxChars', 'timeout'] },
  { id: 'deepseek', name: 'DeepSeek Fetch', key: true, fields: ['apiKey', 'baseUrl', 'maxChars'] },
  { id: 'jina', name: 'Jina Reader', fields: ['apiKey', 'maxChars'] },
  { id: 'tavily', name: 'Tavily Extract', key: true, fields: ['apiKey', 'maxChars'] },
  { id: 'firecrawl', name: 'Firecrawl', key: true, fields: ['apiKey', 'maxChars'] },
  { id: 'custom', name: '自定义 API', fields: ['baseUrl', 'auth', 'apiKey', 'maxChars', 'advanced'] },
  { id: 'mcp', name: 'MCP 抓取工具', fields: ['mcpServer', 'mcpTool'] },
]
const SEARCH_IDS = searchProviders.map((p) => p.id)
const FETCH_IDS = fetchProviders.map((p) => p.id)
// Providers whose key is shared between search and fetch (same vendor + auth).
const SHARED_KEY = { deepseek: 'deepseek', tavily: 'tavily' }

const DEFAULTS = {
  search: { provider: 'deepseek', count: 6, needContent: false, baseUrl: '', instance: 'http://127.0.0.1:8080', mcpServer: '', mcpTool: '', auth: 'bearer', custom: {} },
  fetch: { provider: 'direct', maxChars: 20000, timeout: 20, baseUrl: '', mcpServer: '', mcpTool: '', auth: 'bearer', custom: {} },
  keys: {},
}

export function readSearchConfig(home) {
  let raw = {}
  try { raw = JSON.parse(fs.readFileSync(path.join(home, 'search.json'), 'utf8')) }
  catch (e) { if (e.code !== 'ENOENT') throw Error('search.json 解析失败：' + e.message) }
  // Migrate the legacy flat shape ({searchBackend, tavily:{apiKey}, ...}).
  if (raw.searchBackend && !raw.search) {
    raw = {
      search: { provider: raw.searchBackend === 'open-websearch' ? 'searxng' : raw.searchBackend, count: 6, needContent: !!raw.needContent, instance: raw.searxng?.instance || DEFAULTS.search.instance },
      fetch: { provider: raw.fetchBackend === 'deepseek' ? 'deepseek' : 'direct' },
      keys: { tavily: raw.tavily?.apiKey || '', brave: raw.brave?.apiKey || '', exa: raw.exa?.apiKey || '' },
    }
  }
  const cfg = {
    search: { ...DEFAULTS.search, ...(raw.search || {}) },
    fetch: { ...DEFAULTS.fetch, ...(raw.fetch || {}) },
    keys: { ...(raw.keys || {}) },
  }
  if (!SEARCH_IDS.includes(cfg.search.provider)) cfg.search.provider = 'deepseek'
  if (!FETCH_IDS.includes(cfg.fetch.provider)) cfg.fetch.provider = 'direct'
  cfg.search.count = Math.min(Math.max(Number(cfg.search.count) || 6, 1), 20)
  cfg.fetch.maxChars = Math.min(Math.max(Number(cfg.fetch.maxChars) || 20000, 500), 200000)
  cfg.fetch.timeout = Math.min(Math.max(Number(cfg.fetch.timeout) || 20, 3), 120)
  return cfg
}

// Settings view never echoes keys, only which providers have one configured.
export function searchSettingsView(home) {
  const cfg = readSearchConfig(home)
  return {
    search: { ...cfg.search, custom: cfg.search.custom || {} },
    fetch: { ...cfg.fetch, custom: cfg.fetch.custom || {} },
    keys: Object.fromEntries(Object.keys(cfg.keys).filter((k) => cfg.keys[k]).map((k) => [k, true])),
    searchProviders,
    fetchProviders,
  }
}

function keySlot(provider, kind) {
  return SHARED_KEY[provider] || (provider === 'custom' ? 'custom-' + kind : provider)
}

// Merge a settings/test patch. Blank keys keep stored value; clearKeys removes.
export function applySearchPatch(cfg, p) {
  for (const kind of ['search', 'fetch']) {
    const patch = p[kind]
    if (!patch || typeof patch !== 'object') continue
    const ids = kind === 'search' ? SEARCH_IDS : FETCH_IDS
    if (patch.provider != null) {
      if (!ids.includes(patch.provider)) throw Error((kind === 'search' ? '搜索' : '抓取') + '服务提供商无效')
      cfg[kind].provider = patch.provider
    }
    for (const f of ['count', 'maxChars', 'timeout']) if (patch[f] != null) cfg[kind][f] = Number(patch[f])
    if (patch.needContent != null) cfg[kind].needContent = !!patch.needContent
    for (const f of ['baseUrl', 'instance', 'mcpServer', 'mcpTool', 'auth']) if (patch[f] != null) cfg[kind][f] = String(patch[f]).trim()
    if (patch.custom && typeof patch.custom === 'object') cfg[kind].custom = patch.custom
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) cfg.keys[keySlot(cfg[kind].provider, kind)] = patch.apiKey.trim()
    if (patch.clearKey) delete cfg.keys[keySlot(cfg[kind].provider, kind)]
  }
  cfg.search.count = Math.min(Math.max(Number(cfg.search.count) || 6, 1), 20)
  cfg.fetch.maxChars = Math.min(Math.max(Number(cfg.fetch.maxChars) || 20000, 500), 200000)
  cfg.fetch.timeout = Math.min(Math.max(Number(cfg.fetch.timeout) || 20, 3), 120)
  return cfg
}

// ── HTTP helpers with timeout, cancel and response-size limits ───────────────
const MAX_RESPONSE = 4 * 1024 * 1024
async function httpRequest(url, { method = 'GET', headers = {}, body, signal, timeout = 30 } = {}) {
  const stop = AbortSignal.any([AbortSignal.timeout(timeout * 1000), ...(signal ? [signal] : [])])
  let res
  try { res = await fetch(url, { method, headers, body, signal: stop, redirect: 'follow' }) }
  catch (e) { throw Error(stop.aborted && !signal?.aborted ? '请求超时' : '网络请求失败：' + (e.message || e)) }
  const reader = res.body?.getReader()
  let text = ''
  if (reader) {
    const dec = new TextDecoder()
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > MAX_RESPONSE) { reader.cancel(); break }
      text += dec.decode(value, { stream: true })
    }
    text += dec.decode()
  } else text = await res.text()
  return { status: res.status, ok: res.ok, text, headers: res.headers }
}
async function httpJson(url, init) {
  const r = await httpRequest(url, { ...init, headers: { Accept: 'application/json', ...(init.headers || {}) } })
  if (!r.ok) {
    let msg = 'HTTP ' + r.status
    try { const j = JSON.parse(r.text); msg = j.error?.message || j.message || j.error || msg } catch {}
    throw Error(msg)
  }
  try { return JSON.parse(r.text) } catch { throw Error('服务返回了非 JSON 数据') }
}
// SSRF guard for arbitrary-URL fetch: block loopback/private/link-local ranges.
function assertPublicUrl(url) {
  let u
  try { u = new URL(url) } catch { throw Error('无效 URL') }
  if (!['http:', 'https:'].includes(u.protocol)) throw Error('仅支持 http/https URL')
  const host = u.hostname
  if (net.isIP(host)) {
    const ip = host
    const priv = /^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^0\.|^::1$|^fc|^fd|^fe80/i.test(ip)
    if (priv) throw Error('禁止抓取内网/本地地址')
  } else if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw Error('禁止抓取内网/本地地址')
  return u
}
const stripHtml = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim()
const htmlTitle = (html) => (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim()

// ── Search adapters ──────────────────────────────────────────────────────────
async function searchDeepseek(q, count, cfg, signal) {
  const key = cfg.keys.deepseek
  if (!key) throw Error('请先填写 DeepSeek API Key')
  const base = (cfg.search.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '')
  const data = await httpJson(base + '/v1/tools/search', {
    method: 'POST', signal, timeout: 40,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ query: q, count, need_content: !!cfg.search.needContent }),
  })
  if (!Array.isArray(data.results)) throw Error('DeepSeek 搜索返回缺少 results')
  return data.results.filter((r) => r.url).map((r) => ({
    title: r.title || '(无标题)', url: r.url, snippet: r.summary || r.description || r.snippet || '',
    ...(r.content ? { content: r.content } : {}), ...(r.date ? { date: r.date } : {}),
  }))
}
async function searchTavily(q, count, cfg, signal) {
  const key = cfg.keys.tavily
  if (!key) throw Error('请先填写 Tavily API Key')
  const data = await httpJson('https://api.tavily.com/search', {
    method: 'POST', signal, timeout: 40, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: key, query: q, max_results: count, include_raw_content: !!cfg.search.needContent }),
  })
  return (data.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.content || '', ...(r.raw_content ? { content: r.raw_content } : {}) }))
}
async function searchBrave(q, count, cfg, signal) {
  const key = cfg.keys.brave
  if (!key) throw Error('请先填写 Brave API Key')
  const data = await httpJson('https://api.search.brave.com/res/v1/web/search?q=' + encodeURIComponent(q) + '&count=' + count, {
    signal, timeout: 30, headers: { 'X-Subscription-Token': key },
  })
  return (data.web?.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.description || '' }))
}
async function searchExa(q, count, cfg, signal) {
  const key = cfg.keys.exa
  if (!key) throw Error('请先填写 Exa API Key')
  const data = await httpJson('https://api.exa.ai/search', {
    method: 'POST', signal, timeout: 40, headers: { 'Content-Type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ query: q, numResults: count, contents: { text: { maxCharacters: 800 } } }),
  })
  return (data.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.text || '', ...(r.text ? { content: r.text } : {}) }))
}
async function searchSearxng(q, count, cfg, signal) {
  const instance = (cfg.search.instance || 'http://127.0.0.1:8080').replace(/\/+$/, '')
  const data = await httpJson(instance + '/search?q=' + encodeURIComponent(q) + '&format=json', { signal, timeout: 30 })
  return (data.results || []).slice(0, count).map((r) => ({ title: r.title, url: r.url, snippet: r.content || '' }))
}

// ── Fetch adapters ───────────────────────────────────────────────────────────
async function fetchDirect(url, cfg, signal) {
  assertPublicUrl(url)
  const r = await httpRequest(url, { signal, timeout: cfg.fetch.timeout, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Wyrm/0.6)' } })
  if (!r.ok) throw Error('抓取失败：HTTP ' + r.status)
  const ct = r.headers.get('content-type') || 'text/html'
  const text = /html|xml/i.test(ct) ? stripHtml(r.text) : r.text
  return { url, title: htmlTitle(r.text), content: text, contentType: ct }
}
async function fetchDeepseek(url, cfg, signal) {
  const key = cfg.keys.deepseek
  if (!key) throw Error('请先填写 DeepSeek API Key')
  const base = (cfg.fetch.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '')
  const data = await httpJson(base + '/v1/tools/fetch', {
    method: 'POST', signal, timeout: 50, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ url }),
  })
  return { url: data.finalUrl || url, title: data.title || '', content: data.content || '', contentType: data.contentType || 'text/plain', truncated: !!data.truncated }
}
async function fetchJina(url, cfg, signal) {
  const headers = { Accept: 'text/plain' }
  if (cfg.keys.jina) headers.Authorization = 'Bearer ' + cfg.keys.jina
  const r = await httpRequest('https://r.jina.ai/' + url, { signal, timeout: 50, headers })
  if (!r.ok) throw Error('Jina Reader 失败：HTTP ' + r.status)
  return { url, title: '', content: r.text, contentType: 'text/markdown' }
}
async function fetchTavily(url, cfg, signal) {
  const key = cfg.keys.tavily
  if (!key) throw Error('请先填写 Tavily API Key')
  const data = await httpJson('https://api.tavily.com/extract', {
    method: 'POST', signal, timeout: 50, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: key, urls: [url] }),
  })
  const item = (data.results || [])[0]
  if (!item) throw Error('Tavily Extract 无结果' + (data.failed_results?.[0]?.error ? '：' + data.failed_results[0].error : ''))
  return { url, title: '', content: item.raw_content || '', contentType: 'text/plain' }
}
async function fetchFirecrawl(url, cfg, signal) {
  const key = cfg.keys.firecrawl
  if (!key) throw Error('请先填写 Firecrawl API Key')
  const data = await httpJson('https://api.firecrawl.dev/v1/scrape', {
    method: 'POST', signal, timeout: 60, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ url, formats: ['markdown'] }),
  })
  if (!data.success) throw Error('Firecrawl 失败：' + (data.error || '未知错误'))
  return { url, title: data.data?.metadata?.title || '', content: data.data?.markdown || '', contentType: 'text/markdown' }
}

// Custom API: a generic HTTP request with user-defined response field mapping.
async function customCall(kind, qOrUrl, cfg, signal) {
  const c = cfg[kind].custom || {}
  if (!c.url) throw Error('请在高级设置填写自定义 API 地址')
  const key = cfg.keys[keySlot('custom', kind)]
  const headers = { 'Content-Type': 'application/json' }
  if (key) {
    if (cfg[kind].auth === 'header') headers[c.headerName || 'X-API-Key'] = key
    else if (cfg[kind].auth === 'bearer') headers.Authorization = 'Bearer ' + key
  }
  const method = (c.method || 'POST').toUpperCase()
  let url = c.url, body
  const param = c.queryParam || (kind === 'search' ? 'query' : 'url')
  if (method === 'GET') url += (url.includes('?') ? '&' : '?') + encodeURIComponent(param) + '=' + encodeURIComponent(qOrUrl)
  else body = JSON.stringify({ [param]: qOrUrl, ...(c.extraParams || {}) })
  if (key && cfg[kind].auth === 'query') url += (url.includes('?') ? '&' : '?') + (c.keyParam || 'api_key') + '=' + encodeURIComponent(key)
  const data = await httpJson(url, { method, signal, timeout: 40, headers, body })
  const get = (obj, p) => String(p || '').split('.').reduce((o, k) => (o == null ? o : o[k]), obj)
  if (kind === 'search') {
    const arr = get(data, c.resultsPath || 'results') || []
    return (Array.isArray(arr) ? arr : []).map((r) => ({ title: get(r, c.titleField || 'title'), url: get(r, c.urlField || 'url'), snippet: get(r, c.snippetField || 'snippet') || '' }))
  }
  return { url, title: get(data, c.titleField || 'title') || '', content: get(data, c.contentField || 'content') || '', contentType: 'text/plain' }
}

// MCP adapter: call a configured MCP server tool via the registry's MCP client.
async function mcpCall(kind, qOrUrl, cfg, signal, home) {
  const server = cfg[kind].mcpServer, tool = cfg[kind].mcpTool
  if (!server || !tool) throw Error('请选择 MCP 服务器与工具名')
  const { callMcpTool } = await import('../../extensions/mcp/client.js')
  const manifest = JSON.parse(fs.readFileSync(path.join(home, 'extensions', server, 'manifest.json'), 'utf8'))
  const result = await callMcpTool(manifest.server, tool, kind === 'search' ? { query: qOrUrl } : { url: qOrUrl }, signal)
  const text = Array.isArray(result?.content) ? result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') : String(result || '')
  let data
  try { data = JSON.parse(text) } catch { data = null }
  if (kind === 'search') {
    const arr = data?.results || []
    if (Array.isArray(arr) && arr.length) return arr.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet || r.content || '' }))
    return [{ title: tool, url: '', snippet: text.slice(0, 2000) }]
  }
  return { url: qOrUrl, title: data?.title || '', content: data?.content || text, contentType: 'text/plain' }
}

const SEARCH_ADAPTERS = { deepseek: searchDeepseek, tavily: searchTavily, brave: searchBrave, exa: searchExa, searxng: searchSearxng }
const FETCH_ADAPTERS = { direct: fetchDirect, deepseek: fetchDeepseek, jina: fetchJina, tavily: fetchTavily, firecrawl: fetchFirecrawl }

export async function runWebSearch(home, params = {}, cfg = readSearchConfig(home), signal) {
  const query = String(params.query || params.q || '').trim()
  if (!query) throw Error('请提供 params.query 检索词')
  const count = Math.min(Math.max(Number(params.maxResults) || cfg.search.count, 1), 20)
  const p = cfg.search.provider
  let results
  if (p === 'custom') results = await customCall('search', query, cfg, signal)
  else if (p === 'mcp') results = await mcpCall('search', query, cfg, signal, home)
  else results = await SEARCH_ADAPTERS[p](query, count, cfg, signal)
  return { query, provider: p, results: (results || []).filter((r) => r && r.url).slice(0, count) }
}

export async function runWebFetch(home, params = {}, cfg = readSearchConfig(home), signal) {
  const url = String(params.url || '').trim()
  if (!/^https?:\/\//i.test(url)) throw Error('仅支持 http/https URL')
  const max = Math.min(Math.max(Number(params.maxChars) || cfg.fetch.maxChars, 500), 200000)
  const p = cfg.fetch.provider
  let data
  if (p === 'custom') data = await customCall('fetch', url, cfg, signal)
  else if (p === 'mcp') data = await mcpCall('fetch', url, cfg, signal, home)
  else data = await FETCH_ADAPTERS[p](url, cfg, signal)
  const text = String(data.content || '')
  return { url: data.url || url, title: data.title || '', contentType: data.contentType || 'text/plain', text: text.slice(0, max), truncated: data.truncated || text.length > max }
}

// Registered by the business registry on every discover(): always present,
// not disableable, shadowing any legacy user-extension copies.
export function registerBuiltinWeb({ nodes, tools, entries }, home) {
  const defs = [
    { key: 'web_search', id: 'web-search', name: '联网检索', description: '内置联网检索。params: {query, maxResults?}。服务提供商与密钥在 设置 · 联网搜索 配置。', run: runWebSearch },
    { key: 'web_fetch', id: 'web-fetch', name: '网页抓取', description: '内置网页正文抓取。params: {url, maxChars?}。服务提供商在 设置 · 联网搜索 配置。', run: runWebFetch },
  ]
  for (const d of defs) {
    nodes.set(d.key, async (inputs, n, signal) => {
      const stop = AbortSignal.any([AbortSignal.timeout(65000), ...(signal ? [signal] : [])])
      stop.throwIfAborted()
      let rejectAbort
      const aborted = new Promise((_, reject) => { rejectAbort = () => reject(stop.reason) })
      stop.addEventListener('abort', rejectAbort, { once: true })
      try { return await Promise.race([aborted, d.run(home, n.params || {}, readSearchConfig(home), stop)]) }
      finally { stop.removeEventListener('abort', rejectAbort) }
    })
    tools.set(d.key, { id: d.id, kind: 'tool', key: d.key, name: d.name, description: d.description, builtin: true })
    entries.push({ id: d.id, kind: 'tool', key: d.key, builtin: true, enabled: true })
  }
}