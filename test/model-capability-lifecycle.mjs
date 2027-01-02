import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-cap-'))
process.env.WYRM_HOME = home; process.env.PORT = '4389'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const pc = await import(ROOT + 'packages/coding-agent/src/core/workbench/provider-catalog.mjs')
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4389/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) throw new Error(j.payload?.error); return j.payload
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  console.log('— T05 首次保存网关声明优先 —')
  const prov = await api('provider_save', { id: 'gw', create: true, name: 'GW', baseUrl: 'https://example.com/v1', api: 'openai-completions', key: 'k', models: [{ id: 'opus', contextWindow: 123456, maxTokens: 3456, input: ['text'], reasoning: false, provider: 'step', upstreamModel: 'step-5', capabilitySources: { contextWindow: 'gateway', maxTokens: 'gateway', input: 'gateway', reasoning: 'gateway' } }] })
  const m = prov.models.find((x) => x.id === 'opus')
  ok('网关上下文保留', m.contextWindow === 123456, String(m.contextWindow))
  ok('网关输出保留', m.maxTokens === 3456, String(m.maxTokens))
  ok('网关图片=false保留', JSON.stringify(m.input) === '["text"]', JSON.stringify(m.input))
  console.log('— T06 映射变化清除旧自动能力 —')
  const saved = { id: 'opus', upstreamModel: 'step-5', contextWindow: 1000000, maxTokens: 65536, reasoning: true, capabilitySources: { contextWindow: 'catalog', maxTokens: 'catalog', reasoning: 'catalog' } }
  const r6 = pc.resolveModelCapabilities(saved, { upstream_model: 'unknown-new', provider: 'step' })
  ok('mappingChanged', r6.mappingChanged === true)
  ok('旧自动上下文清除', r6.model.contextWindow == null, String(r6.model.contextWindow))
  console.log('— T07 用户覆盖刷新保留 —')
  const saved7 = { id: 'opus', contextWindow: 128000, capabilitySources: { contextWindow: 'user' } }
  const r7 = pc.resolveModelCapabilities(saved7, { contextWindow: 1000000, upstream_model: 'step-5' })
  ok('用户覆盖保留', r7.model.contextWindow === 128000 && r7.sources.contextWindow === 'user')
  console.log('— T08 恢复自动识别 —')
  const r8 = pc.resolveModelCapabilities(saved7, { contextWindow: 1000000 }, { resetFields: ['contextWindow'] })
  ok('恢复自动生效', r8.model.contextWindow === 1000000 && r8.sources.contextWindow === 'gateway', JSON.stringify(r8.sources))
  console.log('— T09 重开详情不产生错误手动覆盖 —')
  const before = { id: 'x', contextWindow: 1000, capabilitySources: { contextWindow: 'gateway' } }
  const r9 = pc.resolveModelCapabilities(before, { contextWindow: 1000 })
  ok('来源不变', r9.sources.contextWindow === 'gateway' && !r9.changed.length)
  console.log('— 跨供应商不串配 —')
  const cat = await import('@wyrm/ai')
  ok('给定provider不跨串', cat.catalogModel('anthropic', 'step-5') === null)
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)