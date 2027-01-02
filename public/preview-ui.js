// Embedded preview workspace. Lives inside the current Wyrm window and reuses
// the existing workbench theme, file APIs, artifact APIs and renderers.
;(() => {
  let current = null
  let mode = 'preview'
  let siblings = []

  const nameOf = (path) => String(path || '').split(/[\\/]/).pop() || '未命名文件'
  const textOf = () => {
    if (!current) return ''
    if (current.encoding !== 'base64') return String(current.content || '')
    try {
      const raw = atob(String(current.content || '').replace(/\s+/g, ''))
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      return new TextDecoder().decode(bytes)
    } catch { return '' }
  }
  const isText = () => current && !current.binary && !current.image && !current.previewData
  const mimeOf = () => current?.mime || current?.mimeType || 'application/octet-stream'

  function outlineHtml() {
    if (!current) return ''
    const text = textOf()
    const headings = [...text.matchAll(/^(#{1,3})\s+(.+)$/gm)].slice(0, 80).map((m) => ({ level: m[1].length, text: m[2].trim() }))
    const files = siblings.length ? `<div class="pv-side-title">同目录文件</div>` + siblings.map((f) => `<button type="button" class="pv-file-row" data-pv-file="${esc(f.path || f.name)}"><span>${icon(f.kind === 'directory' ? 'folder' : 'file')}</span><span class="grow fx-ellipsis">${esc(f.name || f.path)}</span></button>`).join('') : ''
    const outline = headings.length ? `<div class="pv-side-title">Outline</div>` + headings.map((h, i) => `<button type="button" class="pv-outline-row" data-pv-outline="${i}" style="padding-left:${8 + (h.level - 1) * 10}px">${esc(h.text)}</button>`).join('') : ''
    return files + outline || '<p class="hint">暂无导航信息</p>'
  }

  function bodyHtml() {
    if (!current) return ''
    if (current.image) return '<div class="pv-image"><img src="' + current.image + '" alt="' + esc(current.name) + '"></div>'
    if (current.previewData) {
      if (mimeOf() === 'application/pdf') return pdfPreview(current.previewData)
      if (mimeOf().startsWith('audio/') || mimeOf().startsWith('video/')) return mediaPreview(current.previewData, mimeOf())
    }
    if (current.binary) return '<div class="pv-empty">' + icon('file') + '<p>二进制文件</p><small>' + esc(mimeOf()) + ' · ' + (current.size || 0) + ' bytes</small></div>'
    const text = textOf()
    if (mode === 'code') {
      const ext = fileType(current.name || current.path || '')
      return '<pre class="output file-preview code-preview">' + text.split('\n').map((line) => syntax(line, ext)).join('\n') + '</pre>'
    }
    return textPreview(text, mimeOf(), current.name || current.path)
  }

  function renderHtml() {
    if (!current) return ''
    const name = current.name || nameOf(current.path)
    const path = current.path || current.sourceNode || current.id || ''
    const meta = [mimeOf(), current.size != null ? current.size + ' bytes' : '', current.truncated ? '内容已截断' : ''].filter(Boolean).join(' · ')
    const maximized = typeof window.wyrmPreviewMaximized === 'function' ? window.wyrmPreviewMaximized() : true
    return `<div class="pv-shell">
      <header class="pv-toolbar">
        <div class="grow pv-title"><b>${esc(name)}</b><small class="fx-ellipsis" title="${esc(path)}">${esc(path)}</small></div>
        <div class="pv-modes" role="group" aria-label="预览模式">
          <button type="button" class="${mode === 'preview' ? 'active' : ''}" data-pv-mode="preview">Preview</button>
          <button type="button" class="${mode === 'code' ? 'active' : ''}" data-pv-mode="code">Code</button>
        </div>
        <div class="pv-actions">
          <button type="button" class="icon" data-pv-action="copy" title="复制">${icon('copy')}</button>
          <button type="button" class="icon" data-pv-action="download" title="下载">${icon('download')}</button>
          <button type="button" class="icon" data-pv-action="chat" title="添加到对话">${icon('message-square-plus')}</button>
          <button type="button" class="icon" data-pv-action="terminal" title="插入终端">${icon('terminal')}</button>
          <button type="button" class="icon" data-pv-action="maximize" title="${maximized ? '还原预览宽度' : '加宽预览'}">${icon(maximized ? 'minimize-2' : 'maximize-2')}</button>
          <button type="button" class="icon" data-pv-action="close" title="关闭预览">${icon('x')}</button>
        </div>
      </header>
      <div class="pv-main">
        <aside class="pv-side">${outlineHtml()}</aside>
        <section class="pv-content">${bodyHtml()}</section>
      </div>
      <footer class="pv-meta">${esc(meta)}</footer>
    </div>`
  }

  function open(data) {
    if (!data) return
    current = { ...data, name: data.name || nameOf(data.path) }
    mode = 'preview'
    siblings = []
    if (current.path && typeof api === 'function') {
      const dir = current.path.includes('/') ? current.path.slice(0, current.path.lastIndexOf('/')) : '.'
      api('list_files', { relativePath: dir || '.' }).then((r) => {
        if (!current || current.path !== data.path) return
        siblings = (r.items || r.dirs || []).filter((x) => x.name !== current.name).slice(0, 100)
        refresh()
      }).catch(() => {})
    }
    if (typeof window.wyrmShowPreview === 'function') window.wyrmShowPreview(current)
  }

  function clear() {
    current = null
    mode = 'preview'
    siblings = []
  }

  function close() {
    if (typeof window.wyrmClosePreview === 'function') window.wyrmClosePreview()
    else clear()
  }

  function refresh() {
    if (typeof window.wyrmRefreshPreview === 'function') window.wyrmRefreshPreview()
  }

  async function copy() {
    if (!current) return
    try {
      await navigator.clipboard.writeText(isText() ? textOf() : (current.path || current.name || ''))
      toast('已复制')
    } catch { toast('复制失败') }
  }

  async function download() {
    if (!current) return
    try {
      let blob
      if (current.path && typeof api === 'function') {
        const r = await api('download_file', { relativePath: current.path })
        blob = new Blob([Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))], { type: r.mime || mimeOf() })
      } else if (current.previewData || current.image) {
        const uri = current.previewData || current.image
        const [head, data] = uri.split(',', 2)
        const mime = head.match(/data:([^;]+)/)?.[1] || mimeOf()
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        blob = new Blob([bytes], { type: mime })
      } else if (isText()) blob = new Blob([textOf()], { type: mimeOf() })
      if (!blob) return toast('该文件暂不支持直接下载')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = current.name || nameOf(current.path); a.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (error) { toast('下载失败：' + error.message) }
  }

  async function addChat() {
    if (!current) return
    if (current.artifact && typeof attAddArtifact === 'function') {
      if (current.artifact.content == null && current.artifact.id) {
        const r = await api('resource_read', { id: current.artifact.id, maxBytes: 50 * 1024 * 1024 })
        if (r.truncated) return toast('资源超过 50MB，无法添加到对话')
        await attAddArtifact({
          content: r.data,
          meta: { encoding: 'base64', name: current.artifact.name || current.name, mimeType: current.artifact.mimeType || mimeOf() },
        })
      } else await attAddArtifact(current.artifact)
    } else if (current.path && typeof attAddWorkspaceFile === 'function') await attAddWorkspaceFile(current.path, current)
    else return toast('暂无可添加的附件')
    toast('已添加到对话')
  }

  function addTerminal() {
    if (!current) return
    if (typeof terminalId === 'undefined' || !terminalId) return toast('请先打开终端')
    const value = current.path || current.name || ''
    const quoted = /^[A-Za-z0-9_./\\:-]+$/.test(value) ? value : "'" + value.replace(/'/g, "'\\''") + "'"
    api('terminal_input', { terminalId, data: quoted }).catch(() => {})
    toast('已插入终端输入')
  }

  function bind(root) {
    if (!root) return
    root.onclick = async (event) => {
      const modeBtn = event.target.closest('[data-pv-mode]')
      if (modeBtn) { mode = modeBtn.dataset.pvMode; refresh(); return }
      const fileBtn = event.target.closest('[data-pv-file]')
      if (fileBtn && typeof window.wyrmOpenFilePreview === 'function') { window.wyrmOpenFilePreview(fileBtn.dataset.pvFile); return }
      const outlineBtn = event.target.closest('[data-pv-outline]')
      if (outlineBtn) {
        const nodes = root.querySelectorAll('.file-markdown h1, .file-markdown h2, .file-markdown h3')
        nodes[Number(outlineBtn.dataset.pvOutline)]?.scrollIntoView({ block: 'start' })
        return
      }
      const action = event.target.closest('[data-pv-action]')?.dataset.pvAction
      if (action === 'close') close()
      else if (action === 'maximize') window.wyrmTogglePreviewMax?.()
      else if (action === 'copy') copy()
      else if (action === 'download') download()
      else if (action === 'chat') addChat()
      else if (action === 'terminal') addTerminal()
    }
    root.onkeydown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close() }
    }
  }

  window.PreviewWorkspace = { open, close, clear, refresh, isOpen: () => !!current, renderHtml, bind }
})()
