import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { createFlowService } = await import(ROOT + 'packages/coding-agent/src/core/workbench/flow-service.mjs')
const { LocalProvider } = await import(ROOT + 'packages/coding-agent/src/core/env/local-provider.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-runtime-lease-'))
const provider = new LocalProvider()
const calls = []
const runtimeManager = {
  acquire: async (options) => { calls.push(['acquire', options]); return { cacheKey: 'cache-1', interpreter: process.execPath, environmentDir: home, language: 'javascript' } },
  release: async (key) => { calls.push(['release', key]); return true },
}
const store = { get: () => null, search: () => [], upsert: (w) => w, versions: () => [], getVersion: () => null, restoreVersion: () => null, validate: (w) => w }
const service = createFlowService({
  home, registry: { tools: new Map(), nodes: new Map() }, environments: { getProvider: async () => provider, local: provider },
  backend: {}, store, runtimeManager,
})
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => { if (condition) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) } }
try {
  const workflow = { id: 'lease-flow', name: 'runtime lease', nodes: [{ id: 'c', kind: 'code', params: { language: 'javascript', envKey: 'default', code: 'async function main(inputs){ return {value: 42} }' } }], edges: [] }
  const result = await service.run(workflow, {}, { cwd: home })
  ok('代码节点使用预备环境', result.outputs.value === 42, JSON.stringify(result.outputs))
  ok(' acquire 使用 envKey', calls[0]?.[0] === 'acquire' && calls[0][1].envKey === 'default', JSON.stringify(calls))
  ok('释放缓存租约', calls[1]?.[0] === 'release' && calls[1][1] === 'cache-1', JSON.stringify(calls))
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  service.stopTasks()
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
