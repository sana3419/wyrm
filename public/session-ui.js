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
    ...(item.parent ? [] : [{ label: item.pinnedAt ? '取消置顶' : '置顶', icon: 'pin', action: 'pinsession', value: sessionId }]),
    ...(!item.parent && sections.length ? [{ label: '移动到分区', icon: 'folder-input', children: [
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
  if (row && !e.target.closest('.session-menu-btn, .family-toggle')) renameSessionDialog(row.dataset.sessionId)
  else if (e.target.closest('#top h1') && !draft && mode === 'chat') renameSessionDialog(id)
})
// The editor and the human reader have independent read cursors. Reading
// a conversation here must not consume messages addressed to the model.
let activeMailbox = null
function unreadMail(session, peer) {
  return (session?.mail || []).filter((m) => m.to === session.id && !m.seen && (!peer || m.from === peer)).length
}
function patchMail({ sessionId, type, payload }) {
  const target = data?.sessions.find((item) => item.id === sessionId)
  if (!target) return
  const mail = (target.mail ??= [])
  if (type === 'mail_received') {
    if (mail.some((m) => m.id === payload.entry.id)) return
    mail.push(payload.entry)
    if (payload.entry.to === sessionId && !activeMailbox && data.settings?.notifications?.completion !== false)
      toast(payload.entry.fromTitle + ' → ' + target.title + ' 有新消息')
  } else {
    const ids = new Set(payload.ids)
    for (const m of mail) if (ids.has(m.id)) m[payload.agent ? 'agentRead' : 'seen'] = true
  }
  if (id === sessionId) {
    const badge = $('#top .mail-badge')
    if (badge) badge.textContent = unreadMail(target) || ''
    if (activeMailbox?.owner === id && !payload.agent) renderMailbox(activeMailbox)
  }
  sidebar()
}
async function updateContacts(view) {
  const seq = ++view.seq
  try {
    const peers = await api('list_peers', { id: view.owner })
    if (seq !== view.seq || view !== activeMailbox) return
    view.peers = peers
    renderMailbox(view)
  } catch (error) {
    if (view === activeMailbox) toast(error.message)
  }
}
function renderMailbox(view) {
  if (!view.list.isConnected || activeMailbox !== view) return
  const source = data.sessions.find((item) => item.id === view.owner)
  if (!source || source.deletedAt || source.archivedAt || id !== view.owner) { modal.close(); return }
  const mail = source.mail || []
  const peers = new Map(view.peers.map((p) => [p.id, p]))
  // Keep the transcript readable after a child finishes. It is no longer a
  // valid destination, even if this dialog was open when it finished.
  for (const m of mail) {
    const mine = m.from === source.id
    const other = mine ? m.to : m.from
    if (!peers.has(other)) peers.set(other, { id: other, title: mine ? m.toTitle : m.fromTitle,
      kind: mine ? m.toKind : m.fromKind, inactive: true })
  }
  const contacts = [...peers.values()]
  const kinds = { main: '主对话', branch: '分支', child: '子代理' }
  if (!peers.has(view.peer)) view.peer = contacts.find((p) => unreadMail(source, p.id))?.id || contacts[0]?.id
  view.list.innerHTML = contacts.map((peer) => {
    const count = unreadMail(source, peer.id)
    return '<button type="button" data-peer="' + esc(peer.id) + '" aria-pressed="' + (view.peer === peer.id) +
      '" title="' + esc(peer.title) + '"><span class="ellipsis">' + esc(peer.title) + '</span>' +
      (count ? '<b>' + count + '</b>' : '') + '<small>' + kinds[peer.kind] +
      (peer.inactive ? ' · 已结束' : peer.running ? ' · 运行中' : '') + '</small></button>'
  }).join('') || '<p>暂无联系人</p>'
  const peer = peers.get(view.peer)
  const messages = mail.filter((m) => m.from === view.peer || m.to === view.peer)
  const near = view.thread.scrollHeight - view.thread.clientHeight - view.thread.scrollTop < 44
  view.thread.innerHTML = messages.map((m) => '<div class="mail-line' + (m.from === source.id ? ' mine' : '') +
    '"><small>' + esc(m.from === source.id ? '我' : m.fromTitle) + ' · ' + esc(new Date(m.time).toLocaleString('zh-CN', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) + '</small><div>' + esc(m.text) + '</div></div>').join('') ||
    '<p class="mail-empty">' + (!peer ? (source.parent ? '所属主对话当前不可用。' : '新建其他主对话、创建分支或启动子代理后，就能在这里联系。') :
      '与「' + esc(peer.title) + '」还没有消息。') + '</p>'
  if (near || view.lastPeer !== view.peer) view.thread.scrollTop = view.thread.scrollHeight
  view.lastPeer = view.peer
  view.input.disabled = view.send.disabled = !peer || !!peer.inactive || !!view.sending
  view.hint.textContent = !peer ? '' : peer.inactive ? '当前只能查看记录' :
    peer.running ? '对方正在运行，可在本轮读取' : '消息会留在收件箱，等待对方下次运行时读取'
  const last = messages.findLast((m) => m.to === source.id && !m.seen)
  if (last && !document.hidden && view.marking !== last.id) {
    view.marking = last.id
    void api('mail_seen', { id: source.id, peerId: view.peer, through: last.id }).catch(() => { view.marking = null })
  }
}
async function openMailbox(preferred) {
  const owner = id
  const peers = await api('list_peers')
  if (owner !== id || modal.open) return
  show('会话消息', '<div class="mail-layout"><div class="mail-contacts"></div><div class="mail-body">' +
    '<div class="mail-thread" role="log"></div><textarea rows="3" maxlength="8000" aria-label="消息正文" placeholder="输入消息，Ctrl + Enter 发送"></textarea>' +
    '<div class="row"><small class="grow"></small><button class="primary">发送</button></div></div></div>', null,
    async () => {
      if (!view.peer || view.sending || view.send.disabled || !view.input.value.trim()) return false
      view.sending = true
      view.input.disabled = view.send.disabled = true
      try {
        await api('send_message', { id: owner, to: view.peer, text: view.input.value })
        view.drafts.delete(view.peer)
        view.input.value = ''
      } catch (error) {
        toast(error.message)
        void updateContacts(view)
      } finally {
        view.sending = false
        renderMailbox(view)
        view.input.focus()
      }
      return false
    })
  const view = activeMailbox = { owner, peers, peer: preferred, drafts: new Map(), seq: 0,
    list: $('.mail-contacts'), thread: $('.mail-thread'), input: $('.mail-body textarea'),
    hint: $('.mail-body .row small'), send: $('.mail-body .primary') }
  view.list.onclick = (event) => {
    const target = event.target.closest('[data-peer]')
    if (!target || view.sending) return
    view.drafts.set(view.peer, view.input.value)
    view.peer = target.dataset.peer
    view.input.value = view.drafts.get(view.peer) || ''
    renderMailbox(view)
    view.input.focus()
  }
  view.input.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      view.input.form.requestSubmit()
    }
  }
  renderMailbox(view)
  view.input.focus()
}

function openLocalFolder(initial, intent = 'switch', query = '') {
  closeMenu()
  const owner = id, source = s
  const dialog = document.createElement('dialog')
  dialog.className = 'folder-dialog'
  const title = { project: '添加工作区', add: '添加文件夹', default: '选择默认工作目录', worktree: '选择仓库内的目录' }[intent] || '打开本机文件夹'
  const control = (action, glyph, label) => '<button type="button" class="icon" data-control="' + action +
    '" title="' + label + '" aria-label="' + label + '">' + icon(glyph) + '</button>'
  dialog.innerHTML = '<header class="row"><strong class="grow">' + title + '</strong>' + control('cancel','x','关闭') +
    '</header><div class="folder-nav">' + control('home','house','主目录') + control('up','arrow-up','上一级') +
    '<input name="path" aria-label="当前文件夹，可粘贴路径" autocomplete="off">' + control('go','arrow-right','前往路径') +
    '</div><input type="search" aria-label="搜索子文件夹" placeholder="搜索当前目录及子文件夹" autocomplete="off">' +
    '<div class="folder-browser" aria-live="polite"></div><div class="folder-error" role="alert"></div>' +
    '<footer class="row"><label class="grow"><input type="checkbox">显示隐藏文件夹</label>' +
    '<button class="outline" data-control="cancel">取消</button><button class="primary" data-control="select">选择此文件夹</button></footer>'
  const el = (selector) => dialog.querySelector(selector)
  const list = el('.folder-browser'), path = el('[name=path]'), search = el('[type=search]'), hidden = el('[type=checkbox]')
  const up = el('[data-control=up]'), select = el('[data-control=select]'), error = el('.folder-error')
  let serial = 0, parent, cwd, timer
  const base = intent === 'worktree' ? initial : null
  hidden.checked = !!base
  async function browse(directory, filter = '') {
    clearTimeout(timer)
    const request = ++serial
    path.value = directory
    search.value = filter
    error.textContent = ''
    list.textContent = '正在读取…'
    up.disabled = select.disabled = true
    try {
      const result = await api('folder_list', { path: directory, hidden: hidden.checked, query: filter })
      if (serial !== request || !dialog.open) return
      cwd = path.value = result.cwd
      path.title = cwd
      path.scrollLeft = path.scrollWidth
      parent = result.parent
      up.disabled = !parent || cwd === base
      select.disabled = !!filter || cwd === base
      list.innerHTML = result.dirs.map((name) => '<button type="button" class="menu-item" data-dir="' +
        esc(name) + '">' + icon('folder') + '<span class="grow">' + esc(name) + '</span>' + icon('chevron-right') +
        '</button>').join('') || '<p class="hint">' + (filter ? '没有找到匹配的文件夹' : '没有子文件夹') + '</p>'
      if (result.truncated) list.insertAdjacentHTML('beforeend', '<p class="hint">仅显示部分结果，请进入子目录继续搜索。</p>')
      list.scrollTop = 0
      localIcons(list)
    } catch {
      if (serial === request) list.textContent = '无法打开这个目录，请检查路径或返回主目录。'
    }
  }
  async function choose() {
    if (select.disabled) return
    select.disabled = true
    try {
      if (intent === 'worktree') {
        if (!cwd.startsWith(base === '/' ? '/' : base + '/')) throw Error('请选择仓库内部的文件夹')
        modal.querySelector('[name=worktreeRoot]').value = cwd.slice(base.length).replace(/^\//, '')
      } else if (intent === 'default') {
        const result = await api('project', { path: cwd, setDefault: true })
        data.settings.defaultCwd = result.cwd
        modal.querySelector('[data-a=settingsdefaultcwd]').textContent = result.cwd
      } else if (intent === 'project') {
        startDraft((await api('project', { path: cwd })).cwd)
      } else {
        if (owner !== id) throw Error('已切换会话，请重新选择')
        if (draft || intent === 'add') {
          const result = await api('project', { path: cwd })
          if (draft && owner === id) { resetDraftFolder(result.cwd); render() }
          else toast('已添加工作区')
        } else await api('session_cwd', { id: owner, cwd })
      }
      dialog.close()
    } catch (e) {
      error.textContent = e.message
      select.disabled = false
    }
  }
  dialog.onclick = (e) => {
    const button = e.target.closest('button')
    if (!button) return
    if (button.dataset.dir) return void browse((cwd === '/' ? '' : cwd) + '/' + button.dataset.dir)
    switch (button.dataset.control) {
      case 'cancel': dialog.close(); break
      case 'home': void browse(base || '~'); break
      case 'up': void browse(parent); break
      case 'go': void browse(path.value); break
      case 'select': void choose(); break
    }
  }
  hidden.onchange = () => browse(path.value, search.value.trim())
  path.oninput = () => { serial++; clearTimeout(timer); select.disabled = true; list.textContent = '按回车打开这个路径' }
  path.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) void browse(path.value) }
  search.oninput = () => {
    clearTimeout(timer)
    serial++
    select.disabled = true
    list.textContent = '正在搜索…'
    timer = setTimeout(() => browse(path.value, search.value.trim()), 220)
  }
  search.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) list.querySelector('button')?.click()
  }
  dialog.onclose = () => { clearTimeout(timer); dialog.remove() }
  document.body.append(dialog)
  localIcons(dialog)
  dialog.showModal()
  search.focus()
  void browse(initial || (source.cwd === data.scratchCwd ? '~' : source.cwd || '~'), query)
}
