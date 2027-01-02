// ── 聊天附件 UI ────────────────────────────────────────────────────────────
// 附件 ≠ 工作区文件 ≠ 产物：内容存 Host（attachment_add），localStorage 只存
// id 引用与轻量元数据。本文件在 app.js 之前加载，但所有函数只在运行期被调用，
// 可安全引用 app.js 的全局（api/show/render/input/draft/id/esc/icon/btn/ib…）。
const ATT_MAX_BYTES = 50 * 1024 * 1024
const ATT_THUMB_BYTES = 2 * 1024 * 1024
const ATT_PREVIEW_BYTES = 1024 * 1024
const attMetaCache = new Map() // attachment id → 后端 meta（历史消息渲染用）
const attThumbCache = new Map() // attachment id → dataURI（≤2MB 图片缩略图）
const attThumbTried = new Set() // 缩略图已尝试过的 id（失败/超大不再重试）
const attMetaFailed = new Set() // attachment_list 查不到的 id（已删除，不再查询）
const attPending = new Map() // sessionId | draft:<draftId> → 待发送附件数组
const attInflight = new Set() // 本页进行中的附件读取/上传条目 uid（loadDraft 清理时跳过，避免瞬时报失败）
let attExpanded = false,
  attDragDepth = 0
// 待发送列表：草稿直接放 draft.attachments（随 stash/恢复保留）；会话/编辑放内存 Map。
function attList() {
  if (draft) {
    if (!Array.isArray(draft.attachments)) draft.attachments = []
    return draft.attachments
  }
  if (!id || id === 'draft') return []
  let list = attPending.get(id)
  if (!list) attPending.set(id, (list = []))
  return list
}
function attPersist() {
  if (draft) saveDraft()
}
// 附件条局部重绘：附件增删/状态变化不必整页 render（避免 rich 缓存因输入框
// 每字符 saveDraft 失效而反复重解析整个对话）。
// 客户端待发送附件登记：把本标签页所有待发送附件 id 告知服务端，供编辑/清空/回退/删除回收
// 时保护跨标签页、草稿、编辑暂存里的引用；登记移除的 id 由服务端在无其他引用时打墓碑。
// 每次页面加载生成唯一 clientId（不用 sessionStorage：复制标签页会共享并互相覆盖登记）。
const attClientId = 'c-' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36))
// 持久化草稿（localStorage 当前草稿 + 草稿暂存）里的附件：标签页关闭后仍应长期保护。
function attPersistedIds() {
  const ids = new Set()
  try {
    const stored = JSON.parse(localStorage.wyrmDraft || 'null')
    if (Array.isArray(stored?.attachments)) for (const x of stored.attachments) if (x && x.id) ids.add(x.id)
  } catch {}
  if (typeof draftStash === 'function') for (const d of draftStash()) for (const x of d?.attachments || []) if (x && x.id) ids.add(x.id)
  return [...ids]
}
function attSyncPending() {
  if (typeof api !== 'function' || typeof data === 'undefined' || !data) return
  const ids = attPendingIds()
  api('pending_attachments', { clientId: attClientId, ids, persisted: attPersistedIds() }).catch(() => {})
}
// 心跳续期（服务端登记 TTL 10 分钟）：页面可见/网络恢复/定时重新登记，服务重启后也能恢复登记。
if (typeof window !== 'undefined' && typeof setInterval === 'function') {
  // 后台标签页也要续期（浏览器会节流但通常 ≥1 分钟一次，仍小于服务端 10 分钟 TTL）。
  setInterval(() => attSyncPending(), 2 * 60 * 1000)
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', () => attSyncPending())
  if (typeof window.addEventListener === 'function') window.addEventListener('online', () => attSyncPending())
}
function attRefresh() {
  attPersist()
  renderAttachments()
  attSyncPending()
}
const attIsImage = (a) =>
  /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i.test(a?.mimeType || '') && (a.size || 0) <= ATT_THUMB_BYTES
const attIsText = (a) => {
  const mime = a?.mimeType || ''
  if (/^(text\/|application\/(json|javascript|xml|x-yaml|yaml|toml|markdown))/.test(mime)) return true
  return /\.(md|markdown|txt|json|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|hpp|css|scss|html|vue|svelte|sh|bash|yml|yaml|toml|ini|cfg|conf|csv|log|sql)$/i.test(a?.name || '')
}
function attSize(n) {
  n = Number(n) || 0
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB'
  return (n / 1048576).toFixed(1) + ' MB'
}
// base64 → UTF-8 文本（TextDecoder 处理多字节；截断尾部残缺字节以替换符显示）。
function attDecodeText(b64) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  return new TextDecoder('utf-8').decode(bytes)
}
// ── 添加 ──────────────────────────────────────────────────────────────────
// 同一附件 id 可能在多处仍被待发送引用（重复添加去重后同 id 多个 chip、其他会话的
// 待发送列表、当前草稿与已暂存草稿）。只有确认别处没有引用才请求后端解除存储引用。
function attPendingLists() {
  const lists = [...attPending.values()]
  if (Array.isArray(draft?.attachments)) lists.push(draft.attachments)
  // 草稿切到会话后（draft===null）待发送附件仍以 localStorage.wyrmDraft 保存着。
  try {
    const stored = JSON.parse(localStorage.wyrmDraft || 'null')
    if (Array.isArray(stored?.attachments)) lists.push(stored.attachments)
  } catch {}
  if (typeof draftStash === 'function') for (const d of draftStash()) if (Array.isArray(d?.attachments)) lists.push(d.attachments)
  // 编辑中进入编辑前的待发送列表暂存在 revisions 里，同样仍被引用。
  if (typeof revisions !== 'undefined') for (const edit of revisions.values()) if (Array.isArray(edit?.previousAttachments)) lists.push(edit.previousAttachments)
  return lists
}
// 前端所有待发送位置仍持有的附件 id：清空/回退/编辑重发时告知后端保留，避免误打墓碑。
function attPendingIds() {
  const ids = new Set()
  for (const list of attPendingLists()) for (const x of list || []) if (x && x.id) ids.add(x.id)
  return [...ids]
}
// 除某个列表对象外，其他待发送位置仍持有的附件 id（清空会话时判断预填列表附件是否别处也在用）。
function attPendingIdsExceptList(exceptList) {
  return new Set(attPendingIdsExceptLists([exceptList]))
}
// 同上的多列表版本，返回数组（可直接 JSON 传给后端 keepAttachments）。
function attPendingIdsExceptLists(exceptLists = []) {
  const skip = new Set((exceptLists || []).filter(Boolean))
  const ids = new Set()
  for (const list of attPendingLists()) {
    if (skip.has(list)) continue
    for (const x of list || []) if (x && x.id) ids.add(x.id)
  }
  return [...ids]
}
// 排除指定会话（如即将永久删除的会话）的待发送/编辑暂存后，其余位置仍持有的附件 id。
function attPendingIdsExcluding(exceptSessionIds = []) {
  const skip = new Set(exceptSessionIds)
  const ids = new Set()
  for (const [sid, list] of attPending) if (!skip.has(sid)) for (const x of list || []) if (x && x.id) ids.add(x.id)
  if (Array.isArray(draft?.attachments)) for (const x of draft.attachments) if (x && x.id) ids.add(x.id)
  try {
    const stored = JSON.parse(localStorage.wyrmDraft || 'null')
    if (Array.isArray(stored?.attachments)) for (const x of stored.attachments) if (x && x.id) ids.add(x.id)
  } catch {}
  if (typeof draftStash === 'function') for (const d of draftStash()) for (const x of d?.attachments || []) if (x && x.id) ids.add(x.id)
  if (typeof revisions !== 'undefined') for (const [sid, edit] of revisions) if (!skip.has(sid)) for (const x of edit?.previousAttachments || []) if (x && x.id) ids.add(x.id)
  return [...ids]
}
// probe：正在移除/回收的条目。除同 id 外，还要认「尚未拿到 id 的同内容上传中条目」——
// 服务端按 hash+name+source 去重，它们可能绑定到同一个 id，保守视为仍在引用。
function attSamePendingContent(x, probe) {
  if (!probe || x.id || !['reading', 'uploading'].includes(x.status)) return false
  if (x.source !== probe.source) return false
  if (probe.source === 'local' || probe.source === 'clipboard')
    return x.name === probe.name && x.size === probe.size && x.mimeType === probe.mimeType
  // workspace 按同一原始路径视为同一文件；artifact 与不同路径的 workspace 条目在上传完成前
  // 无法确认内容相同，不猜测——服务端墓碑+再次添加复活已能兜住并发去重的竞态。
  return probe.source === 'workspace' && !!probe.originalPath && x.originalPath === probe.originalPath && x.name === probe.name
}
function attReferencedElsewhere(aid, exceptUid, probe = null) {
  return attPendingLists().some((list) => list.some((x) => x && x.uid !== exceptUid && (x.id === aid || attSamePendingContent(x, probe))))
}
// 上传途中草稿被切换/提交/暂存：条目只留在持久化快照（localStorage.wyrmDraft / 草稿暂存）里。
// 把最终状态写回快照，避免草稿恢复后条目永远停在「准备中」；找不到快照返回 false。
function attPatchStoredDraft(uid, patch) {
  const apply = (list) => {
    const entry = Array.isArray(list) ? list.find((x) => x && x.uid === uid) : null
    if (!entry) return false
    Object.assign(entry, patch)
    delete entry.progress
    return true
  }
  // 上传途中切回草稿：loadDraft 已生成新的内存草稿对象，直接改当前草稿里的同 uid 条目。
  if (draft && apply(draft.attachments)) return true
  // 上传途中进入编辑：旧待发送列表暂存在 revisions.previousAttachments 里，写回那里。
  if (typeof revisions !== 'undefined') for (const edit of revisions.values()) if (apply(edit?.previousAttachments)) return true
  let patched = false
  try {
    const stored = JSON.parse(localStorage.wyrmDraft || 'null')
    if (stored && apply(stored.attachments)) {
      localStorage.wyrmDraft = JSON.stringify(stored)
      patched = true
    }
  } catch {}
  if (typeof draftStash === 'function') {
    const stash = draftStash()
    let dirty = false
    for (const d of stash) if (apply(d?.attachments)) dirty = true
    if (dirty) {
      try { localStorage.wyrmDraftStash = JSON.stringify(stash); patched = true } catch {}
    }
  }
  return patched
}
// 页面刷新会中断进行中的读取/上传：持久化草稿里遗留的 reading/uploading 条目改为可移除的
// 失败态，否则草稿恢复后永远停在「准备中」且阻止发送。
function attSanitizeDraft(list) {
  if (!Array.isArray(list)) return list
  for (const a of list) {
    if (!a) continue
    if ((a.status === 'reading' || a.status === 'uploading') && !attInflight.has(a.uid)) {
      a.status = 'error'
      a.error = '上传已中断，请移除后重新添加'
      delete a.progress
    }
    // 文件重试依赖内存里的 File 对象：经 JSON 持久化后只剩 {}，清掉避免「点击重试」静默丢失。
    if (a.retry && a.retry.kind === 'file' && !(typeof File !== 'undefined' && a.retry.file instanceof File)) delete a.retry
    // 产物重试过大或缺失时同样清掉。
    if (a.retry && a.retry.kind === 'artifact') {
      let ok = false
      try { ok = !!a.retry.art && JSON.stringify(a.retry.art).length <= 200 * 1024 } catch {}
      if (!ok) delete a.retry
    }
  }
  return list
}
// target 是否已脱离：草稿列表在切换/新建草稿后被替换（draft 为 null 或换成新草稿对象）；
// 会话待发送列表存在 attPending 里，切会话后仍有效（应按发起时的会话 id 判断是否被
// 编辑预填/取消编辑/删除会话替换掉）。
function attTargetDetached(target, fromDraft, ownerSession) {
  if (!target) return true
  if (fromDraft) return !draft || draft.attachments !== target
  return attPending.get(ownerSession) !== target
}
// 上传途中用户已移除条目：服务端刚落盘的对象没有引用，主动解除，避免孤儿存储。
function attDropOrphan(aid, entry) {
  if (aid && !attReferencedElsewhere(aid, entry.uid, entry)) api('attachment_remove', { id: aid }).catch(() => {})
}
// 释放一个已被替换/删除的待发送列表里已上传的附件引用（skip 中的 id 如原消息附件跳过）。
function attReleaseEntries(list, skip = null) {
  let changed = false
  for (const e of list || []) {
    if (!e || !e.id || e.status !== 'ready' || skip?.has(e.id)) continue
    if (!attReferencedElsewhere(e.id, e.uid, e)) { api('attachment_remove', { id: e.id }).catch(() => {}); changed = true }
  }
  if (changed) attSyncPending()
}
// 编辑重发预填的原消息附件：取消编辑/移除芯片时不能删掉历史附件。
function attEditingOriginal(aid) {
  if (!aid || typeof editingTurn !== 'function') return false
  const edit = editingTurn()
  if (!edit) return false
  const msg = s?.messages?.find((m) => m.id === edit.messageId)
  return !!msg && Array.isArray(msg.attachments) && msg.attachments.includes(aid)
}
async function attAddFiles(files, source = 'local') {
  const list = [...(files || [])].filter((f) => f && (f.size || f.name))
  if (!list.length || !s) return
  const target = attList()
  const fromDraft = !!draft
  const ownerSession = id
  const envId = draft ? draft.environment || 'local' : envIdOf(s)
  // 先把整批条目都放进列表再逐个上传：中途切走草稿时持久化快照也包含后续条目，
  // 否则后面的文件完成时找不到快照条目会被误判为孤儿。
  const queue = []
  for (const file of list) {
    if (file.size > ATT_MAX_BYTES) {
      toast('「' + file.name + '」超过 50MB 上限，已跳过')
      continue
    }
    const entry = {
      uid: crypto.randomUUID(),
      name: file.name || (source === 'clipboard' ? '剪贴板图片.png' : '附件'),
      mimeType: file.type || 'application/octet-stream',
      size: file.size || 0,
      source,
      status: 'reading',
      progress: 0,
    }
    queue.push([entry, file])
    attInflight.add(entry.uid)
    target.push(entry)
  }
  if (!queue.length) return
  attRefresh()
  for (const [entry, file] of queue) {
    try {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onprogress = (e) => {
          if (e.lengthComputable) {
            entry.progress = Math.round((e.loaded / e.total) * 100)
            attUpdateChip(entry)
          }
        }
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
        reader.onerror = () => reject(reader.error || Error('读取文件失败'))
        reader.readAsDataURL(file)
      })
      entry.status = 'uploading'
      attUpdateChip(entry)
      const meta = await api('attachment_add', {
        name: entry.name,
        mimeType: entry.mimeType,
        data,
        source,
        environmentId: envId,
      })
      // 用户可能在上传期间已点 × 移除（回收孤儿）或切走草稿（写回持久化快照）。
      const patch = { id: meta.id, name: meta.name, mimeType: meta.mimeType, size: meta.size, source: meta.source, status: 'ready' }
      if (attTargetDetached(target, fromDraft, ownerSession) || !target.includes(entry)) {
        attInflight.delete(entry.uid)
        if (attPatchStoredDraft(entry.uid, patch)) attRefresh()
        else attDropOrphan(meta.id, entry)
        continue
      }
      Object.assign(entry, patch)
      delete entry.progress
      if (attIsImage(entry)) attThumbCache.set(meta.id, 'data:' + meta.mimeType + ';base64,' + data)
    } catch (error) {
      entry.status = 'error'
      entry.error = error.message || '添加失败'
      entry.retry = { kind: 'file', file }
      if (attTargetDetached(target, fromDraft, ownerSession) || !target.includes(entry)) { if (attPatchStoredDraft(entry.uid, { status: 'error', error: entry.error })) attRefresh() }
    }
    attInflight.delete(entry.uid)
    attRefresh()
  }
}
// 工作区文件 → 附件引用（source:'workspace'，读原文件内容入 Host 存储）。
async function attAddWorkspaceFile(path, filePreviewHint = null, options = {}) {
  if (!s || !path) return { ok: false, error: '附件不可用' }
  const target = attList()
  const fromDraft = !!draft
  const ownerSession = id
  const envId = envIdOf(s)
  const originKey = options.originKey || ''
  if (originKey) {
    const existing = target.find((x) => x && x.originKey === originKey)
    if (existing) return { ok: true, duplicate: true, id: existing.id || '', status: existing.status || '', entry: existing }
  }
  const entry = {
    uid: crypto.randomUUID(),
    name: options.name || String(path).split(/[\\/]/).filter(Boolean).pop() || path,
    mimeType: 'application/octet-stream',
    size: 0,
    source: 'workspace',
    originalPath: path,
    status: 'uploading',
  }
  if (originKey) entry.originKey = originKey
  target.push(entry)
  attInflight.add(entry.uid)
  attRefresh()
  try {
    const file = await api('download_file', { relativePath: path })
    if (options.validateMime && !options.validateMime(file.mime)) {
      const err = Error('仅支持 PNG/JPEG/GIF/WebP/BMP 图片')
      err.code = 'UNSUPPORTED_IMAGE'
      throw err
    }
    const meta = await api('attachment_add', {
      name: entry.name,
      mimeType: file.mime,
      data: file.data,
      source: 'workspace',
      originalPath: path,
      environmentId: envId,
    })
    const patch = { id: meta.id, name: meta.name, mimeType: meta.mimeType, size: meta.size, status: 'ready' }
    if (attTargetDetached(target, fromDraft, ownerSession) || !target.includes(entry)) {
      attInflight.delete(entry.uid)
      if (attPatchStoredDraft(entry.uid, patch)) attRefresh()
      else attDropOrphan(meta.id, entry)
      return { ok: false, detached: true, id: meta.id }
    }
    Object.assign(entry, patch)
    if (options.dedupeId) {
      const duplicate = target.find((x) => x && x !== entry && x.id === entry.id)
      if (duplicate) {
        const at = target.indexOf(entry)
        if (at >= 0) target.splice(at, 1)
        attInflight.delete(entry.uid)
        attRefresh()
        return { ok: true, duplicate: true, id: entry.id, entry: duplicate }
      }
    }
    if (attIsImage(entry)) {
      const uri = filePreviewHint?.image || 'data:' + meta.mimeType + ';base64,' + file.data
      attThumbCache.set(meta.id, uri)
    }
    attInflight.delete(entry.uid)
    attRefresh()
    return { ok: true, id: entry.id, entry }
  } catch (error) {
    entry.status = 'error'
    entry.error = error.message || '读取工作区文件失败'
    entry.retry = { kind: 'workspace', path }
    if (attTargetDetached(target, fromDraft, ownerSession) || !target.includes(entry)) { if (attPatchStoredDraft(entry.uid, { status: 'error', error: entry.error, retry: entry.retry })) attRefresh() }
    attInflight.delete(entry.uid)
    attRefresh()
    return { ok: false, error: entry.error, code: error.code || '', entry }
  }
}
// 历史/已有附件 → 待发送附件（不重复上传，直接复用 Host 附件 id）。
function attAddExistingAttachment(meta, options = {}) {
  if (!meta?.id) return { ok: false, error: '附件不可用' }
  const target = attList()
  const originKey = options.originKey || ''
  if (originKey) {
    const existing = target.find((x) => x && x.originKey === originKey)
    if (existing) return { ok: true, duplicate: true, id: existing.id || '', status: existing.status || '', entry: existing }
  }
  const existingId = target.find((x) => x && x.id === meta.id)
  if (existingId) return { ok: true, duplicate: true, id: meta.id, status: existingId.status || '', entry: existingId }
  const entry = {
    uid: crypto.randomUUID(),
    id: meta.id,
    name: options.name || meta.name || '附件',
    mimeType: meta.mimeType || 'application/octet-stream',
    size: meta.size || 0,
    source: 'attachment',
    status: 'ready',
  }
  if (originKey) entry.originKey = originKey
  target.push(entry)
  attRefresh()
  return { ok: true, id: entry.id, entry }
}
// 产物 → 附件（source:'artifact'）。文本产物直接编码；二进制 base64 产物原样入库。
async function attAddArtifact(art, options = {}) {
  if (!art) {
    if (typeof toast === 'function') toast('产物不可用')
    return { ok: false, error: '产物不可用' }
  }
  const target = attList()
  const fromDraft = !!draft
  const ownerSession = id
  const envId = envIdOf(s)
  const originKey = options.originKey || ''
  if (originKey) {
    const existing = target.find((x) => x && x.originKey === originKey)
    if (existing) return { ok: true, duplicate: true, id: existing.id || '', status: existing.status || '', entry: existing }
  }
  const name = options.name || art.meta?.name || (typeof artifactName === 'function' ? artifactName(art) : art.type) || '产物'
  const entry = { uid: crypto.randomUUID(), name, mimeType: 'application/octet-stream', size: 0, source: 'artifact', status: 'uploading' }
  if (originKey) entry.originKey = originKey
  target.push(entry)
  attInflight.add(entry.uid)
  attRefresh()
  try {
    let data, mime
    if (art.content == null && art.uri) throw Error('外部文件引用产物无内容，请用「复制文件引用」')
    if (art.meta?.encoding === 'base64') {
      data = String(art.content)
      mime = (typeof artifactMime === 'function' ? artifactMime(art) : art.meta?.mimeType) || 'application/octet-stream'
    } else {
      const text = typeof art.content === 'string' ? art.content : JSON.stringify(art.content, null, 2)
      mime = (typeof artifactMime === 'function' ? artifactMime(art) : '') ||
        (typeof art.content === 'string' ? 'text/plain' : 'application/json')
      const bytes = new TextEncoder().encode(text)
      let bin = ''
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192))
      data = btoa(bin)
    }
    const meta = await api('attachment_add', { name, mimeType: mime, data, source: 'artifact', environmentId: envId })
    const patch = { id: meta.id, name: meta.name, mimeType: meta.mimeType, size: meta.size, status: 'ready' }
    if (attTargetDetached(target, fromDraft, ownerSession) || !target.includes(entry)) {
      attInflight.delete(entry.uid)
      if (attPatchStoredDraft(entry.uid, patch)) attRefresh()
      else attDropOrphan(meta.id, entry)
      return { ok: false, detached: true, id: meta.id }
    }
    Object.assign(entry, patch)
    if (options.dedupeId) {
      const duplicate = target.find((x) => x && x !== entry && x.id === entry.id)
      if (duplicate) {
        const at = target.indexOf(entry)
        if (at >= 0) target.splice(at, 1)
        attInflight.delete(entry.uid)
        attRefresh()
        return { ok: true, duplicate: true, id: entry.id, entry: duplicate }
      }
    }
    if (attIsImage(entry)) attThumbCache.set(meta.id, 'data:' + meta.mimeType + ';base64,' + data)
    attInflight.delete(entry.uid)
    attRefresh()
    return { ok: true, id: entry.id, entry }
  } catch (error) {
    entry.status = 'error'
    entry.error = error.message || '添加产物失败'
    // 草稿产物重试会随草稿写入 localStorage：内容过大时不保留重试信息，避免超配额；
    // 会话待发送列表只在内存，无需限制。
    let retryable = true
    if (fromDraft) {
      try { retryable = JSON.stringify(art).length <= 200 * 1024 } catch { retryable = false }
    }
    if (retryable) entry.retry = { kind: 'artifact', art }
    else entry.error += '（内容过大，重试信息未保留，请移除后重新添加）'
    if (attTargetDetached(target, fromDraft, ownerSession) || !target.includes(entry)) {
      const patch = { status: 'error', error: entry.error, ...(entry.retry ? { retry: entry.retry } : {}) }
      if (attPatchStoredDraft(entry.uid, patch)) attRefresh()
    }
    attInflight.delete(entry.uid)
    attRefresh()
    return { ok: false, error: entry.error, entry }
  }
}
async function attRetry(uid) {
  const target = attList()
  const entry = target.find((x) => x.uid === uid)
  if (!entry) return
  const retry = entry.retry
  if (!retry) return toast('该附件已无法重试（页面刷新或切换后原文件信息已丢失），请移除后重新添加')
  if ((retry.kind === 'file' && !(typeof File !== 'undefined' && retry.file instanceof File)) || (retry.kind === 'artifact' && !retry.art)) {
    delete entry.retry
    attRefresh()
    return toast('该附件已无法重试（原文件信息已丢失），请移除后重新添加')
  }
  target.splice(target.indexOf(entry), 1)
  attRefresh()
  if (retry.kind === 'file') await attAddFiles([retry.file], entry.source || 'local')
  else if (retry.kind === 'workspace') await attAddWorkspaceFile(retry.path)
  else if (retry.kind === 'artifact') await attAddArtifact(retry.art)
}
function attRemove(uid) {
  const target = attList()
  const entry = target.find((x) => x.uid === uid)
  if (!entry) return
  target.splice(target.indexOf(entry), 1)
  attRefresh()
  // 未发送的附件解除存储引用；后端仍被历史消息引用时只删元数据关系。
  // 编辑重发预填的原消息附件例外：取消编辑不应删掉历史附件。
  // 同一 id 仍被其他待发送条目（去重副本/其他会话/草稿）引用时不请求删除。
  if (entry.id && entry.status === 'ready' && !attEditingOriginal(entry.id) && !attReferencedElsewhere(entry.id, entry.uid, entry))
    api('attachment_remove', { id: entry.id }).catch(() => {})
}
// 发送前收集就绪附件 id；有未就绪项时阻止发送并提示。
function attReadyIds() {
  const list = attList()
  if (list.some((x) => x.status === 'reading' || x.status === 'uploading')) {
    toast('附件仍在准备中，请稍候再发送')
    return null
  }
  if (list.some((x) => x.status === 'error')) {
    toast('有附件添加失败，请重试或移除后再发送')
    return null
  }
  // 去重后多个 chip 可能共享同一附件 id：发送前按 id 去重，避免同一附件重复注入模型。
  return [...new Set(list.filter((x) => x.id).map((x) => x.id))]
}
function attClearSent(key) {
  attPending.delete(key)
  renderAttachments()
  attSyncPending()
}
// ── 输入框上方附件条 ────────────────────────────────────────────────────────
function attChipHtml(a) {
  const busy = a.status === 'reading' || a.status === 'uploading'
  const failed = a.status === 'error'
  const thumb = a.id && attIsImage(a) ? attThumbCache.get(a.id) : null
  const inner = thumb
    ? '<img class="att-thumb" src="' + thumb + '" alt="' + esc(a.name) + '">'
    : icon(busy ? 'loader-circle' : failed ? 'triangle-alert' : attIsImage(a) ? 'image' : 'file-text', 'att-glyph' + (busy ? ' spinning' : ''))
  const status = busy
    ? (a.status === 'reading' ? '读取中' + (a.progress ? ' ' + a.progress + '%' : '…') : '准备中…')
    : failed
      ? esc(a.error || '添加失败')
      : attSize(a.size) + (a.source && a.source !== 'local' && a.source !== 'clipboard' ? ' · ' + (a.source === 'workspace' ? '工作区' : a.source === 'artifact' ? '产物' : a.source === 'attachment' ? '历史附件' : esc(a.source)) : '')
  const click = failed ? 'attretry' : a.id ? 'attpreview' : ''
  return (
    '<div class="att-chip' + (failed ? ' failed' : '') + (busy ? ' busy' : '') + '" data-uid="' + esc(a.uid) + '">' +
    (click
      ? '<button type="button" class="att-body" data-a="' + click + '" data-v="' + esc(a.uid) + '" title="' + esc(failed ? (a.retry ? '点击重试：' : '') + (a.error || '') : a.name) + '">'
      : '<span class="att-body">') +
    inner +
    '<span class="att-info"><b class="att-name">' + esc(a.name) + '</b><small>' + status + '</small></span>' +
    (click ? '</button>' : '</span>') +
    ib('attremove', 'x', '移除附件', a.uid, 'att-x') +
    '</div>'
  )
}
function attUpdateChip(entry) {
  const chip = $('#attachments [data-uid="' + CSS.escape(entry.uid) + '"] small')
  if (!chip) return
  if (entry.status === 'reading') chip.textContent = '读取中' + (entry.progress ? ' ' + entry.progress + '%' : '…')
  else if (entry.status === 'uploading') chip.textContent = '准备中…'
}
function renderAttachments() {
  const bar = $('#attachments')
  if (!bar) return
  const list = mode === 'chat' && !browsing() ? attList() : []
  bar.hidden = !list.length
  if (!list.length) {
    bar.replaceChildren()
    return
  }
  const collapsed = !attExpanded && list.length > 6
  const shown = collapsed ? list.slice(0, 6) : list
  // 视觉模型提示：当前模型不支持图片输入且带有图片附件。
  const model = data?.models?.find((m) => m.key === s?.model)
  const hasImage = list.some((x) => /^image\//i.test(x.mimeType || ''))
  const warn =
    hasImage && model && Array.isArray(model.input) && !model.input.includes('image')
      ? '<div class="att-note">' + icon('triangle-alert') + '<span>当前模型不支持图片输入，图片将不会发送给模型</span></div>'
      : ''
  bar.innerHTML =
    warn +
    '<div class="att-list">' +
    shown.map(attChipHtml).join('') +
    (list.length > 6
      ? btn('attexpand', icon(attExpanded ? 'chevron-up' : 'chevron-down') + (attExpanded ? '收起' : '还有 ' + (list.length - 6) + ' 个'), 'att-more outline tiny')
      : '') +
    '</div>'
  localIcons(bar)
  attFetchThumbs(list)
}
// 缩略图：≤2MB 图片经 attachment_read 取 base64 → dataURI，按 id 缓存。
async function attFetchThumbs(list) {
  const wanted = list.filter((a) => a.id && attIsImage(a) && !attThumbCache.has(a.id) && !attThumbTried.has(a.id))
  for (const a of wanted) {
    attThumbTried.add(a.id)
    try {
      const r = await api('attachment_read', { id: a.id, maxBytes: ATT_THUMB_BYTES })
      if (r.truncated) continue
      attThumbCache.set(a.id, 'data:' + (r.meta?.mimeType || a.mimeType) + ';base64,' + r.data)
      const chip = $('#attachments [data-uid="' + CSS.escape(a.uid) + '"] .att-body')
      if (chip && chip.isConnected) {
        const info = chip.querySelector('.att-info')
        const glyph = chip.querySelector('.att-glyph')
        if (glyph) {
          const img = document.createElement('img')
          img.className = 'att-thumb'
          img.src = attThumbCache.get(a.id)
          img.alt = a.name
          glyph.replaceWith(img)
        } else if (!chip.querySelector('.att-thumb') && info) {
          const img = document.createElement('img')
          img.className = 'att-thumb'
          img.src = attThumbCache.get(a.id)
          img.alt = a.name
          chip.insertBefore(img, info)
        }
      }
    } catch {}
  }
}
// ── 历史消息附件 ────────────────────────────────────────────────────────────
// m.attachments 为 id 数组（后端持久化，重启后仍可经 attachment_read 预览）。
function messageAttachments(m) {
  const ids = m?.attachments
  if (!Array.isArray(ids) || !ids.length) return ''
  return (
    '<div class="msg-attachments">' +
    ids
      .map((aid) => {
        const meta = attMetaCache.get(aid)
        const thumb = attThumbCache.get(aid)
        const name = meta?.name || '附件'
        const gone = attMetaFailed.has(aid)
        const inner = thumb
          ? '<img class="att-thumb" src="' + thumb + '" alt="' + esc(name) + '">'
          : icon(gone ? 'triangle-alert' : meta ? (attIsImage(meta) ? 'image' : 'file-text') : 'paperclip', 'att-glyph')
        return (
          '<button type="button" class="att-chip msg-att' + (gone ? ' failed' : '') + '" data-a="attpreview" data-v="' + esc(aid) + '" title="' + esc(name) + '">' +
          '<span class="att-body">' + inner +
          '<span class="att-info"><b class="att-name">' + esc(name) + '</b><small>' + (gone ? '已失效' : meta ? attSize(meta.size) : '点击查看') + '</small></span>' +
          '</span></button>'
        )
      })
      .join('') +
    '</div>'
  )
}
// 补齐历史消息附件元数据与缩略图（一次性拉取缺失 id，失败不重试风暴）。
let attMetaFetching = false
async function attFetchMessageMeta() {
  if (attMetaFetching || !s?.messages) return
  const ids = [...new Set(s.messages.flatMap((m) => (Array.isArray(m.attachments) ? m.attachments : [])))]
    .filter((aid) => !attMetaCache.has(aid) && !attMetaFailed.has(aid))
  if (!ids.length) return
  attMetaFetching = true
  try {
    const r = await api('attachment_list', { ids })
    for (const meta of r.items || []) attMetaCache.set(meta.id, meta)
    for (const aid of ids) if (!attMetaCache.has(aid)) attMetaFailed.add(aid)
    let changed = (r.items || []).length > 0
    for (const meta of r.items || []) {
      if (!attIsImage(meta) || attThumbCache.has(meta.id) || attThumbTried.has(meta.id)) continue
      attThumbTried.add(meta.id)
      try {
        const rr = await api('attachment_read', { id: meta.id, maxBytes: ATT_THUMB_BYTES })
        if (!rr.truncated) {
          attThumbCache.set(meta.id, 'data:' + meta.mimeType + ';base64,' + rr.data)
          changed = true
        }
      } catch {}
    }
    if (changed && mode === 'chat') render()
  } catch {} finally {
    attMetaFetching = false
  }
}
// ── 预览 ──────────────────────────────────────────────────────────────────
async function attPreview(ref) {
  let aid = ref,
    entry = null
  if (!String(ref).startsWith('att-')) {
    entry = attList().find((x) => x.uid === ref)
    if (!entry) return
    // 本地图片直接用缓存缩略图，免一次读盘。
    const cached = entry.id && attThumbCache.get(entry.id)
    if (cached && attIsImage(entry)) {
      show(
        entry.name,
        '<p class="hint att-preview-meta">' + esc(entry.mimeType) + ' · ' + attSize(entry.size) + '</p>' +
        '<div class="att-preview-image"><img src="' + cached + '" alt="' + esc(entry.name) + '"></div>' +
        '<div class="row att-preview-actions">' + btn('attdownload', icon('download') + '下载', 'outline', entry.id) + '</div>',
      )
      modal.style.width = 'min(760px,94vw)'
      return
    }
    if (!entry.id) return
    aid = entry.id
  }
  let meta = attMetaCache.get(aid) || attList().find((x) => x.id === aid)
  const wantBytes = meta && attIsImage(meta) ? 8 * 1024 * 1024 : ATT_PREVIEW_BYTES
  const r = await api('attachment_read', { id: aid, maxBytes: wantBytes })
  meta = r.meta
  attMetaCache.set(aid, meta)
  let body
  if (attIsImage(meta) && !r.truncated) {
    body = '<div class="att-preview-image"><img src="data:' + esc(meta.mimeType) + ';base64,' + r.data + '" alt="' + esc(meta.name) + '"></div>'
  } else if (attIsText(meta)) {
    body = '<pre class="output att-preview-text">' + esc(attDecodeText(r.data)) + '</pre>' +
      (r.truncated ? '<p class="hint">内容已截断（仅显示前 ' + attSize(ATT_PREVIEW_BYTES) + '）</p>' : '')
  } else {
    body = '<p class="hint">二进制附件，暂不支持在线预览，可下载查看。</p>'
  }
  const sourceLabel = { local: '本地文件', clipboard: '剪贴板', workspace: '工作区文件', artifact: '产物', attachment: '历史附件' }[meta.source] || meta.source
  show(
    meta.name,
    '<p class="hint att-preview-meta">' + esc(meta.mimeType) + ' · ' + attSize(r.size) + ' · ' + esc(sourceLabel || '') +
    (meta.originalPath ? ' · ' + esc(meta.originalPath) : '') + '</p>' +
    body +
    '<div class="row att-preview-actions">' + btn('attdownload', icon('download') + '下载', 'outline', aid) + '</div>',
  )
  modal.style.width = 'min(760px,94vw)'
}
async function attDownload(aid) {
  const r = await api('attachment_read', { id: aid, maxBytes: ATT_MAX_BYTES })
  saveBase64File({ data: r.data, name: r.meta.name, mime: r.meta.mimeType })
  toast('已开始下载「' + r.meta.name + '」')
}
// ── 拖拽 / 粘贴 / 文件选择 ──────────────────────────────────────────────────
function attInit() {
  const compose = $('#compose'),
    box = $('#box')
  if (!compose || !box) return
  const picker = document.createElement('input')
  picker.type = 'file'
  picker.multiple = true
  picker.hidden = true
  picker.id = 'attFileInput'
  compose.appendChild(picker)
  picker.onchange = () => {
    const files = [...picker.files]
    picker.value = ''
    void attAddFiles(files, 'local')
  }
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
  compose.addEventListener('dragenter', (e) => {
    if (!hasFiles(e) || mode !== 'chat') return
    e.preventDefault()
    attDragDepth++
    box.classList.add('att-drag')
  })
  compose.addEventListener('dragover', (e) => {
    if (!hasFiles(e) || mode !== 'chat') return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  })
  compose.addEventListener('dragleave', () => {
    if (--attDragDepth <= 0) {
      attDragDepth = 0
      box.classList.remove('att-drag')
    }
  })
  compose.addEventListener('drop', (e) => {
    attDragDepth = 0
    box.classList.remove('att-drag')
    if (mode !== 'chat' || !e.dataTransfer?.files?.length) return
    e.preventDefault()
    e.stopPropagation()
    void attAddFiles([...e.dataTransfer.files], 'local')
  })
  // 拖到聊天框以外时阻止浏览器直接打开文件。
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault()
  })
  window.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) e.preventDefault()
  })
  // 粘贴截图/文件：只拦截含文件的剪贴板，普通文本与输入法不受影响。
  input.addEventListener('paste', (e) => {
    if (mode !== 'chat' || e.isComposing) return
    const items = [...(e.clipboardData?.items || [])]
    const files = items
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter(Boolean)
    if (!files.length) return
    e.preventDefault()
    void attAddFiles(files, 'clipboard')
  })
}
function attPickFiles() {
  $('#attFileInput')?.click()
}
