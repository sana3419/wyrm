// Discovery uses the same base URL convention as each chat adapter.
export const providerProtocols = [
  { id: 'openai-completions', name: 'OpenAI · Chat Completions', example: 'https://api.openai.com/v1' },
  { id: 'openai-responses', name: 'OpenAI · Responses', example: 'https://api.openai.com/v1' },
  { id: 'anthropic-messages', name: 'Anthropic · Messages', example: 'https://api.anthropic.com' },
  { id: 'google-generative-ai', name: 'Google · Gemini', example: 'https://generativelanguage.googleapis.com/v1beta' },
]

export function providerAddress(raw, api) {
  if (!providerProtocols.some((p) => p.id === api)) throw Error('当前协议不支持在此配置')
  let url
  try { url = new URL(String(raw).trim()) } catch { throw Error('请填写完整的接口地址，包含 http:// 或 https://') }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw Error('接口地址不能包含密钥、查询参数或片段')
  let path = url.pathname.replace(/\/+$/, '').replace(/\/models$/, '')
  if (api === 'anthropic-messages') path = path.replace(/\/v1(?:\/messages)?$/, '')
  else if (api === 'google-generative-ai') path ||= '/v1beta'
  else {
    path = path.replace(/\/(?:chat\/completions|responses)$/, '')
    if (!path && url.hostname === 'api.openai.com') path = '/v1'
  }
  return url.origin + path
}

export function providerKey(value, saved, baseUrl) {
  const key = String(value ?? '').trim()
  if (key) {
    if (/^[!$]|[\r\n]/.test(key)) throw Error('请填写有效的 API Key')
    return key
  }
  if (!saved?.apiKey) return ''
  if (!saved.baseUrl || new URL(saved.baseUrl).origin !== new URL(baseUrl).origin)
    throw Error('接口地址已变更，请重新输入密钥，原密钥不会转发至新地址')
  return saved.apiKey
}

export function providerHeaders(api, key, custom = {}) {
  const headers = { Accept: 'application/json', ...custom }
  if (api === 'anthropic-messages') {
    headers['anthropic-version'] ||= '2023-06-01'
    if (key) headers['x-api-key'] = key
  } else if (api === 'google-generative-ai') {
    if (key) headers['x-goog-api-key'] = key
  } else if (key) headers.Authorization = 'Bearer ' + key
  return headers
}

function jsonObject(value, label, allowScalars = false) {
  if (value == null || value === '') return undefined
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { throw Error(label + ' 必须是有效 JSON 对象') }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(label + ' 必须是 JSON 对象')
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (allowScalars && ['string', 'number', 'boolean'].includes(typeof v)) { out[k] = v; continue }
    if (typeof v !== 'string' || /[\r\n]/.test(v)) throw Error(label + ' 的值必须是单行字符串')
    out[k] = v
  }
  return out
}

export function providerExtras(input, saved) {
  const custom = jsonObject(input.headers, '自定义请求头')
  if (custom) return { headers: custom }
  // No new headers supplied: only keep saved headers when both the endpoint
  // origin and protocol are unchanged, so a previous provider's auth headers
  // can never leak to a different address (mirrors the API-key origin guard).
  if (!saved?.headers) return { headers: undefined }
  let unchanged = false
  try {
    const api = input.api || saved.api
    const next = providerAddress(input.baseUrl ?? saved.baseUrl, api)
    unchanged = !!saved.baseUrl && api === saved.api && new URL(saved.baseUrl).origin === new URL(next).origin
  } catch {}
  return { headers: unchanged ? saved.headers : undefined }
}

// ── Unified model capability discovery ─────────────────────────────────────
// Priority: user override > upstream declaration > local capability library >
// conservative default (left undefined / marked unconfirmed, never fabricated).
const CONTEXT_FIELDS = ['max_input_tokens', 'context_window', 'context_length', 'max_context_length', 'input_token_limit', 'inputTokenLimit', 'max_input_context', 'context_size']
const OUTPUT_FIELDS = ['max_output_tokens', 'max_tokens', 'output_token_limit', 'outputTokenLimit', 'max_completion_tokens']
const positive = (v) => (typeof v === 'number' && v > 0 ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined)

// Read whatever capability metadata the upstream /models row declares. Different
// protocols expose different fields; absent fields stay undefined (not guessed).
export function extractModelMeta(row) {
  if (!row || typeof row !== 'object') return {}
  const meta = {}
  for (const f of CONTEXT_FIELDS) { const v = positive(row[f]); if (v) { meta.contextWindow = v; break } }
  for (const f of OUTPUT_FIELDS) { const v = positive(row[f]); if (v) { meta.maxTokens = v; break } }
  const name = row.display_name || row.displayName
  if (name && name !== row.id) meta.name = String(name)
  if (typeof row.reasoning === 'boolean') meta.reasoning = row.reasoning
  else if (typeof row.supports_reasoning === 'boolean') meta.reasoning = row.supports_reasoning
  const thinkingMap = row.thinkingLevelMap || row.thinking_level_map
  if (thinkingMap && typeof thinkingMap === 'object' && !Array.isArray(thinkingMap)) {
    const normalized = {}
    for (const [level, value] of Object.entries(thinkingMap)) {
      if (value === null || typeof value === 'string') normalized[level] = value
    }
    if (Object.keys(normalized).length) meta.thinkingLevelMap = normalized
  }
  const modalities = row.input_modalities || row.capabilities?.input_modalities || row.modalities
  if (Array.isArray(modalities)) meta.input = modalities.includes('image') ? ['text', 'image'] : ['text']
  if (row.supports_vision === true || row.capabilities?.vision === true) meta.input = ['text', 'image']
  return meta
}

// Conservative local library for well-known context windows, used only when the
// upstream is silent. Reasoning support and effort mappings are never inferred.
const CAPABILITY_LIBRARY = [
  [/^claude-/, { contextWindow: 200000 }],
  [/^gpt-4o|^gpt-4\.1|^gpt-4-turbo|^chatgpt-4o/, { contextWindow: 128000 }],
  [/^gpt-5|^o[134](?:-|$)/, { contextWindow: 400000 }],
  [/^gemini-/, { contextWindow: 1000000 }],
  [/^deepseek-(chat|reasoner|v3|r1)/, { contextWindow: 128000 }],
  [/^qwen/, { contextWindow: 128000 }],
  [/^step-/, { contextWindow: 128000 }],
  [/^glm-/, { contextWindow: 128000 }],
  [/^kimi|^moonshot/, { contextWindow: 128000 }],
]
export function libraryCapabilities(id) {
  for (const [re, cap] of CAPABILITY_LIBRARY) if (re.test(String(id))) return { ...cap }
  return {}
}

// Merge a saved model with discovered capabilities. Explicit user-set fields on
// the saved model always win; otherwise upstream, then library.
export function mergeModelCapabilities(saved, discovered) {
  const out = { ...saved }
  const lib = libraryCapabilities(saved.id)
  const src = { ...lib, ...discovered }
  for (const field of ['name', 'contextWindow', 'maxTokens', 'reasoning', 'thinkingLevelMap', 'input']) {
    if (out[field] == null && src[field] != null) out[field] = src[field]
  }
  return out
}

export async function discoverProviderModels(input, saved) {
  const api = input.api || saved?.api || 'openai-completions'
  const baseUrl = providerAddress(input.baseUrl ?? saved?.baseUrl, api)
  const key = providerKey(input.key, saved, baseUrl)
  if (/^[!$]/.test(key)) throw Error('已保存的是密钥引用，请手动添加模型或输入用于获取列表的密钥')
  const anthropic = api === 'anthropic-messages'
  const gemini = api === 'google-generative-ai'
  const url = new URL(baseUrl + (anthropic ? '/v1/models' : '/models'))
  const headers = providerHeaders(api, key, providerExtras(input, saved).headers)

  const signal = AbortSignal.timeout(15000)
  const found = new Map()
  const pages = new Set()
  while (true) {
    let response
    try {
      response = await fetch(url, { headers, signal, redirect: 'error' })
    } catch {
      throw Error(signal.aborted ? '获取模型超时，请重试或手动添加' : '无法连接供应商，请检查地址、网络和协议')
    }
    if (response.status === 401 || response.status === 403) throw Error('供应商拒绝访问，请检查密钥与模型列表权限')
    if (!response.ok) throw Error('获取模型失败（HTTP ' + response.status + '），请检查协议和地址，或手动添加模型')
    let json
    try { json = await response.json() } catch { throw Error('接口没有返回有效的模型列表，请检查地址或手动添加') }
    const rows = Array.isArray(json) ? json : json?.data ?? json?.models
    if (!Array.isArray(rows)) throw Error('无法识别返回的模型列表，可手动添加模型 ID')
    for (const row of rows) {
      const raw = typeof row === 'string' ? row : row?.id || row?.name
      if (typeof raw !== 'string') continue
      const id = gemini ? raw.trim().replace(/^models\//, '') : raw.trim()
      if (!id) continue
      const upstream = typeof row === 'object' ? extractModelMeta(row) : {}
      const prev = found.get(id) || {}
      found.set(id, { ...prev, ...upstream })
    }
    const cursor = gemini ? json.nextPageToken : anthropic && json.has_more ? json.last_id : null
    if (!cursor) break
    if (pages.has(cursor) || pages.size >= 99) throw Error('供应商分页异常，请重试或手动添加模型')
    pages.add(cursor)
    url.searchParams.set(gemini ? 'pageToken' : 'after_id', cursor)
  }
  // Cross-protocol supplement: OpenAI-style /models is often sparse. When the
  // primary query declared no context window, best-effort re-query the same
  // origin addressed as Anthropic, which exposes richer capability metadata.
  const hasContext = [...found.values()].some((m) => m.contextWindow)
  if (!hasContext && !anthropic && found.size) {
    try {
      const alt = new URL(new URL(baseUrl).origin + '/v1/models')
      const altHeaders = { Accept: 'application/json', 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
      const r = await fetch(alt, { headers: altHeaders, signal: AbortSignal.timeout(10000), redirect: 'error' })
      if (r.ok) {
        const j = await r.json()
        const rows = Array.isArray(j) ? j : j?.data ?? j?.models
        if (Array.isArray(rows)) for (const row of rows) {
          const id = typeof row === 'string' ? row : row?.id
          if (!id || !found.has(id)) continue
          found.set(id, { ...found.get(id), ...extractModelMeta(row) })
        }
      }
    } catch {}
  }
  // Return rich capability objects: upstream declaration over local library.
  return [...found.entries()].map(([id, meta]) => ({ id, ...libraryCapabilities(id), ...meta }))
}

// A real minimal generation request, not just /models. Response bodies are
// never returned to the UI; only status and latency are reported.
export async function testProviderConnection(input, saved) {
  const api = input.api || saved?.api || 'openai-completions'
  const baseUrl = providerAddress(input.baseUrl ?? saved?.baseUrl, api)
  const key = providerKey(input.key, saved, baseUrl)
  const model = String(input.model || saved?.models?.[0]?.id || '').trim()
  if (!model) throw Error('请先选择或填写一个用于测试的模型')
  const headers = { 'Content-Type': 'application/json', ...providerHeaders(api, key, providerExtras(input, saved).headers) }
  let url, body
  if (api === 'anthropic-messages') {
    url = baseUrl + '/v1/messages'
    body = { model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }
  } else if (api === 'google-generative-ai') {
    url = baseUrl + '/models/' + encodeURIComponent(model) + ':generateContent'
    body = { contents: [{ parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 1 } }
  } else if (api === 'openai-responses') {
    url = baseUrl + '/responses'
    body = { model, input: 'ping', max_output_tokens: 1 }
  } else {
    url = baseUrl + '/chat/completions'
    body = { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }
  }
  const started = Date.now()
  let response
  try {
    response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20000), redirect: 'error' })
  } catch (e) {
    throw Error(e.name === 'TimeoutError' ? '连接测试超时' : '无法连接供应商：' + e.message)
  }
  if (!response.ok) throw Error('连接测试失败（HTTP ' + response.status + '），请检查协议、模型和密钥')
  return { ok: true, status: response.status, latencyMs: Date.now() - started, model, api }
}
