// 手机远程（Wyrm Remote）companion：仅回环 127.0.0.1 的独立 JSON 服务，只服务用户显式分享的单个本地会话。
// 安全边界：默认不监听（仅 remote_start 后开启）；无 /state /api / 文件 / 终端 / 凭据 / 配置 / 审批 / 提权入口；
// 手机仅可读该会话纯文本对话与忙碌状态、发送需桌面确认的纯文本提示（非斜杠命令）、按 runId 精确停止该次运行；
// 配对码一次性（默认 5 分钟）且绝不出现在状态/SSE/日志；token 仅内存、高熵、随分享撤销；分享默认 8h 且不持久化。
import http from 'node:http'
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'

const DEFAULT_PORT = 4319
const DEFAULT_PAIR_TTL_MS = 5 * 60 * 1000
const MAX_PAIR_TTL_MS = 5 * 60 * 1000
const DEFAULT_SHARE_TTL_MS = 8 * 60 * 60 * 1000
const MAX_SHARE_TTL_MS = 8 * 60 * 60 * 1000
const MAX_BODY_BYTES = 64 * 1024
const MAX_TEXT_CHARS = 4000
const MAX_REQUEST_ID_CHARS = 100
const MAX_RUN_ID_CHARS = 100
const MAX_CODE_CHARS = 200
const MAX_MESSAGES = 50
const MAX_MESSAGE_CHARS = 4000
const MAX_TOTAL_CHARS = 20000
const MAX_SEEN_REQUESTS = 200
const SEEN_TTL_MS = 60 * 60 * 1000
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  pragma: 'no-cache',
  'x-content-type-options': 'nosniff',
}
const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const onlyKeys = (obj, allowed) => Object.keys(obj).every((k) => allowed.includes(k))
const sha256 = (text) => createHash('sha256').update(String(text)).digest()
const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  return timingSafeEqual(sha256(a), sha256(b))
}
const charLen = (s) => Array.from(s).length
const clipChars = (s, n) => Array.from(s).slice(0, n).join('')

function configuredPort() {
  const raw = Number(process.env.WYRM_REMOTE_PORT)
  return Number.isInteger(raw) && raw > 0 && raw <= 65535 ? raw : DEFAULT_PORT
}
function envTtl(name, fallback, max) {
  const raw = Number(process.env[name])
  if (!Number.isFinite(raw) || raw <= 0) return fallback
  return Math.min(max, Math.max(500, Math.floor(raw)))
}

export function createMobileCompanion({
  onUpdate = () => {},
  getSession,
  isBusy,
  getRunId,
  stopRun,
  acceptPrompt,
  getPermissionMode = () => '',
  log = () => {},
} = {}) {
  const pairTtlMs = envTtl('WYRM_REMOTE_PAIR_TTL_MS', DEFAULT_PAIR_TTL_MS, MAX_PAIR_TTL_MS)
  const shareTtlMs = envTtl('WYRM_REMOTE_SHARE_TTL_MS', DEFAULT_SHARE_TTL_MS, MAX_SHARE_TTL_MS)
  const state = {
    server: null,
    port: configuredPort(),
    enabled: false,
    sessionId: null,
    paired: false,
    token: null,
    code: null,
    codeExpiresAt: 0,
    expiresAt: 0,
    pending: null, // { requestId, text, at }
    seen: new Map(), // requestId → { state: 'pending'|'accepted'|'rejected', at }
    timers: [],
    rate: new Map(),
  }

  function publicStatus() {
    return {
      enabled: state.enabled,
      sessionId: state.enabled ? state.sessionId : null,
      port: state.port,
      paired: state.enabled && state.paired,
      expiresAt: state.enabled ? state.expiresAt : null,
      pending: state.enabled && state.pending ? { requestId: state.pending.requestId, text: state.pending.text } : null,
    }
  }
  // SSE 只发最小状态（不含手机消息原文/配对码/令牌）；D 收到后自行 remote_status 取待确认文本。
  function publicEvent() {
    const status = publicStatus()
    return {
      enabled: status.enabled, sessionId: status.sessionId, port: status.port,
      paired: status.paired, expiresAt: status.expiresAt, hasPending: !!status.pending,
    }
  }
  function emitUpdate() {
    try { onUpdate(publicEvent()) } catch {}
  }
  function clearTimers() {
    for (const timer of state.timers) { try { clearTimeout(timer) } catch {} }
    state.timers = []
  }
  function resetShare() {
    clearTimers()
    state.enabled = false
    state.sessionId = null
    state.paired = false
    state.token = null
    state.code = null
    state.codeExpiresAt = 0
    state.expiresAt = 0
    state.pending = null
    state.seen.clear()
    state.rate.clear()
  }
  function expireIfNeeded() {
    if (state.enabled && Date.now() >= state.expiresAt) {
      void stop()
      return true
    }
    return false
  }
  async function stop() {
    const wasEnabled = state.enabled
    const server = state.server
    state.server = null
    resetShare()
    if (server) {
      await new Promise((resolve) => {
        try { server.close(() => resolve()) } catch { resolve() }
        try { server.closeAllConnections?.() } catch {}
        setTimeout(resolve, 1500).unref?.()
      })
    }
    if (wasEnabled) emitUpdate()
    return publicStatus()
  }
  async function revoke(sessionId) {
    if (state.enabled && state.sessionId === sessionId) return await stop()
    return publicStatus()
  }
  function allowRate(bucket, limit, windowMs = 60_000) {
    const now = Date.now()
    const list = (state.rate.get(bucket) || []).filter((t) => now - t < windowMs)
    if (list.length >= limit) { state.rate.set(bucket, list); return false }
    list.push(now)
    state.rate.set(bucket, list)
    return true
  }

  async function start(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) throw Error('请先选择要分享的会话')
    if (state.enabled) {
      if (state.sessionId !== sessionId) throw Error('已有其他会话正在分享，请先停止')
      // 同一会话重新开启：轮换配对码并撤销旧 token/pending（监听保持）。
      state.paired = false
      state.token = null
      state.pending = null
      state.seen.clear()
      state.expiresAt = Date.now() + shareTtlMs
      state.code = randomBytes(24).toString('base64url')
      state.codeExpiresAt = Math.min(Date.now() + pairTtlMs, state.expiresAt)
      state.timers.push(setTimeout(() => expireIfNeeded(), Math.max(1, state.expiresAt - Date.now())).unref?.())
      emitUpdate()
      return { ...publicStatus(), pairingCode: state.code }
    }
    const port = configuredPort()
    const server = http.createServer((req, res) => { void handle(req, res).catch(() => send(res, 500, { error: '服务器内部错误' })) })
    server.headersTimeout = 10_000
    server.requestTimeout = 15_000
    server.keepAliveTimeout = 5_000
    server.maxHeadersCount = 40
    await new Promise((resolve, reject) => {
      const onError = (error) => { server.removeListener('listening', onListening); reject(Error('远程服务端口不可用：' + port + '（' + (error?.code || '监听失败') + '）')) }
      const onListening = () => { server.removeListener('error', onError); resolve() }
      server.once('error', onError)
      server.once('listening', onListening)
      try { server.listen(port, '127.0.0.1') } catch (error) { server.removeListener('error', onError); reject(Error('远程服务端口不可用：' + port)) }
    })
    resetShare()
    state.server = server
    state.port = port
    state.enabled = true
    state.sessionId = sessionId
    state.paired = false
    state.token = null
    state.expiresAt = Date.now() + shareTtlMs
    state.code = randomBytes(24).toString('base64url')
    state.codeExpiresAt = Math.min(Date.now() + pairTtlMs, state.expiresAt)
    state.timers.push(setTimeout(() => expireIfNeeded(), Math.max(1, state.expiresAt - Date.now())).unref?.())
    emitUpdate()
    return { ...publicStatus(), pairingCode: state.code }
  }

  function pendingStatus() {
    return state.pending ? { requestId: state.pending.requestId, text: state.pending.text } : null
  }
  async function decide({ sessionId, requestId, accept } = {}) {
    if (expireIfNeeded()) throw Error('远程分享已过期或已停止')
    if (!state.enabled) throw Error('远程分享未开启')
    if (sessionId !== state.sessionId) throw Error('该待确认消息不属于当前分享会话')
    if (!state.pending || state.pending.requestId !== requestId) throw Error('待确认消息已过期或已处理')
    const pending = state.pending
    if (accept === true) {
      // 确认时再次校验（会话权限/空闲/恢复锁/文本）；完全访问等不可执行情形直接拒绝并清 pending，
      // 其它临时失败（运行中/恢复锁）保留 pending 供桌面稍后重试或拒绝。
      try {
        acceptPrompt(state.sessionId, pending.text)
      } catch (error) {
        if (error?.rejectPending === true) {
          state.pending = null
          state.seen.set(requestId, { state: 'rejected', at: Date.now() })
          pruneSeen()
          emitUpdate()
        }
        throw error
      }
      state.pending = null
      state.seen.set(requestId, { state: 'accepted', at: Date.now() })
      pruneSeen()
      emitUpdate()
      return { ok: true, requestId, accepted: true }
    }
    state.pending = null
    state.seen.set(requestId, { state: 'rejected', at: Date.now() })
    pruneSeen()
    emitUpdate()
    return { ok: true, requestId, accepted: false }
  }
  function pruneSeen() {
    const now = Date.now()
    for (const [id, entry] of state.seen) {
      if (now - entry.at > SEEN_TTL_MS) state.seen.delete(id)
    }
    while (state.seen.size > MAX_SEEN_REQUESTS) {
      const first = state.seen.keys().next().value
      state.seen.delete(first)
    }
  }

  function projectMessages(session) {
    const list = Array.isArray(session?.messages) ? session.messages : []
    const visible = list.filter((m) =>
      m && (m.role === 'user' || m.role === 'assistant') && !m.steering &&
      typeof m.text === 'string' && m.text.trim().length > 0)
    let truncated = false
    const slice = visible.slice(-MAX_MESSAGES)
    if (slice.length < visible.length) truncated = true
    const picked = []
    let total = 0
    for (let i = slice.length - 1; i >= 0; i--) {
      let text = slice[i].text
      if (charLen(text) > MAX_MESSAGE_CHARS) { text = clipChars(text, MAX_MESSAGE_CHARS); truncated = true }
      if (total + text.length > MAX_TOTAL_CHARS) { truncated = true; break }
      picked.push({ role: slice[i].role, text })
      total += text.length
    }
    picked.reverse()
    return { messages: picked, truncated }
  }

  function send(res, status, body) {
    if (res.writableEnded || res.destroyed) return
    const text = JSON.stringify(body)
    res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }
  async function readJsonBody(req) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) return { error: '请求体过大', status: 413 }
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    let parsed
    try { parsed = JSON.parse(raw || '{}') } catch { return { error: '请求格式无效', status: 400 } }
    if (!plainObject(parsed)) return { error: '请求格式无效', status: 400 }
    return { body: parsed }
  }
  function authorized(req) {
    const header = req.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
    const supplied = header.slice(7).trim()
    if (!state.paired || !state.token) return false
    return safeEqual(supplied, state.token)
  }

  async function handle(req, res) {
    // 仅回环来源；拒绝浏览器跨源（Origin/Sec-Fetch）、升级与非 JSON 请求。
    const remote = req.socket?.remoteAddress || ''
    if (!LOOPBACK.has(remote)) return send(res, 403, { error: '仅允许本机回环连接' })
    if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined || req.headers['sec-fetch-mode'] !== undefined || req.headers['sec-fetch-dest'] !== undefined || req.headers.referer !== undefined) {
      return send(res, 403, { error: '不接受浏览器跨源请求' })
    }
    if (req.headers.upgrade !== undefined) return send(res, 400, { error: '不支持的连接类型' })
    if (expireIfNeeded()) return send(res, 404, { error: '远程分享未开启或已停止' })
    if (!state.enabled) return send(res, 404, { error: '远程分享未开启或已停止' })
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    if (url.search) return send(res, 400, { error: '不接受查询参数' })
    if (!allowRate('all', 300)) return send(res, 429, { error: '请求过于频繁，请稍后再试' })

    if (pathname === '/v1/pair') {
      if (req.method !== 'POST') return send(res, 405, { error: '方法不支持' })
      if (!allowRate('pair', 10)) return send(res, 429, { error: '请求过于频繁，请稍后再试' })
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return send(res, 415, { error: '仅支持 JSON 请求' })
      const parsed = await readJsonBody(req)
      if (parsed.error) return send(res, parsed.status, { error: parsed.error })
      if (!onlyKeys(parsed.body, ['code']) || typeof parsed.body.code !== 'string' || !parsed.body.code || parsed.body.code.length > MAX_CODE_CHARS) {
        return send(res, 400, { error: '请求格式无效' })
      }
      if (!state.code || !state.codeExpiresAt || Date.now() > state.codeExpiresAt) {
        return send(res, 401, { error: '配对码已过期或已使用，请在电脑上重新开启分享' })
      }
      if (!safeEqual(parsed.body.code, state.code)) {
        return send(res, 401, { error: '配对码无效' })
      }
      // 一次性：配对成功即失效；单一客户端。
      state.code = null
      state.codeExpiresAt = 0
      state.token = randomBytes(32).toString('base64url')
      state.paired = true
      emitUpdate()
      return send(res, 200, { token: state.token, expiresAt: state.expiresAt })
    }

    if (!authorized(req)) return send(res, 401, { error: '未配对或令牌无效' })
    if (!allowRate('auth', 240)) return send(res, 429, { error: '请求过于频繁，请稍后再试' })
    const session = typeof getSession === 'function' ? getSession(state.sessionId) : null
    if (!session) return send(res, 410, { error: '会话已不可用' })

    if (pathname === '/v1/session') {
      if (req.method !== 'GET') return send(res, 405, { error: '方法不支持' })
      const busy = !!isBusy(state.sessionId)
      const runId = busy && typeof getRunId === 'function' ? (getRunId(state.sessionId) || null) : null
      const { messages, truncated } = projectMessages(session)
      return send(res, 200, {
        title: typeof session.title === 'string' ? session.title.slice(0, 200) : '',
        busy, runId, messages, truncated, pending: !!state.pending,
      })
    }

    if (pathname === '/v1/prompt') {
      if (req.method !== 'POST') return send(res, 405, { error: '方法不支持' })
      if (!allowRate('prompt', 20)) return send(res, 429, { error: '请求过于频繁，请稍后再试' })
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return send(res, 415, { error: '仅支持 JSON 请求' })
      const parsed = await readJsonBody(req)
      if (parsed.error) return send(res, parsed.status, { error: parsed.error })
      const { body } = parsed
      if (!onlyKeys(body, ['text', 'requestId'])) return send(res, 400, { error: '不支持修改权限或配置' })
      if (typeof body.requestId !== 'string' || !body.requestId.trim() || body.requestId.length > MAX_REQUEST_ID_CHARS || /[\u0000-\u001f\u007f]/.test(body.requestId)) {
        return send(res, 400, { error: '缺少或无效的请求 ID' })
      }
      if (typeof body.text !== 'string') return send(res, 400, { error: '消息内容无效' })
      const text = body.text.trim()
      if (!text || charLen(text) > MAX_TEXT_CHARS) return send(res, 400, { error: '消息需为 1 至 ' + MAX_TEXT_CHARS + ' 个字符' })
      if (text.startsWith('/')) return send(res, 400, { error: '手机端不支持斜杠命令' })
      const requestId = body.requestId
      const seen = state.seen.get(requestId)
      if (seen) {
        if (seen.state === 'pending' || seen.state === 'accepted') return send(res, 200, { ok: true })
        return send(res, 409, { error: '该消息已被桌面拒绝，请重新发送' })
      }
      if (state.pending) return send(res, 409, { error: '已有待确认消息，请等待电脑处理' })
      if (isBusy(state.sessionId)) return send(res, 409, { error: '会话正在运行，请等待完成或先停止' })
      if (getPermissionMode(state.sessionId) === 'full') {
        return send(res, 409, { error: '该会话为完全访问模式，手机远程仅同步普通对话（只读/询问/计划），请先在电脑上调整会话权限后再发送' })
      }
      state.pending = { requestId, text, at: Date.now() }
      state.seen.set(requestId, { state: 'pending', at: Date.now() })
      pruneSeen()
      emitUpdate()
      return send(res, 200, { ok: true })
    }

    if (pathname === '/v1/stop') {
      if (req.method !== 'POST') return send(res, 405, { error: '方法不支持' })
      if (!allowRate('stop', 30)) return send(res, 429, { error: '请求过于频繁，请稍后再试' })
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return send(res, 415, { error: '仅支持 JSON 请求' })
      const parsed = await readJsonBody(req)
      if (parsed.error) return send(res, parsed.status, { error: parsed.error })
      const { body } = parsed
      if (!onlyKeys(body, ['runId']) || typeof body.runId !== 'string' || !body.runId || body.runId.length > MAX_RUN_ID_CHARS) {
        return send(res, 400, { error: '请求格式无效' })
      }
      try {
        stopRun(state.sessionId, body.runId)
      } catch (error) {
        return send(res, 409, { error: error?.message || '运行已变化或已结束' })
      }
      return send(res, 200, { ok: true })
    }

    return send(res, 404, { error: '未找到' })
  }

  function status() {
    expireIfNeeded()
    return publicStatus()
  }
  return { status, start, stop, revoke, decide, pendingStatus }
}
