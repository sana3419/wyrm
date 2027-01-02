// Embedded preview workspace. Lives inside the current Wyrm window and reuses
// the existing workbench theme, file APIs, artifact APIs and renderers.
;(() => {
  let current = null
  let mode = 'preview'
  let siblings = []
  let loadingMore = false
  let openIntent = false // 用户打开了预览（显式关闭/清除后为 false）
  let openOwner = '' // 打开预览时的会话 id，避免跨会话恢复
  let lastPreviewedFile = '' // 最近一次文件预览的路径（产物预览覆盖后关闭时回到其所在目录）
  // 阅读位置分开记忆：预览（Preview）与代码（Code）各自一份滚动位置，侧栏文件树/大纲另存；最多保留 60 条。
  const scrollMemory = new Map() // path::mode → scrollTop
  const sideMemory = new Map() // path → scrollTop
  const scrollKey = () => (current ? (current.path || current.id || current.name || '') : '')
  const modeScrollKey = () => scrollKey() + '::' + mode
  const byteLen = (text) => {
    try { return new TextEncoder().encode(String(text || '')).length } catch { return String(text || '').length }
  }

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
  const BITMAP_MIME = /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i
  const isBitmapMime = (m) => BITMAP_MIME.test(String(m || '').trim())
  // 图片模式：多图描述（A/ImageViewer.open）或受支持的位图文件/产物；SVG 继续走既有安全路径，不进入图片查看器。
  const imageMode = () => !!(current && (Array.isArray(current.images) || ((current.image || current.previewData) && isBitmapMime(mimeOf())) || (current.artifact && isBitmapMime(artifactMime(current.artifact)))))
  const isText = () => current && !current.binary && !current.image && !current.previewData && !imageMode()
  const mimeOf = () => current?.mime || current?.mimeType || (Array.isArray(current?.images) ? current.images[current.index || 0]?.mimeType : '') || 'application/octet-stream'
  const imageDescriptor = () => {
    if (!current) return null
    if (typeof window.ImageViewer?.descriptorOf === 'function') {
      const d = window.ImageViewer.descriptorOf(current)
      if (d) return d
    }
    if (Array.isArray(current.images) && current.images.length) return current.images[current.index || 0]
    return null
  }

  function imageSideHtml() {
    const d = imageDescriptor() || {}
    const n = Array.isArray(current.images) ? current.images.length : 1
    const idx = Number(current.index) || 0
    const meta = '<div class="iv-side-meta"><b>' + esc(d.name || current.name || '图片') + '</b>' +
      (d.mimeType ? '<code>' + esc(d.mimeType) + '</code>' : '') +
      (d.size != null ? '<small>' + esc(d.size) + ' bytes</small>' : '') +
      (n > 1 ? '<small>第 ' + (idx + 1) + ' / ' + n + ' 张</small>' : '') +
      (d.source ? '<small>来源：' + esc({ artifact: '产物', resource: '资源', workspace: '工作区文件', attachment: '附件', data: '内联图片' }[d.source] || d.source) + '</small>' : '') +
      (d.path ? '<small class="fx-ellipsis" title="' + esc(d.path) + '">' + esc(d.path) + '</small>' : '') +
      '</div>'
    const files = siblings.length ? '<div class="pv-side-title">同目录文件</div>' + siblings.map((f) => `<button type="button" class="pv-file-row" data-pv-file="${esc(f.path || f.name)}"><span>${icon(f.kind === 'directory' ? 'folder' : 'file')}</span><span class="grow fx-ellipsis">${esc(f.name || f.path)}</span></button>`).join('') : ''
    return meta + files
  }
  function outlineHtml() {
    if (!current) return ''
    if (imageMode()) return imageSideHtml()
    const text = textOf()
    const headings = [...text.matchAll(/^(#{1,3})\s+(.+)$/gm)].slice(0, 80).map((m) => ({ level: m[1].length, text: m[2].trim() }))
    const files = siblings.length ? `<div class="pv-side-title">同目录文件</div>` + siblings.map((f) => `<button type="button" class="pv-file-row" data-pv-file="${esc(f.path || f.name)}"><span>${icon(f.kind === 'directory' ? 'folder' : 'file')}</span><span class="grow fx-ellipsis">${esc(f.name || f.path)}</span></button>`).join('') : ''
    const outline = headings.length ? `<div class="pv-side-title">Outline</div>` + headings.map((h, i) => `<button type="button" class="pv-outline-row" data-pv-outline="${i}" style="padding-left:${8 + (h.level - 1) * 10}px">${esc(h.text)}</button>`).join('') : ''
    return files + outline || '<p class="hint">暂无导航信息</p>'
  }

  function bodyHtml() {
    if (!current) return ''
    if (imageMode()) {
      if (typeof window.ImageViewer?.renderHtml === 'function') return window.ImageViewer.renderHtml(current)
      return '<div class="pv-empty">' + icon('image-off') + '<p>图片查看器未加载</p><small>' + esc(current.name || '') + '</small></div>'
    }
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

  const canLoadMore = () => !!(current && current.truncated && current.path && !current.artifact && !current.encoding && isText())
  const loadedBytes = () => (isText() && !current?.encoding ? byteLen(textOf()) : null)

  function renderHtml() {
    if (!current) return ''
    const name = current.name || nameOf(current.path)
    const imgDesc = imageMode() ? imageDescriptor() : null
    const path = (imgDesc?.path || current.path) || current.sourceNode || current.id || ''
    const loaded = loadedBytes()
    const readNote = current.truncated && loaded != null && current.size != null
      ? '已读 ' + loaded + ' / ' + current.size + ' 字节'
      : current.size != null ? current.size + ' bytes' : ''
    const imgMode = imageMode()
    const imgCount = Array.isArray(current.images) ? current.images.length : 1
    const imgIndex = Number(current.index) || 0
    const imgSize = imgDesc?.size ?? current.size
    const meta = imgMode
      ? [mimeOf(), imgSize != null ? imgSize + ' bytes' : '', imgCount > 1 ? '第 ' + (imgIndex + 1) + ' / ' + imgCount + ' 张' : ''].filter(Boolean).join(' · ')
      : [mimeOf(), readNote, current.truncated && current.artifact ? '内容已截断' : ''].filter(Boolean).join(' · ')
    const maximized = typeof window.wyrmPreviewMaximized === 'function' ? window.wyrmPreviewMaximized() : true
    // 深链：文件预览 → 变更页对应文件；产物预览 → 产物页对应条目（复用 app.js 既有动作）。
    const artObj = current.artifact || imgDesc?.artifact || null
    const artifactKey = artObj ? (artObj.key || artObj.id || '') : ''
    const changeFile = (imgDesc?.path || current.path) || ''
    const changeLink = changeFile && !artObj
      ? '<button type="button" class="icon" data-a="changedeep" data-v="' + esc(JSON.stringify({ scope: 'uncommitted', file: changeFile })) +
        '" title="在变更页查看该文件" aria-label="在变更页查看该文件">' + icon('git-compare-arrows') + '</button>'
      : ''
    const artifactLink = artifactKey
      ? '<button type="button" class="icon" data-a="artifactopen" data-v="' + esc(artifactKey) +
        '" title="在产物页定位" aria-label="在产物页定位">' + icon('package-open') + '</button>'
      : ''
    return `<div class="pv-shell${imgMode ? ' pv-image-mode' : ''}">
      <header class="pv-toolbar">
        <div class="grow pv-title"><b>${esc(name)}</b><small class="fx-ellipsis" title="${esc(path)}">${esc(path)}</small></div>
        <div class="pv-modes" role="group" aria-label="预览模式">
          <button type="button" class="${mode === 'preview' ? 'active' : ''}" data-pv-mode="preview">Preview</button>
          <button type="button" class="${mode === 'code' ? 'active' : ''}" data-pv-mode="code">Code</button>
        </div>
        <div class="pv-actions">${changeLink}${artifactLink}
          <button type="button" class="icon" data-pv-action="${imgMode ? 'copy-image' : 'copy'}" title="${imgMode ? '复制图片' : '复制'}" aria-label="${imgMode ? '复制图片' : '复制'}">${icon(imgMode ? 'image' : 'copy')}</button>
          <button type="button" class="icon" data-pv-action="download" title="下载" aria-label="下载">${icon('download')}</button>
          <button type="button" class="icon" data-pv-action="chat" title="${imgMode ? '添加到对话（作为图片附件）' : '添加到对话'}" aria-label="${imgMode ? '添加到对话（作为图片附件）' : '添加到对话'}">${icon('message-square-plus')}</button>
          <button type="button" class="icon" data-pv-action="terminal" title="插入终端">${icon('terminal')}</button>
          <button type="button" class="icon" data-pv-action="maximize" title="${maximized ? '还原预览宽度' : '加宽预览'}">${icon(maximized ? 'minimize-2' : 'maximize-2')}</button>
          <button type="button" class="icon" data-pv-action="close" title="关闭预览">${icon('x')}</button>
        </div>
      </header>
      <div class="pv-main">
        <aside class="pv-side">${outlineHtml()}</aside>
        <section class="pv-content${imgMode ? ' pv-image-content' : ''}" tabindex="-1">${bodyHtml()}</section>
      </div>
      <footer class="pv-meta"><span class="grow ellipsis">${esc(meta)}</span>${canLoadMore() ? `<button type="button" class="pv-loadmore" data-pv-action="more" title="继续读取后续内容">${icon('plus')}继续加载</button>` : ''}</footer>
    </div>`
  }

  function open(data) {
    if (!data) return
    if (data.path) lastPreviewedFile = data.path
    else if (lastPreviewedFile && typeof filePath !== 'undefined' && filePath === lastPreviewedFile) {
      // 产物预览（无 path）覆盖文件预览：关闭后回到原文件所在目录，避免把文件路径当目录列出。
      const cut = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
      filePath = cut === 0 ? '/' : cut > 0 ? filePath.slice(0, cut) : ''
    }
    let images = null, index = 0
    if (Array.isArray(data.images) && data.images.length) {
      images = data.images
      index = Math.min(Math.max(Number(data.index) || 0, 0), images.length - 1)
    } else if ((data.image && isBitmapMime(data.mime || data.mimeType)) || (data.previewData && isBitmapMime(data.mime || data.mimeType)) || (data.artifact && isBitmapMime(artifactMime(data.artifact)))) {
      // 单张位图（工作区文件预览 / 产物预览 / ImageViewer.open(descriptor)）：归一为统一图片描述
      images = [{
        source: data.artifact ? 'artifact' : data.path ? 'workspace' : 'data',
        id: data.artifact?.id || data.id,
        path: data.path,
        environmentId: data.environmentId,
        name: data.name || nameOf(data.path) || data.artifact?.meta?.name,
        mimeType: data.mime || data.mimeType || (data.artifact ? artifactMime(data.artifact) : ''),
        alt: data.alt,
        size: data.size ?? data.artifact?.size,
        artifact: data.artifact,
        content: typeof data.artifact?.content === 'string' ? data.artifact.content : data.content,
        encoding: data.artifact?.meta?.encoding || data.encoding,
        dataUri: data.image || (isBitmapMime(data.mime || data.mimeType) ? data.previewData : '') || '',
      }]
    }
    const firstImg = images ? images[index] : null
    current = { ...data, name: data.name || firstImg?.name || nameOf(data.path), ...(images ? { images, index, ownerSessionId: data.ownerSessionId != null ? data.ownerSessionId : (data.owner != null ? data.owner : (typeof id !== 'undefined' ? id : '')) } : {}) }
    mode = 'preview'
    siblings = []
    openIntent = true
    openOwner = typeof id !== 'undefined' ? id : ''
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
    try { window.ImageViewer?.unbind?.() } catch {}
    current = null
    mode = 'preview'
    siblings = []
    openIntent = false
  }

  function close() {
    openIntent = false
    if (typeof window.wyrmClosePreview === 'function') window.wyrmClosePreview()
    else clear()
  }

  function refresh() {
    if (typeof window.wyrmRefreshPreview === 'function') window.wyrmRefreshPreview()
  }

  async function loadMore() {
    if (!current || loadingMore || !canLoadMore()) return
    loadingMore = true
    try {
      const offset = byteLen(String(current.content || ''))
      const r = await api('preview_file', { relativePath: current.path, offset })
      if (!current || current.path !== r.path) return
      if (r.binary) { toast('后续内容为二进制，已停止继续加载'); return }
      current.content = String(current.content || '') + String(r.content || '')
      current.size = r.size
      current.truncated = !!r.truncated
      if (r.mime) current.mime = r.mime
      refresh()
    } catch (error) { toast('继续加载失败：' + error.message) }
    finally { loadingMore = false }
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

  // 图片动作：唯一契约 window.ImageActions.addToInput/copyImage(d, { owner })，D 默认 toast 反馈；
  // 组件缺失时明确提示，不保留旧方法名回退，也不退回文本/附件平行兜底。
  async function copyImage() {
    const d = imageDescriptor()
    if (!d) return toast('暂无可复制的图片')
    const owner = current?.ownerSessionId || openOwner
    if (typeof window.ImageActions?.copyImage !== 'function') return toast('复制图片失败：图片操作组件未加载')
    try { await window.ImageActions.copyImage(d, { owner }) } catch (e) { toast('复制图片失败：' + (e?.message || '未知错误')) }
  }
  async function attachImage() {
    const d = imageDescriptor()
    if (!d) return toast('暂无可添加的图片')
    const owner = current?.ownerSessionId || openOwner
    if (typeof window.ImageActions?.addToInput !== 'function') return toast('添加图片失败：图片操作组件未加载')
    try {
      const r = await window.ImageActions.addToInput(d, { owner })
      if (r?.ok && typeof input !== 'undefined' && input?.focus) input.focus()
    } catch (e) { toast('添加图片失败：' + (e?.message || '未知错误')) }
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
    if (imageMode()) {
      // 图片模式：由 ImageViewer 负责缩放/平移/适配/1:1/键盘复位/多图切换；重绘不丢缩放与索引。
      window.ImageViewer?.bind?.(root, current, { onRefresh: refresh })
      root.onclick = async (event) => {
        const fileBtn = event.target.closest('[data-pv-file]')
        if (fileBtn && typeof window.wyrmOpenFilePreview === 'function') { window.wyrmOpenFilePreview(fileBtn.dataset.pvFile); return }
        const action = event.target.closest('[data-pv-action]')?.dataset.pvAction
        if (action === 'close') close()
        else if (action === 'maximize') window.wyrmTogglePreviewMax?.()
        else if (action === 'copy-image' || action === 'copy') copyImage()
        else if (action === 'download') window.ImageViewer?.download ? window.ImageViewer.download(window.ImageViewer.descriptorOf?.(current) || current, { ownerSessionId: current?.ownerSessionId || openOwner }) : download()
        else if (action === 'chat') attachImage()
        else if (action === 'terminal') addTerminal()
      }
      root.onkeydown = (event) => {
        if (event.key === 'Escape') { event.preventDefault(); close() }
      }
      return
    }
    // 恢复并持续记忆：Preview / Code 各记一份正文滚动，侧栏单独记忆。
    const content = root.querySelector('.pv-content')
    const side = root.querySelector('.pv-side')
    const key = modeScrollKey()
    const sideKey = scrollKey()
    if (content && scrollMemory.get(key)) content.scrollTop = scrollMemory.get(key)
    if (side && sideMemory.get(sideKey)) side.scrollTop = sideMemory.get(sideKey)
    content?.addEventListener('scroll', () => {
      scrollMemory.set(key, content.scrollTop)
      if (scrollMemory.size > 60) scrollMemory.delete(scrollMemory.keys().next().value)
    }, { passive: true })
    side?.addEventListener('scroll', () => {
      sideMemory.set(sideKey, side.scrollTop)
      if (sideMemory.size > 60) sideMemory.delete(sideMemory.keys().next().value)
    }, { passive: true })
    // 打开/重绘预览后若焦点落空，把焦点交给预览正文，保证 Esc 关闭与键盘滚动可用。
    const active = document.activeElement
    if (content && (!active || active === document.body || active === document.documentElement)) content.focus({ preventScroll: true })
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
      else if (action === 'more') loadMore()
    }
    root.onkeydown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close() }
    }
  }

  window.PreviewWorkspace = { open, close, clear, refresh, isOpen: () => !!current, renderHtml, bind, loadMore, canLoadMore }

  // 跨标签保留预览（B22）：切回「文件」标签时若预览仍处于打开意图、且 app.js 已清掉 previewData，
  // 则按当前预览状态恢复（app.js 保留 previewData 时此处不动作，兼容 A 的公共接线）。
  document.addEventListener('click', (event) => {
    if (!openIntent || !current) return
    if (!event.target?.closest?.('.inspector-tab[data-v="files"]')) return
    setTimeout(() => {
      if (!openIntent || !current) return
      if (typeof id !== 'undefined' && openOwner && id !== openOwner) return
      if (typeof panelMode === 'undefined' || panelMode !== 'files') return
      if (typeof draft !== 'undefined' && draft) return
      if (typeof previewData !== 'undefined' && previewData) return
      if (typeof window.wyrmShowPreview === 'function') window.wyrmShowPreview(current)
    }, 0)
  }, false)
})()
