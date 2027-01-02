// Image actions: attach a selected image to the current chat input, or copy it
// to the clipboard. Reuses the existing attachment pipeline and controlled
// Host/workspace APIs only; never reads arbitrary paths, file: or remote URLs.
;(() => {
  const MAX_IMAGE_BYTES = 50 * 1024 * 1024
  const MAX_CANVAS_SIDE = 8192
  const MAX_CANVAS_PIXELS = 16 * 1024 * 1024
  const BITMAP_MIME = /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i
  const attachInflight = new Map()
  const copyInflight = new Map()

  const normalizeMime = (value) => {
    const mime = String(value || '').split(';')[0].trim().toLowerCase()
    return mime === 'image/jpg' ? 'image/jpeg' : mime
  }
  const isSupportedMime = (value) => BITMAP_MIME.test(normalizeMime(value))
  const extFor = (mime) =>
    ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' })[normalizeMime(mime)] || 'png'
  const defaultName = (mime) => 'image.' + extFor(mime)
  const baseName = (value, fallback = 'image') => {
    const name = String(value || '').split(/[\\/]/).filter(Boolean).pop() || fallback
    return name.replace(/[\u0000-\u001f]/g, '').trim() || fallback
  }
  const displayName = (desc, mime, fallback = '') => {
    let name = baseName(desc.name || fallback || desc.alt || defaultName(mime), defaultName(mime))
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += '.' + extFor(mime)
    return name
  }
  const cleanBase64 = (value) => String(value || '').replace(/\s+/g, '')
  const quickKey = (value) => {
    const s = String(value || '')
    return s.length + ':' + s.slice(0, 96) + ':' + s.slice(-96)
  }
  function uniqueName(name, list, originKey) {
    const taken = new Set(
      (list || [])
        .filter((entry) => entry && entry.name && (!originKey || entry.originKey !== originKey))
        .map((entry) => entry.name),
    )
    if (!taken.has(name)) return name
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    for (let i = 2; i < 1000; i++) {
      const candidate = stem + ' (' + i + ')' + ext
      if (!taken.has(candidate)) return candidate
    }
    return stem + ' (' + Date.now() + ')' + ext
  }
  function parseDataUri(value) {
    const match = String(value || '').trim().match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i)
    if (!match) return null
    const mime = normalizeMime(match[1])
    if (!isSupportedMime(mime)) return null
    return { mime, base64: cleanBase64(match[2]) }
  }
  function bytesFromBase64(value, mime) {
    const base64 = cleanBase64(value)
    if (!base64) throw Error('图片内容为空')
    if (Math.floor((base64.length * 3) / 4) > MAX_IMAGE_BYTES + 2) throw Error('图片超过 50MB 上限')
    const raw = atob(base64)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    if (!bytes.length) throw Error('图片内容为空')
    if (bytes.length > MAX_IMAGE_BYTES) throw Error('图片超过 50MB 上限')
    if (!isSupportedMime(mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
    return bytes
  }
  function originKeyOf(d, source, info) {
    if (d.originKey) return String(d.originKey)
    if (source === 'artifact') {
      const id = d.id || d.artifactId || d.artifact?.id || ''
      if (id) return 'artifact:' + id
      const content = d.content || d.artifact?.content || ''
      if (content) return 'artifact:sha:' + quickKey(content)
      return 'artifact:' + (info.name || '') + ':' + (info.mime || '') + ':' + (info.size || '')
    }
    if (source === 'resource') return 'resource:' + (d.id || d.resourceId || d.resource?.id || info.id || '')
    if (source === 'attachment') return 'attachment:' + (d.id || d.attachmentId || info.id || '')
    if (source === 'file' && info.path) return 'file:' + (info.envId || '') + ':' + info.path
    if (info.dataUri) return 'data:sha:' + quickKey(info.dataUri)
    return source + ':' + (info.name || '') + ':' + (info.mime || '') + ':' + (info.size || '')
  }
  function normalizeDescriptor(input) {
    if (!input || typeof input !== 'object') return null
    const d = input
    const artifact = d.artifact && typeof d.artifact === 'object' ? d.artifact : null
    const resource = d.resource && typeof d.resource === 'object' ? d.resource : null
    const dataUri =
      (typeof d.src === 'string' && /^data:image\//i.test(d.src) && d.src) ||
      (typeof d.image === 'string' && /^data:image\//i.test(d.image) && d.image) ||
      (typeof d.previewData === 'string' && /^data:image\//i.test(d.previewData) && d.previewData) ||
      (typeof d.dataUri === 'string' && /^data:image\//i.test(d.dataUri) && d.dataUri) ||
      (typeof d.content === 'string' && /^data:image\//i.test(d.content) && d.content) ||
      ''
    const mime = normalizeMime(
      d.mimeType || d.mime || d.meta?.mimeType || artifact?.mimeType || artifact?.meta?.mimeType || artifact?.type || resource?.mimeType || '',
    )
    const path = String(d.path || d.relativePath || '')
    const id = String(d.id || d.artifactId || d.resourceId || d.attachmentId || artifact?.id || resource?.id || '')
    let source = String(d.source || '').toLowerCase()
    if (!source) {
      if (artifact || d.artifactId) source = 'artifact'
      else if (resource || d.resourceId || id.startsWith('res-')) source = 'resource'
      else if (d.attachmentId || id.startsWith('att-')) source = 'attachment'
      else if (path) source = 'file'
      else if (dataUri) source = 'data'
    }
    if (source === 'markdown' || source === 'workspace' || source === 'file') source = 'file'
    if (source === 'inline' || source === 'datauri') source = 'data'
    if (source === 'res') source = 'resource'
    const name = d.name || d.alt || d.meta?.name || artifact?.meta?.name || artifact?.name || resource?.name || ''
    const envId = d.envId || d.environmentId || resource?.environmentId || ''
    const content = typeof d.content === 'string' ? d.content : typeof artifact?.content === 'string' ? artifact.content : ''
    const encoding = d.encoding || d.meta?.encoding || artifact?.meta?.encoding || ''
    const originKey = originKeyOf(d, source, {
      id,
      path,
      envId,
      name,
      mime: mime || parseDataUri(dataUri)?.mime || '',
      size: d.size || d.meta?.size || artifact?.size || resource?.size || 0,
      dataUri,
    })
    return {
      raw: d,
      source,
      id,
      artifact,
      resource,
      path,
      envId,
      sessionId: d.sessionId || d.ownerSessionId || d.owner || '',
      name,
      alt: d.alt || name,
      mime,
      size: Number(d.size || d.meta?.size || artifact?.size || resource?.size || 0) || 0,
      content,
      encoding,
      dataUri,
      key: d.key || '',
      originKey,
    }
  }
  const supported = (input) => {
    const desc = normalizeDescriptor(input)
    if (!desc) return false
    const mime = desc.mime || parseDataUri(desc.dataUri)?.mime || ''
    return isSupportedMime(mime)
  }
  const notify = (message, silent) => {
    if (!silent && typeof toast === 'function') toast(message)
  }
  function captureOwner(options = {}) {
    return {
      sessionId: options.sessionId || options.owner || (typeof id !== 'undefined' ? id : ''),
      draftRef: typeof draft !== 'undefined' ? draft : null,
      target: typeof attList === 'function' ? attList() : null,
    }
  }
  function ownerStillCurrent(owner) {
    if (typeof id !== 'undefined' && id !== owner.sessionId) return false
    if (typeof draft !== 'undefined' && draft !== owner.draftRef) return false
    if (typeof attList === 'function' && owner.target && attList() !== owner.target) return false
    return true
  }
  function resolveDataUri(desc) {
    const parsed = parseDataUri(desc.dataUri)
    if (!parsed) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
    const mime = normalizeMime(desc.mime || parsed.mime)
    if (!isSupportedMime(mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
    const bytes = bytesFromBase64(parsed.base64, mime)
    return {
      base64: parsed.base64,
      bytes,
      mime,
      name: displayName(desc, mime),
      size: bytes.length,
      originKey: desc.originKey,
    }
  }
  async function resolveImage(desc, { ownerSessionId = '', forCopy = false } = {}) {
    const apiCall = (action, extra) => {
      if (typeof api !== 'function') throw Error('工作台接口不可用')
      return ownerSessionId ? api(action, extra, ownerSessionId) : api(action, extra)
    }
    // A/B 已把受控 data URI（来自受权读取或内联产物）带在描述里时，直接复用，
    // 不重复请求；SVG/非位图 data URI 会被 parseDataUri 拒绝。
    if (desc.dataUri) return resolveDataUri(desc)
    if (desc.source === 'data' || (desc.source === 'file' && !desc.path && desc.dataUri)) {
      return resolveDataUri(desc)
    }
    if (desc.source === 'file') {
      if (!desc.path) throw Error('图片路径不可用')
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(desc.path) || desc.path.startsWith('/') || desc.path.startsWith('\\')) {
        throw Error('仅支持会话工作区中的相对路径图片')
      }
      if (forCopy && desc.dataUri) {
        const parsed = parseDataUri(desc.dataUri)
        if (parsed) {
          const mime = normalizeMime(desc.mime || parsed.mime)
          if (!isSupportedMime(mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
          const bytes = bytesFromBase64(parsed.base64, mime)
          return {
            base64: parsed.base64,
            bytes,
            mime,
            name: displayName(desc, mime, desc.path),
            size: bytes.length,
            originKey: desc.originKey,
          }
        }
      }
      const r = await apiCall('download_file', {
        relativePath: desc.path,
        ...(desc.envId ? { environmentId: desc.envId } : {}),
      })
      const mime = normalizeMime(desc.mime || r.mime)
      if (!isSupportedMime(mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
      if (Number(r.size || 0) > MAX_IMAGE_BYTES) throw Error('图片超过 50MB 上限')
      const bytes = bytesFromBase64(r.data, mime)
      return {
        base64: cleanBase64(r.data),
        bytes,
        mime,
        name: displayName(desc, mime, r.name || desc.path),
        size: bytes.length,
        originKey: desc.originKey,
      }
    }
    if (desc.source === 'artifact') {
      const art = desc.artifact || desc.raw
      if (!art) throw Error('产物不可用')
      const artMime = normalizeMime(desc.mime || art.mimeType || art.meta?.mimeType || art.type || '')
      if (art.content == null && art.uri) throw Error('外部文件引用产物不可直接读取')
      if (art.content == null && (art.id || desc.id)) {
        const r = await apiCall('resource_read', { id: art.id || desc.id, maxBytes: MAX_IMAGE_BYTES })
        if (r.truncated) throw Error('图片超过 50MB 上限')
        const mime = normalizeMime(artMime || r.meta?.mimeType)
        if (!isSupportedMime(mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
        const bytes = bytesFromBase64(r.data, mime)
        return {
          base64: cleanBase64(r.data),
          bytes,
          mime,
          name: displayName(desc, mime, r.meta?.name || art.name || art.id),
          size: bytes.length,
          originKey: desc.originKey,
        }
      }
      if (typeof art.content === 'string' && /^data:image\//i.test(art.content)) {
        return resolveDataUri({ ...desc, dataUri: art.content, mime: artMime })
      }
      if (art.meta?.encoding !== 'base64' && desc.encoding !== 'base64') throw Error('仅支持 base64 位图产物')
      if (!isSupportedMime(artMime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
      const bytes = bytesFromBase64(art.content, artMime)
      return {
        base64: cleanBase64(art.content),
        bytes,
        mime: artMime,
        name: displayName(desc, artMime, art.meta?.name || art.name),
        size: bytes.length,
        originKey: desc.originKey,
      }
    }
    if (desc.source === 'resource') {
      const id = desc.id || desc.resource?.id || ''
      if (!id) throw Error('资源不可用')
      const r = await apiCall('resource_read', { id, maxBytes: MAX_IMAGE_BYTES })
      if (r.truncated) throw Error('图片超过 50MB 上限')
      const mime = normalizeMime(desc.mime || r.meta?.mimeType || desc.resource?.mimeType)
      if (!isSupportedMime(mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
      const bytes = bytesFromBase64(r.data, mime)
      return {
        base64: cleanBase64(r.data),
        bytes,
        mime,
        name: displayName(desc, mime, r.meta?.name || desc.resource?.name || id),
        size: bytes.length,
        originKey: desc.originKey,
      }
    }
    if (desc.source === 'attachment') {
      const id = desc.id || desc.attachmentId || ''
      if (!id) throw Error('附件不可用')
      const r = await apiCall('attachment_read', { id, maxBytes: MAX_IMAGE_BYTES })
      if (r.truncated) throw Error('图片超过 50MB 上限')
      const mime = normalizeMime(desc.mime || r.meta?.mimeType)
      if (!isSupportedMime(mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
      const bytes = bytesFromBase64(r.data, mime)
      return {
        base64: cleanBase64(r.data),
        bytes,
        mime,
        name: displayName(desc, mime, r.meta?.name || id),
        size: bytes.length,
        originKey: desc.originKey,
      }
    }
    throw Error('不支持的图片类型')
  }
  function rollbackDetached(owner, result) {
    const entry = result?.entry
    if (entry && Array.isArray(owner.target)) {
      const at = owner.target.indexOf(entry)
      if (at >= 0) owner.target.splice(at, 1)
    }
    if (entry && typeof attReleaseEntries === 'function') attReleaseEntries([entry])
    if (typeof attRefresh === 'function') attRefresh()
  }
  async function attach(input, options = {}) {
    const desc = normalizeDescriptor(input)
    const silent = options.silent === true
    if (!desc) {
      notify('添加图片失败：图片不可用', silent)
      return { ok: false, reason: '图片不可用', error: '图片不可用', message: '添加图片失败：图片不可用' }
    }
    if (typeof attList !== 'function' || typeof s === 'undefined' || !s) {
      notify('添加图片失败：请先打开会话', silent)
      return { ok: false, reason: '请先打开会话', error: '请先打开会话', message: '添加图片失败：请先打开会话' }
    }
    const owner = captureOwner(options)
    if (options.sessionId || options.owner) owner.sessionId = options.sessionId || options.owner
    const target = owner.target || attList()
    const existing = target.find((entry) => entry && entry.originKey === desc.originKey)
    if (existing) {
      notify('该图片已在待发送附件中', silent)
      return { ok: true, duplicate: true, id: existing.id || '', reason: '该图片已在待发送附件中', message: '该图片已在待发送附件中' }
    }
    const key = owner.sessionId + '|' + desc.originKey
    if (attachInflight.has(key)) return attachInflight.get(key)
    const run = (async () => {
      try {
        if (desc.mime && !isSupportedMime(desc.mime)) throw Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
        if (desc.source === 'file' && desc.path) {
          if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(desc.path) || desc.path.startsWith('/') || desc.path.startsWith('\\')) {
            throw Error('仅支持会话工作区中的相对路径图片')
          }
          if (!ownerStillCurrent(owner)) throw Object.assign(Error('会话已切换，未添加该图片'), { code: 'OWNER_CHANGED' })
          const name = uniqueName(displayName(desc, desc.mime || 'image/png', desc.path), target, desc.originKey)
          const res = await attAddWorkspaceFile(desc.path, { image: desc.dataUri || undefined }, {
            originKey: desc.originKey,
            name,
            dedupeId: true,
            validateMime: isSupportedMime,
          })
          if (res?.code === 'UNSUPPORTED_IMAGE') {
            if (res.entry && typeof attRemove === 'function') attRemove(res.entry.uid)
            throw Error(res.error || '仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
          }
          if (res?.duplicate) {
            notify('该图片已在待发送附件中', silent)
            return { ok: true, duplicate: true, id: res.id || '', message: '该图片已在待发送附件中' }
          }
          if (res?.detached) throw Object.assign(Error('会话已切换，未添加该图片'), { code: 'OWNER_CHANGED' })
          if (res?.ok && !ownerStillCurrent(owner)) {
            rollbackDetached(owner, res)
            throw Object.assign(Error('会话已切换，未添加该图片'), { code: 'OWNER_CHANGED' })
          }
          if (!res?.ok) throw Error(res?.error || '添加图片失败')
          if (ownerStillCurrent(owner) && typeof input !== 'undefined' && input?.focus) input.focus()
          notify('已添加到对话', silent)
          return { ok: true, id: res.id || '', message: '已添加到对话' }
        }
        const img = await resolveImage(desc, { ownerSessionId: owner.sessionId })
        if (!ownerStillCurrent(owner)) throw Object.assign(Error('会话已切换，未添加该图片'), { code: 'OWNER_CHANGED' })
        const currentTarget = attList()
        const duplicate = currentTarget.find((entry) => entry && entry.originKey === desc.originKey)
        if (duplicate) {
          notify('该图片已在待发送附件中', silent)
          return { ok: true, duplicate: true, id: duplicate.id || '', message: '该图片已在待发送附件中' }
        }
        const name = uniqueName(displayName(desc, img.mime, img.name), currentTarget, desc.originKey)
        if (desc.source === 'attachment' && desc.id) {
          const res = attAddExistingAttachment(
            { id: desc.id, name, mimeType: img.mime, size: img.size },
            { originKey: desc.originKey },
          )
          if (res?.duplicate) {
            notify('该图片已在待发送附件中', silent)
            return { ok: true, duplicate: true, id: res.id || '', message: '该图片已在待发送附件中' }
          }
          if (!res?.ok) throw Error(res?.error || '添加图片失败')
          if (ownerStillCurrent(owner) && typeof input !== 'undefined' && input?.focus) input.focus()
          notify('已添加到对话', silent)
          return { ok: true, id: res.id || '', message: '已添加到对话' }
        }
        const art = {
          content: img.base64,
          meta: { encoding: 'base64', name, mimeType: img.mime },
          mimeType: img.mime,
          type: img.mime,
        }
        const res = await attAddArtifact(art, { originKey: desc.originKey, name, dedupeId: true })
        if (res?.duplicate) {
          notify('该图片已在待发送附件中', silent)
          return { ok: true, duplicate: true, id: res.id || '', message: '该图片已在待发送附件中' }
        }
        if (res?.detached) throw Object.assign(Error('会话已切换，未添加该图片'), { code: 'OWNER_CHANGED' })
        if (res?.ok && !ownerStillCurrent(owner)) {
          rollbackDetached(owner, res)
          throw Object.assign(Error('会话已切换，未添加该图片'), { code: 'OWNER_CHANGED' })
        }
        if (!res?.ok) throw Error(res?.error || '添加图片失败')
        if (ownerStillCurrent(owner) && typeof input !== 'undefined' && input?.focus) input.focus()
        notify('已添加到对话', silent)
        return { ok: true, id: res.id || '', message: '已添加到对话' }
      } catch (error) {
        const raw = error?.message || String(error)
        const message = error?.code === 'OWNER_CHANGED' ? '会话已切换，未添加该图片' : '添加图片失败：' + raw
        notify(message, silent)
        return { ok: false, reason: raw, error: raw, message }
      }
    })()
    attachInflight.set(key, run)
    try {
      return await run
    } finally {
      attachInflight.delete(key)
    }
  }
  async function toPngBlob(blob) {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
      throw Error('当前环境不支持转换图片格式')
    }
    let bitmap
    try {
      bitmap = await createImageBitmap(blob)
    } catch {
      throw Error('图片无法解码')
    }
    try {
      const width = bitmap.width || 0
      const height = bitmap.height || 0
      if (!width || !height) throw Error('图片尺寸无效')
      if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE || width * height > MAX_CANVAS_PIXELS) {
        throw Error('图片过大，无法转换为剪贴板 PNG')
      }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error('当前环境不支持转换图片格式')
      ctx.drawImage(bitmap, 0, 0)
      const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!png) throw Error('图片转换失败')
      return png
    } finally {
      bitmap.close?.()
    }
  }
  async function copy(input, options = {}) {
    const desc = normalizeDescriptor(input)
    const silent = options.silent === true
    if (!desc) {
      notify('复制图片失败：图片不可用', silent)
      return { ok: false, reason: '图片不可用', error: '图片不可用', message: '复制图片失败：图片不可用' }
    }
    const ownerSessionId = options.sessionId || options.owner || desc.sessionId || (typeof id !== 'undefined' ? id : '')
    const key = ownerSessionId + '|' + desc.originKey
    if (copyInflight.has(key)) return copyInflight.get(key)
    const run = (async () => {
      try {
        if (
          typeof navigator === 'undefined' ||
          !navigator.clipboard ||
          typeof navigator.clipboard.write !== 'function' ||
          typeof ClipboardItem === 'undefined'
        ) {
          throw Object.assign(Error('当前环境不支持复制图片'), { code: 'UNSUPPORTED' })
        }
        if (desc.mime && !isSupportedMime(desc.mime)) throw Error('仅支持复制 PNG/JPEG/GIF/WebP/BMP 图片')
        const img = await resolveImage(desc, { ownerSessionId, forCopy: true })
        if (!isSupportedMime(img.mime)) throw Error('仅支持复制 PNG/JPEG/GIF/WebP/BMP 图片')
        const blob = new Blob([img.bytes], { type: img.mime })
        try {
          await navigator.clipboard.write([new ClipboardItem({ [img.mime]: blob })])
        } catch (error) {
          if (error?.name === 'NotAllowedError') throw Object.assign(Error('浏览器未允许访问剪贴板'), { code: 'NOT_ALLOWED' })
          if (img.mime === 'image/png') throw error
          const png = await toPngBlob(blob)
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
        }
        notify('已复制图片', silent)
        return { ok: true, message: '已复制图片' }
      } catch (error) {
        const raw = error?.code === 'NOT_ALLOWED' || error?.name === 'NotAllowedError'
          ? '浏览器未允许访问剪贴板'
          : error?.code === 'UNSUPPORTED'
            ? '当前环境不支持复制图片'
            : error?.message || String(error)
        const message = '复制图片失败：' + raw
        notify(message, silent)
        return { ok: false, reason: raw, error: raw, message }
      }
    })()
    copyInflight.set(key, run)
    try {
      return await run
    } finally {
      copyInflight.delete(key)
    }
  }
  window.ImageActions = {
    addToInput: attach,
    copyImage: copy,
    supported,
    normalize: normalizeDescriptor,
  }
})()
