import fs from 'node:fs'
import path from 'node:path'
import { uid } from '@wyrm/agent-core/runtime'
import { createReadTool, createWriteTool, createEditTool, createBashTool, extract } from './engine.mjs'
import { diffSummary } from '../tools/file-history.mjs'
export const blank = (cwd, title = '新会话') => ({
  id: uid(),
  title,
  cwd,
  updated: Date.now(),
  activityAt: Date.now(),
  createdAt: Date.now(),
  deletedAt: null,
  sectionId: null,
  pinOrder: null,
  sortOrder: 0,
  manualTitle: false,
  pinnedAt: null,
  archivedAt: null,
  resultRevision: 0,
  readRevision: 0,
  preferences: {},
  model: '',
  messages: [],
  plan: [],
  planRevision: 0,
  children: [],
  runs: [],
})
export async function example(home) {
  const cwd = fs.mkdtempSync(path.join(home, 'orbit-web-'))
  const s = blank(cwd, '优化登录表单校验')
  s.example = true
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ type: 'module' }))
  const file = 'src/utils/validate.js'
  const write = createWriteTool(cwd),
    read = createReadTool(cwd),
    edit = createEditTool(cwd),
    bash = createBashTool(cwd)
  const oldText = "  return email.includes('@')"
  const newText = String.raw`  const value = email.trim()
  if (!value) return false
  const pattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  return pattern.test(value)`
  const before = 'export function isValidEmail(email) {\n' + oldText + '\n}\n'
  const suite = `let count=0
import assert from 'node:assert/strict'
import {isValidEmail} from './src/utils/validate.js'
for (const [email,valid] of [['me@demo.cn',true],[' user@example.org ',true],['',false],['a@b',false],['a b@c.com',false],['@example.com',false],['a@@b.com',false],['test',false]]) {
  assert.equal(isValidEmail(email),valid); count++
}
console.log('pass',count)`
  fs.mkdirSync(path.join(cwd, 'src/utils'), { recursive: true })
  fs.writeFileSync(path.join(cwd, file), before)
  const tools = []
  async function call(tool, args) {
    const id = uid()
    const r = await tool.execute(id, args)
    tools.push({ id, name: tool.name, args, output: extract(r), done: true })
    return { r, id }
  }
  await call(read, { path: file })
  const editCall = await call(edit, { path: file, edits: [{ oldText, newText }] })
  const testFile = 'validate.test.mjs'
  const writeCall = await call(write, { path: testFile, content: suite })
  const test = (await call(bash, { command: 'node validate.test.mjs', timeout: 10 })).r
  const success = !test.isError && test.structuredContent?.exit_code === 0
  // 示例的轮末净统计与真实路径同一契约（E-contract.md）：首前→末后净差异；write 也带单次 diff 消息。
  const after = fs.readFileSync(path.join(cwd, file), 'utf8')
  const editStats = diffSummary(before, after)
  const testStats = diffSummary('', suite)
  const editResultDiff = editCall.r.details?.diff
  const editLines = editResultDiff
    ? editResultDiff.split('\n').map((l) => [l[0], l.slice(1).replace(/^\s*\d+ /, '')])
    : editStats.lines
  const turnId = uid()
  const now = Date.now()
  const diffEditId = uid()
  const diffTestId = uid()
  s.messages = [
    {
      id: uid(), time: now - 6000, role: 'user', turnId,
      text: '帮我优化登录表单的邮箱校验逻辑，并补充单元测试。',
      turnChanges: {
        version: 1, turnId, status: 'complete', complete: true,
        totals: { files: 2, added: editStats.added + testStats.added, removed: editStats.removed },
        files: [
          {
            path: file, status: 'modified', stats: 'exact', added: editStats.added, removed: editStats.removed, netZero: false, ops: 1,
            toolCallIds: [editCall.id], diffMessageIds: [diffEditId], ...(editStats.lines.length ? { diff: editStats.lines } : {}),
          },
          {
            path: testFile, status: 'added', stats: 'exact', added: testStats.added, removed: 0, netZero: false, ops: 1,
            toolCallIds: [writeCall.id], diffMessageIds: [diffTestId], ...(testStats.lines.length ? { diff: testStats.lines } : {}),
          },
        ],
        ops: [
          { toolCallId: editCall.id, path: file, tool: 'edit', status: 'changed', added: editStats.added, removed: editStats.removed, diffMessageId: diffEditId },
          { toolCallId: writeCall.id, path: testFile, tool: 'write', status: 'changed', added: testStats.added, removed: 0, diffMessageId: diffTestId },
        ],
      },
    },
    { id: uid(), time: now - 5000, role: 'assistant', turnId, text: '我会先检查现有校验逻辑，再补充边界条件和对应的测试用例。', tools },
    { id: diffEditId, time: now - 4000, role: 'diff', file, path: file, toolCallId: editCall.id, lines: editLines, turnId },
    { id: diffTestId, time: now - 3500, role: 'diff', file: testFile, path: testFile, toolCallId: writeCall.id, lines: testStats.lines, turnId },
    {
      id: uid(), time: now - 3000, role: 'assistant', turnId,
      text: '已更新邮箱校验逻辑，支持自动去除首尾空格，并拒绝空值、缺少域名后缀和包含多个 `@` 的地址。',
      tests: success ? 8 : 0,
    },
  ]
  s.plan = ['检查现有表单校验逻辑', '优化邮箱格式校验', '补充边界测试用例', '运行单元测试'].map(
    (title, i) => ({ id: 'step_' + i, title, status: i === 3 && !success ? 'failed' : 'completed' }),
  )
  return s
}
