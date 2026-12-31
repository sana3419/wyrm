import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
const split = (raw) => raw.split('\0').filter(Boolean)

function parseStatus(raw, prefix) {
  const records = split(raw)
  const items = []
  for (let i = 0; i < records.length; i++) {
    const xy = records[i].slice(0, 2)
    const name = records[i].slice(3)
    const prior = /[RC]/.test(xy) ? records[++i] : ''
    // Porcelain reports repository-relative paths even when invoked below the root.
    if (!name.startsWith(prefix)) continue
    items.push({
      path: name.slice(prefix.length),
      previous: prior?.startsWith(prefix) ? prior.slice(prefix.length) : undefined,
      status: xy.trim(),
      staged: xy !== '??' && xy[0] !== ' ',
      unstaged: xy !== '??' && xy[1] !== ' ',
    })
  }
  return items
}

function parseNames(raw) {
  const fields = split(raw)
  const items = []
  for (let i = 0; i < fields.length;) {
    const status = fields[i++][0]
    const previous = /[RC]/.test(status) ? fields[i++] : undefined
    items.push({ path: fields[i++], previous, status, staged: false, unstaged: false })
  }
  return items
}

export async function gitChanges(session, request) {
  const cwd = await realpath(session.cwd).catch(() => null)
  if (!cwd) throw Error('工作目录已移走或无法访问，请重新选择目录。')
  const git = async (args) => {
    try {
      const { stdout } = await run('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.quotePath=false', ...args], {
        cwd, timeout: 12000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
      })
      return stdout
    } catch (error) {
      if (error.code === 'ENOENT') throw Error('未找到 Git，请检查本机安装。')
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('变更内容过大，请缩小工作目录或在编辑器中查看。')
      if (error.killed) throw Error('读取 Git 超时，请稍后刷新。')
      if (/not a git repository/.test(error.stderr)) throw Error('当前目录不在 Git 仓库中。')
      if (/dubious ownership/.test(error.stderr)) throw Error('Git 无法确认仓库所有权，请检查目录权限。')
      if (/unknown revision|bad object|bad revision|invalid object|ambiguous argument|needed a single revision/i.test(error.stderr))
        throw Error('找不到该提交，请检查提交哈希和当前仓库。')
      throw Error('无法读取 Git 变更，请检查仓库状态和访问权限。')
    }
  }

  const scope = request.scope || 'uncommitted'
  if (!['uncommitted', 'session', 'commit'].includes(scope)) throw Error('无效的比较范围')
  const prefix = (await git(['rev-parse', '--show-prefix'])).replace(/\n$/, '')
  if (scope === 'commit' && request.recent) {
    const refs = await git(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '')
    if (!refs) return { commits: [] }
    const log = await git(['log', '-24', '-z', '--format=%H%x00%s', '--', '.'])
    const fields = log.split('\0')
    const commits = []
    for (let i = 0; i + 1 < fields.length; i += 2) commits.push({ hash: fields[i], subject: fields[i + 1] })
    return { commits }
  }

  const options = ['--relative', '--no-ext-diff', '--no-textconv', '--no-color', '--find-renames']
  let command, items
  const status = async () => parseStatus(await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']), prefix)
  if (scope === 'uncommitted') {
    items = await status()
  } else {
    if (scope === 'commit') {
      if (!/^[a-f0-9]{7,64}$/i.test(request.commit || '')) throw Error('请输入至少 7 位的提交哈希。')
      const hash = (await git(['rev-parse', '--verify', request.commit + '^{commit}'])).trim()
      command = ['show', '--format=', '--diff-merges=first-parent', hash]
    } else {
      const tree = session.worktree
      if (!tree?.baseCommit || tree.path !== cwd) throw Error('当前目录没有会话起点，请切换到未提交变更。')
      // Compare the initial tree to the working tree, including staged and
      // unstaged edits. Git diff alone cannot see newly created untracked files.
      command = ['diff', tree.baseCommit]
    }
    items = parseNames(await git([...command, ...options, '--name-status', '-z', '--', '.']))
    if (scope === 'session') {
      const paths = new Set(items.map((item) => item.path))
      for (const item of await status()) if (item.status === '??' && !paths.has(item.path)) items.push(item)
    }
  }

  // Only use names obtained from Git. Keep the original response shape for
  // older clients while the inspector loads patches on demand.
  const loadPatch = async (item) => {
    if (item.status === '??') return { ...item, diff: '' }
    const paths = ['--', ...[item.previous, item.path].filter(Boolean)]
    const patch = (args) => git([...args, ...options, '--unified=3', ...paths])
    if (command) return { ...item, diff: await patch(command) }
    const stagedDiff = item.staged ? await patch(['diff', '--cached']) : ''
    const unstagedDiff = item.unstaged ? await patch(['diff']) : ''
    return { ...item, diff: stagedDiff + unstagedDiff, stagedDiff, unstagedDiff }
  }
  if (request.file != null) {
    const item = items.find((entry) => entry.path === request.file)
    if (!item) throw Error('此文件的状态已变化，请刷新列表。')
    return { items: [await loadPatch(item)] }
  }
  const offset = Math.max(0, Math.trunc(Number(request.offset) || 0))
  const page = items.slice(offset, offset + 100)
  if (!request.listOnly) {
    for (const item of page) {
      try { Object.assign(item, await loadPatch(item)) }
      catch (error) { item.error = error.message }
    }
  }
  return { items: page, total: items.length }
}
