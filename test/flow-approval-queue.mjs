import { register } from 'node:module'
import fs from 'node:fs'
import vm from 'node:vm'
register('./hooks.mjs', import.meta.url)
const source = fs.readFileSync(new URL('../public/flow-approval-queue.js', import.meta.url), 'utf8')
const context = { window: {} }
vm.runInNewContext(source, context)
const Queue = context.window.FlowApprovalQueue
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => { if (condition) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) } }
const a = { runId: 'r1', nodeId: 'choice', nodePath: '/each#0/choice', prompt: 'A' }
const b = { runId: 'r1', nodeId: 'choice', nodePath: '/each#1/choice', prompt: 'B' }
try {
  const queue = new Queue()
  queue.add(b).add(a).add(b)
  ok('并行审批按事件顺序入队', queue.length === 2 && queue.current === b)
  ok('相同 nodePath 不重复入队', queue.length === 2)
  queue.remove(b)
  ok('处理当前项后自动暴露下一项', queue.current === a)
  queue.replace([a, b])
  ok('可用 waitingAll 重置队列', queue.length === 2 && queue.current === a)
  queue.replace([{ nodeId: 'choice', nodePath: '/each#0/choice', prompt: 'A' }], 'r2')
  ok('等待项补齐 runId 后不会丢失', queue.length === 1 && queue.current.runId === 'r2')
  queue.replace([])
  ok('无等待项时清空队列', queue.current === null && queue.length === 0)
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
