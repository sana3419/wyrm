// Desktop remote-session sharing UI (D, dual-end release).
// Memory-only state: pairing codes/tokens are never written to storage or logs.
;(() => {
  const MAX_POLL_MS = 1500
  const remoteState = {
    sessionId: '',
    dialogSessionId: '',
    dialogOpen: false,
    dialogNotice: '',
    status: null,
    pairingCode: '',
    pairingExpiresAt: null,
    loading: false,
    error: '',
    busyAction: '',
    actionSeq: 0,
    refreshSeq: 0,
    refreshInFlight: 0,
    pollTimer: null,
    modalBound: false,
  }
  const escapeHtml = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const ic = (name) => (typeof icon === 'function' ? icon(name) : '')
  const makeBtn = (action, text, cls = 'outline tiny', value = '', title = '') => {
    if (typeof btn === 'function') return btn(action, text, cls, value, title)
    return '<button type="button" class="btn ' + cls + '" data-a="' + escapeHtml(action) + '" data-v="' + escapeHtml(value) + '" title="' + escapeHtml(title) + '" aria-label="' + escapeHtml(title) + '">' + text + '</button>'
  }
  const notify = (message) => { try { if (typeof toast === 'function') toast(message) } catch {} }
  const getModal = () => document.getElementById('modal')
  const hasActions = () => {
    try { return Array.isArray(data?.actions) && data.actions.includes('remote_status') && data.actions.includes('remote_start') && data.actions.includes('remote_stop') && data.actions.includes('remote_decide') } catch { return false }
  }
  const sessionTitle = (sid) => {
    try { return data?.sessions?.find((x) => x.id === sid)?.title || sid || '当前会话' } catch { return sid || '当前会话' }
  }
  const sessionFull = (sid) => {
    try {
      const item = data?.sessions?.find((x) => x.id === sid)
      if (!item) return false
      const pref = item.preferences || {}
      const mode = Object.prototype.hasOwnProperty.call(pref, 'permissionMode') && pref.permissionMode != null ? pref.permissionMode : data?.config?.mode
      return mode === 'full'
    } catch { return false }
  }
  const fmtTime = (ts) => {
    const n = Number(ts)
    if (!Number.isFinite(n) || n <= 0) return ''
    try { return new Date(n).toLocaleTimeString('zh-CN', { hour12: false }) } catch { return '' }
  }
  const expired = (ts) => {
    const n = Number(ts)
    return Number.isFinite(n) && n > 0 && n <= Date.now()
  }
  const codeExpiresAt = () => {
    const s = remoteState.status || {}
    return Number(s.pairingExpiresAt || s.codeExpiresAt || remoteState.pairingExpiresAt) || 0
  }
  const shareExpiresAt = () => Number(remoteState.status?.expiresAt) || 0
  const isActive = () => remoteState.status?.enabled === true && !!remoteState.sessionId
  const activeStatus = () => (isActive() ? remoteState.status : null)

  function stopPolling() {
    if (remoteState.pollTimer) clearInterval(remoteState.pollTimer)
    remoteState.pollTimer = null
  }
  function startPolling() {
    if (remoteState.pollTimer) return
    remoteState.pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void refreshStatus(remoteState.sessionId, { poll: true })
    }, MAX_POLL_MS)
  }
  function clearShareState() {
    stopPolling()
    remoteState.actionSeq++
    remoteState.refreshSeq++
    remoteState.refreshInFlight = 0
    remoteState.sessionId = ''
    remoteState.status = null
    remoteState.pairingCode = ''
    remoteState.pairingExpiresAt = null
    remoteState.busyAction = ''
    remoteState.loading = false
    remoteState.error = ''
  }
  function applyStatus(result, requestedId = '') {
    if (!result || typeof result !== 'object') return
    if (result.enabled === true) {
      const sid = result.sessionId || requestedId || remoteState.sessionId
      if (!sid) return
      remoteState.sessionId = sid
      remoteState.status = result
      if (!remoteState.dialogSessionId) remoteState.dialogSessionId = sid
      if (result.paired === true) remoteState.pairingCode = ''
      remoteState.loading = false
      startPolling()
      return
    }
    // Status for a non-shared dialog target must not clear an active share of another session.
    if (remoteState.sessionId && requestedId && remoteState.sessionId !== requestedId) return
    clearShareState()
  }
  async function refreshStatus(sessionId, { poll = false, force = false } = {}) {
    const target = sessionId || remoteState.sessionId || remoteState.dialogSessionId
    if (!target || !hasActions()) return remoteState.status
    if (remoteState.refreshInFlight && !force) return remoteState.status
    const token = ++remoteState.refreshSeq
    remoteState.refreshInFlight = token
    if (!poll) {
      remoteState.loading = true
      remoteState.error = ''
      renderAll()
    }
    try {
      const result = await api('remote_status', { id: target })
      if (token !== remoteState.refreshSeq) return remoteState.status
      applyStatus(result, target)
      renderAll()
      return remoteState.status
    } catch (error) {
      if (token !== remoteState.refreshSeq) return remoteState.status
      const message = error?.message || String(error)
      const missing = /不存在|已删除|回收站|归档|无效/.test(message)
      if (missing) {
        clearShareState()
        remoteState.error = message
      } else if (!poll) {
        remoteState.loading = false
        remoteState.error = message
      }
      renderAll()
      return null
    } finally {
      if (remoteState.refreshInFlight === token) remoteState.refreshInFlight = 0
    }
  }

  async function start(sessionId) {
    const target = sessionId || remoteState.dialogSessionId || (typeof id !== 'undefined' ? id : '')
    if (!target || target === 'draft') {
      notify('请先选择会话后再开启手机分享')
      return { ok: false, error: '请先选择会话' }
    }
    if (!hasActions()) {
      remoteState.error = '当前后台版本未提供手机分享接口'
      renderAll()
      return { ok: false, error: remoteState.error }
    }
    if (remoteState.busyAction) return { ok: false, error: '正在处理中' }
    const action = ++remoteState.actionSeq
    remoteState.busyAction = 'start'
    remoteState.error = ''
    renderAll()
    try {
      const result = await api('remote_start', { id: target })
      if (action !== remoteState.actionSeq) return { ok: false, error: '已过期' }
      remoteState.refreshSeq++
      remoteState.refreshInFlight = 0
      remoteState.sessionId = result?.sessionId || target
      remoteState.dialogSessionId = remoteState.sessionId
      remoteState.status = result && typeof result === 'object' ? result : null
      remoteState.pairingCode = typeof result?.pairingCode === 'string' ? result.pairingCode : ''
      remoteState.pairingExpiresAt = Number(result?.pairingExpiresAt || result?.codeExpiresAt) || 0
      remoteState.loading = false
      remoteState.error = ''
      startPolling()
      notify('已开启手机分享')
      renderAll()
      return { ok: true, status: remoteState.status }
    } catch (error) {
      if (action !== remoteState.actionSeq) return { ok: false, error: '已过期' }
      const message = error?.message || String(error)
      remoteState.error = message
      notify('开启分享失败：' + message)
      return { ok: false, error: message }
    } finally {
      if (action === remoteState.actionSeq) remoteState.busyAction = ''
      renderAll()
    }
  }
  async function stop(sessionId) {
    const target = sessionId || remoteState.sessionId || remoteState.dialogSessionId
    if (!target || !hasActions()) return { ok: false, error: '未在分享' }
    const action = ++remoteState.actionSeq
    remoteState.busyAction = 'stop'
    remoteState.error = ''
    renderAll()
    try {
      await api('remote_stop', { id: target })
      if (action !== remoteState.actionSeq) {
        if (!remoteState.sessionId && !remoteState.status) return { ok: true }
        return { ok: false, error: '已过期' }
      }
      clearShareState()
      remoteState.dialogNotice = ''
      notify('已停止手机分享')
      renderAll()
      return { ok: true }
    } catch (error) {
      if (action !== remoteState.actionSeq) return { ok: false, error: '已过期' }
      const message = error?.message || String(error)
      if (/不存在|已删除|回收站|归档/.test(message)) clearShareState()
      remoteState.error = message
      notify('停止分享失败：' + message)
      renderAll()
      return { ok: false, error: message }
    } finally {
      if (action === remoteState.actionSeq) remoteState.busyAction = ''
      renderAll()
    }
  }
  async function decide(requestId, accept) {
    const sessionId = remoteState.sessionId
    if (!sessionId || !requestId || remoteState.busyAction) return { ok: false, error: '请求已失效' }
    const action = ++remoteState.actionSeq
    remoteState.busyAction = accept ? 'accept' : 'reject'
    remoteState.error = ''
    renderAll()
    try {
      await api('remote_decide', { id: sessionId, requestId, accept: accept === true })
      if (action !== remoteState.actionSeq) return { ok: false, error: '已过期' }
      notify(accept === true ? '已允许手机请求，将按当前会话权限执行' : '已拒绝手机请求')
      remoteState.busyAction = ''
      await refreshStatus(sessionId, { poll: true, force: true })
      return { ok: true }
    } catch (error) {
      if (action !== remoteState.actionSeq) return { ok: false, error: '已过期' }
      const message = error?.message || String(error)
      remoteState.error = message
      notify('处理手机请求失败：' + message)
      return { ok: false, error: message }
    } finally {
      if (action === remoteState.actionSeq) remoteState.busyAction = ''
      renderAll()
    }
  }
  // SSE remote_updated carries only hasPending (never the pending text or code/token): merge minimal
  // share state and force a fresh status read so the exact pending request can be shown.
  function onServerUpdate(payload) {
    if (!payload || typeof payload !== 'object') return
    if (payload.enabled !== true) {
      clearShareState()
      renderAll()
      return
    }
    const sid = typeof payload.sessionId === 'string' ? payload.sessionId : ''
    if (!sid) return
    if (remoteState.sessionId && remoteState.sessionId !== sid) clearShareState()
    remoteState.sessionId = sid
    if (!remoteState.dialogSessionId) remoteState.dialogSessionId = sid
    const previous = remoteState.status && typeof remoteState.status === 'object' ? remoteState.status : {}
    const hasPending = payload.hasPending === true || !!payload.pending?.requestId
    remoteState.status = {
      ...previous,
      enabled: true, sessionId: sid, port: payload.port ?? previous.port,
      paired: payload.paired === true, expiresAt: payload.expiresAt ?? previous.expiresAt,
      pending: hasPending ? (payload.pending || previous.pending || null) : null,
    }
    remoteState.loading = false
    startPolling()
    renderAll()
    void refreshStatus(sid, { poll: true, force: true })
  }

  async function copyCode() {
    if (!remoteState.pairingCode) {
      notify('当前没有可复制的配对码')
      return false
    }
    if (expired(codeExpiresAt())) {
      notify('配对码已过期，请停止后重新开启分享')
      return false
    }
    try {
      if (!navigator.clipboard?.writeText) throw Error('当前环境不支持访问剪贴板')
      await navigator.clipboard.writeText(remoteState.pairingCode)
      notify('已复制配对码')
      return true
    } catch (error) {
      notify('复制配对码失败：' + (error?.message || String(error)))
      return false
    }
  }

  function statusTagHtml(status) {
    if (!status) return ''
    if (status.pending?.requestId) return '<span class="tag warn">待确认</span>'
    if (status.paired === true) return '<span class="tag ok">手机已连接</span>'
    if (expired(shareExpiresAt())) return '<span class="tag gray">已过期</span>'
    return '<span class="tag gray">等待配对</span>'
  }
  function pendingHtml(status, compact = false) {
    const pending = status?.pending
    if (!pending?.requestId) return ''
    const text = String(pending.text || '')
    const busy = remoteState.busyAction
    return '<div class="remote-pending' + (compact ? ' is-compact' : '') + '">' +
      '<div class="remote-pending-head"><b>手机请求待确认</b><span class="remote-pending-text" title="' + escapeHtml(text) + '">' + escapeHtml(text) + '</span></div>' +
      '<div class="remote-actions">' +
      makeBtn('remoteaccept', ic('check') + '允许发送', 'primary tiny', pending.requestId, '允许发送这条手机请求（按当前会话权限执行）') +
      makeBtn('remotereject', ic('x') + '拒绝', 'outline tiny danger', pending.requestId, '拒绝这条手机请求') +
      '</div>' +
      (compact ? '' : '<p class="hint">确认前不会启动任务；批准后仍按当前会话的常规权限与工具审批执行，不会自动批准。</p>') +
      '</div>'
  }
  function pairingHtml(status) {
    if (status.paired === true) return '<div class="remote-paired">' + ic('check') + '<span>手机已连接；配对码已一次性失效。</span></div>'
    const code = remoteState.pairingCode
    const codeExpired = expired(codeExpiresAt())
    if (!code) {
      return '<div class="remote-code-empty"><p class="hint">当前分享未持有配对码（配对码仅在开启时显示，不写入存储）。如手机尚未配对，请停止分享后重新开启。</p></div>'
    }
    return '<div class="remote-pairing">' +
      '<div class="remote-code-row"><code id="remotePairingCode" class="remote-code" aria-label="配对码">' + escapeHtml(code) + '</code>' +
      makeBtn('remotecopy', ic('copy') + '复制配对码', 'outline tiny', '', '复制配对码（不写入存储或日志）') + '</div>' +
      '<p class="hint">配对码一次性有效，5 分钟内使用；配对成功后立即失效。请通过私网 HTTPS 或 SSH 回环转发访问本机，不要公网暴露。</p>' +
      (codeExpired ? '<p class="hint error">配对码已过期，请停止分享后重新开启。</p>' : '') +
      '</div>'
  }
  function dialogHtml() {
    const active = activeStatus()
    const sid = active ? remoteState.sessionId : (remoteState.dialogSessionId || (typeof id !== 'undefined' ? id : ''))
    const title = sessionTitle(sid)
    const busy = remoteState.busyAction
    const error = remoteState.error ? '<div class="remote-notice is-error" role="alert">' + escapeHtml(remoteState.error) + '</div>' : ''
    const notice = remoteState.dialogNotice ? '<div class="remote-notice">' + escapeHtml(remoteState.dialogNotice) + '</div>' : ''
    if (!hasActions()) {
      return '<div class="remote-dialog">' + error + '<div class="remote-notice is-error">当前后台版本未提供手机分享接口，请更新后台后重试。</div>' + privacyHtml() + '</div>'
    }
    if (active) {
      const shareExpired = expired(shareExpiresAt())
      const pending = active.pending?.requestId
      return '<div class="remote-dialog" data-remote-active="true">' + error + notice +
        '<div class="remote-head"><div class="grow"><b>' + escapeHtml(title) + '</b><small>仅分享此会话 · 手机只能读取纯文本消息并发送待确认文本/停止</small></div>' + statusTagHtml(active) + '</div>' +
        '<div class="remote-meta"><span>监听 <code>127.0.0.1:' + escapeHtml(active.port || '') + '</code></span><span>分享有效期至 ' + escapeHtml(fmtTime(shareExpiresAt()) || '—') + '</span></div>' +
        (sessionFull(remoteState.sessionId) ? '<div class="remote-notice is-error">当前会话为完全访问模式：手机只能查看纯文本与停止，提交消息会被拒绝。</div>' : '') +
        (shareExpired ? '<div class="remote-notice is-error">分享已过期；请停止或重新开启。</div>' : '') +
        pairingHtml(active) +
        (pending ? pendingHtml(active) : '<p class="hint">当前没有待确认的手机请求；新请求会显示在这里和页面角落，确认前不会启动任务。</p>') +
        '<div class="remote-actions">' +
        makeBtn('remoterefresh', ic('refresh-cw') + '刷新状态', 'outline tiny', '', '刷新分享状态') +
        makeBtn('remotestop', ic('shield-off') + '停止分享', 'outline tiny danger', remoteState.sessionId, '立即停止手机分享并撤销手机连接') +
        '</div>' +
        privacyHtml() + '</div>'
    }
    if (!sid || sid === 'draft') {
      return '<div class="remote-dialog">' + error + '<div class="remote-notice">请先选择会话后再开启手机分享。</div>' + privacyHtml() + '</div>'
    }
    if (remoteState.loading) return '<div class="remote-dialog"><div class="remote-loading">' + ic('loader-circle') + '<span>正在读取分享状态…</span></div></div>'
    return '<div class="remote-dialog" data-remote-active="false">' + error + notice +
      '<div class="remote-head"><div class="grow"><b>' + escapeHtml(title) + '</b><small>仅分享当前会话；默认关闭，开启后仅本机 127.0.0.1 监听</small></div><span class="tag gray">未分享</span></div>' +
      (sessionFull(sid) ? '<div class="remote-notice is-error">当前会话为完全访问模式：手机只能查看纯文本与停止，提交消息会被拒绝。</div>' : '') +
      '<div class="remote-actions">' +
      makeBtn('remotestart', ic('smartphone') + '开启手机分享', 'primary', sid, '开启当前会话的手机分享') +
      '</div>' +
      privacyHtml() + '</div>'
  }
  function privacyHtml() {
    return '<div class="remote-privacy"><b>连接与隐私说明</b><ul>' +
      '<li>手机版仅连接用户明确选定的当前会话：读取正常可见的纯文本消息与忙碌状态，发送文本需桌面确认，停止仅停止该次运行。</li>' +
      '<li>服务仅监听本机 127.0.0.1:4319，不监听公网；请自行使用私网 HTTPS 转发（如 Tailscale Serve，禁止 Funnel）或 SSH 回环端口转发，桌面正常启动不要求 VPN。</li>' +
      '<li>不向手机暴露 /state、/api、文件、终端、凭据、配置、审批、提权或运行时管理；手机请求不会自动批准，仍受本机权限与工具审批约束。</li>' +
      '<li>配对码/令牌只保存在内存，不写入浏览器存储、会话或日志；停止分享、超时、删除/归档会话或桌面重启后立即撤销。</li>' +
      '</ul></div>'
  }
  function renderDialog() {
    if (!remoteState.dialogOpen) return
    const el = document.getElementById('remoteDialog')
    if (!el) return
    const active = document.activeElement
    const focusKey = active && el.contains(active) ? (active.dataset?.a || active.dataset?.remoteFocus || '') : ''
    el.innerHTML = dialogHtml()
    try { if (typeof localIcons === 'function') localIcons(el) } catch {}
    if (focusKey) {
      const target = el.querySelector('[data-a="' + CSS.escape(focusKey) + '"]')
      if (target && !target.disabled) target.focus({ preventScroll: true })
    }
  }
  function dockHtml() {
    const status = activeStatus()
    if (!status) return ''
    const pending = status.pending
    const title = sessionTitle(remoteState.sessionId)
    return '<div class="remote-dock-head"><b>手机分享中</b>' + statusTagHtml(status) + '</div>' +
      '<small class="remote-dock-target">' + escapeHtml(title) + ' · 127.0.0.1:' + escapeHtml(status.port || '') + '</small>' +
      (pending?.requestId ? pendingHtml(status, true) : '') +
      '<div class="remote-actions">' +
      makeBtn('remoteopen', ic('panel-right') + '查看', 'outline tiny', remoteState.sessionId, '查看手机分享详情') +
      makeBtn('remotestop', ic('shield-off') + '停止分享', 'outline tiny danger', remoteState.sessionId, '立即停止手机分享') +
      '</div>'
  }
  function renderDock() {
    const existing = document.getElementById('remoteDock')
    if (!isActive() || remoteState.dialogOpen) {
      existing?.remove()
      return
    }
    let dock = existing
    if (!dock) {
      dock = document.createElement('div')
      dock.id = 'remoteDock'
      dock.className = 'remote-dock'
      dock.setAttribute('role', 'status')
      dock.setAttribute('aria-live', 'polite')
      const host = document.getElementById('layout') || document.body
      host.appendChild(dock)
    }
    const focusKey = dock.contains(document.activeElement) ? (document.activeElement?.dataset?.a || '') : ''
    dock.innerHTML = dockHtml()
    try { if (typeof localIcons === 'function') localIcons(dock) } catch {}
    if (focusKey) {
      const target = dock.querySelector('[data-a="' + CSS.escape(focusKey) + '"]')
      if (target && !target.disabled) target.focus({ preventScroll: true })
    }
  }
  function renderAll() {
    renderDialog()
    renderDock()
  }
  function bindModal() {
    if (remoteState.modalBound) return
    const modal = getModal()
    if (!modal || !modal.addEventListener) return
    remoteState.modalBound = true
    modal.addEventListener('close', () => {
      if (!remoteState.dialogOpen) return
      remoteState.dialogOpen = false
      remoteState.dialogNotice = ''
      renderDock()
    })
  }
  function openDialog(sessionId) {
    bindModal()
    const requested = sessionId || (typeof id !== 'undefined' ? id : '')
    if (isActive() && requested && requested !== remoteState.sessionId) {
      remoteState.dialogNotice = '当前正在分享另一会话；请先停止后再开启所选会话。'
      remoteState.dialogSessionId = remoteState.sessionId
    } else {
      remoteState.dialogNotice = ''
      remoteState.dialogSessionId = isActive() ? remoteState.sessionId : requested
    }
    const modal = getModal()
    if (!(remoteState.dialogOpen && modal?.open)) {
      if (typeof show !== 'function') {
        notify('分享对话框不可用')
        return
      }
      show('分享到手机', '<div id="remoteDialog" class="remote-dialog"></div>', '关闭', async () => {})
    }
    remoteState.dialogOpen = true
    remoteState.error = ''
    renderAll()
    if (remoteState.dialogSessionId && remoteState.dialogSessionId !== 'draft') {
      if (isActive()) void refreshStatus(remoteState.sessionId, { poll: true })
      else void refreshStatus(remoteState.dialogSessionId)
    }
  }
  function augmentSessionMenu(sessionId) {
    if (!sessionId || !hasActions()) return
    const menu = document.querySelector('.ctx-menu')
    if (!menu || menu.querySelector('[data-a="remoteshare"]')) return
    const active = isActive() && remoteState.sessionId === sessionId
    const divider = document.createElement('div')
    divider.className = 'menu-divider'
    divider.setAttribute('role', 'separator')
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'menu-item'
    item.dataset.a = 'remoteshare'
    item.dataset.v = sessionId
    item.innerHTML = ic('smartphone') + '<span class="menu-copy"><span>' + (active ? '管理手机分享…' : '分享到手机…') + '</span></span>'
    const dividers = menu.querySelectorAll('.menu-divider')
    const last = dividers[dividers.length - 1]
    if (last) last.before(divider, item)
    else menu.append(divider, item)
    try { if (typeof localIcons === 'function') localIcons(menu) } catch {}
  }
  function sync() {
    bindModal()
    renderAll()
  }
  window.RemoteUI = {
    openDialog,
    augmentSessionMenu,
    sync,
    start,
    stop,
    decide,
    copyCode,
    refresh: () => refreshStatus(remoteState.sessionId || remoteState.dialogSessionId, { poll: false, force: true }),
    onServerUpdate,
    state: () => ({
      sessionId: remoteState.sessionId,
      dialogSessionId: remoteState.dialogSessionId,
      dialogOpen: remoteState.dialogOpen,
      status: remoteState.status ? { ...remoteState.status } : null,
      pairingCode: remoteState.pairingCode,
      pairingExpiresAt: remoteState.pairingExpiresAt,
      loading: remoteState.loading,
      error: remoteState.error,
      busyAction: remoteState.busyAction,
      actionSeq: remoteState.actionSeq,
      refreshSeq: remoteState.refreshSeq,
      refreshInFlight: remoteState.refreshInFlight,
      polling: !!remoteState.pollTimer,
    }),
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (typeof document.visibilityState !== 'undefined' && document.visibilityState === 'visible' && isActive()) void refreshStatus(remoteState.sessionId, { poll: true })
    })
  }
})()
