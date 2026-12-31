import fs from 'node:fs'
import path from 'node:path'
import { uid } from '@wyrm/agent-core/runtime'
import { createReadTool, createWriteTool, createEditTool, createBashTool, extract } from './engine.mjs'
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
  await write.execute(uid(), { path: file, content: before })
  const tools = []
  async function call(tool, args) {
    const r = await tool.execute(uid(), args)
    tools.push({ name: tool.name, args, output: extract(r), done: true })
    return r
  }
  await call(read, { path: file })
  await call(edit, { path: file, edits: [{ oldText, newText }] })
  await call(write, { path: 'validate.test.mjs', content: suite })
  const test = await call(bash, { command: 'node validate.test.mjs', timeout: 10 })
  const success = !test.isError && test.structuredContent?.exit_code === 0
  s.messages = [
    { role: 'user', text: '帮我优化登录表单的邮箱校验逻辑，并补充单元测试。' },
    { role: 'assistant', text: '我会先检查现有校验逻辑，再补充边界条件和对应的测试用例。', tools },
    {
      role: 'diff',
      file,
      lines: [
        [' ', before.split('\n')[0]],
        ['-', oldText],
        ...newText.split('\n').map((l) => ['+', l]),
        [' ', '}'],
      ],
    },
    {
      role: 'assistant',
      text: '已更新邮箱校验逻辑，支持自动去除首尾空格，并拒绝空值、缺少域名后缀和包含多个 `@` 的地址。',
      tests: success ? 8 : 0,
    },
  ]
  s.plan = ['检查现有表单校验逻辑', '优化邮箱格式校验', '补充边界测试用例', '运行单元测试'].map(
    (title, i) => ({ id: 'step_' + i, title, status: i === 3 && !success ? 'failed' : 'completed' }),
  )
  return s
}
