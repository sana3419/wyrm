// The local edit/write tools call this inside the existing per-file mutation
// queue, after authorization and path resolution. No scan of the project or Git.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const recording = new AsyncLocalStorage()
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const same = (a, b) => a?.hash === b?.hash && a?.mode === b?.mode
const maxFile = 16 * 1024 * 1024
const inside = (dir, file) => file === dir || file.startsWith(dir + path.sep)

export function withFileHistory(home, message, task) {
  return recording.run({ home, message }, task)
}

function directory(home, id) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('文件记录编号无效')
  return path.join(home, 'rewind', id)
}

export function releaseHistory(home, messages, otherSessions) {
  const shared = new Set(otherSessions.flatMap((s) => s.messages.map((m) => m.id)))
  for (const m of messages) {
    if (!m.fileHistory?.files.length || shared.has(m.id)) continue
    try { fs.rmSync(directory(home, m.id), { recursive: true, force: true }) }
    catch (error) { console.warn('无法清理文件记录', error.message) }
  }
}

function inspect(home, root, name) {
  const file = path.resolve(root, name)
  const parts = path.relative(root, file).split(path.sep)
  if (!name || !inside(root, file) || inside(home, file) || parts.some((p) => p === '.git' || p === '.wyrm'))
    throw Error('文件不在可恢复的工作区范围内')
  let entry = root
  for (const part of parts) {
    entry = path.join(entry, part)
    const stat = fs.lstatSync(entry, { throwIfNoEntry: false })
    if (!stat) return { file, state: null }
    if (entry !== file) {
      if (!stat.isDirectory()) throw Error('路径包含链接或非目录')
      continue
    }
    if (!stat.isFile() || stat.nlink !== 1) throw Error('仅支持独立的普通文件')
    if (stat.size > maxFile) throw Error('文件超过 16 MB')
    const bytes = fs.readFileSync(file)
    return { file, bytes, state: { hash: hash(bytes), mode: stat.mode & 0o777 } }
  }
  throw Error('无效的文件路径')
}

export async function recordedWrite(file, content) {
  const ctx = recording.getStore()
  if (!ctx) return fs.promises.writeFile(file, content, 'utf8')
  const { home, message } = ctx
  const history = message.fileHistory
  let record
  try {
    const root = fs.realpathSync(history.cwd)
    const name = path.relative(root, file)
    const { state, bytes } = inspect(home, root, name)
    record = history.files.find((item) => item.path === name)
    if (!record) {
      if (state) {
        const dir = directory(home, message.id)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        const blob = path.join(dir, state.hash)
        if (!fs.existsSync(blob)) fs.writeFileSync(blob, bytes, { mode: 0o600, flag: 'wx' })
      }
      record = { path: name, before: state, after: state }
      history.files.push(record)
    } else if (!same(record.after, state)) record.intervening = true
  } catch (error) {
    history.issue = '本轮有文件无法记录原件，' + error.message
  }
  try {
    await fs.promises.writeFile(file, content, 'utf8')
  } finally {
    if (record) {
      try { record.after = inspect(home, fs.realpathSync(history.cwd), record.path).state }
      catch (error) { history.issue = '未能确认写入后的状态，' + error.message }
    }
  }
}

function readOriginal(home, item) {
  if (!item.before) return null
  if (!/^[0-9a-f]{64}$/.test(item.before.hash)) throw Error('记录已损坏')
  const blob = path.join(directory(home, item.id), item.before.hash)
  if (!fs.existsSync(blob)) throw Error('原件已丢失')
  const bytes = fs.readFileSync(blob)
  if (hash(bytes) !== item.before.hash) throw Error('原件校验失败')
  return bytes
}

// The first pre-image and last post-image span all turns being rewound.
// A gap between writes is a user/external change even if the last write matches.
export function prepareRewind(home, session, index) {
  const changes = new Map()
  const turns = session.messages.slice(index).filter((m) => m.fileHistory || (m.role === 'user' && !m.steering))
  for (const m of turns) {
    const history = m.fileHistory
    if (!history) throw Error('这段对话没有完整的文件快照，只能回退对话。')
    if (history.issue) throw Error(history.issue)
    if (history.cwd !== session.cwd) throw Error('这段对话跨越了不同的工作目录，只能回退对话。')
    for (const item of history.files) {
      const first = changes.get(item.path)
      if (!first) changes.set(item.path, { ...item, id: m.id })
      else {
        if (item.intervening || !same(first.after, item.before)) first.intervening = true
        first.after = item.after
      }
    }
  }
  const root = fs.realpathSync(session.cwd)
  const items = []
  for (const item of changes.values()) {
    try {
      const { state } = inspect(home, root, item.path)
      if (same(state, item.before)) continue
      readOriginal(home, item)
      items.push({ ...item, current: state, conflict: !!item.intervening || !same(state, item.after) })
    } catch (error) { throw Error(item.path + ' 无法回退，' + error.message) }
  }
  const token = hash(JSON.stringify([session.id, root, turns.map((m) => m.id), items]))
  const files = items.map((item) => ({
    path: item.path, conflict: item.conflict,
    action: !item.before ? 'delete' : !item.current ? 'restore' : 'replace',
  }))
  return { root, items, preview: { token, files, reason: files.length ? '' : '这段对话没有需要恢复的文件。' } }
}

function replace(file, state, bytes) {
  if (!state) return fs.unlinkSync(file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = path.join(path.dirname(file), '.wyrm-' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' })
    fs.chmodSync(temp, state.mode)
    fs.renameSync(temp, file)
  } finally { fs.rmSync(temp, { force: true }) }
}

export function restoreFiles(home, prepared, request, commitConversation) {
  const { root, items, preview } = prepared
  if (!items.length || request.token !== preview.token) throw Error('文件或对话已变化，请重新打开回退窗口。')
  if (items.some((item) => item.conflict) && request.overwrite !== true) throw Error('请先确认覆盖后续修改。')
  const completed = []
  try {
    for (const item of items) {
      const original = readOriginal(home, item)
      const current = inspect(home, root, item.path)
      if (!same(current.state, item.current)) throw Error(item.path + ' 已变化，请重新预览。')
      replace(current.file, item.before, original)
      completed.push({ item, current })
    }
    commitConversation?.()
  } catch (error) {
    const failed = []
    for (const { item, current } of completed.reverse()) {
      try {
        if (!same(inspect(home, root, item.path).state, item.before)) throw Error()
        replace(current.file, current.state, current.bytes)
      } catch { failed.push(item.path) }
    }
    if (failed.length) throw Error('部分文件未能复原，请检查 ' + failed.join('、'))
    throw error
  }
}
