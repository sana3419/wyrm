// Menus are siblings of the workbench, so scrolling panels cannot clip them.
let activeMenu
function motionOff() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('reduce-motion')
}
// Animate a surface out before removing it; instant when motion is reduced.
function animateOut(el, dur = 120) {
  if (!el) return
  if (motionOff()) { el.remove(); return }
  el.classList.add('closing')
  setTimeout(() => el.remove(), dur)
}
function closeMenu(restoreFocus = false) {
  const previous = activeMenu
  if (!previous) return
  activeMenu = null
  animateOut(previous.root)
  animateOut(previous.sub)
  previous.trigger?.removeAttribute('aria-expanded')
  if (!restoreFocus) return
  // 触发器可能已被面板重绘替换（如侧栏/目录）：先按 data-a/data-v 找回同实体按钮，再退回 title/aria-label。
  let target = previous.trigger?.isConnected ? previous.trigger : null
  if (!target && previous.triggerKey) {
    const k = previous.triggerKey
    const candidates = [...document.querySelectorAll('button, [role="button"], a')]
    if (k.a) target = candidates.find((el) => el.dataset?.a === k.a && (el.dataset?.v || '') === (k.v || '')) || null
    if (!target && k.title) target = candidates.find((el) => (el.getAttribute('title') || el.getAttribute('aria-label')) === k.title) || null
  }
  target?.focus({ preventScroll: true })
}
function placeMenu(panel, anchor, side = false) {
  const rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor
  // 菜单位于缩放层（body 顶层或 #modal 内，共用 --ui-scale）：offset* 是本地像素，
  // 几何计算统一换算成视口像素，写回 style.left/top/maxHeight/width 时再除回本地像素。
  const z = (typeof window.wyrmUiScale === 'function' ? window.wyrmUiScale() : 1) || 1
  const vw = innerWidth, vh = innerHeight
  const margin = 8 * z, gap = 6 * z
  const clamp = (x, max) => Math.max(margin, Math.min(x, max - margin))
  const ph0 = panel.offsetHeight * z
  const above = rect.top - margin - gap, below = vh - rect.bottom - margin - gap
  const alignEnd = panel.matches('.model-menu, .permission-menu')
  const rise = !side && (anchor.closest?.('#compose') ? above >= Math.min(220 * z, ph0) || above > below : below < ph0 && above > below)
  const available = side ? vh - 2 * margin : rise ? above : below
  const maxH = Math.min(vh - 2 * margin, Math.max(100 * z, available), (panel.matches('.model-menu') ? 354 : 470) * z)
  panel.style.maxHeight = maxH / z + 'px'
  const w = panel.offsetWidth * z, h = panel.offsetHeight * z
  let left = alignEnd || rect.left + w + margin > vw ? rect.right - w : rect.left
  let top = rise ? rect.top - gap - h : rect.bottom + gap
  if (side) {
    const parent = anchor.closest('.ctx-menu')
    const box = parent.getBoundingClientRect()
    const gutter = 4 * z
    const right = box.right + gutter + w + margin <= vw
    const stacked = !right && box.left < w + margin + gutter
    left = stacked ? box.left : right ? box.right + gutter : box.left - gutter - w
    top = parent.dataset.rise === 'true' ? rect.bottom + 5 * z - h : rect.top - 5 * z
    anchor.classList.toggle('opens-left', !right && !stacked)
    if (stacked) top = parent.dataset.rise === 'true' ? box.bottom - h : box.top
    parent.classList.toggle('sub-open', stacked)
    panel.classList.toggle('stacked', stacked)
    if (stacked) panel.style.width = box.width / z + 'px'
  }
  panel.dataset.rise = String(rise)
  panel.style.left = clamp(left, vw - w) / z + 'px'
  panel.style.top = clamp(top, vh - h) / z + 'px'
  panel.style.transformOrigin = rise ? 'bottom left' : 'top left'
}
function openMenu(items, anchor, kind = '') {
  if (typeof closeContextPopover === 'function') closeContextPopover()
  const trigger = anchor.nodeType ? anchor : null
  const triggerKey = trigger
    ? { a: trigger.dataset?.a || '', v: trigger.dataset?.v || '', title: trigger.getAttribute?.('title') || trigger.getAttribute?.('aria-label') || '' }
    : null
  const toggle = trigger && activeMenu?.trigger === trigger
  closeMenu()
  if (toggle) return
  const menu = activeMenu = { trigger, triggerKey }
  trigger?.setAttribute('aria-expanded', 'true')
  function clearSub() {
    menu.parent?.setAttribute('aria-expanded', 'false')
    menu.parent?.classList.remove('opens-left')
    menu.root?.classList.remove('sub-open')
    menu.sub?.remove()
    menu.sub = menu.parent = null
  }
  function render(list, owner, nested = false) {
    const panel = document.createElement('div')
    panel.className = 'ctx-menu ' + (nested ? 'sub-menu' : kind)
    if (nested && kind === 'model-menu') panel.classList.add('effort-menu')
    panel.setAttribute('role', 'menu')
    panel.setAttribute('aria-label', owner.getAttribute?.('title') || owner.textContent?.trim() || '操作菜单')
    if (nested) {
      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'menu-item menu-back'
      back.innerHTML = icon('chevron-left') + '返回'
      back.onclick = () => { clearSub(); owner.focus({ preventScroll: true }) }
      panel.append(back)
    }
    for (const item of list) {
      if (item.search) {
        panel.classList.add('folder-menu')
        const search = document.createElement('input')
        search.type = 'search'
        search.placeholder = '搜索文件夹'
        search.setAttribute('aria-label', search.placeholder)
        const heading = document.createElement('div')
        heading.className = 'folder-heading'
        heading.textContent = item.search
        panel.append(search, heading)
        search.oninput = () => {
          if (!nested) clearSub()
          const query = search.value.trim().toLowerCase()
          let matches = 0
          for (const row of panel.querySelectorAll('[data-folder]')) {
            row.hidden = query ? !row.dataset.folder.includes(query) : !!row.dataset.extra
            if (!row.hidden) matches++
          }
          panel.querySelectorAll('[data-idle]').forEach((row) => row.hidden = !!query)
          heading.textContent = query ? (matches ? '搜索结果' : '未找到已打开的文件夹') : item.search
          const browse = panel.querySelector('[data-a=openlocalfolder]')
          browse.dataset.v = search.value.trim()
          browse.querySelector('.menu-copy > span').textContent = query ? '在「' + (browse.dataset.env || '本机') + '」搜索…' : browse.dataset.label
          placeMenu(panel, owner, nested)
        }
        search.onkeydown = (e) => {
          if (e.isComposing) { e.stopPropagation(); return }
          if (e.key === 'Enter') {
            e.preventDefault()
            const first = panel.querySelector('[data-folder]:not([hidden])')
            ;(first || panel.querySelector('[data-a=openlocalfolder]')).click()
          }
          if (!['ArrowDown','ArrowUp','Escape'].includes(e.key)) e.stopPropagation()
        }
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
      if (kind === 'model-menu' && item.action === 'model') row.title = item.label
      if (item.idle) row.dataset.idle = '1'
      if (item.folder) {
        row.dataset.folder = (item.label + ' ' + item.folder).toLowerCase()
        row.title = item.folder
        if (item.extra) { row.dataset.extra = '1'; row.hidden = true }
      }
      if (item.action === 'openlocalfolder') { row.dataset.label = item.label; row.dataset.env = envName(draft ? (draft.environment || 'local') : envIdOf(s)) }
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
            // A narrow window needs a deliberate click before replacing the parent menu.
            if (!focus && menu.sub.classList.contains('stacked')) clearSub()
          }
          if (focus) {
            const first = menu.sub.querySelector('input') || menu.sub.querySelector('[aria-checked=true]') ||
              menu.sub.querySelector('button:not(.menu-back):not(:disabled):not([hidden])')
            first?.focus({ preventScroll: true })
          }
        }
        row.onpointerenter = (event) => {
          if (event.pointerType === 'mouse') expand(false)
        }
        row.onclick = () => expand(true)
        row.onkeydown = (e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); expand(true) }
        }
      } else {
        if (!nested) row.onmouseenter = clearSub
        if (item.action === 'noop' || !item.action || item.disabled) {
          row.disabled = true
          if (item.disabled) row.setAttribute('aria-disabled', 'true')
        } else {
          row.dataset.a = item.action
          row.dataset.v = item.value ?? ''
        }
      }
      panel.append(row)
    }
    panel.onkeydown = (e) => {
      if (nested && e.key === 'ArrowLeft') {
        e.preventDefault()
        clearSub()
        owner.focus({ preventScroll: true })
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const rows = [...panel.querySelectorAll('button:not(:disabled):not([hidden])')].filter((row) => row.offsetWidth)
      const index = rows.indexOf(document.activeElement)
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : index + (e.key === 'ArrowUp' ? -1 : 1)
      rows[(next + rows.length) % rows.length]?.focus()
    }
    if (!nested) panel.onscroll = clearSub
    ;(modal.open ? modal : document.body).append(panel)
    localIcons(panel)
    placeMenu(panel, owner, nested)
    if (panel.classList.contains('stacked')) placeMenu(panel, owner, nested)
    return panel
  }
  menu.root = render(items, anchor)
  const selected = kind === 'model-menu' && menu.root.querySelector('[aria-checked=true]')
  const initial = selected || menu.root.querySelector('input, button:not(:disabled):not([hidden])')
  if (selected && selected.offsetTop + selected.offsetHeight > menu.root.clientHeight - 40)
    menu.root.scrollTop = selected.offsetTop - menu.root.clientHeight / 2
  initial?.focus({ preventScroll: true })
}
function folderPicker(anchor) {
  // 最近使用来自跨环境 workspaces（environmentId + path 复合键），带环境徽标。
  const currentEnv = draft ? (draft.environment || 'local') : (s.environmentId || 'local')
  const entries = new Map()
  const put = (envId, cwd, name, time, extra = {}) => {
    if (!cwd || (cwd === data.scratchCwd && envId === 'local')) return
    const key = workspaceKey(envId, cwd)
    const hit = entries.get(key)
    if (hit) { hit.time = Math.max(hit.time, time || 0); hit.name = hit.name || name; return }
    entries.set(key, { key, envId, cwd, name: name || project(cwd, envId).name, time: time || 0, ...extra })
  }
  for (const w of data.workspaces || []) put(w.environmentId || 'local', w.path, w.name, w.lastUsedAt || w.createdAt || 0)
  for (const p of data.projects) put(envIdOf(p), p.cwd, p.name, 0)
  for (const item of data.sessions) if (!item.deletedAt) put(envIdOf(item), item.cwd, '', item.activityAt || item.createdAt || 0)
  if (s.cwd) put(currentEnv, s.cwd, project(s.cwd, currentEnv).name, Date.now())
  const all = [...entries.values()]
  const row = (p) => ({
    label: p.name, icon: 'folder', folder: p.cwd, action: 'choosecwd',
    checked: p.cwd === s.cwd && p.envId === currentEnv, value: p.key,
    detail: (p.envId !== 'local' ? envName(p.envId) + ' · ' : '') +
      (all.some((x) => x !== p && x.name === p.name) ? p.cwd : (p.envId !== 'local' ? p.cwd : '')),
  })
  const latest = [...all].sort((a, b) => Number(b.cwd === s.cwd && b.envId === currentEnv) - Number(a.cwd === s.cwd && a.envId === currentEnv) || b.time - a.time)
  openMenu([
    { search: '最近使用' },
    { label: '从头开始', icon: 'square-pen', action: 'scratchchat', checked: s.cwd === data.scratchCwd && currentEnv === 'local', idle: true },
    ...latest.map((p, i) => ({ ...row(p), extra: i >= 4 || (p.time === 0 && !(p.cwd === s.cwd && p.envId === currentEnv)) })),
    { divider: true },
    { label: '文件夹', icon: 'folder', idle: true, children: [
      { search: '全部工作区（跨环境）' }, ...[...all].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map(row),
      ...(all.length ? [{ divider: true }] : []),
      { label: '浏览「' + envName(currentEnv) + '」文件夹…', icon: 'folder-open', action: 'openlocalfolder' },
    ] },
    ...(!draft ? [
      { label: '复制当前路径', icon: 'copy', action: 'copycwd', idle: true },
      { label: '在终端打开', icon: 'terminal', action: 'terminalworkspace', value: s.cwd, idle: true }] : []),
  ], anchor, 'workspace-menu')
}
function branchChoices(sessionId) {
  const item = data.sessions.find((x) => x.id === sessionId)
  const running = data.busy.includes(sessionId)
  const shared = running ? '共享目录 · 源会话运行中，注意写入冲突' : '共享当前目录'
  return [
    { label: '空白分支', detail: shared + ' · 开始新对话', icon: 'square-pen', action: 'forksession', sessionId, value: 'blank' },
    { label: '继承完整对话', detail: shared + ' · 保留消息记录', icon: 'git-fork', action: 'forksession', sessionId, value: 'full' },
    { divider: true },
    { label: '高级创建…', detail: item?.worktree || gitInfo.current ? '独立Worktree/代码起点/环境/权限' : '目录/上下文/环境/权限', icon: 'settings-2', action: 'advbranch', sessionId, value: sessionId },
  ]
}
function sessionMenu(sessionId, anchor) {
  const item = data.sessions.find((s) => s.id === sessionId && !s.deletedAt)
  if (!item) return
  // 运行中的会话：归档/清空/回收站/删除后端必拒 → 保持可见但禁用并说明原因；分支/重命名等正常可用。
  const running = data.busy.includes(sessionId)
  const blocked = running ? { disabled: true, detail: '会话运行中，暂不可操作' } : {}
  const sections = (data.sections || []).filter((section) => !section.hidden).map((section) =>
    ({ label: section.name, icon: 'folder', action: 'movetosection', sessionId, value: section.id, checked: item.sectionId === section.id }))
  openMenu([
    { label: '重命名', icon: 'pencil', action: 'renamesession', value: sessionId },
    ...(item.parent ? [] : [{ label: item.pinnedAt ? '取消置顶' : '置顶', icon: 'pin', action: 'pinsession', value: sessionId }]),
    ...(!item.parent && sections.length ? [{ label: '移动到分区', icon: 'folder-input', children: [
      { label: '按工作区显示', action: 'movetosection', value: '', sessionId, checked: !item.sectionId }, ...sections] }] : []),
    ...(item.archivedAt ? [] : [{ label: '创建会话分支', icon: 'git-branch', children: branchChoices(sessionId) }]),
    { label: '复制会话 ID', icon: 'copy', action: 'copysessionid', value: sessionId },
    { label: '导出会话', icon: 'download', action: 'exportsession', value: sessionId },
    { divider: true },
    { label: item.archivedAt ? '恢复归档' : '归档', icon: 'archive', action: 'archivesession', sessionId, value: sessionId, ...blocked },
    { divider: true },
    { label: '清空对话…', icon: 'eraser', action: 'clearsession', sessionId, value: sessionId, ...blocked },
    { label: '移入回收站', icon: 'trash-2', action: 'trashsession', sessionId, value: sessionId, ...blocked },
    { label: '永久删除…', icon: 'trash-2', action: 'deletesession', sessionId, value: sessionId, danger: true, ...blocked },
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
  // Delegation and its result are task history, distinct from sent/received mail.
  if (!source.parent) {
    for (const child of [...(source.children || [])].reverse()) {
      const contact = peers.get(child.id)
      if (child.runId && !contact) continue
      peers.set(child.id, { id: child.id, kind: 'child', title: childName(child), child,
        running: !!contact?.running, inactive: !contact || !!contact.inactive })
    }
  }
  const contacts = [...peers.values()].sort((a, b) => Number(!!a.inactive) - Number(!!b.inactive)
    || Number(!!b.child) - Number(!!a.child))
  const kinds = { main: '主对话', branch: '分支', child: '子代理' }
  if (!peers.has(view.peer)) {
    if (view.peer) view.drafts.set(view.peer, view.input.value)
    view.peer = contacts.find((p) => unreadMail(source, p.id))?.id || contacts[0]?.id
    view.input.value = view.drafts.get(view.peer) || ''
  }
  // Switching contact must not carry the "request reply" toggle over — it could
  // otherwise wake a different session and spend model quota by accident.
  if (view.replyPeer !== view.peer) {
    view.replyPeer = view.peer
    const cb = view.reply?.querySelector('input')
    if (cb) cb.checked = false
  }
  // Contacts are grouped by relationship; empty groups stay hidden.
  const row = (peer) => {
    const count = unreadMail(source, peer.id)
    return '<button type="button" data-peer="' + esc(peer.id) + '" aria-pressed="' + (view.peer === peer.id) +
      '" title="' + esc(peer.title) + '"><span class="ellipsis">' + esc(peer.title) + '</span>' +
      (count ? '<b>' + count + '</b>' : '') + '<small>' + kinds[peer.kind] +
      (peer.child ? ' · ' + esc(childInfo(peer.child)) : peer.inactive ? ' · 已结束' : peer.running ? ' · 运行中' : '') + '</small></button>'
  }
  view.list.innerHTML = [['main', '主会话'], ['branch', '会话分支'], ['child', '子代理']].map(([kind, title]) => {
    const items = contacts.filter((p) => p.kind === kind)
    return items.length ? '<div class="mail-group"><small>' + title + '</small>' + items.map(row).join('') + '</div>' : ''
  }).join('') || '<p>暂无联系人</p>'
  const peer = peers.get(view.peer)
  const messages = mail.filter((m) => m.from === view.peer || m.to === view.peer)
  const child = peer?.child
  if (child) {
    messages.push({ caption: '委派任务', text: child.title, time: child.startedAt })
    if (child.status !== 'in_progress' && child.log)
      messages.push({ caption: child.status === 'completed' ? '任务结果' : '运行记录',
        text: child.log, time: child.finishedAt || child.startedAt })
    messages.sort((a, b) => a.time - b.time)
  }
  view.heading.textContent = peer ? peer.title + ' · ' + kinds[peer.kind] + ' · ' + peer.id.slice(0, 6) : ''
  view.heading.hidden = !peer
  view.input.hidden = view.send.hidden = !peer || !!peer.inactive
  view.reply.hidden = !peer || !!peer.inactive || peer.kind === 'child'
  const near = view.thread.scrollHeight - view.thread.clientHeight - view.thread.scrollTop < 44
  view.thread.innerHTML = messages.map((m) => '<div class="mail-line' + (m.caption ? ' task-record' : m.from === source.id ? ' mine' : '') +
    '"><small>' + esc((m.caption || (m.from === source.id ? '我' : peer.title)) + (m.requestReply ? ' · 请求回复' : '')) + ' · ' + esc(new Date(m.time).toLocaleString('zh-CN', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) + '</small><div>' + esc(m.text) + '</div></div>').join('') ||
    '<p class="mail-empty">' + (!peer ? (source.parent ? '所属主对话当前不可用。' : '新建其他主对话、创建分支或启动子代理后，就能在这里联系。') :
      '与「' + esc(peer.title) + '」还没有消息。') + '</p>'
  if (near || view.lastPeer !== view.peer) view.thread.scrollTop = view.thread.scrollHeight
  view.lastPeer = view.peer
  view.input.disabled = view.send.disabled = !peer || !!peer.inactive || !!view.sending
  view.hint.textContent = !peer ? '' : peer.inactive ? (child ? '任务已结束，保留任务和消息记录' : '当前只能查看记录') :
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
    '<strong class="mail-heading ellipsis"></strong><div class="mail-thread" role="log"></div><textarea rows="3" maxlength="8000" aria-label="消息正文" placeholder="输入消息，Ctrl + Enter 发送"></textarea>' +
    '<div class="row"><small class="grow"></small><label class="mail-reply" title="启动对方空闲会话立即处理并回复，会消耗模型额度；普通发送只投递到收件箱"><input type="checkbox" name="requestReply">请求回复</label><button class="primary">发送</button></div></div></div>', null,
    async () => {
      if (!view.peer || view.sending || view.send.disabled || !view.input.value.trim()) return false
      view.sending = true
      view.input.disabled = view.send.disabled = true
      try {
        const result = await api('send_message', { id: owner, to: view.peer, text: view.input.value,
          requestReply: !view.reply.hidden && view.reply.querySelector('input').checked })
        view.drafts.delete(view.peer)
        view.input.value = ''
        if (result?.woke) toast('已唤醒「' + result.title + '」处理消息')
        else if (result?.note) toast(result.note)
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
    list: $('.mail-contacts'), heading: $('.mail-heading'), thread: $('.mail-thread'), input: $('.mail-body textarea'),
    hint: $('.mail-body .row small'), send: $('.mail-body .primary'), reply: $('.mail-reply') }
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

function openLocalFolder(initial, intent = 'switch', query = '', envOverride = null) {
  closeMenu()
  const owner = id, source = s
  // 浏览目标环境固定为打开对话框时的环境；中途切换会话/环境由 owner 守卫拦截。
  const envId = envOverride || (draft ? (draft.environment || 'local') : envIdOf(source))
  const envLabel = envName(envId)
  const dialog = document.createElement('dialog')
  dialog.className = 'folder-dialog'
  const title = { project: '添加工作区', add: '添加文件夹', default: '选择默认工作目录', worktree: '选择仓库内的目录' }[intent] || (envId === 'local' ? '打开本机文件夹' : '打开「' + envLabel + '」的文件夹')
  const control = (action, glyph, label) => '<button type="button" class="icon" data-control="' + action +
    '" title="' + label + '" aria-label="' + label + '">' + icon(glyph) + '</button>'
  dialog.innerHTML = '<header class="row"><strong class="grow">' + esc(title) + '</strong>' + control('cancel','x','关闭') +
    '</header><div class="folder-env">' + icon(envIcon(envOf(envId)?.type)) + envDot(envId) +
    '<span>运行环境：' + esc(envLabel) + '</span><small class="folder-home ellipsis"></small></div>' +
    '<div class="folder-nav">' + control('home','house','主目录') + control('up','arrow-up','上一级') +
    '<input name="path" aria-label="当前文件夹，可粘贴路径" autocomplete="off">' + control('go','arrow-right','前往路径') +
    '</div><input type="search" aria-label="搜索子文件夹" placeholder="搜索当前目录及子文件夹" autocomplete="off">' +
    '<div class="folder-browser" aria-live="polite"></div><div class="folder-error" role="alert"></div>' +
    '<footer class="row"><label class="grow"><input type="checkbox">显示隐藏文件夹</label>' +
    '<button class="outline" data-control="cancel">取消</button><button class="primary" data-control="select">选择此文件夹</button></footer>'
  const el = (selector) => dialog.querySelector(selector)
  const list = el('.folder-browser'), path = el('[name=path]'), search = el('[type=search]'), hidden = el('[type=checkbox]')
  const up = el('[data-control=up]'), select = el('[data-control=select]'), error = el('.folder-error'), homeLabel = el('.folder-home')
  let serial = 0, parent, cwd, timer, home = envOf(envId)?.info?.home || ''
  // 目标环境是 Windows 时用 win32 路径语义拼接子目录；归一与包含判断见 path-util.js。
  const winPaths = envOf(envId)?.info?.os === 'windows' || /^[A-Za-z]:[\\/]/.test(home)
  const joinDir = (base, name) => wyrmJoinDir(base, name, winPaths)
  const withinBase = (p) => wyrmWithinBase(p, base, winPaths)
  const samePath = (a, b) => wyrmSamePath(a, b, winPaths)
  if (home) homeLabel.textContent = 'home：' + home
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
      const result = await api('folder_list', { path: directory, hidden: hidden.checked, query: filter, environmentId: envId })
      if (serial !== request || !dialog.open) return
      if (result.home && result.home !== home) { home = result.home; homeLabel.textContent = 'home：' + home }
      if (base && !withinBase(result.cwd)) {
        list.textContent = '请选择仓库内部的文件夹，点击主页图标可返回仓库根目录。'
        return
      }
      cwd = path.value = result.cwd
      path.title = cwd
      path.scrollLeft = path.scrollWidth
      parent = result.parent
      const atBase = !!base && samePath(cwd, base)
      up.disabled = !parent || atBase
      select.disabled = !!filter || atBase
      list.innerHTML = result.dirs.map((name) => '<button type="button" class="menu-item" data-dir="' +
        esc(name) + '">' + icon('folder') + '<span class="grow">' + esc(name) + '</span>' + icon('chevron-right') +
        '</button>').join('') || '<p class="hint">' + (filter ? '没有找到匹配的文件夹' : '没有子文件夹') + '</p>'
      if (result.truncated) list.insertAdjacentHTML('beforeend', '<p class="hint">仅显示部分结果，请进入子目录继续搜索。</p>')
      list.scrollTop = 0
      localIcons(list)
    } catch (e) {
      if (serial === request) list.textContent = envId === 'local'
        ? '无法打开这个目录，请检查路径或返回主目录。'
        : '无法打开这个目录：' + (e?.message || '请检查路径') + '。若环境未连接，请先在环境菜单中重连。'
    }
  }
  async function choose() {
    if (select.disabled) return
    select.disabled = true
    try {
      if (intent === 'worktree') {
        if (!withinBase(cwd)) throw Error('请选择仓库内部的文件夹')
        modal.querySelector('[name=worktreeRoot]').value = wyrmRelativePath(cwd, base, winPaths)
      } else if (intent === 'default') {
        const result = await api('project', { path: cwd, setDefault: true, environmentId: envId })
        if (envId === 'local') {
          data.settings.defaultCwd = result.cwd
          const row = modal.querySelector('[data-a=settingsdefaultcwd]')
          if (row) row.textContent = result.cwd
        } else {
          // 远程环境的默认目录存在环境配置里，不能覆盖本机全局 defaultCwd。
          const env = envOf(envId)
          if (env) env.defaultCwd = result.cwd
          toast('已设为「' + envLabel + '」的默认目录：' + result.cwd)
        }
      } else if (intent === 'project') {
        const result = await api('project', { path: cwd, environmentId: envId })
        startDraft(result.cwd, false, envId)
      } else {
        if (owner !== id) throw Error('已切换会话，请重新选择')
        if (draft || intent === 'add') {
          const result = await api('project', { path: cwd, environmentId: envId })
          if (draft && owner === id) { resetDraftFolder(result.cwd, envId); render() }
          else toast('已添加工作区')
        } else if (envId !== envIdOf(s)) {
          await api('session_environment', { id: owner, environmentId: envId, mode: 'current', cwd })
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
    if (button.dataset.dir) return void browse(joinDir(cwd, button.dataset.dir))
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
  const start = source.cwd === data.scratchCwd ? '~' : source.cwd || '~'
  void browse(initial || (intent === 'add' || intent === 'project' ? '~' : start), query)
}
