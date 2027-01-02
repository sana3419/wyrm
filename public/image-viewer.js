// ── 统一图片查看器（右栏预览工作区的图片模式）────────────────────────────────
// 纯浏览器脚本（无构建），由 index.html 统一加载；运行期调用，不依赖加载瞬间的 app 全局。
// 复用现有右栏预览（PreviewWorkspace → wyrmShowPreview，右栏展开沿用 terminalMax），不新建弹窗。
// 约束：仅接受受支持的受控位图（png/jpeg/gif/webp/bmp）；拒绝 SVG/HTML/远程 URL/file URL；
// 图片字节只经既有受控入口读取：preview_file / resource_read / attachment_read / download_file。
;(() => {
  'use strict'
  const BITMAP = /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i
  const DATA_URI = /^data:image\/(png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i
  const MAX_FETCH_BYTES = 8 * 1024 * 1024 // 与 preview_file 位图上限一致；超限明确提示下载
  const MAX_INLINE_BYTES = 32 * 1024 * 1024 // 已内联 data URI / artifact base64 的内存上限
  const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
  const MIN_SCALE = 0.05, MAX_SCALE = 8
  const EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }

  const ownerNow = () => (typeof id !== 'undefined' ? id : '')
  const isBitmapMime = (m) => BITMAP.test(String(m || '').trim())
  const nameOf = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || ''
  const extMime = (p) => {
    const s = String(p || '').toLowerCase()
    if (!s.includes('.')) return ''
    return EXT_MIME[s.slice(s.lastIndexOf('.') + 1)] || ''
  }
  const b64Bytes = (s) => {
    const t = String(s || '').replace(/\s+/g, '')
    return Math.floor(t.length * 3 / 4) - (t.endsWith('==') ? 2 : t.endsWith('=') ? 1 : 0)
  }
  const dataUriBytes = (uri) => {
    const i = String(uri || '').indexOf(',')
    return i < 0 ? 0 : b64Bytes(String(uri).slice(i + 1))
  }
  const mimeOfDataUri = (uri) => (String(uri || '').match(/^data:([^;,]+);base64,/i) || [])[1] || ''
  const zoomFactor = (el) => {
    if (!el || !el.clientWidth) return 1
    const w = el.getBoundingClientRect().width
    return w > 0 ? w / el.clientWidth : 1
  }

  // ── descriptor 归一化（与 D 的 ImageActions、A 的 output-ui 对齐）──────────
  function normalize(input) {
    const d = input && typeof input === 'object' ? input : {}
    const artifact = d.artifact || null
    const resource = d.resource || null
    const path = typeof d.path === 'string' ? d.path : ''
    const id = d.id != null ? String(d.id) : (artifact?.id != null ? String(artifact.id) : (resource?.id != null ? String(resource.id) : ''))
    let source = d.source
    if (!source) {
      if (artifact) source = 'artifact'
      else if (resource || /^res-/.test(id)) source = 'resource'
      else if (/^att-/.test(id)) source = 'attachment'
      else if (path) source = 'workspace'
      else source = 'data'
    }
    const inline = typeof d.content === 'string' ? d.content : (artifact && typeof artifact.content === 'string' ? artifact.content : undefined)
    const encoding = d.encoding || artifact?.meta?.encoding || ''
    const rawUri = d.dataUri || d.image || d.previewData || ''
    const mimeType = String(
      d.mimeType || d.mime || artifact?.mimeType || artifact?.type || resource?.mimeType || resource?.type ||
      mimeOfDataUri(rawUri) || extMime(path || d.name || artifact?.meta?.name || artifact?.name) || '',
    ).toLowerCase()
    let dataUri = ''
    if (rawUri) dataUri = DATA_URI.test(String(rawUri)) ? String(rawUri) : ''
    else if (inline && encoding === 'base64' && isBitmapMime(mimeType)) dataUri = 'data:' + mimeType + ';base64,' + inline.replace(/\s+/g, '')
    return {
      source,
      id,
      path,
      environmentId: d.environmentId || null,
      name: d.name || artifact?.meta?.name || artifact?.name || resource?.name || nameOf(path) || id || '图片',
      mimeType,
      alt: d.alt || d.title || '',
      size: d.size ?? artifact?.size ?? resource?.size ?? null,
      content: inline,
      encoding,
      artifact,
      resource,
      dataUri,
      invalidUri: rawUri && !dataUri ? String(rawUri).slice(0, 120) : (d.invalidUri && !dataUri ? String(d.invalidUri).slice(0, 120) : ''),
      sessionId: d.sessionId || d.owner || null,
    }
  }

  // ── 解析：descriptor → data URI（只走既有受控读取入口；缓存有界）───────────
  const resolvedCache = new Map() // key → { ok:true, dataUri, mimeType, name, size }
  let cacheBytes = 0
  const cacheKey = (d) => [d.source, d.id, d.path, d.environmentId || '', d.mimeType, d.dataUri ? d.dataUri.length + ':' + d.dataUri.slice(-48) : '', d.content ? d.content.length + ':' + d.content.slice(-24) : ''].join('|')
  function cachePut(key, result) {
    const bytes = result.dataUri ? result.dataUri.length : 0
    if (resolvedCache.has(key)) return
    resolvedCache.set(key, result)
    cacheBytes += bytes
    while (resolvedCache.size > 8 || cacheBytes > 24 * 1024 * 1024) {
      const first = resolvedCache.keys().next().value
      const old = resolvedCache.get(first)
      resolvedCache.delete(first)
      cacheBytes -= old?.dataUri ? old.dataUri.length : 0
    }
  }

  async function resolve(raw, opts = {}) {
    const d = normalize(raw)
    const owner = opts.ownerSessionId != null ? opts.ownerSessionId : ownerNow()
    const stale = () => owner && typeof id !== 'undefined' && id !== owner
    const ownerChanged = { ok: false, code: 'OWNER_CHANGED', error: '会话已切换，已停止读取图片' }
    if (!isBitmapMime(d.mimeType)) {
      return {
        ok: false, code: 'UNSUPPORTED',
        error: /svg/i.test(d.mimeType) ? 'SVG 仅走文本安全预览，不在图片查看器渲染' : '仅支持位图预览（PNG / JPEG / GIF / WebP / BMP）',
      }
    }
    if (d.invalidUri) return { ok: false, code: 'INVALID_URI', error: '仅支持受控图片数据（不接受远程 URL 或 file 地址）' }
    if (d.dataUri) {
      if (!DATA_URI.test(d.dataUri)) return { ok: false, code: 'INVALID_URI', error: '仅支持受控图片数据（不接受远程 URL 或 file 地址）' }
      if (dataUriBytes(d.dataUri) > MAX_INLINE_BYTES) return { ok: false, code: 'TOO_LARGE', error: '图片超过预览上限，请下载查看' }
      return { ok: true, dataUri: d.dataUri, mimeType: d.mimeType, name: d.name, size: dataUriBytes(d.dataUri) }
    }
    if (stale()) return ownerChanged
    const key = cacheKey(d)
    const hit = resolvedCache.get(key)
    if (hit) return hit
    if (typeof api !== 'function') return { ok: false, code: 'NO_API', error: '图片读取接口不可用' }
    try {
      let out = null
      if (d.source === 'resource' || d.source === 'artifact') {
        if (!d.id) return { ok: false, code: 'EMPTY', error: '图片内容为空' }
        const r = await api('resource_read', { id: d.id, maxBytes: MAX_FETCH_BYTES }, owner)
        if (stale()) return ownerChanged
        const mime = String(r.meta?.mimeType || d.mimeType || '').toLowerCase()
        if (!isBitmapMime(mime)) return { ok: false, code: 'UNSUPPORTED', error: /svg/i.test(mime) ? 'SVG 仅走文本安全预览，不在图片查看器渲染' : '该资源不是受支持的位图图片' }
        if (r.truncated) return { ok: false, code: 'TOO_LARGE', error: '图片超过 8MB 预览上限，请下载查看' }
        if (!r.data) return { ok: false, code: 'EMPTY', error: '图片内容为空' }
        out = { ok: true, dataUri: 'data:' + mime + ';base64,' + r.data, mimeType: mime, name: d.name, size: r.size ?? b64Bytes(r.data) }
      } else if (d.source === 'attachment') {
        if (!d.id) return { ok: false, code: 'EMPTY', error: '缺少附件标识' }
        const r = await api('attachment_read', { id: d.id, maxBytes: MAX_FETCH_BYTES }, owner)
        if (stale()) return ownerChanged
        const mime = String(r.meta?.mimeType || d.mimeType || '').toLowerCase()
        if (!isBitmapMime(mime)) return { ok: false, code: 'UNSUPPORTED', error: '该附件不是受支持的位图图片' }
        if (r.truncated) return { ok: false, code: 'TOO_LARGE', error: '图片超过 8MB 预览上限，请下载查看' }
        if (!r.data) return { ok: false, code: 'EMPTY', error: '图片内容为空' }
        out = { ok: true, dataUri: 'data:' + mime + ';base64,' + r.data, mimeType: mime, name: r.meta?.name || d.name, size: r.size ?? b64Bytes(r.data) }
      } else if (d.source === 'workspace' || d.source === 'file' || d.source === 'markdown') {
        if (!d.path) return { ok: false, code: 'EMPTY', error: '缺少图片路径' }
        if (/^(https?:|file:|blob:|data:)/i.test(d.path)) return { ok: false, code: 'INVALID_URI', error: '不接受远程 URL 或 file 地址' }
        const p = await api('preview_file', { relativePath: d.path }, owner)
        if (stale()) return ownerChanged
        const mime = String(p.mime || d.mimeType || '').toLowerCase()
        if (isBitmapMime(mime) && p.image && DATA_URI.test(p.image)) {
          out = { ok: true, dataUri: p.image, mimeType: mime, name: d.name || nameOf(d.path), size: p.size ?? dataUriBytes(p.image) }
        } else if (/svg/i.test(mime)) {
          return { ok: false, code: 'UNSUPPORTED', error: 'SVG 仅走文本安全预览，不在图片查看器渲染' }
        } else if (isBitmapMime(mime)) {
          return { ok: false, code: 'TOO_LARGE', error: '图片超过 8MB 预览上限，请下载查看' }
        } else {
          return { ok: false, code: 'UNSUPPORTED', error: '该文件不是受支持的位图图片' }
        }
      } else {
        return { ok: false, code: 'UNKNOWN', error: '无法识别的图片来源' }
      }
      if (out?.ok) cachePut(key, out)
      return out
    } catch (e) {
      if (stale()) return ownerChanged
      return { ok: false, code: e?.code || 'READ_FAILED', error: e?.message || '读取图片失败' }
    }
  }

  // ── 查看器状态（按 payload 对象保存，重绘不丢缩放/索引；不进入业务数据）──────
  const states = new WeakMap()
  let activePayload = null
  function stateFor(payload) {
    let st = states.get(payload)
    if (!st) {
      const images = (Array.isArray(payload.images) ? payload.images : []).map(normalize)
      const index = Math.min(Math.max(Number(payload.index) || 0, 0), Math.max(0, images.length - 1))
      st = {
        images, index,
        ownerSessionId: payload.ownerSessionId != null ? payload.ownerSessionId : (payload.owner != null ? payload.owner : ownerNow()),
        results: new Map(), loading: new Set(),
        view: { scale: 1, tx: 0, ty: 0, mode: 'fit', natural: null },
        cleanup: null,
      }
      states.set(payload, st)
    }
    return st
  }
  function track(payload) { activePayload = payload || null; if (payload) stateFor(payload) }
  function unbind() {
    if (activePayload) release(activePayload)
    activePayload = null
  }
  // 释放指定 payload 的监听（画布内浮层/右栏预览各自关闭时只清理自己，避免误伤另一个实例）。
  function release(payload) {
    if (!payload) return
    const st = states.get(payload)
    if (st?.cleanup) { try { st.cleanup() } catch {} st.cleanup = null }
    if (activePayload === payload) activePayload = null
  }
  function descriptorOf(payload = activePayload) {
    if (!payload) return null
    const st = states.get(payload) || stateFor(payload)
    const d = st.images[st.index]
    if (!d) return null
    const res = st.results.get(st.index)
    const uri = (res?.ok && res.dataUri) || d.dataUri || ''
    return { ...d, dataUri: uri, previewData: uri, image: uri, size: d.size ?? (uri ? dataUriBytes(uri) : null), sessionId: st.ownerSessionId || d.sessionId || null }
  }
  function getState(payload = activePayload) {
    if (!payload) return null
    const st = states.get(payload) || stateFor(payload)
    return { images: st.images, index: st.index, current: descriptorOf(payload), ownerSessionId: st.ownerSessionId, view: { ...st.view } }
  }

  // ── 渲染 ──────────────────────────────────────────────────────────────────
  function renderHtml(payload) {
    const st = stateFor(payload)
    const d = st.images[st.index] || {}
    const res = st.results.get(st.index)
    const loading = st.loading.has(st.index)
    const multi = st.images.length > 1
    const name = d.name || '图片'
    const alt = d.alt || name
    let body
    if (res?.ok) {
      body = `<img class="iv-image" data-iv-image src="${esc(res.dataUri)}" alt="${esc(alt)}" draggable="false">`
    } else if (!res || loading) {
      body = `<div class="iv-state" data-iv-state="loading">${icon('loader-circle')}<b>正在加载图片…</b><small>${esc(name)}</small></div>`
    } else {
      body = `<div class="iv-state iv-error" data-iv-state="error">${icon('image-off')}<b>无法显示图片</b><p>${esc(res.error || '读取失败')}</p>` +
        `<small>${esc(alt)}${d.mimeType ? ' · ' + esc(d.mimeType) : ''}</small>` +
        (d.path ? `<small class="iv-path">${esc(d.path)}</small>` : '') +
        `<button type="button" class="btn outline tiny" data-iv-action="retry" title="重新读取图片">${icon('rotate-cw')}重试</button></div>`
    }
    const bar = `<div class="iv-bar" role="toolbar" aria-label="图片缩放与切换">` +
      (multi
        ? `<button type="button" class="icon" data-iv-action="prev" title="上一张（←）" aria-label="上一张">${icon('chevron-left')}</button>` +
          `<span class="iv-count" data-iv-count>${st.index + 1} / ${st.images.length}</span>` +
          `<button type="button" class="icon" data-iv-action="next" title="下一张（→）" aria-label="下一张">${icon('chevron-right')}</button>`
        : '') +
      `<span class="grow"></span>` +
      `<button type="button" class="icon" data-iv-action="zoom-out" title="缩小（-）" aria-label="缩小">${icon('zoom-out')}</button>` +
      `<span class="iv-zoom" data-iv-zoom aria-live="polite">${Math.round((st.view.scale || 1) * 100)}%</span>` +
      `<button type="button" class="icon" data-iv-action="zoom-in" title="放大（+）" aria-label="放大">${icon('zoom-in')}</button>` +
      `<button type="button" class="btn outline tiny" data-iv-action="fit" title="适配窗口（0）" aria-label="适配窗口" aria-pressed="${st.view.mode === 'fit'}">${icon('maximize')}适配</button>` +
      `<button type="button" class="btn outline tiny" data-iv-action="actual" title="原始尺寸 1:1（1）" aria-label="原始尺寸" aria-pressed="${st.view.mode === 'actual'}">1:1</button>` +
      `<button type="button" class="icon" data-iv-action="reset" title="复位视图（R / 0）" aria-label="复位视图">${icon('rotate-ccw')}</button>` +
      `</div>`
    const strip = multi
      ? `<div class="iv-strip" role="tablist" aria-label="图片列表">` + st.images.map((im, i) => {
          const r = st.results.get(i)
          const label = im.name || ('图片 ' + (i + 1))
          return `<button type="button" class="iv-thumb${i === st.index ? ' active' : ''}" role="tab" aria-selected="${i === st.index}" data-iv-action="index" data-iv-index="${i}" title="${esc(label)}" aria-label="${esc(label)}">` +
            (r?.ok ? `<img src="${esc(r.dataUri)}" alt="">` : `<span>${i + 1}</span>`) + `</button>`
        }).join('') + `</div>`
      : ''
    return `<div class="iv-shell" data-iv-shell data-iv-index="${st.index}">` +
      `<div class="iv-viewport" data-iv-viewport tabindex="0" role="group" aria-label="图片查看器：${esc(name)}">${body}</div>` +
      `${bar}${strip}</div>`
  }

  function ensureLoaded(payload, st, index, onRefresh) {
    if (st.results.has(index) || st.loading.has(index)) return
    const desc = st.images[index]
    if (!desc) return
    st.loading.add(index)
    resolve(desc, { ownerSessionId: st.ownerSessionId }).then((r) => {
      st.loading.delete(index)
      if (st.ownerSessionId && typeof id !== 'undefined' && id !== st.ownerSessionId) return // 会话已切换：丢弃结果
      if (!states.has(payload)) return
      st.results.set(index, r)
      if (typeof onRefresh === 'function') onRefresh()
    }).catch((e) => {
      st.loading.delete(index)
      if (st.ownerSessionId && typeof id !== 'undefined' && id !== st.ownerSessionId) return
      st.results.set(index, { ok: false, error: e?.message || '读取图片失败' })
      if (typeof onRefresh === 'function') onRefresh()
    })
  }

  // ── 交互：缩放/平移/适配/1:1/键盘复位/多图切换 ────────────────────────────
  function bind(root, payload, opts = {}) {
    if (!root || !payload) return
    const st = stateFor(payload)
    track(payload)
    if (st.cleanup) { try { st.cleanup() } catch {} st.cleanup = null }
    const viewport = root.querySelector('[data-iv-viewport]')
    if (!viewport) return
    const onRefresh = typeof opts.onRefresh === 'function' ? opts.onRefresh : (() => { if (typeof window.wyrmRefreshPreview === 'function') window.wyrmRefreshPreview() })
    ensureLoaded(payload, st, st.index, onRefresh)
    const imgEl = () => root.querySelector('[data-iv-image]')
    const zoomLabel = () => root.querySelector('[data-iv-zoom]')
    const syncButtons = () => {
      for (const b of root.querySelectorAll('[data-iv-action="fit"]')) b.setAttribute('aria-pressed', String(st.view.mode === 'fit'))
      for (const b of root.querySelectorAll('[data-iv-action="actual"]')) b.setAttribute('aria-pressed', String(st.view.mode === 'actual'))
    }
    const apply = () => {
      const el = imgEl()
      const zl = zoomLabel()
      if (zl) zl.textContent = Math.round(st.view.scale * 100) + '%'
      if (el) el.style.transform = `translate(-50%, -50%) translate(${st.view.tx}px, ${st.view.ty}px) scale(${st.view.scale})`
    }
    const fitScale = () => {
      const n = st.view.natural
      const vw = viewport.clientWidth, vh = viewport.clientHeight
      if (!n || !n.w || !n.h || !vw || !vh) return 1
      // 适配比例不超过最大缩放（极小图不放大到荒谬倍数，也避免 fit > MAX_SCALE 时点放大反而缩小）
      return Math.min(MAX_SCALE, Math.min(vw / n.w, vh / n.h) * 0.94)
    }
    const applyFit = () => {
      if (!st.view.natural) { st.view.mode = 'fit'; st.view.tx = 0; st.view.ty = 0; apply(); syncButtons(); return }
      st.view.mode = 'fit'; st.view.scale = fitScale(); st.view.tx = 0; st.view.ty = 0
      apply(); syncButtons()
    }
    const applyActual = () => {
      st.view.mode = 'actual'; st.view.scale = 1; st.view.tx = 0; st.view.ty = 0
      apply(); syncButtons()
    }
    const clampPan = () => {
      const n = st.view.natural
      const vw = viewport.clientWidth, vh = viewport.clientHeight
      if (!n || !n.w || !n.h) return
      const w = n.w * st.view.scale, h = n.h * st.view.scale
      // 小于视口时允许在视口内移动（保持完整可见），大于视口时允许移到边缘外 24px；适配模式由 applyFit 居中。
      const limX = w <= vw ? (vw - w) / 2 : (w - vw) / 2 + 24
      const limY = h <= vh ? (vh - h) / 2 : (h - vh) / 2 + 24
      st.view.tx = Math.max(-limX, Math.min(limX, st.view.tx))
      st.view.ty = Math.max(-limY, Math.min(limY, st.view.ty))
    }
    const zoomAt = (factor, cx, cy) => {
      const vw = viewport.clientWidth, vh = viewport.clientHeight
      const px = cx == null ? vw / 2 : cx, py = cy == null ? vh / 2 : cy
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, st.view.scale * factor))
      if (Math.abs(next - st.view.scale) < 1e-6) return
      const ratio = next / st.view.scale
      const ax = px - vw / 2, ay = py - vh / 2
      st.view.tx = (st.view.tx - ax) * ratio + ax
      st.view.ty = (st.view.ty - ay) * ratio + ay
      st.view.scale = next
      st.view.mode = 'free'
      clampPan(); apply(); syncButtons()
    }
    const goIndex = (i) => {
      const n = st.images.length
      if (n < 2) return
      const next = ((i % n) + n) % n
      if (next === st.index) return
      st.index = next
      st.view = { scale: 1, tx: 0, ty: 0, mode: 'fit', natural: null }
      onRefresh()
    }
    const step = (delta) => goIndex(st.index + delta)
    // 图片载入：记录原始尺寸；fit 模式重算适配，其它模式保持当前比例并夹紧平移。
    const onImgLoad = () => {
      const el = imgEl()
      if (!el) return
      const n = { w: el.naturalWidth || 0, h: el.naturalHeight || 0 }
      if (!n.w || !n.h) return
      const first = !st.view.natural
      st.view.natural = n
      if (st.view.mode === 'fit' || first) applyFit()
      else { clampPan(); apply() }
    }
    const hookImg = () => {
      const el = imgEl()
      if (!el) return
      if (el.complete && el.naturalWidth) onImgLoad()
      else el.addEventListener('load', onImgLoad, { once: true })
      el.addEventListener('error', () => {
        st.view.natural = null
        if (typeof toast === 'function') toast('图片解码失败：文件可能已损坏')
      }, { once: true })
    }
    hookImg()
    apply(); syncButtons()
    // 焦点：打开/重绘后把焦点交给查看器，保证键盘缩放/复位/切图可用。
    const active = document.activeElement
    if (!active || active === document.body || active === document.documentElement || !root.contains(active)) viewport.focus({ preventScroll: true })
    // 指针平移（位移按缩放层实测倍率换算为布局 px）
    let drag = null
    const onDown = (e) => {
      if (e.button !== 0 || e.target.closest('.iv-state') || e.target.closest('button')) return
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: st.view.tx, oy: st.view.ty }
      viewport.classList.add('iv-panning')
      try { viewport.setPointerCapture(e.pointerId) } catch {}
      e.preventDefault()
    }
    const onMove = (e) => {
      if (!drag || drag.id !== e.pointerId) return
      const Z = zoomFactor(viewport) || 1
      const nx = drag.ox + (e.clientX - drag.sx) / Z
      const ny = drag.oy + (e.clientY - drag.sy) / Z
      if (nx !== drag.ox || ny !== drag.oy) st.view.mode = 'free'
      st.view.tx = nx; st.view.ty = ny
      clampPan(); apply(); syncButtons()
    }
    const onUp = (e) => {
      if (!drag || drag.id !== e.pointerId) return
      drag = null
      viewport.classList.remove('iv-panning')
      try { viewport.releasePointerCapture(e.pointerId) } catch {}
    }
    viewport.addEventListener('pointerdown', onDown)
    viewport.addEventListener('pointermove', onMove)
    viewport.addEventListener('pointerup', onUp)
    viewport.addEventListener('pointercancel', onUp)
    const onWheel = (e) => {
      e.preventDefault()
      const rect = viewport.getBoundingClientRect(), Z = zoomFactor(viewport) || 1
      zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, (e.clientX - rect.left) / Z, (e.clientY - rect.top) / Z)
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    const onClick = (e) => {
      const b = e.target.closest?.('[data-iv-action]')
      if (!b || !root.contains(b)) return
      e.preventDefault(); e.stopPropagation()
      const action = b.dataset.ivAction
      if (action === 'prev') step(-1)
      else if (action === 'next') step(1)
      else if (action === 'index') goIndex(Number(b.dataset.ivIndex) || 0)
      else if (action === 'zoom-in') zoomAt(1.2)
      else if (action === 'zoom-out') zoomAt(1 / 1.2)
      else if (action === 'fit' || action === 'reset') applyFit()
      else if (action === 'actual') applyActual()
      else if (action === 'retry') {
        st.results.delete(st.index)
        onRefresh()
      }
    }
    const onKey = (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      const k = e.key
      let handled = true
      if (k === '+' || k === '=') zoomAt(1.2)
      else if (k === '-' || k === '_') zoomAt(1 / 1.2)
      else if (k === '0' || k === 'r' || k === 'R') applyFit()
      else if (k === '1') applyActual()
      else if (k === 'ArrowLeft' || k === '[') step(-1)
      else if (k === 'ArrowRight' || k === ']') step(1)
      else if (k === 'Home') goIndex(0)
      else if (k === 'End') goIndex(st.images.length - 1)
      else handled = false
      if (handled) { e.preventDefault(); e.stopPropagation() }
    }
    root.addEventListener('click', onClick)
    root.addEventListener('keydown', onKey)
    let ro = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (!root.isConnected || !viewport.isConnected) return
        if (st.view.mode === 'fit') applyFit()
        else { clampPan(); apply() }
      })
      ro.observe(viewport)
    }
    st.cleanup = () => {
      root.removeEventListener('click', onClick)
      root.removeEventListener('keydown', onKey)
      try { ro?.disconnect() } catch {}
    }
  }

  // ── 打开（统一入口：复用右栏预览；不新建弹窗）──────────────────────────────
  function open(payload) {
    if (!payload) return false
    let data
    if (Array.isArray(payload.images) && payload.images.length) {
      const norm = payload.images.map(normalize)
      const first = norm[Math.min(Math.max(Number(payload.index) || 0, 0), norm.length - 1)] || {}
      data = { ...payload, images: norm, index: Math.min(Math.max(Number(payload.index) || 0, 0), norm.length - 1),
        artifact: payload.artifact || norm.find((x) => x.artifact)?.artifact,
        id: payload.id || norm.find((x) => x.id)?.id,
        ownerSessionId: payload.ownerSessionId != null ? payload.ownerSessionId : (payload.owner != null ? payload.owner : ownerNow()) }
      void first
    } else {
      const d = normalize(payload)
      data = { ...payload, name: payload.name || d.name, images: [d], index: 0, ownerSessionId: payload.ownerSessionId != null ? payload.ownerSessionId : (payload.owner != null ? payload.owner : ownerNow()) }
    }
    if (typeof window.PreviewWorkspace?.open === 'function') {
      window.PreviewWorkspace.open(data)
      return true
    }
    if (typeof toast === 'function') toast('预览工作区未加载')
    return false
  }

  // ── 内联图片（views.js 产物图片统一渲染；点击在右栏打开同一查看器）──────────
  const inlineRegistry = new Map()
  const hashKey = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36) }
  function inlineHtml(raw, opts = {}) {
    const d = normalize(raw)
    if (!isBitmapMime(d.mimeType)) return ''
    if (!d.dataUri || !DATA_URI.test(d.dataUri)) return ''
    if (dataUriBytes(d.dataUri) > MAX_INLINE_BYTES) return ''
    // 稳定键：同一图片重复渲染复用同一注册项（views.js 的预览缓存命中时不产生新键，避免被挤出）。
    const key = 'iv-' + hashKey([d.source, d.id, d.path, d.mimeType, d.dataUri.length, d.dataUri.slice(-48)].join('|'))
    inlineRegistry.delete(key)
    inlineRegistry.set(key, d)
    while (inlineRegistry.size > 64) inlineRegistry.delete(inlineRegistry.keys().next().value)
    const name = d.name || '图片'
    const alt = d.alt || name
    return `<figure class="iv-inline" data-iv-inline>` +
      `<button type="button" class="iv-inline-open" data-iv-open="${esc(key)}" title="打开图片预览" aria-label="打开图片预览：${esc(name)}">` +
      `<img class="iv-inline-img" src="${esc(d.dataUri)}" alt="${esc(alt)}" loading="lazy">` +
      `<span class="iv-inline-badge">${icon('maximize-2')}查看</span></button>` +
      `<figcaption><span class="ellipsis">${esc(name)}</span><small>${esc(d.mimeType)}</small></figcaption></figure>`
  }
  document.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-iv-open]')
    if (!btn) return
    const d = inlineRegistry.get(btn.dataset.ivOpen)
    if (!d) { if (typeof toast === 'function') toast('图片引用已失效，请重新打开'); return }
    e.preventDefault(); e.stopPropagation()
    open({ images: [d], index: 0, ownerSessionId: ownerNow() })
  }, false)

  // ── 下载（统一入口；沿用既有受控读取）──────────────────────────────────────
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name || 'image'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }
  async function download(raw, opts = {}) {
    const d = normalize(raw)
    const owner = opts.ownerSessionId != null ? opts.ownerSessionId : ownerNow()
    const stale = () => owner && typeof id !== 'undefined' && id !== owner
    try {
      let data, mime = d.mimeType
      if (d.dataUri && DATA_URI.test(d.dataUri)) {
        data = d.dataUri.slice(d.dataUri.indexOf(',') + 1)
      } else if ((d.source === 'workspace' || d.source === 'file' || d.source === 'markdown') && d.path) {
        const r = await api('download_file', { relativePath: d.path }, owner)
        if (stale()) { if (typeof toast === 'function') toast('会话已切换，已取消下载'); return false }
        data = r.data; mime = r.mime || mime; if (r.name) d.name = r.name
      } else if (d.source === 'attachment' && d.id) {
        const r = await api('attachment_read', { id: d.id, maxBytes: MAX_DOWNLOAD_BYTES }, owner)
        if (stale()) { if (typeof toast === 'function') toast('会话已切换，已取消下载'); return false }
        if (r.truncated) { if (typeof toast === 'function') toast('图片超过 64MB，无法完整下载'); return false }
        data = r.data; mime = r.meta?.mimeType || mime; d.name = r.meta?.name || d.name
      } else if (d.id) {
        const r = await api('resource_read', { id: d.id, maxBytes: MAX_DOWNLOAD_BYTES }, owner)
        if (stale()) { if (typeof toast === 'function') toast('会话已切换，已取消下载'); return false }
        if (r.truncated) { if (typeof toast === 'function') toast('图片超过 64MB，无法完整下载'); return false }
        data = r.data; mime = r.meta?.mimeType || mime
      } else {
        if (typeof toast === 'function') toast('该图片暂不支持直接下载')
        return false
      }
      if (!data) { if (typeof toast === 'function') toast('图片内容为空，无法下载'); return false }
      const bytes = Uint8Array.from(atob(String(data).replace(/\s+/g, '')), (c) => c.charCodeAt(0))
      saveBlob(new Blob([bytes], { type: mime || 'application/octet-stream' }), d.name || 'image')
      return true
    } catch (e) {
      if (typeof toast === 'function') toast('下载失败：' + (e?.message || '读取失败'))
      return false
    }
  }

  // 仅清理查看器自身的监听与活动引用；右栏预览的开关由 app.js（wyrmClosePreview/PreviewWorkspace）负责，避免递归。
  function close() { unbind() }

  window.ImageViewer = { open, close, release, resolve, normalize, renderHtml, bind, unbind, track, descriptorOf, getState, inlineHtml, download, isBitmapMime }
})()
