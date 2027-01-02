// 统一会话分支服务：UI / Agent / 工作流共用同一套校验与生命周期。
// 区分四个概念：Session Branch(对话上下文) / Sub Agent(临时委派) / Git Branch(版本) / Git Worktree(隔离目录)。
// 派生独立 Worktree 不修改父会话 cwd，也不要求父会话空闲（只保护仓库元数据），解决自身占用矛盾。
import { createHash } from 'node:crypto'

// 仓库级元数据互斥：同一 env+root 的 worktree add/remove 串行，避免检查与修改之间的竞态。
const repoLocks = new Map()
export async function withRepoLock(key, fn) {
  const prev = repoLocks.get(key) || Promise.resolve()
  let release
  const next = new Promise((r) => { release = r })
  // 存入派生链本身，finally 才能按同一引用判断“队尾仍是自己”并删除条目。
  const chained = prev.then(() => next)
  repoLocks.set(key, chained)
  await prev
  try { return await fn() }
  finally { release(); if (repoLocks.get(key) === chained) repoLocks.delete(key) }
}

const DEFAULT_SKIP = ['.git', '.wyrm', 'node_modules', 'dist', 'build', '__pycache__', '.cache', 'target', 'vendor']

// 权限不升级：子分支/子Agent 的有效权限不得宽于父。full>plan>ask>read 序。
const RANK = { read: 0, ask: 1, plan: 2, full: 3 }
export function clampPermission(parentMode, requested) {
  const p = RANK[parentMode] ?? 1
  const r = RANK[requested] ?? p
  return Object.keys(RANK).find((k) => RANK[k] === Math.min(p, r)) || parentMode
}

// 派生独立 Worktree（不改动源工作区）。opts: {branch, base:'HEAD'|ref, includeUncommitted, includeUntracked:[...]|bool}
export async function deriveWorktree(provider, root, opts, git) {
  const paths = provider.paths
  const id = (opts.id || createHash('sha1').update(String(Date.now()) + Math.random()).digest('hex')).replace(/[^a-z0-9]/gi, '').slice(0, 12)
  const branch = opts.branch || (opts.prefix || 'wyrm') + '/' + id
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,80}$/.test(branch)) throw Error('分支名无效')
  const worktreeRoot = opts.worktreeRoot || '.wyrm/worktrees'
  if (paths.isAbsolute(worktreeRoot) || worktreeRoot.split(/[\\/]/).includes('..')) throw Error('Worktree 必须是仓库内的相对目录')
  const dir = paths.join(root, worktreeRoot, id)
  if (await provider.fs.stat(dir).then(() => true, () => false)) throw Error('独立工作目录已存在')
  const base = opts.base && opts.base !== 'HEAD' ? opts.base : 'HEAD'
  const baseCommit = (await git(provider, root, ['rev-parse', base])).trim()

  // 捕获源未提交变更（不修改源）：tracked patch + 可选 untracked 清单。
  let patch = null, untracked = []
  if (opts.includeUncommitted) {
    patch = await git(provider, root, ['diff', 'HEAD', '--binary'])
    const raw = await git(provider, root, ['ls-files', '--others', '--exclude-standard', '-z'])
    let list = raw.split('\0').filter(Boolean)
    if (Array.isArray(opts.includeUntracked)) list = list.filter((f) => opts.includeUntracked.includes(f))
    else if (opts.includeUntracked !== true) list = []
    untracked = list.filter((f) => !DEFAULT_SKIP.some((s) => f === s || f.startsWith(s + '/')))
  }

  await provider.fs.mkdir(paths.dirname(dir), { recursive: true })
  await git(provider, root, ['worktree', 'add', '-b', branch, dir, baseCommit])

  const inherited = { patch: false, untracked: [], error: null }
  try {
    if (patch && patch.trim()) {
      const patchFile = paths.join(dir, '.wyrm-inherit.patch')
      await provider.fs.write(patchFile, patch, { mode: 'create' })
      try {
        await git(provider, dir, ['apply', '--binary', '--whitespace=nowarn', patchFile])
        inherited.patch = true
      } finally { await provider.fs.remove(patchFile, { recursive: false }).catch(() => {}) }
    }
    for (const rel of untracked) {
      const src = paths.join(root, rel), dst = paths.join(dir, rel)
      const st = await provider.fs.stat(src).catch(() => null)
      if (!st || st.type !== 'file') continue
      const chunks = []
      let off = 0
      while (off < st.size) {
        const r = await provider.fs.read(src, { offset: off, length: Math.min(256 * 1024, st.size - off) })
        if (!r.data.length) break
        chunks.push(r.data); off += r.data.length
        if (r.eof) break
      }
      await provider.fs.write(dst, Buffer.concat(chunks), { mode: 'overwrite', mkdirp: true })
      inherited.untracked.push(rel)
    }
  } catch (e) {
    inherited.error = String(e.message || e).slice(0, 300)
  }
  // 记录继承后的初始状态 B（临时 index 快照，不提交、不改动源/暂存区）。
  const baseTree = await snapshotTree(provider, dir).catch(() => null)
  return { root, path: dir, branch, baseCommit, baseTree, base, inherited, environmentId: provider.environmentId, createdAt: Date.now() }
}

// 用独立临时 GIT_INDEX_FILE 快照当前工作区（含未跟踪）为 tree，不触碰真实 index/HEAD。
export async function snapshotTree(provider, cwd) {
  const idx = provider.paths.join(provider.info.tmpdir || '/tmp', 'wyrm-idx-' + Math.random().toString(36).slice(2))
  const run = (args) => new Promise((resolve) => {
    let out = ''
    provider.exec.run({ argv: { file: 'git', args }, cwd, env: { GIT_INDEX_FILE: idx, GIT_WORK_TREE: cwd }, timeoutMs: 30000, onOutput: (st, t) => { if (st === 'stdout') out += t } })
      .then((r) => resolve({ code: r.code, out: out.trim() })).catch(() => resolve({ code: -1, out: '' }))
  })
  try {
    const a = await run(['add', '-A'])
    if (a.code !== 0) return null
    const w = await run(['write-tree'])
    return w.code === 0 ? w.out : null
  } finally { await provider.fs.remove(idx, { recursive: false }).catch(() => {}) }
}

const isTree = (x) => /^[0-9a-f]{40}$/.test(String(x || ''))
function parseDiffStats(ns, names) {
  let added = 0, removed = 0
  for (const line of ns.split('\n').filter(Boolean)) { const [a, d] = line.split('\t'); added += parseInt(a) || 0; removed += parseInt(d) || 0 }
  const parts = names.split('\0').filter(Boolean)
  const files = []
  for (let i = 0; i < parts.length; i++) {
    const st = parts[i][0]
    if (st === 'R' || st === 'C') { files.push(parts[i + 2]); i += 2 }
    else { files.push(parts[i + 1]); i += 1 }
  }
  const deleted = []
  const pp = names.split('\0').filter(Boolean)
  for (let i = 0; i < pp.length; i++) { const st = pp[i][0]; if (st === 'D') deleted.push(pp[i + 1]); if (st === 'R' || st === 'C') i += 2; else i += 1 }
  return { files: files.filter(Boolean), added, removed, deleted: deleted.filter(Boolean) }
}
// 成果 patch = C(当前快照) − B(初始基线)，含未跟踪/删除/重命名/二进制。
async function outcomePatch(provider, worktree, git) {
  const exists = await provider.fs.stat(worktree.path).then(() => true, () => false)
  if (!exists) { const e = Error('分支工作目录不存在或已移走，无法计算成果。'); e.code = 'WORKTREE_MISSING'; throw e }
  if (isTree(worktree.baseTree)) {
    const cur = await snapshotTree(provider, worktree.path)
    if (!cur) { const e = Error('Git 快照失败，无法确认成果（不视为无修改）。'); e.code = 'SNAPSHOT_FAILED'; throw e }
    if (cur === worktree.baseTree) return { patch: '', files: [], added: 0, removed: 0, deleted: [] }
    const patch = await git(provider, worktree.path, ['diff', worktree.baseTree, cur, '--binary'])
    const ns = await git(provider, worktree.path, ['diff', worktree.baseTree, cur, '--numstat'])
    const names = await git(provider, worktree.path, ['diff', worktree.baseTree, cur, '--name-status', '-z'])
    return { patch, ...parseDiffStats(ns, names) }
  }
  // 旧 worktree 无基线：回退 baseCommit（不含未跟踪，标注限制）。
  const patch = await git(provider, worktree.path, ['diff', worktree.baseCommit, '--binary'])
  const ns = await git(provider, worktree.path, ['diff', worktree.baseCommit, '--numstat'])
  const status = await git(provider, worktree.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).catch(() => '')
  const files = status.split('\0').filter(Boolean).map((r) => r.slice(3)).filter(Boolean)
  let added = 0, removed = 0
  for (const line of ns.split('\n').filter(Boolean)) { const [a, d] = line.split('\t'); added += parseInt(a) || 0; removed += parseInt(d) || 0 }
  return { patch, files, added, removed, deleted: [] }
}

export async function branchOutcome(provider, worktree, git) {
  if (!worktree?.path) return null
  const { files, added, removed } = await outcomePatch(provider, worktree, git)
  return { files, added, removed, uncommitted: files.length > 0, baseCommit: worktree.baseCommit, baseTree: worktree.baseTree || null, gitBranch: worktree.branch, cwd: worktree.path }
}

export async function checkApplyConflicts(provider, worktree, targetCwd, git) {
  const { patch } = await outcomePatch(provider, worktree, git)
  if (!patch.trim()) return { clean: true, patch: '', conflicts: [] }
  const tmp = provider.paths.join(targetCwd, '.wyrm-conflict-check.patch')
  await provider.fs.write(tmp, patch, { mode: 'create' })
  try {
    await git(provider, targetCwd, ['apply', '--check', '--binary', tmp])
    return { clean: true, patch, conflicts: [] }
  } catch (e) {
    return { clean: false, patch, conflicts: [], error: String(e.stderr || e.message).slice(0, 400) }
  } finally { await provider.fs.remove(tmp, { recursive: false }).catch(() => {}) }
}

export async function applyOutcome(provider, worktree, targetCwd, git, { overwrite = false } = {}) {
  const outcome = await outcomePatch(provider, worktree, git)
  if (!outcome.patch.trim()) return { applied: true, files: [], empty: true }
  const pre = await checkApplyConflicts(provider, worktree, targetCwd, git)
  if (!pre.clean && !overwrite) { const e = Error('目标工作区存在冲突，未应用。请查看冲突或确认覆盖。'); e.code = 'CONFLICT'; e.details = pre; throw e }
  const tmp = provider.paths.join(targetCwd, '.wyrm-apply.patch')
  await provider.fs.write(tmp, outcome.patch, { mode: 'create' })
  try {
    await git(provider, targetCwd, ['apply', '--binary', '--whitespace=nowarn', ...(overwrite ? ['--3way'] : []), tmp])
  } finally { await provider.fs.remove(tmp, { recursive: false }).catch(() => {}) }
  const deletedSet = new Set(outcome.deleted || [])
  const verified = []
  for (const f of outcome.files) {
    const st = await provider.fs.stat(provider.paths.join(targetCwd, f)).catch(() => null)
    if (deletedSet.has(f) ? !st : st) verified.push(f)
  }
  return { applied: true, files: verified, expected: outcome.files }
}
