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
  repoLocks.set(key, prev.then(() => next))
  await prev
  try { return await fn() }
  finally { release(); if (repoLocks.get(key) === next) repoLocks.delete(key) }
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
  return { root, path: dir, branch, baseCommit, base, inherited, environmentId: provider.environmentId, createdAt: Date.now() }
}

// 成果记录：分支相对起点的修改范围（用于成果查看/整合）。
export async function branchOutcome(provider, worktree, git) {
  if (!worktree?.path) return null
  const paths = provider.paths
  const status = await git(provider, worktree.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).catch(() => '')
  const files = status.split('\0').filter(Boolean).map((rec) => rec.slice(3)).filter(Boolean)
  let added = 0, removed = 0
  const numstat = await git(provider, worktree.path, ['diff', worktree.baseCommit, '--numstat']).catch(() => '')
  for (const line of numstat.split('\n').filter(Boolean)) {
    const [a, d] = line.split('\t')
    added += parseInt(a) || 0; removed += parseInt(d) || 0
  }
  const uncommitted = files.length > 0
  return { files, added, removed, uncommitted, baseCommit: worktree.baseCommit, gitBranch: worktree.branch, cwd: worktree.path }
}

// 冲突预检：把分支成果以 patch 形式试应用到目标（--check，不落地）。
export async function checkApplyConflicts(provider, worktree, targetCwd, git) {
  const patch = await git(provider, worktree.path, ['diff', worktree.baseCommit, '--binary'])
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

// 应用成果（需用户审批后调用）：重新校验目标状态后 git apply；失败保留双方成果。
export async function applyOutcome(provider, worktree, targetCwd, git, { overwrite = false } = {}) {
  const pre = await checkApplyConflicts(provider, worktree, targetCwd, git)
  if (!pre.clean && !overwrite) { const e = Error('目标工作区存在冲突，未应用。请查看冲突或确认覆盖。'); e.code = 'CONFLICT'; e.details = pre; throw e }
  const tmp = provider.paths.join(targetCwd, '.wyrm-apply.patch')
  await provider.fs.write(tmp, pre.patch, { mode: 'create' })
  try {
    await git(provider, targetCwd, ['apply', '--binary', '--whitespace=nowarn', ...(overwrite ? ['--3way'] : []), tmp])
  } finally { await provider.fs.remove(tmp, { recursive: false }).catch(() => {}) }
  return { applied: true, files: (await branchOutcome(provider, worktree, git))?.files || [] }
}