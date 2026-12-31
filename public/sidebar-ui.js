// Sidebar composition kept outside app.js. Uses the existing sessionRow and
// menu primitives; no duplicated session state.
function sidebarSessions() {
  return data.sessions.filter((s) => !s.deletedAt)
}
function sidebarSorted(list) {
  const sort = data.ui?.sortBy || 'activity'
  return [...list].sort((a, b) => {
    if (sort === 'name') return a.title.localeCompare(b.title)
    if (sort === 'created') return (b.createdAt || 0) - (a.createdAt || 0)
    return (b.activityAt || 0) - (a.activityAt || 0) || a.id.localeCompare(b.id)
  })
}
function sidebarGroups(list) {
  const group = data.ui?.groupBy || 'workspace'
  if (group === 'none') return [['全部会话', sidebarSorted(list)]]
  if (group === 'date') {
    const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const groups = [['今天', []], ['昨天', []], ['更早', []]]
    for (const s of list) {
      const t = s.activityAt || 0
      if (t >= today) groups[0][1].push(s)
      else if (t >= today - 86400000) groups[1][1].push(s)
      else groups[2][1].push(s)
    }
    return groups
  }
  if (group === 'status') {
    const status = (s) => data.pending.some((p) => p.session === s.id) ? '等待处理' : data.busy.includes(s.id) ? '运行中' : s.failed ? '执行失败' : (s.readRevision || 0) < (s.resultRevision || 0) ? '未读结果' : '空闲'
    const groups = [['等待处理', []], ['运行中', []], ['执行失败', []], ['未读结果', []], ['空闲', []]]
    for (const s of list) groups.find((g) => g[0] === status(s))[1].push(s)
    return groups
  }
  const projects = new Map()
  for (const p of data.projects) projects.set(p.cwd, p)
  for (const s of list) if (!projects.has(s.cwd)) projects.set(s.cwd, { cwd: s.cwd, name: s.cwd.split('/').filter(Boolean).pop() || s.cwd })
  const groups = []
  for (const p of projects.values()) {
    const root = p.parentRoot || p.cwd
    let g = groups.find((x) => x.cwd === root)
    if (!g) { g = { cwd: root, name: p.name, items: [] }; groups.push(g) }
    g.items.push(...list.filter((s) => (projects.get(s.cwd)?.parentRoot || s.cwd) === root && !g.items.includes(s)))
  }
  for (const s of list) if (!groups.some((g) => g.items.includes(s))) groups.push({ cwd: s.cwd, name: s.title, items: [s] })
  return groups.filter((g) => g.items.length || data.ui?.showEmpty).map((g) => [g.name, sidebarSorted(g.items), g.cwd])
}
function sessionTree(list) {
  const ids = new Set(list.map((s) => s.id))
  const kids = new Map()
  for (const s of list) if (s.parent && ids.has(s.parent)) {
    if (!kids.has(s.parent)) kids.set(s.parent, [])
    kids.get(s.parent).push(s)
  }
  const roots = list.filter((s) => !(s.parent && ids.has(s.parent)))
  const walk = (s, depth) => {
    const children = sidebarSorted(kids.get(s.id) || [])
    const foldKey = 'br:' + s.id
    const collapsed = folded.has(foldKey)
    let html = sessionRow(s)
    if (children.length) {
      html += '<div class="branch-toggle-row" style="--depth:' + depth + '">' +
        btn('fold', icon(collapsed ? 'chevron-right' : 'chevron-down') + '<small>' + children.length + ' 个分支</small>', 'branch-toggle', foldKey) + '</div>'
      if (!collapsed) html += '<div class="branch-children">' + children.map((c) => walk(c, depth + 1)).join('') + '</div>'
    }
    return html
  }
  return roots.map((r) => walk(r, 0)).join('')
}
function renderSidebar() {
  const ui = data.ui || {}
  const all = sidebarSessions()
  const active = all.filter((s) => !s.archivedAt)
  const pinned = sidebarSorted(active.filter((s) => s.pinnedAt)).sort((a, b) => (a.pinOrder ?? 0) - (b.pinOrder ?? 0))
  const archived = sidebarSorted(all.filter((s) => s.archivedAt))
  const trash = sidebarSorted(data.sessions.filter((s) => s.deletedAt))
  const sectionSessions = (id) => sidebarSorted(active.filter((s) => s.sectionId === id))
  const workspaceList = active.filter((s) => !s.pinnedAt && !s.sectionId)
  const groups = sidebarGroups(workspaceList)
  const sectionHeader = (title, action, value, count) =>
    '<div class="row sectionLabel"><span class="grow">' + esc(title) + (count != null ? ' <small>' + count + '</small>' : '') + '</span>' +
    (action ? ib(action, 'more', title + '菜单', value, 'tiny') : '') + '</div>'
  $('#sidebar').innerHTML =
    '<div class="brand">' + brand + ib('left', 'panel-left', '收起导航') + '</div>' +
    btn('new', icon('square-pen') + '新建会话<span class="key">⌘ K</span>', 'primary new') +
    '<div class="navlist">' +
      nav('skills', 'blocks', '技能', '', mode === 'skills') +
      nav('mcp', 'plug-zap', 'MCP 服务器', '', mode === 'mcp') +
      nav('search', 'search', '搜索会话', '', mode === 'search') +
      nav('flows', 'workflow', '工作流', '', mode === 'flows') +
    '</div>' +
    '<div class="projectList">' +
      (pinned.length ? sessionGroup('已置顶', pinned) : '') +
      (data.sections || []).filter((sec) => !sec.hidden).map((sec) =>
        '<div class="sessionGroup custom-section" data-section="' + esc(sec.id) + '">' + sectionHeader(sec.name, 'sectionmenu', sec.id, sectionSessions(sec.id).length) +
        (sec.collapsed ? '' : sectionSessions(sec.id).map(sessionRow).join('')) + '</div>').join('') +
      '<div class="row sectionLabel"><span class="grow">会话</span>' +
        ib('addsection', 'plus', '新建分区', '', 'tiny') +
        ib('sidebaroptions', 'sliders-horizontal', '分组与排序', '', 'tiny') +
      '</div>' +
      groups.map((g) => {
        const [name, list, cwd] = g
        const foldedKey = cwd || name
        return '<div class="workspace-group">' +
          '<div class="row sectionLabel">' +
            btn('fold', icon(folded.has(foldedKey) ? 'chevron-right' : 'chevron-down') + icon('folder-closed') + '<span class="grow ellipsis">' + esc(name) + '</span>', 'workspace-label', foldedKey) +
            (cwd ? ib('workspacemenu', 'more', '工作区菜单', cwd, 'tiny') : '') +
          '</div>' +
          (folded.has(foldedKey) ? '' : sessionTree(list)) +
          '</div>'
      }).join('') +
      (archived.length ? '<div class="row sectionLabel archivedToggle">' + btn('archived', icon('archive') + (showArchived ? '隐藏归档' : '已归档 ' + archived.length), 'nav') + '</div>' + (showArchived ? sessionGroup('已归档', archived) : '') : '') +
      (trash.length ? '<div class="row sectionLabel"><span class="grow">回收站</span><small>' + trash.length + '</small></div>' + trash.map(sessionRow).join('') : '') +
      (!active.length ? '<div class="empty"><p>没有可见会话</p>' + btn('new', icon('plus') + '新建会话', 'outline') + '</div>' : '') +
    '</div><div class="bottom">' +
      nav('settings', 'settings-2', '设置') +
      '<div class="status"><b class="dot" style="background:' + (online ? '' : '#aaa') + '"></b>' + (online ? '本地服务已连接' : '连接已断开') +
      '<span class="version">v' + esc(data.version || '') + '</span></div></div>'
  const pinnedGroup = document.querySelector('.sessionGroup')
  if (pinnedGroup) {
    pinnedGroup.addEventListener('dragover', (e) => e.preventDefault())
    pinnedGroup.addEventListener('drop', (e) => {
      e.preventDefault()
      const dragged = e.dataTransfer.getData('text/session-id')
      const over = e.target.closest('[data-session-id]')?.dataset.sessionId
      const ids = data.sessions.filter((s) => s.pinnedAt && !s.deletedAt).sort((a, b) => (a.pinOrder ?? 0) - (b.pinOrder ?? 0)).map((s) => s.id)
      const from = ids.indexOf(dragged), to = ids.indexOf(over)
      if (from < 0 || to < 0 || from === to) return
      ids.splice(from, 1)
      ids.splice(to, 0, dragged)
      api('reorder_sessions', { ids }).then(render)
    })
  }
  document.querySelectorAll('[data-section]').forEach((el) => {
    el.addEventListener('dragover', (e) => e.preventDefault())
    el.addEventListener('drop', (e) => {
      const sid = e.dataTransfer.getData('text/session-id')
      if (sid) api('move_session', { id: sid, sectionId: el.dataset.section }).then(render)
    })
  })
  document.querySelectorAll('.session-row[draggable=true]').forEach((el) => el.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/session-id', el.dataset.sessionId)))
}
