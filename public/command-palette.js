// A · v1.0 第一波：工作台命令面板 + 输入区 @ 项目文件引用（独立模块，window.CommandPalette / window.FileMention）。
// 复用现有动作、菜单、设置页与已授权文件/附件管道；不新建平行执行器，不抢占 Ctrl+K、输入法与普通编辑快捷键。
;(() => {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '')
  const modLabel = isMac ? '⌘' : 'Ctrl+'
  const RECENT_KEY = 'wyrmCommandRecent'
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const hasSession = () => typeof s !== 'undefined' && !!s
  const isDraft = () => typeof draft !== 'undefined' && !!draft
  const isBrowsing = () => typeof mode !== 'undefined' && mode !== 'chat'
  const busy = () => typeof data !== 'undefined' && Array.isArray(data?.busy) && data.busy.includes(typeof id !== 'undefined' ? id : '')
  const activeEl = () => (typeof document !== 'undefined' ? document.activeElement : null)
  function clickSel(sel) {
    const el = document.querySelector(sel)
    if (!el || el.disabled) return false
    el.click()
    return true
  }
  // 触发既有 app.js 动作（仅用于不依赖锚点定位的动作，如打开对话框/面板切换）。
  function runAction(a, v = '') {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.a = a
    if (v !== '') b.dataset.v = String(v)
    b.hidden = true
    document.body.append(b)
    b.click()
    b.remove()
  }
  function openProjectRules() {
    if (typeof currentProjectTarget !== 'function') return
    const target = currentProjectTarget()
    if (!target || !target.sessionId) return toast('请先选择会话后再设置项目规则')
    if (typeof window.SettingsUI?.openProjectRules === 'function') {
      window.SettingsUI.openProjectRules({ sessionId: target.sessionId, cwd: target.cwd, environmentId: target.environmentId })
      return
    }
    if (typeof openSettingsPanel === 'function') openSettingsPanel('rules')
  }
  function lastTurn() {
    if (typeof turnRanges !== 'function' || !hasSession()) return null
    const turns = turnRanges()
    return turns.length ? turns[turns.length - 1] : null
  }
  const okAvail = () => ({ ok: true })
  const needSession = (extra) => () => {
    if (!hasSession()) return { ok: false, reason: '请先打开会话' }
    if (extra) return extra()
    return { ok: true }
  }
  const needChat = (extra) => () => {
    if (!hasSession()) return { ok: false, reason: '请先打开会话' }
    if (isBrowsing()) return { ok: false, reason: '请先返回会话视图' }
    if (extra) return extra()
    return { ok: true }
  }
  const needRealSession = (extra) => () => {
    if (!hasSession()) return { ok: false, reason: '请先打开会话' }
    if (isDraft()) return { ok: false, reason: '草稿/未选会话不适用' }
    if (isBrowsing()) return { ok: false, reason: '请先返回会话视图' }
    if (extra) return extra()
    return { ok: true }
  }

  function commandList() {
    return [
      // 会话
      { id: 'session.new', group: '会话', label: '新建会话', icon: 'square-pen', keywords: '新建 会话 草稿 空白 new session', shortcut: modLabel + 'K', run: () => startDraft(undefined, true) },
      { id: 'session.search', group: '会话', label: '搜索会话', icon: 'search', keywords: '搜索 会话 查找 search', run: () => openDirectory('search') },
      { id: 'session.rename', group: '会话', label: '重命名当前会话', icon: 'pencil', keywords: '重命名 标题 会话 rename', available: needRealSession(), run: () => runAction('renamesession', id) },
      { id: 'session.menu', group: '会话', label: '会话选项（分支/导出/归档…）', icon: 'ellipsis', keywords: '会话 选项 分支 导出 归档 删除 menu', available: needChat(), run: () => clickSel('#top [data-a="more"]') },
      // 模型
      { id: 'model.pick', group: '模型', label: '选择模型与思考强度', icon: 'cpu', keywords: '模型 切换 思考 强度 推理 model thinking effort', available: needChat(), run: () => clickSel('#actions [data-a="models"]') },
      { id: 'model.settings', group: '模型', label: '模型与供应商设置', icon: 'settings-2', keywords: '模型 供应商 设置 api key provider', run: () => openSettingsPanel('models') },
      // 终端
      { id: 'terminal.panel', group: '终端', label: '打开终端面板', icon: 'terminal', keywords: '终端 terminal 命令 shell', available: needChat(), run: () => { if (!clickSel('#inspector [data-a="panel"][data-v="terminal"]')) runAction('panel', 'terminal') } },
      // 文件
      { id: 'files.panel', group: '文件', label: '打开文件面板', icon: 'folder', keywords: '文件 面板 目录 files', available: needChat(), run: () => { if (!clickSel('#inspector [data-a="panel"][data-v="files"]')) runAction('panel', 'files') } },
      { id: 'files.mention', group: '文件', label: '引用项目文件（@）', icon: 'file-plus', keywords: '文件 引用 @ mention attach 附件', available: needChat(), run: () => mentionCommand() },
      // 变更
      { id: 'changes.panel', group: '变更', label: '打开变更页', icon: 'git-compare-arrows', keywords: '变更 diff 修改 文件 changes', available: needChat(), run: () => { if (!clickSel('#inspector [data-a="panel"][data-v="changes"]')) runAction('panel', 'changes') } },
      { id: 'changes.review', group: '变更', label: '审阅本轮文件变更', icon: 'columns-2', keywords: '审阅 本轮 变更 并排 diff review', available: needRealSession(), run: () => { const t = lastTurn(); if (t) openCheckpointPanel({ start: t.start, review: true }) } },
      { id: 'checkpoints.open', group: '变更', label: '检查点…', icon: 'bookmark', keywords: '检查点 恢复 checkpoint 快照', available: needRealSession(), run: () => { const t = lastTurn(); openCheckpointPanel(t ? { start: t.start } : {}) } },
      // 计划
      { id: 'plan.overview', group: '计划', label: '打开执行计划概览', icon: 'list-checks', keywords: '计划 执行 概览 plan overview', available: needChat(), run: () => { if (!clickSel('#inspector [data-a="panel"][data-v="overview"]')) runAction('panel', 'overview') } },
      { id: 'plan.create', group: '计划', label: '创建或编辑执行计划', icon: 'list-plus', keywords: '计划 创建 编辑 plan', available: needRealSession(), run: () => runAction('plan') },
      // 上下文
      { id: 'context.view', group: '上下文', label: '查看上下文用量', icon: 'gauge', keywords: '上下文 用量 token 窗口 context', available: needRealSession(() => (s.model ? { ok: true } : { ok: false, reason: '当前会话未选择模型' })), run: () => { if (!clickSel('#actions .context-btn')) toast('当前会话未选择模型') } },
      { id: 'context.compact', group: '上下文', label: '立即压缩上下文', icon: 'archive', keywords: '压缩 上下文 compact 摘要', available: needRealSession(() => (busy() ? { ok: false, reason: '运行中请等待完成' } : { ok: true })), run: () => runAction('compactnow') },
      // 项目规则
      { id: 'project.rules', group: '项目规则', label: '打开当前项目规则', icon: 'shield', keywords: '项目 规则 配置 授权 指令 agents project rules', available: needRealSession(), run: openProjectRules },
      // 工作流
      { id: 'flows.dir', group: '工作流', label: '打开工作流目录', icon: 'workflow', keywords: '工作流 目录 flows', run: () => openDirectory('flows') },
      { id: 'flows.canvas', group: '工作流', label: '打开 Flow 画布', icon: 'pen-line', keywords: '工作流 画布 flow 编辑 canvas', run: () => { if (typeof window.openFlowCanvas === 'function') void window.openFlowCanvas((typeof current === 'function' && current()?.id) || (data?.workflows?.[0]?.id)); else toast('画布组件未加载') } },
      { id: 'flows.run', group: '工作流', label: '运行当前工作流', icon: 'play', keywords: '运行 工作流 flow run', available: () => (isBrowsing() && mode === 'flows' && typeof current === 'function' && current() ? { ok: true } : { ok: false, reason: '请先在工作流目录选择工作流' }), run: () => runAction('run') },
      // 其他
      { id: 'settings.open', group: '其他', label: '打开设置', icon: 'settings-2', keywords: '设置 偏好 settings', run: () => openSettingsPanel('general') },
      { id: 'skills.dir', group: '其他', label: '打开技能目录', icon: 'blocks', keywords: '技能 skill 目录', run: () => openDirectory('skills') },
      { id: 'mcp.dir', group: '其他', label: '打开 MCP 服务器目录', icon: 'plug-zap', keywords: 'mcp 服务器 目录', run: () => openDirectory('mcp') },
    ]
  }
  function mentionCommand() {
    const el = typeof input !== 'undefined' ? input : document.querySelector('#input')
    if (!el) return
    el.focus()
    const pos = el.selectionStart ?? el.value.length
    const before = el.value.slice(0, pos), after = el.value.slice(pos)
    const needSpace = before && !/\s$/.test(before)
    el.value = before + (needSpace ? ' ' : '') + '@' + after
    const caret = before.length + (needSpace ? 1 : 0) + 1
    el.setSelectionRange?.(caret, caret)
    if (typeof el.oninput === 'function') el.oninput()
  }
  function loadRecent() {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
      return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []
    } catch { return [] }
  }
  function saveRecent(cmdId) {
    const list = [cmdId, ...loadRecent().filter((x) => x !== cmdId)].slice(0, 8)
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)) } catch {}
  }

  // ── 命令面板 UI ───────────────────────────────────────────────────────────
  let root = null, inputEl = null, listEl = null, prevFocus = null, openState = false, view = [], activeIndex = 0, seq = 0
  function ensureDom() {
    if (root) return
    root = document.createElement('div')
    root.className = 'cmd-palette'
    root.hidden = true
    root.innerHTML = '<div class="cmd-panel" role="dialog" aria-modal="true" aria-label="命令面板">' +
      '<div class="cmd-search">' + icon('search') + '<input type="text" class="cmd-input" autocomplete="off" spellcheck="false" placeholder="搜索命令（会话、模型、终端、文件、变更、计划、上下文、项目规则、工作流…）" aria-label="搜索命令"></div>' +
      '<div class="cmd-list" role="listbox" aria-label="命令列表"></div>' +
      '<div class="cmd-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 运行</span><span><kbd>Esc</kbd> 关闭</span><span class="grow"></span><span>' + esc(modLabel + 'Shift+P') + '</span></div></div>'
    document.body.append(root)
    inputEl = root.querySelector('.cmd-input')
    listEl = root.querySelector('.cmd-list')
    localIcons(root)
    inputEl.addEventListener('input', () => { activeIndex = 0; render() })
    inputEl.addEventListener('keydown', onKey)
    root.addEventListener('mousedown', (e) => { if (e.target === root) { e.preventDefault(); close(true) } })
    listEl.addEventListener('click', (e) => {
      const row = e.target.closest?.('[data-cmd-id]')
      if (!row || row.disabled) return
      runCommand(row.dataset.cmdId)
    })
    listEl.addEventListener('mousemove', (e) => {
      const row = e.target.closest?.('[data-cmd-id]')
      if (!row || row.disabled) return
      const idx = view.findIndex((x) => x.cmd.id === row.dataset.cmdId)
      if (idx >= 0 && idx !== activeIndex) { activeIndex = idx; paintActive() }
    })
  }
  function queryMatches(cmd, q) {
    if (!q) return true
    const hay = (cmd.label + ' ' + cmd.group + ' ' + cmd.id + ' ' + (cmd.keywords || '')).toLowerCase()
    return q.toLowerCase().split(/\s+/).filter(Boolean).every((part) => hay.includes(part))
  }
  function computeView() {
    const q = inputEl.value.trim()
    const all = commandList()
    const avail = (cmd) => {
      try { return typeof cmd.available === 'function' ? cmd.available() : { ok: true } } catch { return { ok: true } }
    }
    const rows = []
    if (!q) {
      const recent = loadRecent()
      for (const cmdId of recent) {
        const cmd = all.find((c) => c.id === cmdId)
        if (!cmd) continue
        rows.push({ cmd, avail: avail(cmd), recent: true })
      }
      for (const cmd of all) if (!rows.some((r) => r.cmd.id === cmd.id)) rows.push({ cmd, avail: avail(cmd) })
    } else {
      for (const cmd of all) if (queryMatches(cmd, q)) rows.push({ cmd, avail: avail(cmd) })
    }
    return rows
  }
  function render() {
    if (!root || root.hidden) return
    const my = ++seq
    view = computeView()
    // 默认选中第一个可用项（最近使用里不可用的也跳过）
    if (!view[activeIndex]?.avail?.ok) {
      const firstOk = view.findIndex((r) => r.avail?.ok)
      activeIndex = firstOk >= 0 ? firstOk : 0
    }
    if (my !== seq) return
    if (!view.length) {
      listEl.innerHTML = '<p class="cmd-empty">没有匹配的命令</p>'
      return
    }
    let html = ''
    let lastGroup = ''
    view.forEach((row, idx) => {
      const { cmd, avail } = row
      const group = row.recent ? '最近使用' : cmd.group
      if (group !== lastGroup) { html += '<div class="cmd-group" role="presentation">' + esc(group) + '</div>'; lastGroup = group }
      const disabled = !avail?.ok
      html += '<button type="button" class="cmd-item' + (idx === activeIndex ? ' active' : '') + (disabled ? ' disabled' : '') + '" role="option" aria-selected="' + (idx === activeIndex) + '"' +
        (disabled ? ' disabled aria-disabled="true"' : '') + ' data-cmd-id="' + esc(cmd.id) + '">' +
        '<span class="cmd-ico">' + icon(cmd.icon || 'command') + '</span>' +
        '<span class="cmd-copy"><span class="cmd-label">' + esc(cmd.label) + '</span><small>' + esc(disabled ? (avail.reason || '当前不可用') : cmd.group) + '</small></span>' +
        (cmd.shortcut ? '<kbd class="cmd-key">' + esc(cmd.shortcut) + '</kbd>' : '') +
        '</button>'
    })
    listEl.innerHTML = html
    localIcons(listEl)
  }
  function paintActive() {
    for (const row of listEl.querySelectorAll('[data-cmd-id]')) {
      const idx = view.findIndex((x) => x.cmd.id === row.dataset.cmdId)
      row.classList.toggle('active', idx === activeIndex)
      row.setAttribute('aria-selected', String(idx === activeIndex))
    }
    listEl.querySelector('.cmd-item.active')?.scrollIntoView({ block: 'nearest' })
  }
  function move(delta) {
    if (!view.length) return
    const enabled = view.map((r, i) => (r.avail?.ok ? i : -1)).filter((i) => i >= 0)
    if (!enabled.length) return
    const cur = enabled.indexOf(activeIndex)
    const next = cur < 0 ? (delta > 0 ? 0 : enabled.length - 1) : (cur + delta + enabled.length) % enabled.length
    activeIndex = enabled[next]
    paintActive()
  }
  function runCommand(cmdId) {
    const row = view.find((r) => r.cmd.id === cmdId)
    if (!row) return
    if (!row.avail?.ok) { if (row.avail?.reason) toast(row.avail.reason); return }
    saveRecent(cmdId)
    close(false)
    try {
      const ret = row.cmd.run()
      if (ret && typeof ret.catch === 'function') ret.catch((e) => toast((e && e.message) || String(e)))
    } catch (e) { toast((e && e.message) || String(e)) }
  }
  function onKey(e) {
    if (e.isComposing) return
    if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); move(1); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); move(-1); return }
    if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); activeIndex = 0; move(0); return }
    if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); const n = view.length; if (n) { activeIndex = n - 1; move(-1); } return }
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation()
      const row = view[activeIndex]
      if (row) runCommand(row.cmd.id)
      return
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true) }
  }
  function open(opts = {}) {
    if (typeof modal !== 'undefined' && modal?.open) return false
    ensureDom()
    if (openState) return true
    prevFocus = activeEl()
    openState = true
    root.hidden = false
    inputEl.value = typeof opts.query === 'string' ? opts.query : ''
    activeIndex = 0
    render()
    requestAnimationFrame(() => { inputEl.focus({ preventScroll: true }); inputEl.select?.() })
    return true
  }
  function close(restoreFocus = true) {
    if (!openState) return
    openState = false
    if (root) root.hidden = true
    if (restoreFocus) {
      const target = prevFocus && prevFocus.isConnected ? prevFocus : (typeof input !== 'undefined' ? input : null)
      target?.focus?.({ preventScroll: true })
    }
    prevFocus = null
  }
  const toggle = () => (openState ? close(true) : open())

  // ── 输入区 @ 项目文件引用（复用 list_files 授权读取 + attAddWorkspaceFile 附件管道）──
  let mention = null // { start, end, query, owner, items, index, loading, error, seq }
  let mentionSeq = 0
  const ownerKey = () => (typeof id !== 'undefined' ? String(id ?? '') : '')
  const relPath = (p) => {
    let out = String(p || '').replace(/\\/g, '/')
    const cwd = String((typeof s !== 'undefined' && s?.cwd) || '').replace(/\\/g, '/').replace(/\/+$/, '')
    if (cwd && out.startsWith(cwd + '/')) out = out.slice(cwd.length + 1)
    return out.replace(/^\.\//, '')
  }
  function mentionToken() {
    const el = typeof input !== 'undefined' ? input : document.querySelector('#input')
    if (!el) return null
    const pos = el.selectionStart ?? el.value.length
    const before = el.value.slice(0, pos)
    const m = /(^|[\s(])@([^\s@]*)$/.exec(before)
    if (!m) return null
    return { start: pos - m[2].length - 1, end: pos, query: m[2] }
  }
  function closeMention(clearList = false) {
    mention = null
    mentionSeq++
    if (clearList) { const box = document.querySelector('#suggest'); if (box) box.innerHTML = '' }
  }
  async function loadMention(query, owner) {
    const seq = ++mentionSeq
    const cut = query.lastIndexOf('/')
    const dir = cut >= 0 ? query.slice(0, cut) : ''
    const filter = (cut >= 0 ? query.slice(cut + 1) : query).toLowerCase()
    if (!mention) return
    mention.loading = true
    mention.error = ''
    renderMention()
    try {
      const res = await api('list_files', { relativePath: dir || '.' }, owner)
      if (seq !== mentionSeq || owner !== ownerKey() || !mention) return
      const items = (res?.items || [])
        .filter((x) => x && (x.kind === 'directory' || x.kind === 'file'))
        .filter((x) => !filter || String(x.name || '').toLowerCase().includes(filter))
        .slice(0, 40)
      mention.items = items
      mention.index = Math.min(mention.index, Math.max(0, items.length - 1))
      mention.loading = false
    } catch (e) {
      if (seq !== mentionSeq || owner !== ownerKey() || !mention) return
      mention.items = []
      mention.loading = false
      mention.error = (e && e.message) || '读取项目文件失败'
    }
    renderMention()
  }
  function renderMention() {
    const box = document.querySelector('#suggest')
    if (!box) return
    if (!mention) return
    const rows = mention.items || []
    let html = '<div class="fm-head"><span>' + icon('at-sign') + '引用项目文件</span><small>' + esc((typeof s !== 'undefined' && s?.cwd) || '') + '</small></div>'
    if (mention.loading && !rows.length) html += '<p class="fm-note">正在读取项目文件…</p>'
    else if (mention.error) html += '<p class="fm-note fm-err">' + esc(mention.error) + '</p>'
    else if (!rows.length) html += '<p class="fm-note">没有匹配的文件</p>'
    else {
      html += rows.map((item, i) => {
        const rel = relPath(item.path || item.name)
        const dirOnly = item.kind === 'directory'
        return '<button type="button" class="nav fm-item' + (i === mention.index ? ' active' : '') + '" data-fm-index="' + i + '" title="' + esc(rel) + '">' +
          icon(dirOnly ? 'folder' : 'file') + '<span class="ellipsis grow">' + esc(item.name || rel) + '</span>' +
          '<small>' + (dirOnly ? '目录' : rel) + '</small></button>'
      }).join('')
    }
    box.innerHTML = html
    localIcons(box)
  }
  function moveMention(delta) {
    if (!mention || !mention.items?.length) return
    const n = mention.items.length
    mention.index = (mention.index + delta + n) % n
    renderMention()
  }
  async function chooseMention(item) {
    if (!mention || !item) return
    const cur = mention
    const el = typeof input !== 'undefined' ? input : document.querySelector('#input')
    if (!el) return
    const rel = relPath(item.path || item.name)
    if (item.kind === 'directory') {
      const insert = '@' + rel.replace(/\/+$/, '') + '/'
      el.value = el.value.slice(0, cur.start) + insert + el.value.slice(cur.end)
      const caret = cur.start + insert.length
      mention = null
      el.setSelectionRange?.(caret, caret)
      if (typeof el.oninput === 'function') el.oninput()
      return
    }
    const before = el.value.slice(0, cur.start), after = el.value.slice(cur.end)
    const token = '@' + rel + ' '
    const nextValue = before + token + after
    el.value = nextValue
    const caret = before.length + token.length
    closeMention()
    el.setSelectionRange?.(caret, caret)
    if (typeof el.oninput === 'function') el.oninput()
    // 复用已授权工作区附件管道：显示所引用对象、可移除、按会话隔离、不自动发送。
    try {
      if (typeof attAddWorkspaceFile === 'function') {
        const existing = typeof attList === 'function' ? attList().find((x) => x && x.originalPath === rel && x.status !== 'error') : null
        if (!existing) await attAddWorkspaceFile(rel)
      }
    } catch (e) {
      toast('添加文件引用失败：' + ((e && e.message) || e))
    }
    if (el.value === nextValue && typeof input !== 'undefined' && input === el) el.focus()
  }
  // 供 app.js suggest()/input.onkeydown 调用：有 @ 提及上下文时返回 true 并接管 #suggest 列表。
  function updateMention() {
    const tok = mentionToken()
    if (!tok) { if (mention) closeMention(false); return false }
    const owner = ownerKey()
    if (mention && mention.owner === owner && mention.start === tok.start && mention.query === tok.query) return true
    const sameQuery = mention && mention.owner === owner && mention.query === tok.query
    mention = { ...tok, owner, items: sameQuery ? mention.items || [] : [], index: sameQuery ? mention.index || 0 : 0, loading: false, error: '' }
    void loadMention(tok.query, owner)
    return true
  }
  function onMentionKey(e) {
    if (!mention || e.isComposing) return false
    if (e.key === 'ArrowDown') { e.preventDefault(); moveMention(1); return true }
    if (e.key === 'ArrowUp') { e.preventDefault(); moveMention(-1); return true }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      const item = mention.items?.[mention.index]
      if (item) void chooseMention(item)
      return true
    }
    if (e.key === 'Escape') { e.preventDefault(); closeMention(true); return true }
    return false
  }
  document.addEventListener('click', (e) => {
    const row = e.target.closest?.('[data-fm-index]')
    if (!row || !mention) return
    e.preventDefault()
    e.stopPropagation()
    const item = mention.items?.[Number(row.dataset.fmIndex)]
    if (item) void chooseMention(item)
  }, true)
  window.addEventListener('wyrm:session-changed', () => closeMention(true))

  const shortcutLabel = () => modLabel + 'Shift+P'
  window.CommandPalette = { open, close, toggle, isOpen: () => openState, shortcutLabel }
  window.FileMention = { update: updateMention, onKeyDown: onMentionKey, reset: () => closeMention(true), choose: chooseMention }
  window.UIActionRegistry?.register?.('cmdpalette', { title: '命令面板', source: 'module' })
})()
