import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { runFlow, validateFlow, resolveExpr } = await import(ROOT + 'packages/coding-agent/src/core/flow/flow-engine.mjs')
const { LocalProvider } = await import(ROOT + 'packages/coding-agent/src/core/env/local-provider.mjs')
const provider = new LocalProvider()
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const ctx = (extra = {}) => ({ runId: 'r1', cwd: os.tmpdir(), provider, signal: new AbortController().signal, capability: { has: () => false, invoke: async () => ({}) }, ...extra })
try {
  console.log('— F08 代码节点 Python/JS/Shell —')
  const py = await runFlow({ nodes: [{ id: 's', kind: 'start' }, { id: 'c', kind: 'code', params: { language: 'python', code: 'def main(inputs):\n    seen=set(); out=[]\n    for a in inputs["articles"]:\n        if a["url"] not in seen:\n            seen.add(a["url"]); out.append(a)\n    return {"count":len(out),"results":out}', inputs: { articles: [{ url: 'a' }, { url: 'a' }, { url: 'b' }] } } }, { id: 'o', kind: 'output', params: {} }], edges: [{ from: 's', to: 'c' }, { from: 'c', to: 'o' }] }, {}, ctx())
  ok('python 去重', py.outputs.count === 2, JSON.stringify(py.outputs))
  const js = await runFlow({ nodes: [{ id: 'c', kind: 'code', params: { language: 'javascript', code: 'async function main(i){return {sum:i.a+i.b}}', inputs: { a: 1, b: 2 } } }], edges: [] }, {}, ctx())
  ok('js 结构化输出', js.outputs.sum === 3)
  let artifactCall = null
  const artifact = await runFlow({ nodes: [{ id: 'a', kind: 'artifact', params: { name: 'report.md', mimeType: 'text/markdown', value: '{{input.text}}' } }], edges: [] }, { text: '# Report' }, ctx({ putArtifact: async (params, context) => { artifactCall = { params, context }; return { id: 'res-test', kind: 'artifact', name: params.name } } }))
  ok('产物节点保存结构化输出', artifact.outputs.id === 'res-test' && artifactCall.params.value === '# Report' && artifactCall.context.nodeId === 'a')
  console.log('— F03 IF/Switch/汇合 —')
  const ifw = { nodes: [{ id: 'i', kind: 'if', params: { cond: '{{input.flag}}' }, branches: { then: { nodes: [{ id: 't', kind: 'set', params: { value: 'T' } }], edges: [] }, else: { nodes: [{ id: 'e', kind: 'set', params: { value: 'E' } }], edges: [] } } }], edges: [] }
  ok('if then', (await runFlow(ifw, { flag: true }, ctx())).outputs.result === 'T')
  ok('if else', (await runFlow(ifw, { flag: false }, ctx())).outputs.result === 'E')
  const sw = { nodes: [{ id: 's', kind: 'switch', params: { value: '{{input.v}}' }, branches: { a: { nodes: [{ id: 'x', kind: 'set', params: { value: 'A' } }], edges: [] }, default: { nodes: [{ id: 'd', kind: 'set', params: { value: 'D' } }], edges: [] } } }], edges: [] }
  ok('switch default', (await runFlow(sw, { v: 'zz' }, ctx())).outputs.case === 'default')
  console.log('— F04 循环上限/提前退出 —')
  const loop = { nodes: [{ id: 'l', kind: 'loop', params: { max: 5, until: '{{loop.state.done}}' }, body: { nodes: [{ id: 'b', kind: 'set', params: { value: '{{loop.index}}' } }], edges: [] } }], edges: [] }
  const lr = await runFlow(loop, {}, ctx())
  ok('循环达上限停止', lr.outputs.iterations <= 5, String(lr.outputs.iterations))
  console.log('— F05 ForEach 并发/顺序/单项错误 —')
  // 顺序用纯 set 节点验证，避免代码子进程在并行套件中的资源抖动影响顺序断言。
  const feOrder = { nodes: [{ id: 'f', kind: 'foreach', params: { items: [1, 2, 3, 4, 5], concurrency: 2, onError: 'skip' }, body: { nodes: [{ id: 'b', kind: 'set', params: { value: '{{loop.item}}' } }], edges: [] } }], edges: [] }
  const frOrder = await runFlow(feOrder, {}, ctx())
  ok('foreach 并发顺序稳定', JSON.stringify(frOrder.outputs.items) === JSON.stringify([1, 2, 3, 4, 5]), JSON.stringify(frOrder.outputs.items))
  const fe = { nodes: [{ id: 'f', kind: 'foreach', params: { items: [1, 2, 3], concurrency: 1, onError: 'skip' }, body: { nodes: [{ id: 'b', kind: 'code', params: { language: 'javascript', code: 'async function main(i){ if(i.item===2) throw new Error("x"); return i.item*10 }', inputs: { item: '{{loop.item}}' } } }], edges: [] } }], edges: [] }
  const fr = await runFlow(fe, {}, ctx())
  ok('foreach 单项错误跳过', JSON.stringify(fr.outputs.items) === JSON.stringify([10, null, 30]), JSON.stringify(fr.outputs.items))
  console.log('— F07 校验定位 —')
  const errs = validateFlow({ nodes: [{ id: 'a', kind: 'set' }, { id: 'a', kind: 'set' }], edges: [{ from: 'a', to: 'nope' }] })
  ok('重复ID+非法连线报错', errs.length >= 2, JSON.stringify(errs))
  console.log('— F06 恢复不重复 —')
  const resume = new Map([['/c', { count: 99 }]])
  const rr = await runFlow({ nodes: [{ id: 'c', kind: 'code', params: { language: 'javascript', code: 'async function main(){return {count:1}}' } }], edges: [] }, {}, ctx({ resumeValues: resume }))
  ok('恢复复用已完成', rr.outputs.count === 99)
  console.log('— 表达式类型保留 —')
  ok('整字段保留数组', Array.isArray(resolveExpr('{{input.arr}}', { input: { arr: [1, 2] } })))
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)