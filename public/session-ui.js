// Lightweight session menus and draft helpers. Loaded before app.js; all app
// state is resolved at event time so no framework or second state store is used.
let menuSessionId = null
function closeMenu() {
  document.querySelector('.ctx-menu')?.remove()
  menuSessionId = null
}
function openMenu(items, x, y) {
  closeMenu()
  const menu = document.createElement('div')
  menu.className = 'ctx-menu'
  menu.setAttribute('role', 'menu')
  const render = (list, parent) => {
    for (const item of list) {
      if (item.divider) {
        const hr = document.createElement('div')
        hr.className = 'menu-divider'
        parent.appendChild(hr)
        continue
      }
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'menu-item' + (item.danger ? ' danger' : '')
      row.dataset.a = item.action
      row.dataset.v = item.value ?? ''
      row.innerHTML = icon(item.icon || 'circle') + '<span class="grow">' + esc(item.label) + '</span>' + (item.children ? icon('chevron-right') : '')
      if (item.children) {
        row.classList.add('has-sub')
        row.addEventListener('mouseenter', () => {
          menu.querySelectorAll('.sub-menu').forEach((el) => el.remove())
          const sub = document.createElement('div')
          sub.className = 'ctx-menu sub-menu'
          render(item.children, sub)
          menu.appendChild(sub)
          const r = row.getBoundingClientRect(), sr = sub.getBoundingClientRect()
          sub.style.left = Math.min(innerWidth - sr.width - 8, r.right - 4) + 'px'
          sub.style.top = Math.min(innerHeight - sr.height - 8, r.top) + 'px'
        })
      }
      parent.appendChild(row)
    }
  }
  render(items, menu)
  document.body.appendChild(menu)
  const rect = menu.getBoundingClientRect()
  menu.style.left = Math.max(8, Math.min(x, innerWidth - rect.width - 8)) + 'px'
  menu.style.top = Math.max(8, Math.min(y, innerHeight - rect.height - 8)) + 'px'
  menu.querySelector('button')?.focus()
}
function sessionMenu(sessionId, x, y) {
  const item = data.sessions.find((s) => s.id === sessionId)
  if (!item) return
  menuSessionId = sessionId
  const sections = (data.sections || []).map((section) => ({ label: section.name, icon: 'folder', action: 'movetosection', value: section.id }))
  openMenu([
    { label: '重命名', icon: 'pencil', action: 'renamesession', value: sessionId },
    { label: item.pinnedAt ? '取消置顶' : '置顶', icon: 'pin', action: 'pinsession', value: sessionId },
    { label: '移动到分区', icon: 'folder-input', action: 'noop', children: [{ label: '无分区', action: 'movetosection', value: '' }, ...sections] },
    { label: '创建会话分支', icon: 'git-branch', action: 'forksession', value: sessionId },
    { label: '复制会话 ID', icon: 'copy', action: 'copysessionid', value: sessionId },
    { label: '导出会话', icon: 'download', action: 'exportsession', value: sessionId },
    { label: '清空对话', icon: 'eraser', action: 'clearsession', value: sessionId },
    { divider: true },
    { label: item.archivedAt ? '恢复归档' : '归档', icon: 'archive', action: 'archivesession', value: sessionId },
    ...(item.deletedAt
      ? [{ label: '从回收站恢复', icon: 'rotate-ccw', action: 'restoresession', value: sessionId }, { label: '永久删除', icon: 'trash-2', action: 'purgesession', value: sessionId, danger: true }]
      : [{ label: '删除会话', icon: 'trash-2', action: 'deletesession', value: sessionId, danger: true }]),
  ], x, y)
}
function targetSession() {
  return data.sessions.find((s) => s.id === (menuSessionId || id)) || s
}
document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('[data-session-id]')
  if (!row) return
  e.preventDefault()
  sessionMenu(row.dataset.sessionId, e.clientX, e.clientY)
})
document.addEventListener('click', (e) => {
  if (!e.target.closest('.ctx-menu') && !e.target.closest('[data-a=sessionmenu]')) closeMenu()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu()
})
