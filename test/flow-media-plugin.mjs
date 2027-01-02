import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const ROOTP = (await import('node:url')).fileURLToPath(new URL('..', import.meta.url))
const fs = await import('node:fs')
const { flowToolKey } = await import(ROOT + 'packages/coding-agent/src/core/business/registry.mjs')
const os = await import('node:os')
const path = await import('node:path')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-mp-'))
process.env.WYRM_HOME = home; process.env.PORT = '4386'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4386/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) { const e = new Error(j.payload?.error); e.code = j.payload?.code; throw e } return j.payload
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  console.log('— M4 媒体（模拟，可解码）—')
  const img = await api('media_image', { prompt: '海报', n: 2, config: { mode: 'mock' } })
  ok('图片返回资源', img.images.length === 2)
  const rd = await api('resource_read', { id: img.images[0].id })
  ok('PNG 魔数可解码', Buffer.from(rd.data, 'base64').subarray(0, 4).toString('hex') === '89504e47')
  const tts = await api('media_tts', { text: '你好', config: { mode: 'mock' } })
  const tr = await api('resource_read', { id: tts.audio.id })
  ok('WAV 魔数', Buffer.from(tr.data, 'base64').subarray(0, 4).toString() === 'RIFF')
  console.log('— M5 插件安装/启用/停用/卸载 —')
  const inst = await api('plugin_install', { source: { type: 'dir', path: ROOTP + '/examples/plugin-dedup-export' } })
  ok('安装示例插件', inst.id === 'dedup-export')
  const caps = await api('capability_search', { query: 'dedup' })
  ok('插件成为能力(工具+节点)', caps.some((c) => c.id === 'dedup_export'), JSON.stringify(caps))
  const inv = await api('capability_invoke', { id: 'dedup_export', params: { results: [{ url: 'a' }, { url: 'a' }, { url: 'b' }] } })
  ok('插件处理器去重', inv.count === 2, JSON.stringify(inv))
  await api('plugin_disable', { id: 'dedup-export' })
  ok('停用后不注册', !(await api('capability_search', { query: 'dedup' })).some((c) => c.id === 'dedup_export'))
  await api('plugin_enable', { id: 'dedup-export' })
  ok('启用恢复', (await api('capability_search', { query: 'dedup' })).some((c) => c.id === 'dedup_export'))
  await api('plugin_uninstall', { id: 'dedup-export' })
  ok('卸载移除', !(await api('capability_search', { query: 'dedup' })).some((c) => c.id === 'dedup_export'))
  console.log('— M6 发布工作流为工具 —')
  const wf = { id: 'demo-flow', name: '去重流程', description: 'demo-flow published capability', version: 1, nodes: [{ id: 's', kind: 'start' }, { id: 'd', kind: 'dedup_export', params: { results: '{{input.results}}' } }, { id: 'o', kind: 'output' }], edges: [{ from: 's', to: 'd' }, { from: 'd', to: 'o' }] }
  // 先装回插件供节点使用
  await api('plugin_install', { source: { type: 'dir', path: ROOTP + '/examples/plugin-dedup-export' } })
  const run = await api('flow_run', { workflow: wf, params: { results: [{ url: 'x' }, { url: 'x' }] } })
  ok('Flow 调用插件节点', run.outputs.count === 1, JSON.stringify(run.outputs))
  const pub = await api('flow_publish', { workflow: wf })
  const publishedKey = flowToolKey(wf.id)
  ok('发布为工具', pub.published === publishedKey, JSON.stringify(pub))
  const publishedCaps = await api('capability_search', { query: wf.id })
  ok('发布后能力可搜索且恰好一个', publishedCaps.filter((cap) => cap.id === publishedKey).length === 1, JSON.stringify(publishedCaps))
  const publishedDescription = await api('capability_describe', { id: publishedKey })
  ok('发布后能力可描述', publishedDescription?.id === publishedKey && publishedDescription?.kind === 'node', JSON.stringify(publishedDescription))
  const callerId = await api('new', { cwd: process.cwd(), environmentId: 'local' })
  const publishedRunId = 'fr-published-demo-flow'
  const publishedInvoke = await api('capability_invoke', {
    id: publishedKey, params: { results: [{ url: 'x' }, { url: 'x' }] }, runId: publishedRunId,
    callerSessionId: callerId, cwd: process.cwd(), environmentId: 'local', model: 'test-model',
  })
  ok('发布后能力可调用', publishedInvoke.outputs.count === 1, JSON.stringify(publishedInvoke.outputs))
  const publishedRun = await api('flow_run_get', { runId: publishedRunId })
  ok('published flow 保留调用上下文', publishedRun.owner === callerId && publishedRun.environmentId === 'local' && publishedRun.model === 'test-model' && publishedRun.cwd === process.cwd(), JSON.stringify(publishedRun))

  const conflictDir = home + '/extensions/000-publish-conflict'
  fs.mkdirSync(conflictDir, { recursive: true })
  fs.writeFileSync(conflictDir + '/manifest.json', JSON.stringify({ id: 'publish-conflict', kind: 'tool', key: publishedKey, entry: 'index.mjs', runtime: 'module', name: '冲突能力', description: 'conflict', version: 1 }))
  fs.writeFileSync(conflictDir + '/index.mjs', 'export default async function () { return { conflict: true } }\n')
  let publishFailed = false
  try { await api('flow_publish', { workflow: wf }) } catch (error) { publishFailed = /注册失败/.test(error.message) }
  ok('flow_publish 注册失败不静默成功', publishFailed)
  fs.rmSync(conflictDir, { recursive: true, force: true })
  await api('flow_publish', { workflow: wf })
  ok('失败发布清理后可重新注册', (await api('capability_search', { query: wf.id })).filter((cap) => cap.id === publishedKey).length === 1)
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally { fs.rmSync(home, { recursive: true, force: true }) }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)