// 命名检查点（v1.0）：按会话保存用户命名的恢复点，明确对应会话轮次与覆盖范围。
// 只复用既有已验证的 file-history 路径（prepareRewind / restoreFiles）做预览与恢复：
// - 只恢复文件，不修改对话/消息，不重放节点；
// - 磁盘外部变化（冲突）一律阻止覆盖，不提供 overwrite 绕过；
// - 只覆盖有文件快照记录的 write/edit 改动，不覆盖任意 Git 操作或 shell 命令产生的改动；
// - 存储位于用户数据区 home/checkpoints.json，不写项目仓库、不碰会话/工作区设置。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { prepareRewind, restoreFiles, inspectRecordedPath, sameFileState } from '../tools/file-history.mjs'

const STORE_VERSION = 1
const MAX_PER_SESSION = 100
const NAME_MAX = 60
const SCOPE_NOTE = '检查点记录命名轮完成时的版本；恢复会把命名后记录到的文件还原到命名时版本（不改对话）。仅覆盖有文件快照记录的 write/edit 改动；不包含任意 Git 操作或 shell 命令产生的改动。'

const storeFile = (home) => path.join(home, 'checkpoints.json')
function readStore(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile(home), 'utf8'))
    if (raw && raw.version === STORE_VERSION && raw.sessions && typeof raw.sessions === 'object') return raw
  } catch {}
  return { version: STORE_VERSION, sessions: {} }
}
function writeStore(home, store) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const file = storeFile(home)
  const tmp = file + '.tmp-' + randomUUID()
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally { try { fs.rmSync(tmp, { force: true }) } catch {} }
}
function cleanName(name) {
  if (typeof name !== 'string') throw Error('请填写检查点名称')
  const value = name.trim()
  if (!value) throw Error('请填写检查点名称')
  if (value.length > NAME_MAX) throw Error('检查点名称最多 ' + NAME_MAX + ' 个字符')
  if (/[\u0000-\u001f\u007f]/.test(value)) throw Error('检查点名称包含不可用字符')
  return value
}
const envOf = (session) => session?.environmentId || 'local'
function sessionKey(session) {
  if (!session || typeof session.id !== 'string' || !session.id) throw Error('当前没有可用的会话')
  return session.id
}
function findTurnIndex(session, messageId) {
  const messages = Array.isArray(session?.messages) ? session.messages : []
  return messages.findIndex((m) => m && m.role === 'user' && !m.steering && m.id === messageId)
}
// 覆盖范围：命名轮及之前记录到的文件（命名时版本；仅检测外部修改）+ 命名轮之后记录到的文件（恢复候选）。
function coverageOf(session, index) {
  const files = new Map()
  const add = (m, phase) => {
    if (m?.fileHistory?.files) {
      for (const f of m.fileHistory.files) {
        if (!f?.path) continue
        const cur = files.get(f.path) || { path: f.path }
        cur.recorded = true
        cur.phase = phase
        files.set(f.path, cur)
      }
    }
    if (phase === 'after' && m?.turnChanges?.files) {
      for (const f of m.turnChanges.files) {
        if (!f?.path) continue
        const cur = files.get(f.path) || { path: f.path }
        cur.status = f.status || 'unknown'
        cur.stats = f.stats || 'unknown'
        cur.added = Number.isSafeInteger(f.added) ? f.added : null
        cur.removed = Number.isSafeInteger(f.removed) ? f.removed : null
        cur.netZero = !!f.netZero
        files.set(f.path, cur)
      }
    }
  }
  for (const m of session.messages.slice(0, index + 1)) add(m, 'named')
  for (const m of session.messages.slice(index + 1)) add(m, 'after')
  const list = [...files.values()]
  return {
    fileCount: list.length,
    checkpointFiles: list.filter((f) => f.phase === 'named').length,
    restoreCandidates: list.filter((f) => f.phase === 'after').length,
    files: list, scopeNote: SCOPE_NOTE,
  }
}
function publicView(cp) {
  return { ...cp, coverage: { ...cp.coverage, files: cp.coverage.files.map((f) => ({ ...f })) } }
}

export function list(home, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) throw Error('当前没有可用的会话')
  const store = readStore(home)
  const items = Array.isArray(store.sessions[sessionId]) ? store.sessions[sessionId] : []
  return items.map(publicView)
}

export function create(home, session, { messageId, name } = {}) {
  const sid = sessionKey(session)
  const value = cleanName(name)
  if (typeof messageId !== 'string' || !messageId) throw Error('请选择检查点对应的会话轮次')
  const index = findTurnIndex(session, messageId)
  if (index < 0) throw Error('检查点对应的会话轮次不存在（需要未发送中的用户消息）')
  // 语义：检查点命名的是「该轮完成时」的版本；未完成/仍在进行的轮次不能命名（否则会误指向轮次开始前）。
  const messages = session.messages
  const completed = index < messages.length - 1 && messages.slice(index + 1).some((m) => m && m.role !== 'user')
  if (!completed) throw Error('该轮尚未完成，完成后才能保存检查点')
  const store = readStore(home)
  const items = Array.isArray(store.sessions[sid]) ? store.sessions[sid] : []
  if (items.length >= MAX_PER_SESSION) throw Error('每个会话最多保存 ' + MAX_PER_SESSION + ' 个检查点，请先删除不用的检查点')
  const first = session.messages[index]
  const now = Date.now()
  const cp = {
    id: 'cp-' + randomUUID(),
    name: value,
    sessionId: sid,
    environmentId: envOf(session),
    cwd: session.cwd || '',
    messageId,
    messageIndex: index,
    turnKey: first.turnId || messageId,
    createdAt: now,
    updatedAt: now,
    coverage: coverageOf(session, index),
  }
  store.sessions[sid] = [...items, cp]
  writeStore(home, store)
  return publicView(cp)
}

export function rename(home, sessionId, id, name) {
  if (typeof sessionId !== 'string' || !sessionId) throw Error('当前没有可用的会话')
  const value = cleanName(name)
  const store = readStore(home)
  const items = Array.isArray(store.sessions[sessionId]) ? store.sessions[sessionId] : []
  const cp = items.find((x) => x.id === id)
  if (!cp) throw Error('检查点不存在')
  cp.name = value
  cp.updatedAt = Date.now()
  writeStore(home, store)
  return publicView(cp)
}

export function remove(home, sessionId, id) {
  if (typeof sessionId !== 'string' || !sessionId) throw Error('当前没有可用的会话')
  const store = readStore(home)
  const items = Array.isArray(store.sessions[sessionId]) ? store.sessions[sessionId] : []
  const next = items.filter((x) => x.id !== id)
  if (next.length === items.length) throw Error('检查点不存在')
  if (next.length) store.sessions[sessionId] = next
  else delete store.sessions[sessionId]
  writeStore(home, store)
  return { id, removed: true }
}

function ownedCheckpoint(home, session, id) {
  const sid = sessionKey(session)
  if (typeof id !== 'string' || !id) throw Error('检查点不存在')
  const store = readStore(home)
  const cp = (Array.isArray(store.sessions[sid]) ? store.sessions[sid] : []).find((x) => x.id === id)
  if (!cp) throw Error('检查点不存在或不属于当前会话')
  if (cp.sessionId !== sid) throw Error('检查点不属于当前会话')
  if (cp.environmentId !== envOf(session)) throw Error('检查点属于其他运行环境，不能在当前环境恢复')
  if (cp.cwd !== (session.cwd || '')) throw Error('检查点属于其他工作目录，不能在当前会话恢复')
  const index = findTurnIndex(session, cp.messageId)
  if (index < 0) throw Error('检查点对应的会话轮次已不存在（可能已回退或分叉）')
  return { cp, index }
}

// 预览：只读。目标状态 = 命名轮完成时（= 命名轮之后各轮开始前），复用 prepareRewind(index = 命名轮 + 1)。
// 额外检查：命名轮及之前记录到的文件若在命名后被外部修改，无法回到命名时版本 → 列为冲突并阻止覆盖。
async function plan(home, session, cp, index, provider) {
  const target = index + 1
  let prepared
  try { prepared = await prepareRewind(home, session, target, provider) } catch (error) {
    return { error: error.message || '无法生成恢复预览' }
  }
  const items = prepared.items || []
  const files = (prepared.preview.files || []).map((f) => ({ path: f.path, action: f.action, conflict: !!f.conflict }))
  // 命名轮及之前最后记录状态（仅检查，不重写）：与当前磁盘不同即外部修改，阻止「回到命名时版本」。
  const lastNamed = new Map()
  for (const m of session.messages.slice(0, index + 1)) {
    for (const f of m?.fileHistory?.files || []) if (f?.path) lastNamed.set(f.path, f.after || null)
  }
  const itemPaths = new Set(items.map((it) => it.path))
  for (const [p, after] of lastNamed) {
    if (itemPaths.has(p)) continue
    let current = null
    try { current = await inspectRecordedPath(home, provider, session.cwd, p) } catch (error) {
      files.push({ path: p, action: 'blocked', conflict: true })
      continue
    }
    if (!sameFileState(current, after)) files.push({ path: p, action: 'blocked', conflict: true })
  }
  const conflicts = files.filter((f) => f.conflict).map((f) => f.path)
  const actionable = files.filter((f) => !f.conflict && f.action !== 'blocked')
  const canRestore = actionable.length > 0 && conflicts.length === 0
  const reason = conflicts.length
    ? '磁盘文件已被外部修改，已阻止覆盖：' + conflicts.join('、') + '（请先处理外部修改后重新预览）'
    : !actionable.length
      ? '命名轮次之后没有记录到文件变更，无需恢复（不会倒退命名轮次本身）。'
      : ''
  return { prepared, files, conflicts, actionable, canRestore, reason }
}

export async function preview(home, session, id, provider) {
  const { cp, index } = ownedCheckpoint(home, session, id)
  const planResult = await plan(home, session, cp, index, provider)
  if (planResult.error) {
    return { ok: false, checkpoint: publicView(cp), token: '', files: [], conflicts: [], canRestore: false, reason: planResult.error }
  }
  return { ok: true, checkpoint: publicView(cp), token: planResult.prepared.preview.token, files: planResult.files, conflicts: planResult.conflicts, canRestore: planResult.canRestore, reason: planResult.reason }
}

// 恢复：复用既有 restoreFiles 事务路径；任一冲突一律阻止（不读取/不接受 overwrite）；只恢复文件，不改对话。
export async function restore(home, session, id, request = {}, provider, commitConversation) {
  const { cp, index } = ownedCheckpoint(home, session, id)
  if (typeof request?.token !== 'string' || !request.token) throw Error('缺少恢复预览令牌，请先预览再确认恢复。')
  const planResult = await plan(home, session, cp, index, provider)
  if (planResult.error) throw Error(planResult.error)
  if (planResult.conflicts.length) throw Error('磁盘文件已被外部修改，已阻止覆盖：' + planResult.conflicts.join('、') + '（请先处理外部修改后重新预览）')
  if (!planResult.actionable.length) throw Error('命名轮次之后没有记录到文件变更，无需恢复（不会倒退命名轮次本身）。')
  if (request.token !== planResult.prepared.preview.token) throw Error('文件或会话已变化，请重新预览后再确认恢复。')
  await restoreFiles(home, planResult.prepared, { token: planResult.prepared.preview.token, overwrite: false }, commitConversation, provider)
  return { checkpointId: cp.id, restored: planResult.actionable.length, files: planResult.actionable.map((f) => ({ path: f.path, action: f.action })) }
}
