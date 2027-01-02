// The edit/write tools call this inside the existing per-file mutation queue, after authorization
// and path resolution. No scan of the project or Git.
// 快照元数据与原件 blob 永远存 Host（home/rewind）；目标文件的读取/写入/恢复经会话所属环境的 Provider。
// 远端连接失败时绝不回退本机同名目录。
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import * as Diff from 'diff'

const recording = new AsyncLocalStorage()
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const same = (a, b) => a?.hash === b?.hash && a?.mode === b?.mode
const maxFile = 16 * 1024 * 1024
const inside = (dir, file, sep = path.sep) => file === dir || file.startsWith(dir + sep)

// ── 轮末净变更统计（E-contract.md）──────────────────────────────────────────
// 行统计/净差异文本上限：只用于统计与展示，不是整文件快照；超过即标 unknown/截断，不捏造行数。
const MAX_STAT_BYTES = 2 * 1024 * 1024
const MAX_DIFF_LINES = 4000
const MAX_DIFF_BYTES = 512 * 1024
const DIFF_CONTEXT = 3
const toPosix = (p) => String(p).split(path.sep).join('/')
// 瞬态（不持久化）：每次 write/edit 的 op 队列（按 message 对象弱引用）与最后写入文本（用于轮末净差异）。
const opQueues = new WeakMap()
const afterContents = new WeakMap()
const opsFor = (message) => { let q = opQueues.get(message); if (!q) opQueues.set(message, q = []); return q }
const afterFor = (message) => { let m = afterContents.get(message); if (!m) afterContents.set(message, m = new Map()); return m }

// 文本状态：text | binary | too-large | unknown。bytes=null 视为空文本（新建文件的前像）。
function textStateOf(bytes) {
  if (bytes == null) return { state: 'text', text: '' }
  if (bytes.length > MAX_STAT_BYTES) return { state: 'too-large' }
  if (bytes.includes(0)) return { state: 'binary' }
  try { return { state: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) } }
  catch { return { state: 'binary' } }
}
function contentStateOf(content) {
  const text = String(content)
  if (text.includes('\0')) return { state: 'binary' }
  if (Buffer.byteLength(text) > MAX_STAT_BYTES) return { state: 'too-large' }
  return { state: 'text', text }
}
function splitDiffLines(value) {
  const raw = String(value).split('\n')
  if (raw.at(-1) === '') raw.pop()
  return raw
}
// 按行比较（CRLF 归一为 LF，与 edit-diff 口径一致）；返回 {added, removed, lines:[[sign,text]], truncated, changed}。
function diffSummaryOf(oldText, newText) {
  const parts = Diff.diffLines(String(oldText).replace(/\r\n/g, '\n'), String(newText).replace(/\r\n/g, '\n'))
  let added = 0, removed = 0
  const seq = []
  for (const part of parts) {
    const sign = part.added ? '+' : part.removed ? '-' : ' '
    if (part.added) added += part.count ?? splitDiffLines(part.value).length
    else if (part.removed) removed += part.count ?? splitDiffLines(part.value).length
    for (const line of splitDiffLines(part.value)) seq.push({ sign, line, changed: !!(part.added || part.removed) })
  }
  const keep = new Array(seq.length).fill(false)
  for (let i = 0; i < seq.length; i++) if (seq[i].changed)
    for (let j = Math.max(0, i - DIFF_CONTEXT); j <= Math.min(seq.length - 1, i + DIFF_CONTEXT); j++) keep[j] = true
  const rows = []
  let gap = false
  for (let i = 0; i < seq.length; i++) {
    if (keep[i]) { if (gap) { rows.push([' ', '...']); gap = false } rows.push([seq[i].sign, seq[i].line]) }
    else if (rows.length) gap = true
  }
  const out = []
  let bytes = 0, truncated = false
  for (const [sign, text] of rows) {
    const size = text.length + 2
    if (out.length >= MAX_DIFF_LINES || bytes + size > MAX_DIFF_BYTES) { truncated = true; break }
    out.push([sign, text]); bytes += size
  }
  return { added, removed, lines: out, truncated, changed: added > 0 || removed > 0 }
}
export function diffSummary(oldText, newText) { return diffSummaryOf(oldText, newText) }

function singleOpOf(beforeInfo, afterInfo, beforeState, afterState, wrote, error) {
  if (error || !wrote) return { status: 'unknown', stats: 'unknown', added: null, removed: null, issue: '写入未完成或失败' }
  if (beforeState?.hash && afterState?.hash && beforeState.hash === afterState.hash)
    return { status: 'net-zero', stats: 'exact', added: 0, removed: 0, lines: [] }
  if (beforeInfo.state !== 'text' || afterInfo.state !== 'text') {
    const stats = beforeInfo.state !== 'text' ? beforeInfo.state : afterInfo.state
    return { status: 'unknown', stats, added: null, removed: null }
  }
  if (beforeInfo.text === afterInfo.text) return { status: 'net-zero', stats: 'exact', added: 0, removed: 0, lines: [] }
  const s = diffSummaryOf(beforeInfo.text, afterInfo.text)
  return { status: 'changed', stats: 'exact', added: s.added, removed: s.removed, lines: s.lines, ...(s.truncated ? { truncated: true } : {}) }
}

// provider 缺省 = 本机（历史行为不变）。
export function withFileHistory(home, message, task, provider) {
  return recording.run({ home, message, provider }, task)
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

// 远端检查：与本机 inspect 同规则，经 Provider 逐段 lstat，绝不触碰 Host 文件系统。
async function inspectRemote(provider, home, root, name) {
  const paths = provider.paths
  const file = paths.resolve(root, name)
  const rel = paths.relative(root, file)
  const parts = rel.split(paths.sep)
  if (!name || !paths.within(root, file) || parts.some((p) => p === '.git' || p === '.wyrm'))
    throw Error('文件不在可恢复的工作区范围内')
  let entry = root
  for (const part of parts) {
    entry = paths.join(entry, part)
    let stat = null
    try { stat = await provider.fs.stat(entry, { lstat: true }) } catch (e) { if (e.code !== 'ENOENT') throw e }
    if (!stat) return { file, state: null }
    if (entry !== file) {
      if (stat.type !== 'dir') throw Error('路径包含链接或非目录')
      continue
    }
    if (stat.type !== 'file' || (stat.nlink != null && stat.nlink !== 1)) throw Error('仅支持独立的普通文件')
    if (stat.size > maxFile) throw Error('文件超过 16 MB')
    const chunks = []
    let offset = 0
    for (;;) {
      const r = await provider.fs.read(file, { offset, length: 256 * 1024 })
      chunks.push(r.data)
      offset += r.data.length
      if (r.eof || r.data.length === 0) break
    }
    const bytes = Buffer.concat(chunks)
    return { file, bytes, state: { hash: hash(bytes), mode: stat.mode & 0o777 } }
  }
  throw Error('无效的文件路径')
}

const inspectWith = (provider, home, root, name) =>
  provider ? inspectRemote(provider, home, root, name) : Promise.resolve(inspect(home, root, name))

const realpathWith = async (provider, cwd) => provider ? provider.fs.realpath(cwd) : fs.realpathSync(cwd)
// 远端会话绝不允许在缺 Provider 时回落本机文件系统。
function assertProviderFor(envId, provider) {
  if ((envId || 'local') !== 'local' && !provider) {
    const e = Error('运行环境未连接，已停止文件操作（不会回落本机）。请重连后重试。')
    e.code = 'ECONNLOST'
    throw e
  }
}

function saveBlob(home, messageId, state, bytes) {
  const dir = directory(home, messageId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const blob = path.join(dir, state.hash)
  if (!fs.existsSync(blob)) fs.writeFileSync(blob, bytes, { mode: 0o600, flag: 'wx' })
}

export async function recordedWrite(file, content) {
  const ctx = recording.getStore()
  if (!ctx) return fs.promises.writeFile(file, content, 'utf8')
  const { home, message, provider } = ctx
  const history = message.fileHistory
  assertProviderFor(history.environmentId, provider)
  let record, beforeState = null, beforeInfo = { state: 'text', text: '' }, beforeError = null
  try {
    const root = await realpathWith(provider, history.cwd)
    const name = (provider ? provider.paths : path).relative(root, file)
    const { state, bytes } = await inspectWith(provider, home, root, name)
    beforeState = state
    beforeInfo = state ? textStateOf(bytes) : { state: 'text', text: '' }
    record = history.files.find((item) => item.path === name)
    if (!record) {
      if (state) saveBlob(home, message.id, state, bytes)
      record = { path: name, before: state, after: state }
      history.files.push(record)
    } else if (!same(record.after, state)) record.intervening = true
  } catch (error) {
    history.issue = '本轮有文件无法记录原件，' + error.message
    beforeError = error
  }
  const text = String(content)
  let wrote = false, writeError = null
  try {
    if (provider) await provider.fs.write(file, text, { mode: 'overwrite' })
    else await fs.promises.writeFile(file, content, 'utf8')
    wrote = true
  } catch (error) {
    writeError = error
    throw error
  } finally {
    if (record) {
      try { record.after = (await inspectWith(provider, home, await realpathWith(provider, history.cwd), record.path)).state }
      catch (error) { history.issue = '未能确认写入后的状态，' + error.message; record.after = null }
    }
    // 记录本次 write/edit 的单次 op（瞬态）：供 http.mjs 生成 write 的 diff 消息并关联 toolCallId；轮末净统计用最后写入文本。
    const afterInfo = contentStateOf(text)
    const afterState = record?.after ?? null
    const pathKey = record ? toPosix(record.path) : null
    const single = beforeError
      ? { status: 'unknown', stats: 'unknown', added: null, removed: null, issue: beforeError.message }
      : singleOpOf(beforeInfo, afterInfo, beforeState, afterState, wrote, writeError)
    opsFor(message).push({ path: pathKey, rawFile: file, single, wrote })
    if (pathKey) afterFor(message).set(pathKey, { text, textState: afterInfo.state, state: afterState })
  }
}

// 取出本轮最近一次 write/edit 的瞬态 op（按工具参数路径匹配；匹配不到则不取，避免错配）。
export function takeRecordedOp(message, rawPathHint, cwd) {
  const queue = opQueues.get(message)
  if (!queue?.length) return null
  let index = -1
  if (rawPathHint) {
    const hint = String(rawPathHint)
    const candidate = path.resolve(cwd || '', hint)
    index = queue.findIndex((op) => op.rawFile === candidate || (op.path && candidate.endsWith(path.sep + op.path.split('/').join(path.sep))))
    if (index < 0) {
      const base = path.basename(hint)
      index = queue.findIndex((op) => op.path && path.posix.basename(op.path) === base)
    }
  }
  if (index < 0) return null
  return queue.splice(index, 1)[0]
}

function readBeforeBlob(home, messageId, state) {
  if (!state) return null
  if (!/^[0-9a-f]{64}$/.test(state.hash)) throw Error('记录已损坏')
  const blob = path.join(directory(home, messageId), state.hash)
  if (!fs.existsSync(blob)) throw Error('原件已丢失')
  const bytes = fs.readFileSync(blob)
  if (hash(bytes) !== state.hash) throw Error('原件校验失败')
  return bytes
}

// 轮末净统计：首前（record.before blob）→ 末后（最后写入文本/状态）计算每文件净增删与净差异，写入用户消息 turnChanges。
// ops 为 http.mjs 记录的 TurnOp 列表（含 toolCallId / diffMessageId）。不存整文件/大快照。
export function finishTurnChanges(home, message, ops = []) {
  const history = message?.fileHistory
  if (!history || !Array.isArray(history.files)) return null
  const afterMap = afterContents.get(message) || new Map()
  const opsClean = (Array.isArray(ops) ? ops : []).map((o) => ({
    toolCallId: String(o.toolCallId || ''),
    path: o.path || '',
    tool: o.tool === 'write' ? 'write' : 'edit',
    status: ['changed', 'net-zero', 'unknown'].includes(o.status) ? o.status : 'unknown',
    added: typeof o.added === 'number' ? o.added : null,
    removed: typeof o.removed === 'number' ? o.removed : null,
    diffMessageId: o.diffMessageId || null,
  }))
  const files = []
  const issues = []
  let anyExact = false, anyNonExact = false
  for (const record of history.files) {
    const pathName = toPosix(record.path)
    const fileOps = opsClean.filter((o) => o.path === pathName)
    const toolCallIds = [...new Set(fileOps.map((o) => o.toolCallId).filter(Boolean))]
    const diffMessageIds = fileOps.map((o) => o.diffMessageId).filter(Boolean)
    let stats = 'exact', status = 'unknown', netZero = false, added = null, removed = null, lines, diffTruncated, issue
    let beforeInfo = { state: 'text', text: '' }
    try {
      const bytes = record.before ? readBeforeBlob(home, message.id, record.before) : null
      beforeInfo = textStateOf(bytes)
    } catch (error) {
      beforeInfo = { state: 'unknown' }
      issue = '原件不可用：' + error.message
    }
    let afterInfo = { state: 'text', text: '' }
    if (record.after) {
      const after = afterMap.get(pathName)
      if (!after || after.state?.hash !== record.after.hash) { afterInfo = { state: 'unknown' }; issue ||= '未能确认写入后的内容' }
      else if (after.textState !== 'text') afterInfo = { state: after.textState }
      else afterInfo = { state: 'text', text: after.text }
    } else if (record.before) {
      afterInfo = { state: 'unknown' }
      issue ||= '未能确认写入后的状态'
    }
    const beforeHash = record.before?.hash || null
    const afterHash = record.after?.hash || null
    if (record.intervening) {
      status = 'unknown'; stats = 'unknown'; issue ||= '两次写入之间检测到外部改动'
    } else if (beforeHash && afterHash && beforeHash === afterHash) {
      status = 'net-zero'; netZero = true; stats = 'exact'; added = 0; removed = 0
    } else {
      if (beforeHash == null && afterHash != null) status = 'added'
      else if (beforeHash != null && afterHash == null) status = 'deleted'
      else if (beforeHash != null && afterHash != null) status = 'modified'
      else status = 'unknown'
      if (beforeInfo.state !== 'text' || afterInfo.state !== 'text') {
        stats = beforeInfo.state !== 'text' ? beforeInfo.state : afterInfo.state
        if (stats === 'binary') issue ||= '二进制文件，无法按行统计'
        else if (stats === 'too-large') issue ||= '文件超过 2 MB，未统计行数'
        if (stats === 'unknown') status = 'unknown'
      } else if (status === 'unknown') {
        stats = 'unknown'
      } else {
        const s = diffSummaryOf(beforeInfo.text, afterInfo.text)
        added = s.added; removed = s.removed
        if (s.lines.length) { lines = s.lines; if (s.truncated) diffTruncated = true }
        else if (s.truncated) diffTruncated = true
      }
    }
    if (stats === 'exact') anyExact = true
    else anyNonExact = true
    if (issue) issues.push(pathName + '：' + issue)
    files.push({
      path: pathName, status, stats,
      added: stats === 'exact' ? added : null,
      removed: stats === 'exact' ? removed : null,
      netZero,
      ops: fileOps.length,
      toolCallIds, diffMessageIds,
      ...(lines ? { diff: lines } : {}),
      ...(diffTruncated ? { diffTruncated: true } : {}),
      ...(issue ? { issue } : {}),
    })
  }
  const totals = { files: 0, added: 0, removed: 0 }
  for (const f of files) {
    if (f.stats !== 'exact' || f.status === 'net-zero') continue
    totals.files++; totals.added += f.added || 0; totals.removed += f.removed || 0
  }
  const turnIssue = history.issue || ''
  if (turnIssue) issues.unshift(turnIssue)
  const hasRecorded = files.length > 0
  const complete = !turnIssue && !anyNonExact
  let status
  if (!hasRecorded && !turnIssue) status = 'none'
  else if (complete) status = 'complete'
  else if (anyExact) status = 'partial'
  else status = 'unknown'
  const turnChanges = {
    version: 1,
    turnId: message.turnId || '',
    status,
    complete,
    totals,
    files,
    ops: opsClean,
    ...(issues.length ? { issue: issues.join('；') } : {}),
  }
  message.turnChanges = turnChanges
  opQueues.delete(message)
  afterContents.delete(message)
  return turnChanges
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
// provider：会话所属环境；缺省本机。跨环境的历史拒绝回退（快照属于原环境）。
// 只读检查某个已记录路径的当前磁盘状态（供检查点检测命名轮次文件的外部变化）；不写任何文件。
export async function inspectRecordedPath(home, provider, cwd, relPath) {
  const root = await realpathWith(provider, cwd)
  const { state } = await inspectWith(provider, home, root, relPath)
  return state || null
}
export function sameFileState(a, b) { return same(a || null, b || null) }

export async function prepareRewind(home, session, index, provider) {
  assertProviderFor(session.environmentId, provider)
  const changes = new Map()
  const turns = session.messages.slice(index).filter((m) => m.fileHistory || (m.role === 'user' && !m.steering))
  const sessionEnv = session.environmentId || 'local'
  for (const m of turns) {
    const history = m.fileHistory
    if (!history) throw Error('这段对话没有完整的文件快照，只能回退对话。')
    if (history.issue) throw Error(history.issue)
    if (history.cwd !== session.cwd) throw Error('这段对话跨越了不同的工作目录，只能回退对话。')
    if ((history.environmentId || 'local') !== sessionEnv) throw Error('这段对话跨越了不同的运行环境，只能回退对话。')
    for (const item of history.files) {
      const first = changes.get(item.path)
      if (!first) changes.set(item.path, { ...item, id: m.id })
      else {
        if (item.intervening || !same(first.after, item.before)) first.intervening = true
        first.after = item.after
      }
    }
  }
  const root = await realpathWith(provider, session.cwd)
  const items = []
  for (const item of changes.values()) {
    try {
      const { state } = await inspectWith(provider, home, root, item.path)
      if (same(state, item.before)) continue
      readOriginal(home, item)
      items.push({ ...item, current: state, conflict: !!item.intervening || !same(state, item.after) })
    } catch (error) { throw Error(item.path + ' 无法回退，' + error.message) }
  }
  const token = hash(JSON.stringify([session.id, root, turns.map((m) => m.id), items]))
  // 记录环境归属，恢复时据此守卫
  const files = items.map((item) => ({
    path: item.path, conflict: item.conflict,
    action: !item.before ? 'delete' : !item.current ? 'restore' : 'replace',
  }))
  return { root, environmentId: session.environmentId || 'local', items, preview: { token, files, reason: files.length ? '' : '这段对话没有需要恢复的文件。' } }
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

async function replaceWith(provider, file, state, bytes) {
  if (!provider) return replace(file, state, bytes)
  if (!state) return provider.fs.remove(file, { recursive: false })
  await provider.fs.write(file, bytes, { mode: 'overwrite', mkdirp: true, atomic: true })
  if (provider.fs.chmod) { try { await provider.fs.chmod(file, state.mode) } catch {} }
}

export async function restoreFiles(home, prepared, request, commitConversation, provider) {
  assertProviderFor(prepared.environmentId, provider)
  const { root, items, preview } = prepared
  if (!items.length || request.token !== preview.token) throw Error('文件或对话已变化，请重新打开回退窗口。')
  if (items.some((item) => item.conflict) && request.overwrite !== true) throw Error('请先确认覆盖后续修改。')
  const completed = []
  try {
    for (const item of items) {
      const original = readOriginal(home, item)
      const current = await inspectWith(provider, home, root, item.path)
      if (!same(current.state, item.current)) throw Error(item.path + ' 已变化，请重新预览。')
      await replaceWith(provider, current.file, item.before, original)
      completed.push({ item, current })
    }
    commitConversation?.()
  } catch (error) {
    const failed = []
    for (const { item, current } of completed.reverse()) {
      try {
        if (!same((await inspectWith(provider, home, root, item.path)).state, item.before)) throw Error()
        await replaceWith(provider, current.file, current.state, current.bytes)
      } catch { failed.push(item.path) }
    }
    if (failed.length) throw Error('部分文件未能复原，请检查 ' + failed.join('、'))
    throw error
  }
}