import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createProjectMemory,
  updateProjectMemory,
  setProjectMemoryEnabled,
  deleteProjectMemory,
  listProjectMemories,
  resolveProjectMemories,
  MAX_MEMORY_ITEMS,
  MAX_MEMORY_TITLE_CHARS,
  MAX_MEMORY_CONTENT_CHARS,
} from '../packages/coding-agent/src/core/workbench/project-memory.mjs'

let pass = 0
const ok = (name, condition, detail = '') => {
  assert.ok(condition, name + (detail ? ': ' + JSON.stringify(detail) : ''))
  pass++
  console.log('  ✓', name)
}
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-memory-'))
const home = path.join(base, 'home')
const projectA = path.join(base, 'project-a')
const projectB = path.join(base, 'project-b')
const worktree = path.join(base, 'worktree-a')
for (const dir of [projectA, projectB, worktree]) fs.mkdirSync(dir, { recursive: true })
const markerA = path.join(projectA, 'README.md')
fs.writeFileSync(markerA, 'project A content\n')

try {
  ok('empty home lists nothing', listProjectMemories(home, { root: projectA }).items.length === 0)
  const created = createProjectMemory(home, { root: projectA, title: ' API 约定 ', content: '  先读接口文档再改代码  ' })
  ok('create trims title/content and defaults disabled',
    created.title === 'API 约定' && created.content === '先读接口文档再改代码' && created.chars === 10 && created.enabled === false && created.id)
  ok('list returns disabled memory for UI editing', listProjectMemories(home, { root: projectA }).items.some((x) => x.id === created.id && x.enabled === false))
  let resolved = resolveProjectMemories({ home, root: projectA, enabled: true })
  ok('disabled memory is not injected', resolved.agentsFiles.length === 0 && resolved.files.length === 0 && resolved.budget.used === 0)
  resolved = resolveProjectMemories({ home, root: projectA, enabled: false })
  ok('unauthorized resolve returns no content even if memory enabled later', resolved.items.length === 0 && resolved.agentsFiles.length === 0 && resolved.diagnostics.length === 0)

  const enabled = setProjectMemoryEnabled(home, { root: projectA, id: created.id, enabled: true })
  ok('explicit enable keeps id/createdAt and updates updatedAt', enabled.id === created.id && enabled.createdAt === created.createdAt && enabled.enabled === true && enabled.updatedAt >= created.updatedAt)
  resolved = resolveProjectMemories({ home, root: projectA, enabled: true })
  ok('explicitly enabled memory enters context with source',
    resolved.agentsFiles.length === 1 && resolved.agentsFiles[0].path === 'memory:' + created.id && resolved.agentsFiles[0].content === '先读接口文档再改代码' &&
    resolved.files[0].kind === 'memory' && resolved.files[0].status === 'loaded' && resolved.files[0].title === 'API 约定' &&
    resolved.budget.used === Array.from('先读接口文档再改代码').length && resolved.budget.max === 16384)
  ok('resolve items expose selected metadata without duplicating content', resolved.items.length === 1 && resolved.items[0].id === created.id && resolved.items[0].title === 'API 约定' && resolved.items[0].enabled === true && resolved.items[0].status === 'loaded' && !('content' in resolved.items[0]))
  ok('unauthorized still returns nothing after enabling', resolveProjectMemories({ home, root: projectA, enabled: false }).agentsFiles.length === 0)

  const updated = updateProjectMemory(home, { root: projectA, id: created.id, title: '新标题', content: '新内容' })
  ok('update modifies title/content', updated.title === '新标题' && updated.content === '新内容' && updated.enabled === true && updated.createdAt === created.createdAt)
  const toggled = setProjectMemoryEnabled(home, { root: projectA, id: created.id, enabled: false })
  ok('disable stops injection', toggled.enabled === false && resolveProjectMemories({ home, root: projectA, enabled: true }).agentsFiles.length === 0)
  setProjectMemoryEnabled(home, { root: projectA, id: created.id, enabled: true })

  // Isolation by environment and real project root (worktrees are separate roots).
  const otherProject = createProjectMemory(home, { root: projectB, title: 'B', content: 'PROJECT_B_SECRET', enabled: true })
  const otherEnv = createProjectMemory(home, { root: projectA, environmentId: 'remote-1', title: 'env', content: 'ENV_SECRET', enabled: true })
  const otherWorktree = createProjectMemory(home, { root: worktree, title: 'wt', content: 'WORKTREE_SECRET', enabled: true })
  resolved = resolveProjectMemories({ home, root: projectA, enabled: true })
  ok('root/environment/worktree memories do not leak',
    resolved.agentsFiles.length === 1 && resolved.agentsFiles[0].content === '新内容' &&
    !JSON.stringify(resolved).includes('PROJECT_B_SECRET') && !JSON.stringify(resolved).includes('ENV_SECRET') && !JSON.stringify(resolved).includes('WORKTREE_SECRET'))
  ok('list is isolated by key', listProjectMemories(home, { root: projectB }).items.length === 1 && listProjectMemories(home, { root: projectB }).items[0].id === otherProject.id)
  assert.throws(() => deleteProjectMemory(home, { root: projectB, id: created.id }), /不存在/)
  assert.throws(() => updateProjectMemory(home, { root: projectB, id: created.id, title: 'hijack' }), /不存在/)
  ok('cross-project update/delete rejected and original intact', listProjectMemories(home, { root: projectA }).items.find((x) => x.id === created.id).title === '新标题')

  // Validation and caps.
  assert.throws(() => createProjectMemory(home, { root: projectA, title: '   ', content: 'x' }), /标题/)
  assert.throws(() => createProjectMemory(home, { root: projectA, title: 'a'.repeat(MAX_MEMORY_TITLE_CHARS + 1), content: 'x' }), /标题/)
  assert.throws(() => createProjectMemory(home, { root: projectA, title: 'a\nb', content: 'x' }), /控制字符/)
  assert.throws(() => createProjectMemory(home, { root: projectA, title: 'x', content: '   ' }), /内容/)
  assert.throws(() => createProjectMemory(home, { root: projectA, title: 'x', content: 'a'.repeat(MAX_MEMORY_CONTENT_CHARS + 1) }), /内容/)
  assert.throws(() => createProjectMemory(home, { root: projectA, title: 'x', content: 'a\u0000b' }), /空字符/)
  assert.throws(() => createProjectMemory(home, { root: projectA, title: 'x', content: 'y', enabled: 'true' }), /布尔/)
  assert.throws(() => updateProjectMemory(home, { root: projectA, id: created.id }), /没有可更新/)
  assert.throws(() => updateProjectMemory(home, { root: projectA, id: 'missing', title: 'x' }), /不存在/)
  ok('invalid input rejected without changing stored item', listProjectMemories(home, { root: projectA }).items.find((x) => x.id === created.id).content === '新内容')
  ok('unicode title/content char counts use code points', createProjectMemory(home, { root: projectB, title: '😀'.repeat(MAX_MEMORY_TITLE_CHARS), content: '😀'.repeat(4), enabled: true }).title.length > 0)

  // Budget truncation/skip and deterministic order.
  const orderRoot = path.join(base, 'order')
  fs.mkdirSync(orderRoot)
  const first = createProjectMemory(home, { root: orderRoot, title: '一', content: '😀'.repeat(6), enabled: true })
  const second = createProjectMemory(home, { root: orderRoot, title: '二', content: 'SECOND', enabled: true })
  resolved = resolveProjectMemories({ home, root: orderRoot, enabled: true, maxChars: 8 })
  ok('budget truncates at Unicode boundary and skips overflow with diagnostics',
    resolved.budget.max === 8 && resolved.budget.used === 8 && resolved.agentsFiles.length === 2 &&
    Array.from(resolved.agentsFiles[0].content).length === 6 && resolved.agentsFiles[1].content === 'SE' &&
    resolved.files[0].status === 'loaded' && resolved.files[1].status === 'truncated' &&
    resolved.diagnostics.some((d) => d.path === 'memory:' + second.id && d.message.includes('超出规则预算')))
  resolved = resolveProjectMemories({ home, root: orderRoot, enabled: true, maxChars: 0 })
  ok('zero remaining budget skips all without injecting', resolved.budget.used === 0 && resolved.agentsFiles.length === 0 && resolved.files.every((f) => f.status === 'skipped') && resolved.diagnostics.every((d) => d.message.includes('超出规则预算')))
  resolved = resolveProjectMemories({ home, root: orderRoot, enabled: true, maxChars: 6 })
  ok('exact budget loads first and skips next', resolved.budget.used === 6 && resolved.agentsFiles.length === 1 && resolved.agentsFiles[0].path === 'memory:' + first.id && resolved.files[1].status === 'skipped')
  const order1 = resolveProjectMemories({ home, root: orderRoot, enabled: true, maxChars: 100 }).agentsFiles.map((x) => x.path)
  const order2 = resolveProjectMemories({ home, root: orderRoot, enabled: true, maxChars: 100 }).agentsFiles.map((x) => x.path)
  ok('resolve order is stable', JSON.stringify(order1) === JSON.stringify(order2) && order1.length === 2)

  // No project repository writes.
  ok('project directory untouched by memory storage', fs.readFileSync(markerA, 'utf8') === 'project A content\n' && !fs.existsSync(path.join(projectA, 'project-memory.json')) && !fs.existsSync(path.join(projectA, '.wyrm')))
  const file = path.join(home, 'project-memory.json')
  ok('store lives only in WYRM_HOME with private mode and no temp leftovers',
    fs.existsSync(file) && (fs.statSync(file).mode & 0o777) === 0o600 && fs.readdirSync(home).every((n) => !n.includes('.tmp-')))
  ok('store contains no project repository path writes', JSON.parse(fs.readFileSync(file, 'utf8')).version === 1)

  // Corrupt store is diagnosed, never overwritten.
  const corruptRoot = path.join(base, 'corrupt')
  fs.mkdirSync(corruptRoot)
  const corruptHome = path.join(base, 'corrupt-home')
  fs.mkdirSync(corruptHome)
  const corruptFile = path.join(corruptHome, 'project-memory.json')
  fs.writeFileSync(corruptFile, '{not json SECRET_STORE')
  let listed = listProjectMemories(corruptHome, { root: corruptRoot })
  ok('corrupt store list returns diagnostic and no items', listed.items.length === 0 && listed.diagnostics.some((d) => d.message.includes('损坏')) && !JSON.stringify(listed).includes('SECRET_STORE'))
  assert.throws(() => createProjectMemory(corruptHome, { root: corruptRoot, title: 'x', content: 'y' }), /未覆盖/)
  ok('corrupt store left byte-identical', fs.readFileSync(corruptFile, 'utf8') === '{not json SECRET_STORE')
  const disabledCorrupt = resolveProjectMemories({ home: corruptHome, root: corruptRoot, enabled: false })
  ok('unauthorized resolve does not read corrupt store', disabledCorrupt.items.length === 0 && disabledCorrupt.diagnostics.length === 0 && disabledCorrupt.agentsFiles.length === 0)
  const enabledCorrupt = resolveProjectMemories({ home: corruptHome, root: corruptRoot, enabled: true })
  ok('authorized corrupt store returns diagnostic only', enabledCorrupt.agentsFiles.length === 0 && enabledCorrupt.diagnostics.some((d) => d.message.includes('损坏')))

  // Storage symlink outside WYRM_HOME is rejected.
  const outside = path.join(base, 'outside.json')
  fs.writeFileSync(outside, JSON.stringify({ version: 1, projects: {} }))
  const linkHome = path.join(base, 'link-home')
  fs.mkdirSync(linkHome)
  fs.symlinkSync(outside, path.join(linkHome, 'project-memory.json'))
  assert.throws(() => createProjectMemory(linkHome, { root: projectA, title: 'x', content: 'y' }), /普通文件|越界/)
  ok('storage symlink outside is not read or written', fs.readFileSync(outside, 'utf8') === JSON.stringify({ version: 1, projects: {} }))
  ok('resolve via symlink storage returns diagnostic', resolveProjectMemories({ home: linkHome, root: projectA, enabled: true }).diagnostics.length > 0)

  // Invalid root and cap.
  ok('invalid root is not read and returns diagnostic', resolveProjectMemories({ home, root: path.join(base, 'missing'), enabled: true }).diagnostics.some((d) => d.message.includes('项目根不可用')))
  const capRoot = path.join(base, 'cap')
  fs.mkdirSync(capRoot)
  for (let i = 0; i < MAX_MEMORY_ITEMS; i++) createProjectMemory(home, { root: capRoot, title: 'm' + i, content: 'x' })
  assert.throws(() => createProjectMemory(home, { root: capRoot, title: 'overflow', content: 'x' }), /最多保存/)
  ok('per-project item cap enforced', listProjectMemories(home, { root: capRoot }).items.length === MAX_MEMORY_ITEMS)
  const deleted = deleteProjectMemory(home, { root: capRoot, id: listProjectMemories(home, { root: capRoot }).items[0].id })
  ok('delete removes exactly one item', deleted.deleted === true && listProjectMemories(home, { root: capRoot }).items.length === MAX_MEMORY_ITEMS - 1)

  // Cross-root symlink: a project root symlink resolves to its real root and shares that real project's memory (not another root).
  const alias = path.join(base, 'alias-a')
  fs.symlinkSync(projectA, alias)
  ok('root alias canonicalizes to same real project key', resolveProjectMemories({ home, root: alias, enabled: true }).agentsFiles.length === 1)

  console.log(`\nproject-memory: ${pass} checks passed`)
} finally {
  fs.rmSync(base, { recursive: true, force: true })
}
