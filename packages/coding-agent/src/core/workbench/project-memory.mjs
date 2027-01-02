// User-authored, project-scoped memory stored only in WYRM_HOME.
// No extraction, no vector index, no project-repository writes, and no reads unless authorized.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_MAX_INSTRUCTION_CHARS, MAX_INSTRUCTION_CHARS } from './project-rules.mjs'

export const PROJECT_MEMORY_VERSION = 1
export const MAX_MEMORY_ITEMS = 100
export const MAX_MEMORY_TITLE_CHARS = 120
export const MAX_MEMORY_CONTENT_CHARS = 65536
const STORE_NAME = 'project-memory.json'
const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const charCount = (text) => Array.from(text).length
const clip = (text, count) => Array.from(text).slice(0, count).join('')
const issue = (pathValue, message) => ({ path: pathValue, message })

function canonicalHome(home, { create = false } = {}) {
  if (typeof home !== 'string' || !home.trim()) throw Error('WYRM_HOME 无效')
  let resolved
  try { resolved = fs.realpathSync(home) } catch {
    resolved = path.resolve(home)
    if (create) {
      try { fs.mkdirSync(resolved, { recursive: true, mode: 0o700 }) } catch { throw Error('无法创建 Wyrm 数据目录') }
      try { resolved = fs.realpathSync(resolved) } catch { throw Error('无法解析 Wyrm 数据目录') }
    }
  }
  let stat = null
  try { stat = fs.statSync(resolved) } catch {}
  if (stat && !stat.isDirectory()) throw Error('WYRM_HOME 不是目录')
  if (create && !stat) throw Error('Wyrm 数据目录不可用')
  return resolved
}

function canonicalRoot(root) {
  if (typeof root !== 'string' || !root.trim() || !path.isAbsolute(root)) return null
  try {
    const real = fs.realpathSync(root)
    return fs.statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

function envId(value) {
  const env = value == null || value === '' ? 'local' : String(value)
  if (env.length > 120 || /[\u0000-\u001f\u007f]/.test(env)) throw Error('运行环境标识无效')
  return env
}

function memoryKey(environmentId, root) {
  return envId(environmentId) + '::' + root
}

function storagePath(home, { create = false } = {}) {
  const dir = canonicalHome(home, { create })
  const file = path.join(dir, STORE_NAME)
  let link = null
  try { link = fs.lstatSync(file) } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw Error('无法访问项目记忆存储')
  }
  if (link) {
    if (link.isSymbolicLink() || !link.isFile()) throw Error('项目记忆存储不是普通文件，拒绝读取')
    let real
    try { real = fs.realpathSync(file) } catch { throw Error('无法解析项目记忆存储路径') }
    const relative = path.relative(dir, real)
    if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('项目记忆存储路径越界，拒绝读取')
  }
  return { dir, file }
}

function emptyStore() {
  return { version: PROJECT_MEMORY_VERSION, projects: {} }
}

function loadStore(home, { forWrite = false } = {}) {
  const { file } = storagePath(home, { create: forWrite })
  let raw
  try { raw = fs.readFileSync(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return { store: emptyStore(), diagnostics: [], corrupt: false, file }
    if (forWrite) throw Error('无法读取项目记忆存储，未覆盖')
    return { store: null, diagnostics: [issue(file, '无法读取项目记忆存储')], corrupt: true, file }
  }
  let parsed
  try { parsed = JSON.parse(raw) } catch {
    if (forWrite) throw Error('项目记忆存储已损坏，未覆盖')
    return { store: null, diagnostics: [issue(file, '项目记忆存储已损坏，未读取')], corrupt: true, file }
  }
  if (!plain(parsed) || parsed.version !== PROJECT_MEMORY_VERSION || !plain(parsed.projects)) {
    if (forWrite) throw Error('项目记忆存储格式或版本不受支持，未覆盖')
    return { store: null, diagnostics: [issue(file, '项目记忆存储格式或版本不受支持，未读取')], corrupt: true, file }
  }
  return { store: parsed, diagnostics: [], corrupt: false, file }
}

function writeStore(home, store) {
  const { dir, file } = storagePath(home, { create: true })
  const tmp = path.join(dir, '.' + STORE_NAME + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex'))
  const data = JSON.stringify({ version: PROJECT_MEMORY_VERSION, projects: store.projects }, null, 2)
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600)
    try {
      fs.writeFileSync(fd, data, 'utf8')
      try { fs.fsyncSync(fd) } catch {}
    } finally { fs.closeSync(fd) }
    try { fs.chmodSync(tmp, 0o600) } catch {}
    fs.renameSync(tmp, file)
    try { fs.chmodSync(file, 0o600) } catch {}
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }) } catch {}
    throw Error('保存项目记忆失败：' + (error?.message || error))
  }
}

function validateTitle(value) {
  if (typeof value !== 'string') throw Error('记忆标题必须为文本')
  const title = value.trim()
  const length = charCount(title)
  if (length < 1 || length > MAX_MEMORY_TITLE_CHARS) throw Error(`记忆标题需为 1–${MAX_MEMORY_TITLE_CHARS} 个字符`)
  if (/[\u0000-\u001f\u007f]/.test(title)) throw Error('记忆标题不能包含控制字符')
  return title
}

function validateContent(value) {
  if (typeof value !== 'string') throw Error('记忆内容必须为文本')
  const content = value.trim()
  const length = charCount(content)
  if (length < 1 || length > MAX_MEMORY_CONTENT_CHARS) throw Error(`记忆内容需为 1–${MAX_MEMORY_CONTENT_CHARS} 个字符`)
  if (content.includes('\u0000')) throw Error('记忆内容不能包含空字符')
  return content
}

function validateEnabled(value) {
  if (typeof value !== 'boolean') throw Error('enabled 必须为布尔值')
  return value
}

function normalizeStoredItem(item) {
  if (!plain(item) || typeof item.id !== 'string' || !item.id) return null
  let title, content, enabled
  try {
    title = validateTitle(item.title)
    content = validateContent(item.content)
    enabled = item.enabled === true
  } catch { return null }
  const createdAt = Number.isFinite(item.createdAt) ? item.createdAt : 0
  const updatedAt = Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt
  return { id: item.id, title, content, enabled, createdAt, updatedAt }
}

function projectEntries(store, key, diagnostics = null) {
  if (!plain(store) || !plain(store.projects)) return []
  const project = store.projects[key]
  if (project == null) return []
  if (!plain(project) || !Array.isArray(project.items)) {
    if (diagnostics) diagnostics.push(issue(key, '项目记忆条目结构无效，已忽略'))
    return []
  }
  const out = []
  const seen = new Set()
  for (const raw of project.items) {
    const item = normalizeStoredItem(raw)
    if (!item || seen.has(item.id)) {
      if (diagnostics) diagnostics.push(issue(key, '忽略无效或重复的记忆条目'))
      continue
    }
    seen.add(item.id)
    out.push(item)
  }
  // Stable sort: equal millisecond timestamps keep creation order.
  return out.sort((a, b) => a.createdAt - b.createdAt)
}

function requireRoot(root) {
  const canonical = canonicalRoot(root)
  if (!canonical) throw Error('项目根不可用或不是本地目录')
  return canonical
}

function publicItem(item) {
  return { id: item.id, title: item.title, content: item.content, chars: charCount(item.content), enabled: item.enabled, createdAt: item.createdAt, updatedAt: item.updatedAt }
}

// Read-only listing. Callers must authorize the project/environment first.
export function listProjectMemories(home, { environmentId = 'local', root } = {}) {
  const canonical = canonicalRoot(root)
  if (!canonical) return { items: [], diagnostics: [issue(typeof root === 'string' ? root : '', '项目根不可用或不是本地目录')] }
  const key = memoryKey(environmentId, canonical)
  const loaded = loadStore(home)
  if (loaded.corrupt) return { items: [], diagnostics: loaded.diagnostics }
  return { items: projectEntries(loaded.store, key, loaded.diagnostics).map(publicItem), diagnostics: loaded.diagnostics }
}

export function createProjectMemory(home, { environmentId = 'local', root, title, content, enabled = false } = {}) {
  const canonical = requireRoot(root)
  const key = memoryKey(environmentId, canonical)
  const cleanTitle = validateTitle(title)
  const cleanContent = validateContent(content)
  const isEnabled = validateEnabled(enabled)
  const loaded = loadStore(home, { forWrite: true })
  const store = loaded.store
  const items = projectEntries(store, key)
  if (items.length >= MAX_MEMORY_ITEMS) throw Error(`每个项目最多保存 ${MAX_MEMORY_ITEMS} 条记忆`)
  const now = Date.now()
  const item = { id: crypto.randomUUID(), title: cleanTitle, content: cleanContent, enabled: isEnabled, createdAt: now, updatedAt: now }
  store.projects[key] = { root: canonical, environmentId: envId(environmentId), items: [...items, item] }
  writeStore(home, store)
  return publicItem(item)
}

export function updateProjectMemory(home, { environmentId = 'local', root, id, title, content, enabled } = {}) {
  const canonical = requireRoot(root)
  const key = memoryKey(environmentId, canonical)
  if (typeof id !== 'string' || !id) throw Error('记忆 id 无效')
  const patch = {}
  if (title !== undefined) patch.title = validateTitle(title)
  if (content !== undefined) patch.content = validateContent(content)
  if (enabled !== undefined) patch.enabled = validateEnabled(enabled)
  if (!Object.keys(patch).length) throw Error('没有可更新的记忆字段')
  const loaded = loadStore(home, { forWrite: true })
  const store = loaded.store
  const items = projectEntries(store, key)
  const index = items.findIndex((item) => item.id === id)
  if (index < 0) throw Error('记忆不存在或不属于当前项目')
  const next = { ...items[index], ...patch, updatedAt: Date.now() }
  items[index] = next
  store.projects[key] = { root: canonical, environmentId: envId(environmentId), items }
  writeStore(home, store)
  return publicItem(next)
}

export function setProjectMemoryEnabled(home, { environmentId = 'local', root, id, enabled } = {}) {
  return updateProjectMemory(home, { environmentId, root, id, enabled })
}

export function deleteProjectMemory(home, { environmentId = 'local', root, id } = {}) {
  const canonical = requireRoot(root)
  const key = memoryKey(environmentId, canonical)
  if (typeof id !== 'string' || !id) throw Error('记忆 id 无效')
  const loaded = loadStore(home, { forWrite: true })
  const store = loaded.store
  const items = projectEntries(store, key)
  const index = items.findIndex((item) => item.id === id)
  if (index < 0) throw Error('记忆不存在或不属于当前项目')
  items.splice(index, 1)
  if (items.length) store.projects[key] = { root: canonical, environmentId: envId(environmentId), items }
  else delete store.projects[key]
  writeStore(home, store)
  return { deleted: true, id }
}

// Resolve only explicitly enabled memories, and only after the caller passes enabled===true.
// maxChars is the remaining instruction budget (e.g. rules budget max - rules used).
export function resolveProjectMemories({ home, environmentId = 'local', root, enabled, maxChars = DEFAULT_MAX_INSTRUCTION_CHARS } = {}) {
  const max = Number.isInteger(maxChars) && maxChars >= 0 && maxChars <= MAX_INSTRUCTION_CHARS ? maxChars : DEFAULT_MAX_INSTRUCTION_CHARS
  const empty = (diagnostics = []) => ({ items: [], files: [], agentsFiles: [], diagnostics, budget: { used: 0, max } })
  // Unauthorized: do not touch storage, project directories, or return diagnostics containing contents.
  if (enabled !== true) return empty()
  const canonical = canonicalRoot(root)
  if (!canonical) return empty([issue(typeof root === 'string' ? root : '', '项目根不可用或不是本地目录')])
  let key
  try { key = memoryKey(environmentId, canonical) } catch (error) { return empty([issue('', error.message)]) }
  let loaded
  try { loaded = loadStore(home) } catch (error) { return empty([issue(typeof home === 'string' ? home : '', error.message)]) }
  if (loaded.corrupt) return empty(loaded.diagnostics)
  const items = projectEntries(loaded.store, key, loaded.diagnostics).filter((item) => item.enabled === true)
  const files = []
  const agentsFiles = []
  const selected = []
  let used = 0
  for (const item of items) {
    const pathValue = 'memory:' + item.id
    const total = charCount(item.content)
    const remaining = max - used
    if (remaining <= 0) {
      files.push({ path: pathValue, kind: 'memory', status: 'skipped', chars: 0, title: item.title })
      loaded.diagnostics.push(issue(pathValue, `超出规则预算（记忆剩余 ${max} 字符），未加载`))
      selected.push({ id: item.id, title: item.title, chars: 0, enabled: true, status: 'skipped' })
      continue
    }
    const truncated = total > remaining
    const content = truncated ? clip(item.content, remaining) : item.content
    const chars = charCount(content)
    agentsFiles.push({ path: pathValue, content })
    files.push({ path: pathValue, kind: 'memory', status: truncated ? 'truncated' : 'loaded', chars, title: item.title })
    if (truncated) loaded.diagnostics.push(issue(pathValue, `超出规则预算（记忆剩余 ${max} 字符），已截断`))
    used += chars
    selected.push({ id: item.id, title: item.title, chars, enabled: true, status: truncated ? 'truncated' : 'loaded' })
  }
  return { items: selected, files, agentsFiles, diagnostics: loaded.diagnostics, budget: { used, max } }
}
