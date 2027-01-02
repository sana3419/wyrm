import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const pc = await import(ROOT + 'packages/coding-agent/src/core/workbench/provider-catalog.mjs')
const ai = await import('@wyrm/ai')
console.log('— 网关身份字段解析 —')
const meta = pc.extractModelMeta({ id: 'opus', display_name: 'Step 5', provider: 'stepfun', upstream_model: 'step-5', supports_1m: true, max_input_tokens: 1000000 })
ok('provider', meta.provider === 'stepfun')
ok('upstreamModel', meta.upstreamModel === 'step-5')
ok('supports1m→context', meta.contextWindow === 1000000)
ok('display_name', meta.name === 'Step 5')
console.log('— 内置库精确匹配 —')
const cat = ai.catalogModel('anthropic', 'claude-fable-5')
ok('catalog 匹配 claude-fable-5', !!cat && cat.contextWindow > 0, JSON.stringify(cat || {}).slice(0, 80))
console.log('— 字段级优先级+来源+覆盖保留 —')
const saved = { id: 'opus', contextWindow: 128000, capabilitySources: { contextWindow: 'user' } }
const r = pc.resolveModelCapabilities(saved, meta)
ok('用户覆盖保留', r.model.contextWindow === 128000 && r.sources.contextWindow === 'user')
const saved2 = { id: 'opus', contextWindow: 128000, capabilitySources: { contextWindow: 'gateway' } }
const r2 = pc.resolveModelCapabilities(saved2, meta)
ok('自动来源可更新', r2.model.contextWindow === 1000000 && r2.changed.includes('contextWindow'))
console.log('— 映射变化检测 —')
const saved3 = { id: 'opus', upstreamModel: 'step-5', capabilitySources: {} }
const r3 = pc.resolveModelCapabilities(saved3, { ...meta, upstreamModel: 'qwen4-max', upstream_model: 'qwen4-max' })
ok('mappingChanged', r3.mappingChanged === true)
console.log('— 目录补全(网关沉默) —')
const r4 = pc.resolveModelCapabilities({ id: 'claude-fable-5', capabilitySources: {} }, {})
ok('catalog 补全上下文', r4.model.contextWindow > 0 && r4.sources.contextWindow === 'catalog', JSON.stringify(r4.sources))
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
