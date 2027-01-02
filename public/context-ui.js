// Context & project-memory UI (v1.0 first wave, D-owned independent module).
// Pure render helpers + a mountable project-memory panel. Backend actions are injected;
// no hidden state, no network access, no memory content in context-usage snapshots.
;(() => {
  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const icon = (name) => (typeof window.icon === 'function' ? window.icon(name) : '')
  const localIcons = (root) => { try { if (typeof window.localIcons === 'function') window.localIcons(root) } catch {} }
  const num = (value) => {
    if (value == null || value === '') return null
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  const formatTokens = (value) => {
    const n = num(value)
    if (n == null) return '未知'
    if (n < 1000) return String(n)
    const unit = n >= 1000000 ? 1000000 : 1000
    return Number((n / unit).toFixed(unit === 1000 ? 1 : 2)) + (unit === 1000 ? 'K' : 'M')
  }
  const formatChars = (value) => {
    const n = num(value)
    return n == null ? '未知' : String(Math.max(0, Math.floor(n))) + ' 字符'
  }
  const formatTime = (value) => {
    const n = num(value)
    if (n == null || n <= 0) return ''
    try { return new Date(n).toLocaleString('zh-CN') } catch { return '' }
  }
  const charCount = (text) => Array.from(String(text || '')).length
  const sourceLabel = (source) => ({
    project: '项目设置', 'project-local': '项目本地设置', session: '会话偏好',
    global: '全局设置（所有项目）', default: '默认值', unknown: '来源未知',
  })[source] || (source ? String(source) : '来源未知')

  function renderUsageDetails(usage, options = {}) {
    const u = usage && typeof usage === 'object' ? usage : {}
    const draft = !!options.draft
    const win = u.window && typeof u.window === 'object' ? u.window : {}
    const tokens = (u.tokenUsage && typeof u.tokenUsage === 'object' ? u.tokenUsage : null) ||
      (u.tokens && typeof u.tokens === 'object' ? u.tokens : {})
    const chars = u.chars && typeof u.chars === 'object' ? u.chars : {}
    const instr = chars.instructions && typeof chars.instructions === 'object' ? chars.instructions : null
    const memory = chars.memory && typeof chars.memory === 'object' ? chars.memory : null
    const compaction = u.compaction && typeof u.compaction === 'object' ? u.compaction : null
    const pinned = Array.isArray(u.pinned) ? u.pinned : []
    const unknowns = Array.isArray(u.unknowns) ? u.unknowns : []
    const out = []
    const windowKnown = win.windowKnown !== undefined ? win.windowKnown === true : (win.known !== undefined ? win.known === true : (u.contextWindow != null || win.contextWindow != null))
    const windowValue = win.contextWindow != null ? win.contextWindow : u.contextWindow
    const tokenSource = tokens.source || (u.measured ? 'provider' : (num(tokens.estimated) != null || u.tokens != null ? 'estimated' : 'unknown'))
    const sourceText = { provider: '模型实测', estimated: '本地估算', unknown: '未知' }[tokenSource] || String(tokenSource)
    const percent = num(tokens.percent != null ? tokens.percent : u.percent)
    if (draft) {
      out.push('<p class="ctx-ui-hint">草稿尚未发送；发送第一条消息后可查看真实模型窗口、规则/记忆来源与压缩状态。</p>')
      return '<div class="ctx-ui">' + out.join('') + '</div>'
    }
    out.push('<section class="ctx-ui-section" data-ctx-ui="window">' +
      '<div class="ctx-ui-row"><span>模型窗口</span><strong>' + (windowKnown && num(windowValue) != null ? formatTokens(windowValue) : '未知') + '</strong></div>' +
      '<div class="ctx-ui-row"><span>用量来源</span><span class="ctx-ui-tag">' + esc(sourceText) + '</span></div>' +
      '<div class="ctx-ui-row"><span>已用估算</span><strong>' + (percent == null ? '未知' : Math.round(percent) + '%') + '</strong></div>' +
      (windowKnown && num(windowValue) == null ? '<p class="ctx-ui-hint">当前模型未提供上下文窗口，不伪造数值。</p>' : '') +
      (tokenSource === 'unknown' ? '<p class="ctx-ui-hint">尚无 provider 实测或本地估算数据。</p>' : '') +
      '</section>')

    if (instr || memory) {
      const instrBudget = instr?.budget && typeof instr.budget === 'object' ? instr.budget : {}
      const memBudget = memory?.budget && typeof memory.budget === 'object' ? memory.budget : {}
      const memItems = Array.isArray(memory?.items) ? memory.items : []
      const memDiagnostics = Array.isArray(memory?.diagnostics) ? memory.diagnostics : []
      const instrDiagnostics = Array.isArray(instr?.diagnostics) ? instr.diagnostics : []
      let html = '<section class="ctx-ui-section" data-ctx-ui="chars"><h5>规则与记忆预算（字符，非 token）</h5>'
      if (instr) {
        const instrState = instr.enabled === true ? '已启用' : (instr.supported === false ? '暂不可用' : '未启用')
        html += '<div class="ctx-ui-row"><span>项目规则/插件</span><span class="ctx-ui-tag">' + esc(instrState) + '</span></div>' +
          '<div class="ctx-ui-row"><span>规则预算</span><strong>' + formatChars(instrBudget.used) + ' / ' + formatChars(instrBudget.max) + '</strong></div>' +
          (instr.enabled !== true ? '<p class="ctx-ui-hint">未授权或未启用：规则与插件指令不会发送给模型。</p>' : '') +
          (instr.supported === false && instr.reason ? '<p class="ctx-ui-hint">' + esc(instr.reason) + '</p>' : '') +
          (instrDiagnostics.length ? '<p class="ctx-ui-hint">规则诊断 ' + instrDiagnostics.length + ' 条（详情见项目规则页）。</p>' : '')
      }
      if (memory) {
        const memState = memory.enabled === true ? '已启用' : '未启用/未授权'
        html += '<div class="ctx-ui-row"><span>项目记忆</span><span class="ctx-ui-tag">' + esc(memState) + '</span></div>' +
          '<div class="ctx-ui-row"><span>记忆预算</span><strong>' + formatChars(memBudget.used) + ' / ' + formatChars(memBudget.max) + '</strong></div>'
        if (memItems.length) {
          html += '<ul class="ctx-ui-list">' + memItems.map((item) =>
            '<li><span class="grow ellipsis">' + esc(item?.title || item?.id || '未命名记忆') + '</span><small>' + formatChars(item?.chars) + '</small></li>').join('') + '</ul>'
        } else if (memory.enabled === true) {
          html += '<p class="ctx-ui-hint">尚未显式启用任何项目记忆。</p>'
        } else {
          html += '<p class="ctx-ui-hint">项目未授权或记忆未启用：不会读取或发送项目记忆。</p>'
        }
        if (memDiagnostics.length) html += '<p class="ctx-ui-hint">记忆诊断 ' + memDiagnostics.length + ' 条（详情见项目规则页）。</p>'
      }
      html += '</section>'
      out.push(html)
    }

    if (pinned.length) {
      out.push('<section class="ctx-ui-section" data-ctx-ui="pinned"><h5>已固定项</h5><ul class="ctx-ui-list">' +
        pinned.map((item) => {
          const tags = []
          const present = item?.presentInTranscript !== undefined ? item.presentInTranscript === true : item?.present === true
          if (item?.pendingNextTurn) tags.push('下轮生效')
          else if (present) tags.push(item?.source === 'stale-session' ? '旧会话段（下轮重建）' : '本轮已固定')
          else tags.push('未进入请求')
          if (item?.survivesCompaction === true) tags.push('压缩后保留')
          else if (item?.survivesCompaction === false) tags.push('压缩后不保留')
          return '<li><span class="grow ellipsis" title="' + esc(item?.source || '') + '">' + esc(item?.label || item?.kind || '固定项') + '</span>' +
            (item?.chars != null ? '<small>' + formatChars(item.chars) + '</small>' : '') +
            '<span class="ctx-ui-tag">' + esc(tags.join(' · ')) + '</span></li>'
        }).join('') + '</ul></section>')
    }

    if (compaction) {
      const threshold = num(compaction.thresholdTokens)
      const thresholdPercent = num(compaction.autoThresholdPercent)
      const measured = compaction.lastMeasured === true || compaction.providerAnchored === true
      const estimated = compaction.estimated === true
      out.push('<section class="ctx-ui-section" data-ctx-ui="compaction"><h5>压缩状态</h5>' +
        '<div class="ctx-ui-row"><span>自动阈值</span><strong>' +
        (thresholdPercent != null ? thresholdPercent + '%' : '未设置') + (threshold != null ? ' · ' + formatTokens(threshold) : '') + '</strong></div>' +
        '<div class="ctx-ui-row"><span>当前状态</span><span class="ctx-ui-tag">' +
        (compaction.afterCompaction ? '压缩后估算' : measured ? '最近一次实测' : estimated ? '本地估算' : '未知') + '</span></div>' +
        (compaction.hasSummary ? '<div class="ctx-ui-row"><span>历史摘要</span><span class="ctx-ui-tag">已有摘要</span></div>' : '') +
        '</section>')
    }

    if (unknowns.length) {
      out.push('<section class="ctx-ui-section" data-ctx-ui="unknowns"><h5>未知与未测量</h5><ul class="ctx-ui-list">' +
        unknowns.map((item) => '<li>' + esc(typeof item === 'string' ? item : item?.message || item?.label || '未知项') + '</li>').join('') +
        '</ul></section>')
    }
    return '<div class="ctx-ui">' + out.join('') + '</div>'
  }

  function memoryListHtml(state, opts) {
    const items = Array.isArray(state.items) ? state.items : []
    if (!items.length) return '<div class="ctx-ui-empty"><p>还没有项目记忆</p><small>人工创建可审阅的项目上下文；默认停用，显式启用后才随下一轮请求发送。</small></div>'
    return '<div class="ctx-ui-memory-list">' + items.map((item) => {
      const enabled = item.enabled === true
      const chars = charCount(item.content)
      const busy = state.busy === item.id
      return '<div class="ctx-ui-memory-row" data-ctx-memory-id="' + esc(item.id) + '">' +
        '<div class="grow"><div><b>' + esc(item.title || '未命名记忆') + '</b> <span class="tag ' + (enabled ? 'ok' : 'gray') + '">' + (enabled ? '已启用' : '已停用') + '</span></div>' +
        '<small>' + chars + ' 字符' + (formatTime(item.updatedAt) ? ' · 更新 ' + esc(formatTime(item.updatedAt)) : '') + '</small></div>' +
        '<div class="row">' +
        '<button type="button" class="btn outline tiny" data-ctx-memory-action="preview" data-ctx-memory-id="' + esc(item.id) + '"' + (busy ? ' disabled' : '') + '>预览</button>' +
        '<button type="button" class="btn outline tiny" data-ctx-memory-action="edit" data-ctx-memory-id="' + esc(item.id) + '"' + (busy ? ' disabled' : '') + '>编辑</button>' +
        '<button type="button" class="btn outline tiny" data-ctx-memory-action="toggle" data-ctx-memory-id="' + esc(item.id) + '"' + (busy ? ' disabled' : '') + '>' + (enabled ? '停用' : '启用') + '</button>' +
        '<button type="button" class="btn outline tiny danger" data-ctx-memory-action="delete" data-ctx-memory-id="' + esc(item.id) + '"' + (busy ? ' disabled' : '') + '>删除</button>' +
        '</div></div>'
    }).join('') + '</div>'
  }

  function renderMemorySection(state = {}, options = {}) {
    const s = state && typeof state === 'object' ? state : {}
    const projectEnabled = options.projectEnabled !== undefined ? options.projectEnabled === true : s.projectEnabled === true
    const supported = s.supported !== false
    const items = Array.isArray(s.items) ? s.items : []
    const budget = s.budget && typeof s.budget === 'object' ? s.budget : {}
    const used = num(budget.used) ?? 0
    const max = num(budget.max) ?? 0
    const diagnostics = Array.isArray(s.diagnostics) ? s.diagnostics : []
    const editing = s.editing && typeof s.editing === 'object' ? s.editing : null
    const preview = s.preview && typeof s.preview === 'object' ? s.preview : null
    const error = s.error ? String(s.error) : ''
    const loading = s.loading === true
    const root = s.root ? String(s.root) : ''
    const out = []
    out.push('<section class="ctx-ui-memory" data-ctx-memory>' +
      '<div class="ctx-ui-memory-head"><div class="grow"><h4>项目记忆</h4>' +
      '<p class="ctx-ui-hint">人工审阅，按当前环境与真实项目根隔离；不写项目仓库，不自动提取。未授权或停用的记忆不会发送给模型。</p></div>' +
      '<button type="button" class="btn outline tiny" data-ctx-memory-action="new"' + (!supported || loading || editing ? ' disabled' : '') + '>新建记忆</button></div>')
    if (root) out.push('<div class="ctx-ui-memory-scope"><code>' + esc(root) + '</code><span class="ctx-ui-tag">仅当前项目</span></div>')
    if (!supported) {
      out.push('<div class="ctx-ui-notice is-blocked">' + esc(s.reason || '当前环境或项目根暂不支持项目记忆。') + '</div>')
      out.push('</section>')
      return out.join('')
    }
    if (!projectEnabled) out.push('<div class="ctx-ui-notice is-blocked">项目规则尚未授权：可以管理项目记忆，但在项目规则启用前不会读取或发送给模型。</div>')
    else out.push('<div class="ctx-ui-notice is-info">记忆作为项目上下文数据随下一轮模型请求发送；修改下一轮生效，不提升系统或工具权限；停用或删除后下一轮不再发送，既有历史不修改。</div>')
    if (max > 0) {
      out.push('<div class="ctx-ui-memory-budget"><progress max="' + max + '" value="' + Math.min(used, max) + '" aria-label="项目记忆字符预算"></progress><span>' + formatChars(used) + ' / ' + formatChars(max) + '（字符预算）</span></div>')
    }
    if (loading && !items.length) out.push('<p class="ctx-ui-hint">正在读取项目记忆…</p>')
    if (error) out.push('<div class="ctx-ui-notice is-error" role="alert">' + esc(error) + '</div>')
    if (diagnostics.length) out.push('<ul class="ctx-ui-diagnostics">' + diagnostics.map((d) => '<li>' + esc(typeof d === 'string' ? d : d?.message || '') + '</li>').join('') + '</ul>')
    if (preview) {
      out.push('<section class="ctx-ui-memory-preview" data-ctx-memory-preview><div class="ctx-ui-memory-preview-head"><b>预览 · ' + esc(preview.title || '未命名记忆') + '</b>' +
        '<button type="button" class="btn outline tiny" data-ctx-memory-action="close-preview">关闭</button></div>' +
        '<pre>' + esc(preview.content || '') + '</pre>' +
        '<div class="row"><button type="button" class="btn outline tiny" data-ctx-memory-action="edit" data-ctx-memory-id="' + esc(preview.id) + '">编辑</button></div></section>')
    }
    if (editing) {
      out.push('<div class="ctx-ui-memory-editor" data-ctx-memory-form role="group" aria-label="编辑项目记忆">' +
        '<label>标题<input name="title" maxlength="120" required value="' + esc(editing.title || '') + '" placeholder="例如：部署注意事项"></label>' +
        '<label>内容<textarea name="content" rows="7" maxlength="65536" required placeholder="人工整理的项目上下文，将作为项目指令上下文发送">' + esc(editing.content || '') + '</textarea></label>' +
        '<label class="ctx-ui-memory-enabled"><input type="checkbox" name="enabled"' + (editing.enabled === true ? ' checked' : '') + '> 启用此记忆（默认停用；启用后随下一轮请求发送）</label>' +
        '<p class="ctx-ui-hint">保存仅写入 Wyrm 用户数据区；不会写入项目仓库。未启用或删除后下一轮不再发送。</p>' +
        '<div class="row ctx-ui-memory-editor-actions"><button type="button" class="btn outline tiny" data-ctx-memory-action="cancel">取消</button>' +
        '<button type="button" class="btn primary tiny" data-ctx-memory-action="save"' + (s.busy === 'save' ? ' disabled' : '') + '>' + (s.busy === 'save' ? '保存中…' : '保存记忆') + '</button></div>' +
        '</div>')
    } else {
      out.push(memoryListHtml(s, options))
    }
    out.push('</section>')
    return out.join('')
  }

  function mountMemory(root, options = {}) {
    if (!root || typeof root.addEventListener !== 'function') return null
    const actions = options.actions || {}
    const owner = options.owner || {}
    const call = (name, ...args) => {
      const fn = actions[name]
      if (typeof fn !== 'function') return Promise.reject(Error('项目记忆操作不可用：' + name))
      return Promise.resolve(fn(...args))
    }
    const state = {
      ownerKey: options.ownerKey || '',
      supported: options.supported !== false,
      projectEnabled: options.projectEnabled === true,
      root: options.root || '',
      reason: options.reason || '',
      items: [],
      budget: { used: 0, max: 0 },
      diagnostics: [],
      loading: false,
      loaded: false,
      error: '',
      busy: '',
      editing: null,
      editingBaseline: null,
      preview: null,
      seq: 0,
    }
    if (options.initialState && options.initialState.ownerKey === state.ownerKey) {
      const initial = options.initialState
      for (const key of ['supported', 'projectEnabled', 'root', 'reason', 'items', 'budget', 'diagnostics', 'loaded', 'editing', 'editingBaseline', 'preview']) {
        if (initial[key] !== undefined) state[key] = initial[key]
      }
      state.loading = false
      state.busy = ''
      state.error = initial.error || ''
    }
    const render = () => {
      root.innerHTML = renderMemorySection(state, { projectEnabled: state.projectEnabled })
      localIcons(root)
    }
    const notify = (message) => { try { if (typeof options.onChange === 'function') options.onChange(message) } catch {} }
    const dirty = () => {
      if (!state.editing || !state.editingBaseline) return false
      return state.editing.title !== state.editingBaseline.title || state.editing.content !== state.editingBaseline.content || state.editing.enabled !== state.editingBaseline.enabled
    }
    const confirmDiscard = () => {
      if (!dirty()) return true
      if (typeof window.confirm !== 'function') return true
      return window.confirm('当前记忆编辑尚未保存，放弃修改？')
    }
    const applyResult = (result) => {
      if (!result || typeof result !== 'object') return
      if (Array.isArray(result.items)) state.items = result.items
      if (result.budget && typeof result.budget === 'object') state.budget = result.budget
      if (Array.isArray(result.diagnostics)) state.diagnostics = result.diagnostics
      if (result.supported !== undefined) state.supported = result.supported !== false
      if (result.enabled !== undefined) state.projectEnabled = result.enabled === true
      if (result.root !== undefined) state.root = result.root || ''
      if (result.reason !== undefined) state.reason = result.reason || ''
    }
    async function refresh() {
      if (!state.supported) { render(); return state }
      const seq = ++state.seq
      state.loading = true
      state.error = ''
      render()
      try {
        const result = await call('list', owner)
        if (seq !== state.seq) return state
        applyResult(result)
      } catch (error) {
        if (seq !== state.seq) return state
        state.error = error?.message || String(error)
      } finally {
        if (seq === state.seq) { state.loading = false; state.loaded = true; render() }
      }
      return state
    }
    function openEditor(item = null) {
      if (dirty() && !confirmDiscard()) return
      const base = item
        ? { id: item.id, title: item.title || '', content: item.content || '', enabled: item.enabled === true }
        : { id: '', title: '', content: '', enabled: false }
      state.editing = { ...base }
      state.editingBaseline = { ...base }
      state.preview = null
      state.error = ''
      render()
      const input = root.querySelector('[data-ctx-memory-form] input[name="title"]')
      if (input && typeof input.focus === 'function') input.focus({ preventScroll: true })
    }
    function closeEditor(force = false) {
      if (!force && !confirmDiscard()) return
      state.editing = null
      state.editingBaseline = null
      state.error = ''
      render()
    }
    async function saveEditing() {
      if (!state.editing || state.busy === 'save') return
      const payload = {
        ...owner,
        ...(state.editing.id ? { memoryId: state.editing.id } : {}),
        title: String(state.editing.title || '').trim(),
        content: String(state.editing.content || ''),
        enabled: state.editing.enabled === true,
      }
      if (!payload.title) { state.error = '请填写记忆标题'; render(); return }
      if (!payload.content.trim()) { state.error = '请填写记忆内容'; render(); return }
      const seq = ++state.seq
      state.busy = 'save'
      state.error = ''
      render()
      try {
        await call('save', payload)
        if (seq !== state.seq) return
        state.editing = null
        state.editingBaseline = null
        state.busy = ''
        await refresh()
        notify(payload.enabled ? '已保存并启用记忆（下一轮生效）' : '已保存记忆（默认停用）')
      } catch (error) {
        if (seq !== state.seq) return
        state.busy = ''
        state.error = '保存失败：' + (error?.message || String(error))
        render()
      }
    }
    async function toggle(id, enabled) {
      if (state.busy) return
      const seq = ++state.seq
      state.busy = id
      state.error = ''
      render()
      try {
        await call('setEnabled', { ...owner, memoryId: id, enabled })
        if (seq !== state.seq) return
        state.busy = ''
        await refresh()
        notify(enabled ? '已启用记忆（下一轮生效）' : '已停用记忆（下一轮不再发送）')
      } catch (error) {
        if (seq !== state.seq) return
        state.busy = ''
        state.error = '操作失败：' + (error?.message || String(error))
        render()
      }
    }
    async function remove(id) {
      if (state.busy) return
      if (typeof window.confirm === 'function' && !window.confirm('删除这条项目记忆？删除后下一轮不再发送，既有历史不修改。')) return
      const seq = ++state.seq
      state.busy = id
      state.error = ''
      render()
      try {
        await call('remove', { ...owner, memoryId: id })
        if (seq !== state.seq) return
        state.busy = ''
        if (state.preview?.id === id) state.preview = null
        if (state.editing?.id === id) { state.editing = null; state.editingBaseline = null }
        await refresh()
        notify('已删除记忆（下一轮不再发送）')
      } catch (error) {
        if (seq !== state.seq) return
        state.busy = ''
        state.error = '删除失败：' + (error?.message || String(error))
        render()
      }
    }
    const onClick = async (event) => {
      const button = event.target?.closest?.('[data-ctx-memory-action]')
      if (!button) return
      const action = button.dataset.ctxMemoryAction
      const id = button.dataset.ctxMemoryId || ''
      const item = id ? state.items.find((entry) => entry.id === id) : null
      if (action === 'new') openEditor(null)
      else if (action === 'edit') {
        const target = item || (state.preview ? state.items.find((entry) => entry.id === state.preview.id) : null)
        if (target) openEditor(target)
      } else if (action === 'preview') {
        if (!item) return
        state.preview = { id: item.id, title: item.title || '', content: item.content || '' }
        state.editing = null
        state.editingBaseline = null
        render()
      } else if (action === 'close-preview') { state.preview = null; render() }
      else if (action === 'cancel') closeEditor(false)
      else if (action === 'save') await saveEditing()
      else if (action === 'toggle') { if (item) await toggle(item.id, item.enabled !== true) }
      else if (action === 'delete') { if (item) await remove(item.id) }
    }
    const onInput = (event) => {
      if (!state.editing || !event.target?.closest?.('[data-ctx-memory-form]')) return
      const name = event.target.name
      if (name === 'title') state.editing.title = event.target.value
      else if (name === 'content') state.editing.content = event.target.value
      else if (name === 'enabled') state.editing.enabled = event.target.checked
    }
    const onChange = (event) => {
      if (!state.editing || !event.target?.closest?.('[data-ctx-memory-form]')) return
      if (event.target.name === 'enabled') state.editing.enabled = event.target.checked
    }
    const onSubmit = async (event) => {
      if (!event.target?.matches?.('[data-ctx-memory-form]')) return
      event.preventDefault()
      await saveEditing()
    }
    const onKeydown = (event) => {
      if (event.key === 'Escape' && state.editing) {
        event.preventDefault()
        closeEditor(false)
      }
    }
    root.addEventListener('click', onClick)
    root.addEventListener('input', onInput)
    root.addEventListener('change', onChange)
    root.addEventListener('submit', onSubmit)
    root.addEventListener('keydown', onKeydown)
    render()
    return {
      refresh,
      state: () => ({ ...state }),
      openEditor,
      closeEditor,
      destroy() {
        root.removeEventListener('click', onClick)
        root.removeEventListener('input', onInput)
        root.removeEventListener('change', onChange)
        root.removeEventListener('submit', onSubmit)
        root.removeEventListener('keydown', onKeydown)
      },
    }
  }

  window.ContextUI = {
    version: 1,
    renderUsageDetails,
    renderMemorySection,
    mountMemory,
  }
})()
