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
  if (group === 'none' && !list.length) return []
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
    return groups.filter(([, items]) => items.length).map(([label, items]) => [label, sidebarSorted(items)])
  }
  if (group === 'status') {
    const status = (s) => data.pending.some((p) => p.session === s.id) ? '等待处理' : data.busy.includes(s.id) ? '运行中' : s.failed ? '执行失败' : (s.readRevision || 0) < (s.resultRevision || 0) ? '未读结果' : '空闲'
    const groups = [['等待处理', []], ['运行中', []], ['执行失败', []], ['未读结果', []], ['空闲', []]]
    for (const s of list) groups.find((g) => g[0] === status(s))[1].push(s)
    return groups.filter(([, items]) => items.length).map(([label, items]) => [label, sidebarSorted(items)])
  }
  if (group === 'environment') {
    // 按运行环境分组；本机在前，其余按名称。
    const groups = new Map()
    for (const env of data.environments || [{ id: 'local', name: '本机', type: 'local' }]) groups.set(env.id, { name: env.name, items: [] })
    for (const item of list) {
      const envId = item.environmentId || 'local'
      if (!groups.has(envId)) groups.set(envId, { name: envName(envId), items: [] })
      groups.get(envId).items.push(item)
    }
    return [...groups.values()].filter((g) => g.items.length || data.ui?.showEmpty).map((g) => [g.name, sidebarSorted(g.items)])
  }
  // 工作区分组键 = environmentId + cwd；同名不同环境绝不合并。
  const projects = new Map()
  const keyOf = (envId, cwd) => (envId || 'local') + '::' + cwd
  for (const p of data.projects) projects.set(keyOf(p.environmentId, p.cwd), p)
  for (const s of list) {
    const key = keyOf(s.environmentId, s.cwd)
    if (!projects.has(key)) projects.set(key, { cwd: s.cwd, environmentId: s.environmentId || 'local', name: s.cwd.split(/[\\/]/).filter(Boolean).pop() || s.cwd })
  }
  const groups = []
  const byRoot = new Map()
  for (const p of projects.values()) {
    const envId = p.environmentId || 'local'
    const root = p.parentRoot || p.cwd
    const rootKey = keyOf(envId, root)
    if (byRoot.has(rootKey)) continue
    const g = { cwd: root, envId, key: rootKey, name: projects.get(rootKey)?.name || root.split(/[\\/]/).pop() || root, items: [] }
    groups.push(g)
    byRoot.set(rootKey, g)
  }
  for (const item of list) {
    const envId = item.environmentId || 'local'
    byRoot.get(keyOf(envId, projects.get(keyOf(envId, item.cwd))?.parentRoot || item.cwd)).items.push(item)
  }
  return groups.filter((g) => g.items.length || data.ui?.showEmpty).map((g) => [g.name, sidebarSorted(g.items), g.key, g.envId])
}
function rootOf(item) {
  const seen = new Set()
  while (item?.parent) {
    if (item.rootId) return item.rootId
    if (seen.has(item.id)) return null
    seen.add(item.id)
    const parent = data.sessions.find((x) => x.id === item.parent)
    if (!parent) return item.parent
    item = parent
  }
  return item?.id
}
function sidebarTree(list) {
  const present = new Set(list.map((x) => x.id))
  const children = groupBy(list.filter((x) => x.parent), rootOf)
  const roots = list.filter((x) => !x.parent || !present.has(rootOf(x)))
  const row = (item) => {
    const branches = children.get(item.id) || []
    if (!branches.length) return sessionRow(item)
    const closed = folded.has('branch:' + item.id)
    const unread = closed && branches.some((x) => unreadMail(x) || x.resultRevision > x.readRevision)
    return '<div class="session-family">' + sessionRow(item, { closed, unread }) +
      (closed ? '' : '<div class="branch-list">' + sidebarSorted(branches).map((x) => sessionRow(x, null, true)).join('') + '</div>') + '</div>'
  }
  return { roots, row }
}
function renderSidebar() {
  const oldList = $('#sidebar .projectList')
  const scroll = oldList?.scrollTop || 0
  // 重建侧栏 DOM 时保留键盘焦点（按 data-a + data-v 定位），避免点击/回车后焦点掉回 body。
  const activeEl = document.activeElement
  const focusKey = activeEl && $('#sidebar').contains(activeEl) && activeEl.dataset?.a
    ? activeEl.dataset.a + '|' + (activeEl.dataset.v || '') : null
  const all = sidebarSessions()
  const tree = sidebarTree(all.filter((s) => !s.archivedAt))
  const active = tree.roots
  const pinned = sidebarSorted(active.filter((s) => s.pinnedAt)).sort((a, b) => (a.pinOrder ?? 0) - (b.pinOrder ?? 0))
  const archived = sidebarSorted(all.filter((s) => s.archivedAt))
  const archivedTree = sidebarTree(archived)
  const sectionSessions = (id) => sidebarSorted(active.filter((s) => !s.pinnedAt && s.sectionId === id))
  const workspaceList = active.filter((s) => !s.pinnedAt && !(data.sections || []).some((sec) => sec.id === s.sectionId && !sec.hidden))
  const groups = sidebarGroups(workspaceList)
  const sectionHeader = (title, action, value, count) =>
    '<div class="row sectionLabel"><span class="grow ellipsis" title="' + esc(title) + '">' + esc(title) + (count != null ? ' <small>' + count + '</small>' : '') + '</span>' +
    (action ? ib(action, 'ellipsis', title + '菜单', value, 'tiny') : '') + '</div>'
  const html =
    '<div class="brand">' + brand + ib('left', 'panel-left', '收起导航' + (typeof shortcutHint === 'function' ? ' (' + shortcutHint('B') + ')' : '')) + '</div>' +
    btn('new', icon('square-pen') + '新建会话<span class="key">' + (typeof shortcutHint === 'function' ? shortcutHint('K') : (/Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl+K')) + '</span>', 'new') +
    '<div class="navlist">' +
      nav('search', 'search', '搜索会话', '', mode === 'search') +
      nav('skills', 'blocks', '技能', '', mode === 'skills') +
      nav('mcp', 'plug-zap', 'MCP 服务器', '', mode === 'mcp') +
      nav('flows', 'workflow', '工作流', '', mode === 'flows') +
    '</div>' +
    '<div class="projectList">' +
      (pinned.length ? sessionGroup('已置顶', pinned, tree.row) : '') +
      (data.sections || []).filter((sec) => !sec.hidden).map((sec) =>
        '<div class="sessionGroup custom-section" data-section="' + esc(sec.id) + '">' + sectionHeader(sec.name, 'sectionmenu', sec.id, sectionSessions(sec.id).length) +
        (sec.collapsed ? '' : sectionSessions(sec.id).map(tree.row).join('')) + '</div>').join('') +
      '<div class="row sectionLabel"><span class="grow">会话</span>' +
        ib('project', 'folder-plus', '添加工作区', '', 'tiny') +
        ib('sidebaroptions', 'sliders-horizontal', '分组与排序', '', 'tiny') +
      '</div>' +
      groups.map((g) => {
        const [name, list, key, envId] = g
        const foldedKey = key || name
        return '<div class="workspace-group">' +
          '<div class="row sectionLabel">' +
            btn('fold', icon(folded.has(foldedKey) ? 'chevron-right' : 'chevron-down') + (key ? icon('folder-closed') : '') + '<span class="grow ellipsis">' + esc(name) + '</span>' + envBadge(envId), 'workspace-label', foldedKey, envId && envId !== 'local' ? name + ' · ' + envName(envId) : name) +
            (key ? ib('workspacemenu', 'ellipsis', '工作区菜单', key, 'tiny') : '') +
          '</div>' +
          (folded.has(foldedKey) ? '' : list.map(tree.row).join('')) +
          '</div>'
      }).join('') +
      (archived.length ? '<div class="row sectionLabel archivedToggle">' + btn('archived', icon('archive') + (showArchived ? '隐藏归档' : '已归档 ' + archived.length), 'nav', '', showArchived ? '隐藏已归档会话' : '显示已归档会话（' + archived.length + '）') + '</div>' + (showArchived ? sessionGroup('已归档', archivedTree.roots, archivedTree.row) : '') : '') +
    '</div><div class="bottom">' +
      nav('settings', 'settings-2', '设置') +
      (!online ? '<div class="status offline">连接已断开，正在重连…</div>' : '') + '</div>'
  if (renderSidebar.last === html && oldList) return
  renderSidebar.last = html
  $('#sidebar').innerHTML = html
  localIcons($('#sidebar'))
  $('.projectList').scrollTop = scroll
  if (focusKey) {
    const cut = focusKey.indexOf('|')
    const a = focusKey.slice(0, cut), v = focusKey.slice(cut + 1)
    const target = [...$('#sidebar').querySelectorAll('[data-a]')].find((el) => el.dataset.a === a && (el.dataset.v || '') === v)
    target?.focus({ preventScroll: true })
  }
  const pinnedGroup = pinned.length ? document.querySelector('.sessionGroup') : null
  if (pinnedGroup) {
    pinnedGroup.addEventListener('dragover', (e) => e.preventDefault())
    pinnedGroup.addEventListener('drop', (e) => {
      e.preventDefault()
      const dragged = e.dataTransfer.getData('text/session-id')
      const over = e.target.closest('[data-session-id][draggable=true]')?.dataset.sessionId
      const ids = data.sessions.filter((s) => s.pinnedAt && !s.deletedAt && !s.archivedAt).sort((a, b) => (a.pinOrder ?? 0) - (b.pinOrder ?? 0)).map((s) => s.id)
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
      e.preventDefault()
      const sid = e.dataTransfer.getData('text/session-id')
      if (sid) api('move_session', { id: sid, sectionId: el.dataset.section }).then(render)
    })
  })
  document.querySelectorAll('.session-row[draggable=true]').forEach((el) => el.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/session-id', el.dataset.sessionId)))
}
