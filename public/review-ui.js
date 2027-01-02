// v1.0 第一波 · 本轮文件审阅 + 命名检查点面板（独立模块，window.ReviewUI）。
// 只读消费 turnChanges（本轮净变更记录）与检查点后端动作；不查询工作树历史、不执行命令。
// 恢复复用后端 checkpoint_restore（file-history 已验证路径）；冲突时后端拒绝且 UI 不提供覆盖按钮。
;(() => {
  const state = { mode: 'inline', file: '' }
  let apiFn = null
  const call = (action, params) => {
    const fn = apiFn || (typeof window.api === 'function' ? window.api : null)
    if (!fn) return Promise.reject(Error('接口不可用'))
    return fn(action, params)
  }
  const fmt = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null)
  const unavailable = { binary: '二进制文件', 'too-large': '超过 2 MB 未统计', unknown: '统计不可用' }
  const exact = (f) => f.stats === 'exact' && fmt(f.added) !== null && fmt(f.removed) !== null
  const kinds = { added: ['A', '新增'], modified: ['M', '修改'], deleted: ['D', '删除'] }
  const SCOPE_NOTE = '检查点记录命名轮完成时的版本；恢复会把命名后记录到的文件还原到命名时版本（不改对话）。仅覆盖有文件快照记录的 write/edit 改动；不包含任意 Git 操作或 shell 命令产生的改动。'

  function filesOf(record) {
    if (!record || record.version !== 1 || !Array.isArray(record.files)) return null
    const byPath = new Map()
    for (const f of record.files) if (f?.path) byPath.set(f.path, f)
    return [...byPath.values()].filter((f) => !f.netZero && f.status !== 'net-zero')
  }
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

  // 行内 / 并排两种视图都由同一份净差异行 [' ', '+', '-', text] 生成（'...' 为上下文省略行）。
  function inlineRows(lines) {
    return lines.map(([sign, text]) => {
      const cls = sign === '+' ? 'rv-add' : sign === '-' ? 'rv-del' : 'rv-ctx'
      return `<div class="rv-line ${cls}"><span class="rv-sign" aria-hidden="true">${sign === '+' ? '+' : sign === '-' ? '−' : ' '}</span><pre class="rv-text">${esc(text)}</pre></div>`
    }).join('')
  }
  // 并排视图：左右整列各自一个滚动容器（每侧至多一条横向滚动条），行高对齐、垂直滚动同步；
  // 增删不等时对侧用中性占位（不把纯新增画成删除）；行号为差异片段序号（turnChanges.diff 不含原文件行号）。
  function splitCols(lines) {
    const pairs = []
    let dels = [], adds = []
    const flush = () => {
      const n = Math.max(dels.length, adds.length)
      for (let i = 0; i < n; i++) pairs.push({ old: dels[i] !== undefined ? dels[i] : null, new: adds[i] !== undefined ? adds[i] : null })
      dels = []; adds = []
    }
    for (const [sign, text] of lines) {
      if (sign === '-') { if (adds.length) flush(); dels.push(text) }
      else if (sign === '+') adds.push(text)
      else { flush(); pairs.push({ old: text, new: text, ctx: true }) }
    }
    flush()
    let oldNo = 0, newNo = 0
    const oldRows = [], newRows = []
    for (const p of pairs) {
      if (p.ctx) {
        oldNo++; newNo++
        oldRows.push(`<div class="rv-sline rv-ctx"><span class="rv-ln">${oldNo}</span><span class="rv-sign"> </span><pre class="rv-text">${esc(p.old)}</pre></div>`)
        newRows.push(`<div class="rv-sline rv-ctx"><span class="rv-ln">${newNo}</span><span class="rv-sign"> </span><pre class="rv-text">${esc(p.new)}</pre></div>`)
      } else {
        if (p.old !== null) { oldNo++; oldRows.push(`<div class="rv-sline rv-del"><span class="rv-ln">${oldNo}</span><span class="rv-sign">−</span><pre class="rv-text">${esc(p.old)}</pre></div>`) }
        else oldRows.push('<div class="rv-sline rv-ph" aria-hidden="true"><span class="rv-ln"></span><span class="rv-sign"></span><pre class="rv-text"> </pre></div>')
        if (p.new !== null) { newNo++; newRows.push(`<div class="rv-sline rv-add"><span class="rv-ln">${newNo}</span><span class="rv-sign">+</span><pre class="rv-text">${esc(p.new)}</pre></div>`) }
        else newRows.push('<div class="rv-sline rv-ph" aria-hidden="true"><span class="rv-ln"></span><span class="rv-sign"></span><pre class="rv-text"> </pre></div>')
      }
    }
    return `<div class="rv-split2" data-rv-split2><div class="rv-split-col rv-split-old" data-rv-col="old"><div class="rv-col-head">修改前<small>行号为差异片段序号</small></div><div class="rv-col-body" tabindex="0" data-rv-col-body="old" aria-label="修改前（片段序号）">${oldRows.join('')}</div></div>` +
      `<div class="rv-split-col rv-split-new" data-rv-col="new"><div class="rv-col-head">修改后<small>行号为差异片段序号</small></div><div class="rv-col-body" tabindex="0" data-rv-col-body="new" aria-label="修改后（片段序号）">${newRows.join('')}</div></div></div>`
  }

  function renderTurnReview(session, start, end) {
    const messages = session?.messages
    const first = messages?.[start]
    const record = first?.turnChanges
    if (!first || first.role !== 'user' || first.steering || !record || record.version !== 1 || (first.turnId && record.turnId !== first.turnId)) return ''
    const files = filesOf(record)
    if (!files) return ''
    if (!files.length) {
      const note = record.complete ? '本轮没有有记录的净文件变更。' : '本轮有文件变更，但无法统计净行数。'
      return `<section class="rv-review" data-rv-start="${start}" aria-label="本轮文件审阅"><p class="rv-note">${esc(note)}</p></section>`
    }
    if (!files.some((f) => f.path === state.file)) state.file = files[0].path
    const f = files.find((x) => x.path === state.file) || files[0]
    const known = record.status !== 'unknown' ? files.filter(exact) : []
    const partial = record.status !== 'complete' || !record.complete || known.length !== files.length
    const tabs = files.map((x) => {
      const k = kinds[x.status] || ['?', '状态未知']
      const stats = exact(x) && record.status !== 'unknown' ? `<span class="rv-stat"><b class="rv-plus">+${x.added}</b><b class="rv-minus">−${x.removed}</b></span>` : '<span class="rv-unk">未统计</span>'
      return `<button type="button" class="rv-file${x.path === f.path ? ' active' : ''}" data-rv-file="${esc(x.path)}" aria-pressed="${x.path === f.path}"><span class="rv-kind" title="${k[1]}">${k[0]}</span><span class="rv-name">${esc(x.path)}</span>${stats}</button>`
    }).join('')
    let pane
    if (!exact(f) || !Array.isArray(f.diff) || !f.diff.length) {
      pane = `<div class="rv-empty">${esc(f.issue || unavailable[f.stats] || '本轮没有可用的差异详情')}</div>`
    } else {
      pane = (state.mode === 'split'
        ? splitCols(f.diff)
        : `<div class="rv-diff rv-inline" data-rv-mode-view="inline">${inlineRows(f.diff)}</div>`) +
        (f.diffTruncated ? '<p class="rv-note">差异过长已截断，仅显示前部内容。</p>' : '')
    }
    return `<section class="rv-review" data-rv-start="${start}" aria-label="本轮文件审阅">` +
      `<header class="rv-head"><strong>本轮文件审阅 · ${files.length} 个文件</strong>` +
      (partial ? '<span class="rv-unk">仅统计有记录的变更，部分项未统计</span>' : '') +
      `<span class="grow"></span><span class="rv-toggle" role="group" aria-label="审阅视图切换">` +
      `<button type="button" class="rv-mode${state.mode === 'inline' ? ' active' : ''}" data-rv-mode="inline" aria-pressed="${state.mode === 'inline'}">行内</button>` +
      `<button type="button" class="rv-mode${state.mode === 'split' ? ' active' : ''}" data-rv-mode="split" aria-pressed="${state.mode === 'split'}">并排</button></span></header>` +
      `<div class="rv-files" role="tablist" aria-label="本轮变更文件">${tabs}</div>${pane}</section>`
  }

  // 检查点面板：列表/新建/重命名/删除/查看恢复预览（冲突禁止确认）/确认恢复。
  // 所有动作经后端 checkpoint_* 动作；后端未就绪或失败时明确提示，不显示假成功。
  function renderCheckpoints(session, list, opts = {}) {
    const sid = session?.id
    const items = Array.isArray(list) ? list : []
    const rows = items.map((cp) => {
      const cov = cp.coverage || { fileCount: 0, files: [], scopeNote: SCOPE_NOTE }
      const files = (cov.files || []).slice(0, 6).map((f) => esc(f.path)).join('、') + ((cov.files || []).length > 6 ? ' 等' : '')
      return `<li class="rv-cp" data-rv-cp-id="${esc(cp.id)}"><div class="rv-cp-main"><b>${esc(cp.name)}</b><small>轮次 ${esc(cp.turnKey || cp.messageId)} · 覆盖 ${Number(cov.fileCount) || 0} 个文件 · ${new Date(cp.createdAt || 0).toLocaleString()}</small>` +
        (files ? `<small class="rv-cp-files" title="${esc(cov.scopeNote || SCOPE_NOTE)}">${files}</small>` : '') + '</div>' +
        `<div class="rv-cp-actions"><button type="button" class="outline tiny" data-rv-cp="preview" data-rv-id="${esc(cp.id)}">查看恢复预览</button>` +
        `<button type="button" class="outline tiny" data-rv-cp="rename" data-rv-id="${esc(cp.id)}">重命名</button>` +
        `<button type="button" class="outline tiny" data-rv-cp="delete" data-rv-id="${esc(cp.id)}">删除</button></div></li>`
    }).join('')
    const disabled = opts.unavailable ? ' disabled' : ''
    return `<section class="rv-checkpoints" data-rv-session="${esc(sid || '')}" aria-label="命名检查点">` +
      `<details class="rv-cp-fold" open><summary><strong>命名检查点</strong><small>命名轮完成时的版本；仅恢复文件、不改对话</small></summary><div class="rv-cp-body">` +
      (opts.unavailable ? `<p class="rv-note rv-warn">检查点功能暂不可用：${esc(opts.unavailable)}</p>` : '') +
      `<form class="rv-cp-new" data-rv-cp-form><input type="text" maxlength="60" placeholder="检查点名称（1–60 字符）" aria-label="检查点名称" data-rv-cpname${disabled}><button type="submit" class="primary tiny"${disabled}>保存为检查点</button></form>` +
      (items.length ? `<ul class="rv-cp-list">${rows}</ul>` : '<p class="rv-note">当前会话还没有命名检查点。</p>') +
      `<div class="rv-cp-preview" data-rv-cp-preview hidden></div>` +
      `<p class="rv-scope">${esc(SCOPE_NOTE)}</p></div></details></section>`
  }

  function previewHtml(preview) {
    const cp = preview.checkpoint || {}
    const files = Array.isArray(preview.files) ? preview.files : []
    const conflicts = Array.isArray(preview.conflicts) ? preview.conflicts : []
    const actions = { replace: '恢复为命名时版本', delete: '删除（命名后新增）', restore: '恢复为命名时版本', blocked: '外部修改，无法回到命名时版本' }
    const rows = files.map((f) => `<li class="rv-pf${f.conflict ? ' conflict' : ''}"><span class="rv-pa">${esc(actions[f.action] || f.action)}</span><code>${esc(f.path)}</code>${f.conflict ? '<b class="rv-conflict">磁盘已变化，禁止覆盖</b>' : ''}</li>`).join('')
    const can = preview.canRestore === true && conflicts.length === 0 && !!preview.token
    return `<div class="rv-pv-head"><strong>恢复预览 · ${esc(cp.name || '')}</strong><small>${esc(cp.turnKey || '')}</small></div>` +
      (files.length ? `<ul class="rv-pv-files">${rows}</ul>` : '') +
      (conflicts.length
        ? `<p class="rv-note rv-warn">磁盘文件已被外部修改，已阻止覆盖：${esc(conflicts.join('、'))}（请先处理外部修改后重新预览）</p>`
        : (preview.reason ? `<p class="rv-note">${esc(preview.reason)}</p>` : '')) +
      `<div class="rv-pv-actions">${can ? `<button type="button" class="primary tiny" data-rv-cp="restore" data-rv-id="${esc(cp.id || '')}" data-rv-token="${esc(preview.token)}">确认恢复（仅文件）</button>` : ''}<button type="button" class="outline tiny" data-rv-cp="cancel-preview">关闭预览</button></div>`
  }

  function toastMsg(msg, bad) {
    if (typeof toast === 'function') { toast(msg); return }
    if (typeof window.ReviewUI.onMessage === 'function') window.ReviewUI.onMessage(msg, !!bad)
  }
  async function refreshCheckpoints(root, session, onRefresh) {
    const box = root.querySelector('.rv-checkpoints')
    if (!box) return
    try {
      const list = await call('checkpoint_list', { id: session.id })
      const tmp = document.createElement('div')
      tmp.innerHTML = renderCheckpoints(session, list)
      box.replaceWith(tmp.firstElementChild)
      if (typeof onRefresh === 'function') onRefresh()
    } catch (e) {
      const tmp = document.createElement('div')
      tmp.innerHTML = renderCheckpoints(session, [], { unavailable: e?.message || '接口不可用' })
      box.replaceWith(tmp.firstElementChild)
    }
  }
  // 事件绑定（委托）：root 内 [data-rv-mode]/[data-rv-file]/[data-rv-cp]；ctx: {session,start,end,messageId,onRefresh}
  function bind(root, ctx = {}) {
    if (!root) return
    const syncSplit = () => {
      const cols = [...root.querySelectorAll('.rv-col-body')]
      if (cols.length !== 2) return
      let lock = false
      for (const col of cols) col.addEventListener('scroll', () => {
        if (lock) return
        lock = true
        const other = cols.find((c) => c !== col)
        if (other && Math.abs(other.scrollTop - col.scrollTop) > 1) other.scrollTop = col.scrollTop
        requestAnimationFrame(() => { lock = false })
      }, { passive: true })
    }
    const refreshReview = () => {
      const holder = root.querySelector('.rv-review')
      if (!holder) return
      const tmp = document.createElement('div')
      tmp.innerHTML = renderTurnReview(ctx.session, ctx.start, ctx.end)
      if (tmp.firstElementChild) { holder.replaceWith(tmp.firstElementChild); syncSplit() }
    }
    syncSplit()
    root.addEventListener('click', async (event) => {
      const mode = event.target.closest?.('[data-rv-mode]')
      if (mode && root.contains(mode)) { state.mode = mode.dataset.rvMode === 'split' ? 'split' : 'inline'; refreshReview(); return }
      const file = event.target.closest?.('[data-rv-file]')
      if (file && root.contains(file)) { state.file = file.dataset.rvFile; refreshReview(); return }
      const btn = event.target.closest?.('[data-rv-cp]')
      if (!btn || !root.contains(btn)) return
      event.preventDefault()
      const action = btn.dataset.rvCp, cpId = btn.dataset.rvId || ''
      const pv = root.querySelector('[data-rv-cp-preview]')
      const session = ctx.session
      if (action === 'cancel-preview') { if (pv) { pv.hidden = true; pv.innerHTML = '' } return }
      if (action === 'preview') {
        if (pv) { pv.hidden = false; pv.innerHTML = '<p class="rv-note">正在生成恢复预览…</p>' }
        try {
          const preview = await call('checkpoint_preview', { id: session.id, checkpointId: cpId })
          if (pv) { pv.hidden = false; pv.innerHTML = previewHtml(preview || {}) }
        } catch (e) { if (pv) { pv.hidden = false; pv.innerHTML = `<p class="rv-note rv-warn">无法生成恢复预览：${esc(e?.message || '未知错误')}</p>` } }
        return
      }
      if (action === 'restore') {
        btn.disabled = true
        try {
          const r = await call('checkpoint_restore', { id: session.id, checkpointId: cpId, token: btn.dataset.rvToken || '' })
          if (pv) { pv.hidden = true; pv.innerHTML = '' }
          toastMsg('已从检查点恢复 ' + (r?.restored || 0) + ' 个文件到命名时版本（仅文件，对话未改）')
          if (typeof ctx.onRestored === 'function') ctx.onRestored(r)
        } catch (e) {
          btn.disabled = false
          const msg = e?.message || '恢复失败'
          if (pv) pv.insertAdjacentHTML('beforeend', `<p class="rv-note rv-warn">${esc(msg)}</p>`)
          toastMsg('恢复被拒绝：' + msg, true)
        }
        return
      }
      if (action === 'rename') {
        const name = typeof window.prompt === 'function' ? window.prompt('新的检查点名称（1–60 字符）', '') : ''
        if (name == null) return
        try { await call('checkpoint_rename', { id: session.id, checkpointId: cpId, name }); await refreshCheckpoints(root, session, ctx.onRefresh); toastMsg('检查点已重命名') } catch (e) { toastMsg('重命名失败：' + (e?.message || '未知错误'), true) }
        return
      }
      if (action === 'delete') {
        if (typeof window.confirm === 'function' && !window.confirm('删除该检查点？（只删除命名点，不恢复文件）')) return
        try { await call('checkpoint_delete', { id: session.id, checkpointId: cpId }); await refreshCheckpoints(root, session, ctx.onRefresh); toastMsg('检查点已删除') } catch (e) { toastMsg('删除失败：' + (e?.message || '未知错误'), true) }
      }
    })
    root.addEventListener('submit', async (event) => {
      const form = event.target.closest?.('[data-rv-cp-form]')
      if (!form || !root.contains(form)) return
      event.preventDefault()
      const input = form.querySelector('[data-rv-cpname]')
      const name = String(input?.value || '').trim()
      if (!name) { toastMsg('请填写检查点名称', true); return }
      if (!ctx.messageId) { toastMsg('请选择要标记的会话轮次', true); return }
      try {
        const cp = await call('checkpoint_create', { id: ctx.session.id, messageId: ctx.messageId, name })
        if (input) input.value = ''
        await refreshCheckpoints(root, ctx.session, ctx.onRefresh)
        toastMsg('已保存检查点：' + (cp?.name || name))
      } catch (e) { toastMsg('保存检查点失败：' + (e?.message || '未知错误'), true) }
    })
  }

  window.ReviewUI = { renderTurnReview, renderCheckpoints, previewHtml, bind, configure: (opts = {}) => { if (typeof opts.api === 'function') apiFn = opts.api }, state, SCOPE_NOTE }
})()
