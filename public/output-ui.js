// A · 输出图片（第二阶段 01）：统一资源描述、受控 Markdown 占位、右栏打开与图片动作命令。
// 约束：
// - 助手自动图片只走受控读取：工作区位图 / 工具结果图片 / 会话归属资源统一用 `session_image`
//   （source.type = workspace | tool-result | resource），不调用普通 preview_file，也不从工具文字/路径猜测；
//   工具图片只按后端结构化投影 `tool.images`（{index,mimeType,size}）的 toolCallId/index 读取。
// - 不请求远程 URL、不加载 file://、绝对路径、`~` 或 `..`；不改普通富文本净化规则；
//   不把图片 base64 写入消息/产物/workspace.json（仅内存 LRU 缓存）。
// - 右栏查看器只调 B 的 `window.ImageViewer.open`；加入输入/复制只调 D 的
//   `window.ImageActions.addToInput/copyImage(resource, { owner })`；模块缺失时明确报错，不做平行兜底。
// - 资源、缓存、在途表均按 会话 owner + 环境 + 来源标识 隔离；切会话后迟到响应只回写自己的 DOM。
;(() => {
  const BITMAP = /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i
  const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i
  const SVG_EXT = /\.svg$/i
  const DATA_URI = /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i
  const MAX_INLINE = 8 * 1024 * 1024 // 与后端 session_image 上限一致
  const CACHE_MAX_BYTES = 32 * 1024 * 1024
  const CACHE_MAX_ITEMS = 24
  const resources = new Map() // owner 作用域 key → ImageResource
  const fileCache = new Map() // `${owner}|${env}|${path}` → { src, mime, size }
  const inflight = new Map() // `${owner}|${env}|${sourceKey}` → Promise
  const mdCache = new Map() // markdown text → html
  let cacheBytes = 0
  const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }
  const escapeHtml = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const mimeOf = (v) => String(v || '').split(';', 1)[0].trim().toLowerCase()
  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '图片'
  const currentId = () => (typeof id !== 'undefined' ? id : null)
  const scopeKey = (owner, base) => String(owner ?? '') + '|' + String(base ?? '')
  const currentEnv = () => {
    try {
      if (typeof draftEnvId === 'function') return draftEnvId()
      if (typeof s !== 'undefined' && s && typeof envIdOf === 'function') return envIdOf(s)
    } catch {}
    return 'local'
  }
  function guessMime(path) {
    const m = /\.([a-z0-9]+)$/i.exec(String(path || ''))
    return (m && MIME_BY_EXT[m[1].toLowerCase()]) || ''
  }
  function fmtSize(n) {
    n = Number(n) || 0
    if (n < 1024) return n + ' B'
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB'
    return (n / 1048576).toFixed(1) + ' MB'
  }

  // ── 资源描述 ───────────────────────────────────────────────────────────────
  // ImageResource: { key(owner 作用域), baseKey, source:'markdown'|'file'|'tool'|'artifact'|'resource'|'attachment',
  //   owner, envId, name, alt, mime, mimeType, size, path?, toolCallId?, index?, src(data URI), dataUri,
  //   state, reason?, content?, encoding?, artifact?, resource?, resourceId?, attachmentId? }
  function normalizeResource(r, owner) {
    if (!r) return null
    if (owner !== undefined && owner !== null) r.owner = owner
    r.mime = mimeOf(r.mime || r.mimeType || guessMime(r.path))
    r.mimeType = r.mime
    r.name = r.name || baseName(r.path) || '图片'
    r.alt = r.alt != null && r.alt !== '' ? String(r.alt) : r.name
    r.src = r.src || ''
    r.dataUri = r.src
    r.state = r.state || (r.src ? 'ready' : 'pending')
    return r
  }
  function putResource(key, r) {
    resources.set(key, r)
    if (resources.size > 200) {
      const first = resources.keys().next().value
      if (first !== key) resources.delete(first)
    }
    return r
  }
  function getResource(key) {
    return resources.get(key) || null
  }
  function resourceFromArtifact(artifact, owner) {
    if (!artifact) return null
    const ownerId = owner !== undefined ? owner : currentId()
    const mime = mimeOf(artifact.mimeType || artifact.mime || artifact.type || (typeof artifactMime === 'function' ? artifactMime(artifact) : ''))
    if (!BITMAP.test(mime)) return null
    const name = artifact.name || artifact.meta?.name || (typeof artifactName === 'function' ? artifactName(artifact) : '') || 'image'
    const key = scopeKey(ownerId, 'art:' + (artifact.id || name))
    const existing = resources.get(key)
    if (existing) return normalizeResource(existing, ownerId)
    const hasContent = typeof artifact.content === 'string' && artifact.content.length > 0 && artifact.meta?.encoding === 'base64'
    const r = normalizeResource({
      key, baseKey: 'art:' + (artifact.id || name),
      source: hasContent ? 'artifact' : 'resource',
      owner: ownerId, envId: artifact.environmentId || currentEnv(),
      name, alt: name, mime,
      size: Number.isFinite(artifact.size) ? artifact.size : hasContent ? Math.floor(artifact.content.length * 3 / 4) : null,
      path: artifact.originalPath || '',
      content: hasContent ? artifact.content : undefined,
      encoding: hasContent ? 'base64' : undefined,
      artifact, resourceId: artifact.id, resource: artifact,
    })
    return putResource(key, r)
  }
  function resourceFromResource(meta, owner) {
    if (!meta) return null
    const ownerId = owner !== undefined ? owner : currentId()
    const mime = mimeOf(meta.mimeType || meta.mime || guessMime(meta.name))
    if (!BITMAP.test(mime)) return null
    const key = scopeKey(ownerId, 'res:' + (meta.id || meta.name))
    const existing = resources.get(key)
    if (existing) return normalizeResource(existing, ownerId)
    return putResource(key, normalizeResource({
      key, baseKey: 'res:' + (meta.id || meta.name), source: 'resource', owner: ownerId,
      envId: meta.environmentId || currentEnv(), name: meta.name || 'image', alt: meta.name || 'image', mime,
      size: Number.isFinite(meta.size) ? meta.size : null, path: meta.originalPath || '', resourceId: meta.id, resource: meta,
    }))
  }
  function resourceFromFilePreview(preview, owner) {
    if (!preview || !preview.image || !DATA_URI.test(preview.image)) return null
    const ownerId = owner !== undefined ? owner : currentId()
    const mime = mimeOf(preview.mime || guessMime(preview.path))
    if (!BITMAP.test(mime)) return null
    const path = String(preview.path || '')
    const key = scopeKey(ownerId, 'file:' + path)
    const existing = resources.get(key)
    if (existing) {
      normalizeResource(existing, ownerId)
      existing.src = preview.image
      existing.dataUri = preview.image
      existing.state = 'ready'
      return existing
    }
    return putResource(key, normalizeResource({
      key, baseKey: 'file:' + path, source: 'file', owner: ownerId, envId: currentEnv(),
      name: preview.name || baseName(path), alt: preview.name || baseName(path), mime,
      size: Number.isFinite(preview.size) ? preview.size : null, path, src: preview.image, state: 'ready',
    }))
  }

  // ── 受控 Markdown 占位 ─────────────────────────────────────────────────────
  // 仅普通助手 Markdown 使用：显式本地相对路径位图 → 安全结构化占位（加载时经 session_image workspace）；
  // 排除围栏代码块、行内代码、原始 HTML、反斜线转义、未闭合语法；远程/file/绝对/~/.. 不请求，只显示原因并保留 alt。
  function classifyMarkdownPath(raw) {
    const p = String(raw || '').trim()
    if (!p) return { kind: 'text' }
    if (/^(https?:)?\/\//i.test(p)) return { kind: 'blocked', reason: '远程图片不自动加载' }
    if (/^file:/i.test(p)) return { kind: 'blocked', reason: '不支持 file:// 路径' }
    if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return { kind: 'blocked', reason: '仅支持会话工作区相对路径' }
    if (p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(p) || /^~([\\/]|$)/.test(p)) return { kind: 'blocked', reason: '仅支持会话工作区相对路径' }
    if (p.split(/[\\/]/).includes('..')) return { kind: 'blocked', reason: '路径不能越出会话工作区' }
    if (SVG_EXT.test(p)) return { kind: 'blocked', reason: 'SVG 请用文件预览打开' }
    if (!IMG_EXT.test(p)) return { kind: 'text' }
    return { kind: 'local', path: p.replace(/\\/g, '/').replace(/^\.\//, '') }
  }
  function isEscaped(src, i) {
    let n = 0
    for (let k = i - 1; k >= 0 && src[k] === '\\'; k--) n++
    return n % 2 === 1
  }
  function parseImageRef(src, i) {
    // i 指向 '!'；形如 ![alt](dest "title")，dest 可为 <带空格 路径>
    if (src[i + 1] !== '[') return null
    let j = i + 2
    while (j < src.length && src[j] !== ']' && src[j] !== '\n') {
      if (src[j] === '\\' && j + 1 < src.length) j += 2
      else j++
    }
    if (src[j] !== ']' || src[j + 1] !== '(') return null
    const alt = src.slice(i + 2, j).replace(/\\([\\[\]!])/g, '$1')
    let k = j + 2, depth = 1
    while (k < src.length && src[k] !== '\n') {
      if (src[k] === '\\' && k + 1 < src.length) { k += 2; continue }
      if (src[k] === '(') depth++
      else if (src[k] === ')') { depth--; if (depth === 0) break }
      k++
    }
    if (depth !== 0 || src[k] !== ')') return null // 未闭合：按普通文本保留
    const inner = src.slice(j + 2, k).trim()
    if (!inner) return null
    let dest = ''
    if (inner.startsWith('<')) {
      const close = inner.indexOf('>')
      if (close < 0) return null
      dest = inner.slice(1, close).trim()
      const rest = inner.slice(close + 1).trim()
      if (rest && !/^["'(]/.test(rest)) return null
    } else {
      const sp = inner.search(/\s/)
      dest = sp < 0 ? inner : inner.slice(0, sp)
      const rest = sp < 0 ? '' : inner.slice(sp).trim()
      if (rest && !/^["'(]/.test(rest)) return null
    }
    if (!dest) return null
    dest = dest.replace(/\\([\\()[\]!])/g, '$1')
    return { alt, path: dest, end: k + 1 }
  }
  function placeholderPending({ key, source, path, name, alt, mime }) {
    const label = alt || name || baseName(path) || '图片'
    return '<span class="out-image is-pending" data-out-image="' + escapeHtml(key) + '" data-out-state="pending" data-out-source="' +
      escapeHtml(source) + '" data-out-path="' + escapeHtml(path || '') + '" data-out-name="' + escapeHtml(name || '') +
      '" data-out-alt="' + escapeHtml(alt || '') + '" data-out-mime="' + escapeHtml(mime || '') + '" role="img" aria-label="' +
      escapeHtml(label + '（加载中）') + '"><span class="out-image-note">' + icon('image') + '<span class="ellipsis">' + escapeHtml(label) + '</span></span></span>'
  }
  function placeholderBlocked({ key, alt, path, reason }) {
    const label = alt || baseName(path) || '图片'
    return '<span class="out-image is-blocked" data-out-image="' + escapeHtml(key || '') + '" data-out-state="blocked" data-out-path="' +
      escapeHtml(path || '') + '" data-out-alt="' + escapeHtml(alt || '') + '" role="img" aria-label="' +
      escapeHtml(label + '：' + reason) + '"><span class="out-image-note">' + icon('image-off') + '<span class="out-image-alt">' +
      escapeHtml(label) + '</span><small>' + escapeHtml(reason) + '</small></span></span>'
  }
  function figureBlocked(r) {
    return placeholderBlocked({ key: r.key, alt: r.alt || r.name, path: r.path, reason: r.reason || '图片加载失败' })
  }
  function figureHtml(r) {
    const alt = r.alt || r.name || '图片'
    const meta = [r.mime, r.size ? fmtSize(r.size) : ''].filter(Boolean).join(' · ')
    return '<span class="out-image-fig" data-out-image="' + escapeHtml(r.key) + '" data-out-state="ready" role="group" aria-label="' + escapeHtml(alt) + '">' +
      '<img class="out-image-img" src="' + escapeHtml(r.src) + '" alt="' + escapeHtml(alt) + '" loading="lazy" decoding="async" data-a="outimgopen" data-v="' +
      escapeHtml(r.key) + '" title="在右栏打开">' +
      '<span class="out-image-cap"><span class="out-image-alt ellipsis" title="' + escapeHtml(alt) + '">' + escapeHtml(alt) + '</span>' +
      (meta ? '<small class="out-image-meta">' + escapeHtml(meta) + '</small>' : '') +
      '<span class="out-image-actions">' +
      btn('outimgopen', icon('panel-right') + '打开', 'outline tiny', r.key, '在右栏打开图片') +
      btn('imageattach', icon('paperclip') + '加入输入', 'outline tiny', r.key, '加入当前输入（附件）') +
      btn('imagecopy', icon('copy') + '复制', 'outline tiny', r.key, '复制图片') +
      '</span></span></span>'
  }
  function transformMarkdown(text) {
    const src = String(text ?? '')
    if (!src.includes('![')) return { markdown: src, tokens: [] }
    const out = []
    const tokens = []
    let i = 0, lineStart = true, fence = null
    while (i < src.length) {
      if (lineStart) {
        const fm = /^ {0,3}(`{3,}|~{3,})/.exec(src.slice(i, i + 80))
        if (fm) {
          const marker = fm[1]
          const lineEnd = src.indexOf('\n', i)
          const end = lineEnd < 0 ? src.length : lineEnd + 1
          if (fence) {
            if (marker[0] === fence.char && marker.length >= fence.len) fence = null
          } else fence = { char: marker[0], len: marker.length }
          out.push(src.slice(i, end))
          i = end
          lineStart = true
          continue
        }
      }
      if (fence) {
        const lineEnd = src.indexOf('\n', i)
        const end = lineEnd < 0 ? src.length : lineEnd + 1
        out.push(src.slice(i, end))
        i = end
        lineStart = true
        continue
      }
      const ch = src[i]
      if (ch === '\\' && i + 1 < src.length) {
        if (src[i + 1] === '!') {
          // 反斜线转义的图片语法（\![alt](path)）：不解析、不请求，按原文文本保留（避免变成链接丢失文字）。
          const parsed = parseImageRef(src, i + 1)
          if (parsed) {
            const idx = tokens.length
            tokens.push('<span class="out-image-ref">' + escapeHtml('![' + parsed.alt + '](' + parsed.path + ')') + '</span>')
            out.push('WYRMOUTIMGTOKEN' + idx + 'END')
            i = parsed.end
            lineStart = false
            continue
          }
        }
        out.push(src.slice(i, i + 2))
        i += 2
        lineStart = false
        continue
      }
      if (ch === '`') {
        let j = i
        while (j < src.length && src[j] === '`') j++
        const run = src.slice(i, j)
        const close = src.indexOf(run, j)
        if (close >= 0) {
          out.push(src.slice(i, close + run.length))
          i = close + run.length
        } else {
          out.push(run)
          i = j
        }
        lineStart = false
        continue
      }
      if (ch === '<') {
        const m = /^<(?:!--[\s\S]*?--|[a-zA-Z][^>]*|\/[a-zA-Z][^>]*|![^>]*|\?[^>]*)>/.exec(src.slice(i))
        if (m) {
          out.push(m[0])
          i += m[0].length
          lineStart = false
          continue
        }
      }
      if (ch === '!' && src[i + 1] === '[' && !isEscaped(src, i)) {
        const parsed = parseImageRef(src, i)
        if (parsed) {
          const cls = classifyMarkdownPath(parsed.path)
          if (cls.kind === 'local') {
            const idx = tokens.length
            const key = 'md:' + cls.path + ':' + idx
            tokens.push(placeholderPending({ key, source: 'markdown', path: cls.path, name: baseName(cls.path), alt: parsed.alt, mime: guessMime(cls.path) }))
            out.push('WYRMOUTIMGTOKEN' + idx + 'END')
            i = parsed.end
            lineStart = false
            continue
          }
          if (cls.kind === 'blocked') {
            const idx = tokens.length
            tokens.push(placeholderBlocked({ key: 'blk:' + idx, alt: parsed.alt, path: parsed.path, reason: cls.reason }))
            out.push('WYRMOUTIMGTOKEN' + idx + 'END')
            i = parsed.end
            lineStart = false
            continue
          }
          // 非图片引用（扩展名不在白名单）：保留原文为文本，避免 marked 生成 <img> 后被净化剥离导致文字丢失。
          const idx = tokens.length
          tokens.push('<span class="out-image-ref">' + escapeHtml('![' + parsed.alt + '](' + parsed.path + ')') + '</span>')
          out.push('WYRMOUTIMGTOKEN' + idx + 'END')
          i = parsed.end
          lineStart = false
          continue
        }
      }
      out.push(ch)
      i++
      lineStart = ch === '\n'
    }
    return { markdown: out.join(''), tokens }
  }
  function markdownHtml(text) {
    const key = String(text ?? '')
    const hit = mdCache.get(key)
    if (hit !== undefined) return hit
    let html
    try {
      const { markdown, tokens } = transformMarkdown(key)
      // 与 app.js rich() 相同的 DOMPurify 配置：不改普通富文本净化规则；占位在净化之后注入。
      html = DOMPurify.sanitize(marked.parse(markdown, { breaks: true }), {
        FORBID_TAGS: ['button', 'input', 'form', 'style', 'svg', 'img', 'iframe'],
        ALLOW_DATA_ATTR: false,
        FORBID_ATTR: ['id', 'style', 'class'],
      })
      if (tokens.length) html = html.replace(/WYRMOUTIMGTOKEN(\d+)END/g, (m, idx) => (tokens[Number(idx)] !== undefined ? tokens[Number(idx)] : m))
    } catch {
      html = escapeHtml(key)
    }
    if (mdCache.size > 128) mdCache.delete(mdCache.keys().next().value)
    mdCache.set(key, html)
    return html
  }

  // ── 受控读取（仅 session_image / attachment_read；不降级到 preview_file）────
  function validateRelative(p) {
    const s = String(p || '').trim()
    if (!s || s.includes('\0')) return null
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//')) return null
    if (s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(s) || /^~([\\/]|$)/.test(s)) return null
    if (s.split(/[\\/]/).includes('..')) return null
    return s.replace(/\\/g, '/').replace(/^\.\//, '')
  }
  // 不向前端透出绝对路径/系统错误（ENOENT 等）；受控中文短句原样保留。
  function safeReason(msg, fallback = '图片加载失败') {
    const text = String(msg || '').trim()
    if (!text) return fallback
    if (/\b(ENOENT|EACCES|EPERM|ENOTDIR|EISDIR|EINVAL|ENAMETOOLONG)\b/.test(text)) return '图片不存在或无法读取'
    if (/(?:^|[\s'"(:])(?:\/|[A-Za-z]:[\\/]|~\/)/.test(text)) return '图片不存在或无法读取'
    if (text.length > 80 || /\n/.test(text)) return fallback
    return text
  }
  function touchCache(k, entry) {
    const prev = fileCache.get(k)
    if (prev) {
      cacheBytes -= prev.src.length
      fileCache.delete(k)
    }
    fileCache.set(k, entry)
    cacheBytes += entry.src.length
    while (fileCache.size > CACHE_MAX_ITEMS || cacheBytes > CACHE_MAX_BYTES) {
      const first = fileCache.keys().next().value
      if (first === k && fileCache.size === 1) break
      const old = fileCache.get(first)
      fileCache.delete(first)
      if (old) cacheBytes -= old.src.length
    }
  }
  function sourceKeyOf(r) {
    if (r.source === 'markdown' || r.source === 'file') return 'workspace:' + (r.path || '')
    if (r.source === 'tool') return 'tool:' + (r.toolCallId || '') + ':' + (r.index || 0)
    if (r.source === 'resource') return 'resource:' + (r.resourceId || '')
    if (r.source === 'attachment') return 'attachment:' + (r.attachmentId || '')
    if (r.source === 'artifact') return 'artifact:' + (r.key || '')
    return 'other:' + (r.key || '')
  }
  function probeImage(src) {
    return new Promise((resolve) => {
      try {
        const img = new Image()
        img.onload = () => resolve(img.naturalWidth > 0 && img.naturalHeight > 0)
        img.onerror = () => resolve(false)
        img.src = src
      } catch {
        resolve(false)
      }
    })
  }
  async function verifyImage(res) {
    if (!res || !res.ok) return res
    if (!DATA_URI.test(res.src || '')) return { ok: false, reason: '无法内嵌显示该图片' }
    if (!BITMAP.test(res.mime || '')) return { ok: false, reason: '仅支持位图（png/jpeg/gif/webp/bmp）' }
    if ((res.size || 0) > MAX_INLINE) return { ok: false, reason: '图片超过 8MB 上限' }
    const ok = await probeImage(res.src)
    if (!ok) return { ok: false, reason: '图片无法解码（文件可能已损坏）' }
    return res
  }
  async function verifySessionImage(res, r) {
    if (!res || typeof res.image !== 'string') return { ok: false, reason: '无法内嵌显示该图片' }
    const mime = mimeOf(res.mime || r.mime)
    const size = res.size != null ? Number(res.size) : Math.floor((res.image.split(',')[1] || '').replace(/\s+/g, '').length * 3 / 4)
    const out = { ok: true, src: res.image, mime, size }
    if (res.name) out.name = res.name
    if (res.path) out.path = res.path
    return verifyImage(out)
  }
  async function fetchResource(r, owner) {
    if (r.source === 'artifact' && r.content && r.encoding === 'base64') {
      if (!BITMAP.test(r.mime)) return { ok: false, reason: '仅支持位图（png/jpeg/gif/webp/bmp）' }
      const clean = r.content.replace(/\s+/g, '')
      const size = Math.floor(clean.length * 3 / 4)
      if (size > MAX_INLINE) return { ok: false, reason: '图片超过 8MB 上限' }
      return verifyImage({ ok: true, src: 'data:' + (r.mime === 'image/jpg' ? 'image/jpeg' : r.mime) + ';base64,' + clean, mime: r.mime, size: r.size ?? size })
    }
    if (r.source === 'resource') {
      if (!r.resourceId) return { ok: false, reason: '资源 ID 无效' }
      const res = await api('session_image', { source: { type: 'resource', id: r.resourceId } }, owner)
      return verifySessionImage(res, r)
    }
    if (r.source === 'tool') {
      if (!r.toolCallId) return { ok: false, reason: '缺少工具调用 ID' }
      const res = await api('session_image', { source: { type: 'tool-result', toolCallId: r.toolCallId, index: r.index || 0 } }, owner)
      return verifySessionImage(res, r)
    }
    if (r.source === 'attachment') {
      const res = await api('attachment_read', { id: r.attachmentId, maxBytes: MAX_INLINE }, owner)
      const mime = mimeOf(res.meta?.mimeType || r.mime)
      if (!BITMAP.test(mime)) return { ok: false, reason: '仅支持位图（png/jpeg/gif/webp/bmp）' }
      if (res.truncated || (res.size || 0) > MAX_INLINE) return { ok: false, reason: '图片超过 8MB 上限' }
      return verifyImage({ ok: true, src: 'data:' + mime + ';base64,' + res.data, mime, size: res.size, name: res.meta?.name })
    }
    // markdown / file：仅会话工作区相对路径，经后端 session_image(workspace) 受控读取（full 模式也不放行外部）。
    const rel = validateRelative(r.path)
    if (!rel) return { ok: false, reason: '仅支持会话工作区内的相对路径' }
    if (SVG_EXT.test(rel)) return { ok: false, reason: 'SVG 请用文件预览打开' }
    if (!IMG_EXT.test(rel)) return { ok: false, reason: '仅支持位图（png/jpeg/gif/webp/bmp）' }
    const ck = owner + '|' + (r.envId || '') + '|' + rel
    const cached = fileCache.get(ck)
    if (cached) {
      touchCache(ck, cached)
      return { ok: true, ...cached }
    }
    const res = await api('session_image', { source: { type: 'workspace', path: rel } }, owner)
    const checked = await verifySessionImage(res, r)
    if (checked.ok) touchCache(ck, { src: checked.src, mime: checked.mime, size: checked.size })
    return checked
  }
  async function loadResource(r) {
    const owner = r.owner
    if (r.state === 'ready' && r.src) return { ok: true, src: r.src, mime: r.mime, size: r.size }
    const inflightKey = owner + '|' + (r.envId || '') + '|' + sourceKeyOf(r)
    if (inflight.has(inflightKey)) return inflight.get(inflightKey)
    const raw = (async () => {
      try {
        const res = await fetchResource(r, owner)
        if (owner !== currentId()) return { ok: false, stale: true, reason: '会话已切换' }
        if (res.ok) {
          r.src = res.src
          r.dataUri = res.src
          r.mime = r.mimeType = res.mime || r.mime
          if (res.size != null) r.size = res.size
          if (res.name && !r.path) r.name = res.name
          r.state = 'ready'
          r.reason = ''
        } else {
          r.state = 'error'
          r.reason = res.reason || '图片加载失败'
        }
        return res
      } catch (e) {
        if (owner !== currentId()) return { ok: false, stale: true, reason: '会话已切换' }
        const reason = safeReason(e && e.message, '图片加载失败')
        r.state = 'error'
        r.reason = reason
        return { ok: false, reason }
      }
    })()
    let run
    run = raw.finally(() => {
      if (inflight.get(inflightKey) === run) inflight.delete(inflightKey)
    })
    inflight.set(inflightKey, run)
    return run
  }
  function resourceFromElement(el, owner, key, baseKey) {
    const d = el.dataset || {}
    const source = d.outSource || 'file'
    if (source === 'tool') {
      const toolCallId = d.outTool || ''
      if (!toolCallId) return null
      const index = Number(d.outIndex) || 0
      const label = d.outAlt || d.outName || '工具图片'
      return normalizeResource({
        key, baseKey, source: 'tool', owner, envId: currentEnv(), toolCallId, index,
        name: d.outName || label, alt: label, mime: mimeOf(d.outMime), size: Number(d.outSize) || null,
      })
    }
    if (source === 'file' || source === 'markdown') {
      const rel = validateRelative(d.outPath || '')
      if (!rel) return null
      return normalizeResource({
        key, baseKey, source, owner, envId: currentEnv(),
        name: d.outName || baseName(rel), alt: d.outAlt || d.outName || baseName(rel),
        mime: mimeOf(d.outMime) || guessMime(rel), path: rel,
      })
    }
    return null
  }
  async function hydrate(root, owner) {
    const scope = root && root.querySelectorAll ? root : document
    const ownerId = owner === undefined ? currentId() : owner
    if (ownerId === undefined || ownerId === null) return
    const nodes = [...scope.querySelectorAll('[data-out-image][data-out-state="pending"]')]
    // 并发处理各占位：单张图片挂起/慢响应不阻塞同页其余图片；同一资源由 loadResource 的在途表共享。
    await Promise.all(nodes.map(async (el) => {
      const baseKey = el.dataset.outImage
      const key = scopeKey(ownerId, baseKey)
      let r = resources.get(key)
      if (!r) {
        r = resourceFromElement(el, ownerId, key, baseKey)
        if (!r) return
        putResource(key, r)
      }
      if (r.owner !== ownerId) return
      const res = await loadResource(r)
      if (ownerId !== currentId()) return // 会话已切换：不回写旧会话 DOM
      if (!el.isConnected || el.dataset.outState !== 'pending') return
      if (res.ok) {
        const host = document.createElement('span')
        host.innerHTML = figureHtml(r)
        const node = host.firstElementChild
        if (node) {
          el.replaceWith(node)
          if (typeof localIcons === 'function') localIcons(node)
        }
      } else if (!res.stale) {
        const host = document.createElement('span')
        host.innerHTML = figureBlocked(r)
        const node = host.firstElementChild
        if (node) {
          el.replaceWith(node)
          if (typeof localIcons === 'function') localIcons(node)
        }
      }
    }))
  }

  // ── 统一命令：右栏打开 / 加入输入 / 复制图片 ───────────────────────────────
  function actionDescriptor(r) {
    const base = {
      key: r.key,
      sessionId: r.owner,
      ownerSessionId: r.owner,
      name: r.name || baseName(r.path),
      mimeType: r.mime || r.mimeType || guessMime(r.path),
      size: r.size ?? null,
      alt: r.alt || '',
      dataUri: r.src || '',
    }
    if (r.source === 'artifact') {
      if (r.content) return { ...base, source: 'artifact', content: r.content, encoding: 'base64', artifact: r.artifact }
      if (r.resourceId) return { ...base, source: 'resource', id: r.resourceId, resource: r.resource }
      return { ...base, source: 'data' }
    }
    if (r.source === 'resource') return { ...base, source: 'resource', id: r.resourceId, resource: r.resource }
    if (r.source === 'attachment') return { ...base, source: 'attachment', id: r.attachmentId }
    if ((r.source === 'markdown' || r.source === 'file') && r.path) return { ...base, source: 'workspace', path: r.path, environmentId: r.envId || currentEnv() }
    // 工具图片 / 其他已加载的 data URI：按受控内联图片交给 D。
    return { ...base, source: 'data' }
  }
  function resolveResource(ref) {
    if (!ref) return null
    if (typeof ref === 'string') return resources.get(ref) || null
    return ref
  }
  function groupOf(r) {
    let el = null
    try { el = document.querySelector('[data-out-image="' + CSS.escape(r.key) + '"]') } catch {}
    if (!el) return [r]
    // 优先同一条 Markdown 正文或同一个工具输出内成组；找不到再退到同一消息块。
    const box = el.closest('.md, .tool-body') || el.closest('[data-message], .out-image-group')
    if (!box) return [r]
    const list = []
    for (const node of box.querySelectorAll('[data-out-image][data-out-state="ready"]')) {
      const item = resources.get(node.dataset.outImage)
      if (item && item.src && item.owner === r.owner) list.push(item)
    }
    return list.length ? list : [r]
  }
  async function openImage(ref) {
    const r = resolveResource(ref)
    if (!r) return { ok: false, error: '图片不可用' }
    const owner = currentId()
    if (r.owner !== owner) {
      toast('会话已切换，未打开该图片')
      return { ok: false, error: '会话已切换' }
    }
    const res = await loadResource(r)
    if (owner !== currentId()) return { ok: false, error: '会话已切换' }
    if (!res.ok) {
      toast(res.reason || '图片尚未加载，无法打开')
      return { ok: false, error: res.reason || '图片尚未加载' }
    }
    const group = groupOf(r)
    const ready = []
    for (const item of group) {
      if (!item.src) await loadResource(item)
      if (item.src) ready.push(item)
    }
    if (owner !== currentId()) return { ok: false, error: '会话已切换' }
    const payload = ready.map((x) => ({
      // B 的 ImageViewer 以 'workspace' 表示工作区文件（含 Markdown 引用）；工具图片以 data URI 透传为内联图片。
      key: x.key,
      source: x.source === 'markdown' || x.source === 'file' ? 'workspace' : x.source === 'tool' ? 'data' : x.source,
      owner: x.owner, ownerSessionId: x.owner, sessionId: x.owner,
      name: x.name, alt: x.alt, mime: x.mime, mimeType: x.mime,
      size: x.size ?? null, path: x.path || '', environmentId: x.envId || '', src: x.src, dataUri: x.src,
      state: 'ready', reason: '',
    }))
    const openIdx = Math.max(0, payload.findIndex((x) => x.key === r.key))
    if (typeof window.ImageViewer?.open !== 'function') {
      toast('打开图片失败：图片查看器未加载')
      return { ok: false, error: '图片查看器未加载' }
    }
    window.ImageViewer.open({ owner, ownerSessionId: owner, images: payload, index: openIdx, title: r.name || r.alt || '图片' })
    return { ok: true }
  }
  async function addImage(ref) {
    const r = resolveResource(ref)
    if (!r) return { ok: false, error: '图片不可用' }
    const owner = currentId()
    if (r.owner !== owner) {
      toast('会话已切换，未添加该图片')
      return { ok: false, error: '会话已切换' }
    }
    const res = await loadResource(r)
    if (owner !== currentId()) {
      toast('会话已切换，未添加该图片')
      return { ok: false, error: '会话已切换' }
    }
    if (!res.ok) {
      toast('添加图片失败：' + (res.reason || '图片尚未加载'))
      return { ok: false, error: res.reason || '图片尚未加载' }
    }
    const fn = window.ImageActions?.addToInput
    if (typeof fn !== 'function') {
      toast('添加图片失败：图片操作组件未加载')
      return { ok: false, error: '图片操作组件未加载' }
    }
    return fn.call(window.ImageActions, actionDescriptor(r), { owner })
  }
  async function copyImage(ref) {
    const r = resolveResource(ref)
    if (!r) return { ok: false, error: '图片不可用' }
    const owner = currentId()
    if (r.owner !== owner) {
      toast('会话已切换，未复制该图片')
      return { ok: false, error: '会话已切换' }
    }
    const res = await loadResource(r)
    if (owner !== currentId()) {
      toast('会话已切换，未复制该图片')
      return { ok: false, error: '会话已切换' }
    }
    if (!res.ok) {
      toast('复制图片失败：' + (res.reason || '图片尚未加载'))
      return { ok: false, error: res.reason || '图片尚未加载' }
    }
    const fn = window.ImageActions?.copyImage
    if (typeof fn !== 'function') {
      toast('复制图片失败：图片操作组件未加载')
      return { ok: false, error: '图片操作组件未加载' }
    }
    return fn.call(window.ImageActions, actionDescriptor(r), { owner })
  }

  // 给 app.js 的 calls() 使用：工具结果图片占位（仅结构化 toolCallId/index，不解析文字/路径）。
  function toolImagePlaceholder({ key, toolCallId, index = 0, alt, name, mime, size }) {
    const label = alt || name || '工具图片'
    return '<span class="out-image is-pending" data-out-image="' + escapeHtml(key) + '" data-out-state="pending" data-out-source="tool" data-out-tool="' +
      escapeHtml(toolCallId || '') + '" data-out-index="' + escapeHtml(String(index)) + '" data-out-name="' + escapeHtml(name || '') +
      '" data-out-alt="' + escapeHtml(alt || '') + '" data-out-mime="' + escapeHtml(mime || '') + '" data-out-size="' +
      escapeHtml(size != null ? String(size) : '') + '" role="img" aria-label="' + escapeHtml(label + '（加载中）') +
      '"><span class="out-image-note">' + icon('image') + '<span class="ellipsis">' + escapeHtml(label) + '</span></span></span>'
  }

  window.OutputUI = {
    version: 2,
    markdownHtml,
    hydrate,
    openImage,
    addImage,
    copyImage,
    resourceFromArtifact,
    resourceFromResource,
    resourceFromFilePreview,
    getResource,
    toolImagePlaceholder,
    actionDescriptor,
    figureHtml,
    figureBlocked,
    classifyMarkdownPath,
    MAX_INLINE,
  }
})()
