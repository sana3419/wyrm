// Menus are siblings of the workbench, so scrolling panels cannot clip them.
let activeMenu
function closeMenu(restoreFocus = false) {
  const previous = activeMenu
  if (!previous) return
  activeMenu = null
  previous.root.remove()
  previous.sub?.remove()
  previous.trigger?.removeAttribute('aria-expanded')
  if (restoreFocus && previous.trigger?.isConnected) previous.trigger.focus({ preventScroll: true })
}
function placeMenu(panel, anchor, side = false) {
  const rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor
  const margin = 8, gap = 6
  const clamp = (x, max) => Math.max(margin, Math.min(x, max - margin))
  const above = rect.top - margin - gap, below = innerHeight - rect.bottom - margin - gap
  const rise = !side && (anchor.closest?.('#compose') ? above >= Math.min(220, panel.offsetHeight) || above > below : below < panel.offsetHeight && above > below)
  const available = side ? innerHeight - 2 * margin : rise ? above : below
  panel.style.maxHeight = Math.min(innerHeight - 2 * margin, Math.max(100, available)) + 'px'
  const w = panel.offsetWidth, h = panel.offsetHeight
  const left = side
    ? (rect.right + w + margin < innerWidth ? rect.right - 2 : rect.left - w + 2)
    : rect.left + w + margin > innerWidth ? rect.right - w : rect.left
  const top = side ? rect.top - 5 : rise ? rect.top - gap - h : rect.bottom + gap
  panel.style.left = clamp(left, innerWidth - w) + 'px'
  panel.style.top = clamp(top, innerHeight - h) + 'px'
  panel.style.transformOrigin = rise ? 'bottom left' : 'top left'
}
function openMenu(items, anchor, kind = '') {
  const trigger = anchor.nodeType ? anchor : null
  const toggle = trigger && activeMenu?.trigger === trigger
  closeMenu()
  if (toggle) return
  const menu = activeMenu = { trigger }
  trigger?.setAttribute('aria-expanded', 'true')
  function clearSub() {
    menu.parent?.setAttribute('aria-expanded', 'false')
    menu.sub?.remove()
    menu.sub = menu.parent = null
  }
  function render(list, owner, nested = false) {
    const panel = document.createElement('div')
    panel.className = 'ctx-menu ' + (nested ? 'sub-menu' : kind)
    panel.setAttribute('role', 'menu')
    panel.setAttribute('aria-label', owner.getAttribute?.('title') || owner.textContent?.trim() || '操作菜单')
    for (const item of list) {
      if (item.choices?.length) {
        const group = document.createElement('div')
        group.className = 'effort-group'
        group.setAttribute('role', 'group')
        group.setAttribute('aria-label', item.label)
        group.innerHTML = '<span>' + esc(item.label) + '</span><div>' +
          item.choices.map((choice) => '<button type="button" role="menuitemradio" aria-checked="' +
            (choice.value === item.value) + '" data-a="' + esc(item.action) + '" data-v="' +
            esc(choice.value) + '">' + esc(choice.label) + '</button>').join('') + '</div>'
        group.onkeydown = (event) => {
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
          event.preventDefault()
          const choices = [...group.querySelectorAll('button')]
          choices[(choices.indexOf(event.target) + (event.key === 'ArrowLeft' ? -1 : 1) + choices.length) % choices.length].focus()
        }
        panel.append(group)
        continue
      }
      if (item.divider) {
        const line = document.createElement('div')
        line.className = 'menu-divider'
        line.setAttribute('role', 'separator')
        panel.append(line)
        continue
      }
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'menu-item' + (item.danger ? ' danger' : '')
      const checked = item.checked ?? (item.icon === 'check' ? true : undefined)
      row.setAttribute('role', checked == null ? 'menuitem' : 'menuitemcheckbox')
      if (checked != null) row.setAttribute('aria-checked', String(checked))
      if (item.sessionId) row.dataset.target = item.sessionId
      row.innerHTML = (item.icon && item.icon !== 'check' ? icon(item.icon) : '') +
        '<span class="menu-copy"><span>' + esc(item.label) + '</span>' +
        (item.detail ? '<small>' + esc(item.detail) + '</small>' : '') + '</span>' +
        (item.hint ? '<span class="menu-hint">' + esc(item.hint) + '</span>' : '') +
        (checked ? icon('check', 'menu-check') : '') + (item.children?.length ? icon('chevron-right') : '')
      if (item.children?.length) {
        row.setAttribute('aria-haspopup', 'menu')
        row.setAttribute('aria-expanded', 'false')
        const expand = (focus) => {
          if (menu.parent !== row) {
            clearSub()
            menu.parent = row
            row.setAttribute('aria-expanded', 'true')
            menu.sub = render(item.children, row, true)
          }
          if (focus) menu.sub.querySelector('button:not(:disabled)')?.focus()
        }
        row.onmouseenter = () => expand(false)
        row.onclick = () => expand(true)
        row.onkeydown = (e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); expand(true) }
        }
      } else {
        if (!nested) row.onmouseenter = clearSub
        if (item.action === 'noop' || !item.action) row.disabled = true
        else {
          row.dataset.a = item.action
          row.dataset.v = item.value ?? ''
        }
      }
      panel.append(row)
    }
    panel.onkeydown = (e) => {
      if (nested && e.key === 'ArrowLeft') {
        e.preventDefault()
        menu.parent.focus()
        clearSub()
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const rows = [...panel.querySelectorAll('button:not(:disabled)')]
      const index = rows.indexOf(document.activeElement)
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : index + (e.key === 'ArrowUp' ? -1 : 1)
      rows[(next + rows.length) % rows.length]?.focus()
    }
    if (!nested) panel.onscroll = clearSub
    document.body.append(panel)
    localIcons(panel)
    placeMenu(panel, owner, nested)
    return panel
  }
  menu.root = render(items, anchor)
  menu.root.querySelector('button:not(:disabled)')?.focus({ preventScroll: true })
}
function sessionMenu(sessionId, anchor) {
  const item = data.sessions.find((s) => s.id === sessionId && !s.deletedAt)
  if (!item) return
  const sections = (data.sections || []).filter((section) => !section.hidden).map((section) =>
    ({ label: section.name, icon: 'folder', action: 'movetosection', sessionId, value: section.id, checked: item.sectionId === section.id }))
  openMenu([
    { label: '重命名', icon: 'pencil', action: 'renamesession', value: sessionId },
    { label: item.pinnedAt ? '取消置顶' : '置顶', icon: 'pin', action: 'pinsession', value: sessionId },
    ...(sections.length ? [{ label: '移动到分区', icon: 'folder-input', children: [
      { label: '按工作区显示', action: 'movetosection', value: '', sessionId, checked: !item.sectionId }, ...sections] }] : []),
    { label: '创建会话分支', icon: 'git-branch', action: 'forksession', value: sessionId },
    { label: '复制会话 ID', icon: 'copy', action: 'copysessionid', value: sessionId },
    { label: '导出会话', icon: 'download', action: 'exportsession', value: sessionId },
    { divider: true },
    { label: item.archivedAt ? '恢复归档' : '归档', icon: 'archive', action: 'archivesession', value: sessionId },
    { label: '清空对话', icon: 'eraser', action: 'clearsession', value: sessionId },
    { label: '删除会话', icon: 'trash-2', action: 'deletesession', value: sessionId, danger: true },
  ], anchor)
}
function targetSession(sessionId) {
  const target = data.sessions.find((x) => x.id === sessionId && !x.deletedAt)
  if (!target) throw Error('会话已移除，请重新选择')
  return target
}
document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('[data-session-id]')
  if (!row) return
  e.preventDefault()
  sessionMenu(row.dataset.sessionId, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY })
})
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.ctx-menu') && !activeMenu?.trigger?.contains(e.target)) closeMenu()
}, true)
document.addEventListener('keydown', (e) => {
  if (!activeMenu) return
  if (e.key === 'Escape') { e.preventDefault(); closeMenu(true) }
  if (e.key === 'Tab') closeMenu(true)
})
window.addEventListener('resize', () => closeMenu())
document.addEventListener('scroll', (e) => {
  if (activeMenu && !e.target.closest?.('.ctx-menu') && e.target.contains?.(activeMenu.trigger)) closeMenu()
}, true)
function renameSessionDialog(sessionId) {
  const item = targetSession(sessionId)
  show('重命名会话', field('title', '会话标题', item.title), '保存', async (p) => {
    await api('rename', { ...p, id: sessionId })
  })
}
document.addEventListener('dblclick', (e) => {
  const row = e.target.closest('[data-session-id]')
  if (row && !e.target.closest('.session-menu-btn')) renameSessionDialog(row.dataset.sessionId)
  else if (e.target.closest('#top h1') && !draft && mode === 'chat') renameSessionDialog(id)
})
